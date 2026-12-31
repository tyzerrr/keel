import { readFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { err, errAsync, ok, okAsync, Result, type ResultAsync } from 'neverthrow';
import type { QaFilePath } from './qa.type.ts';
import {
  newQaEvidenceAssetName,
  readQaEvidence,
  resolveQaEvidenceReleaseTag,
} from './qa-evidence.ts';
import { describeQaEvidenceAudienceIssue, readQaEvidenceAudience } from './qa-evidence-audience.ts';
import type { QaEvidenceAllowedAudience } from './qa-evidence-audience.type.ts';
import {
  GhImmutableReleasesSchema,
  type GhRelease,
  type GhReleaseAsset,
  GhReleaseSchema,
  type QaEvidenceAssetMismatch,
  type QaEvidencePublication,
  type QaEvidencePublishIssue,
  type QaEvidencePublishRequest,
  type QaEvidenceReceipt,
  type QaEvidenceUpload,
  type QaEvidenceUploadStep,
} from './qa-evidence-release.type.ts';
import { readQaGhJson, runQaGh } from './qa-gh.ts';
import { type QaGhDeps, type QaGhEndpoint, QaGhEndpointSchema } from './qa-gh.type.ts';
import { type QaMarkCount, QaMarkCountSchema } from './qa-mark.type.ts';
import type { QaRepositoryName } from './qa-report-command.type.ts';
import { type DirectoryPath, DirectoryPathSchema, TimeoutMsSchema } from './runner.type.ts';

const UPLOAD_TIMEOUT_MS = TimeoutMsSchema.parse(600_000);
const MAX_RELEASE_ASSETS = 1_000;
const UPLOADED_STATE = 'uploaded';
const DIGEST_PREFIX = 'sha256:';
const RELEASE_NOTES =
  'keel qa report が保存した QA の証跡です。製品の版ではありません。QA のコメントから参照しているので、消さないでください。';

const RELEASE_NOT_VISIBLE: QaEvidencePublishIssue = {
  code: 'gh_not_found',
  command: 'release view',
  httpStatus: null,
};

const readContent = Result.fromThrowable(
  (path: QaFilePath): Uint8Array => readFileSync(path),
  (): QaEvidencePublishIssue => ({ code: 'evidence_unreadable' }),
);

const newByteCount = (content: Uint8Array): QaMarkCount => QaMarkCountSchema.parse(content.length);

const newDirectoryPath = (path: string): DirectoryPath => DirectoryPathSchema.parse(path);

const newImmutableReleasesEndpoint = (repository: QaRepositoryName): QaGhEndpoint =>
  QaGhEndpointSchema.parse(`repos/${repository}/immutable-releases`);

const readUpload = (
  file: QaFilePath,
  audience: QaEvidenceAllowedAudience,
): Result<QaEvidenceUpload, QaEvidencePublishIssue> =>
  readContent(file).andThen((content) =>
    readQaEvidence(content)
      .mapErr(({ code }): QaEvidencePublishIssue => ({ code: 'evidence_invalid', reason: code }))
      .andThen(({ manifest, facts }): Result<QaEvidenceUpload, QaEvidencePublishIssue> => {
        const assetName = newQaEvidenceAssetName(manifest.runId);
        if (basename(file) !== assetName) {
          return err({ code: 'evidence_name_mismatched' });
        }
        if (audience.kind === 'text' && manifest.kind !== 'text') {
          return err({ code: 'evidence_kind_not_allowed' });
        }
        return resolveQaEvidenceReleaseTag(manifest.runId)
          .mapErr(
            (): QaEvidencePublishIssue => ({
              code: 'evidence_invalid',
              reason: 'manifest_invalid',
            }),
          )
          .map((tag) => ({
            directory: newDirectoryPath(dirname(file)),
            audience,
            tag,
            kind: manifest.kind,
            assetName,
            bytes: newByteCount(content),
            sha256: facts.evidence,
          }));
      }),
  );

const viewRelease = ({
  upload,
  deps,
}: QaEvidenceUploadStep): ResultAsync<GhRelease | null, QaEvidencePublishIssue> =>
  readQaGhJson(
    {
      cwd: upload.directory,
      command: 'release view',
      args: [
        upload.tag,
        '--repo',
        upload.audience.repository,
        '--json',
        'isDraft,isImmutable,assets',
      ],
      schema: GhReleaseSchema,
    },
    deps,
  )
    .map((release): GhRelease | null => release)
    .orElse((issue) => (issue.code === 'gh_not_found' ? okAsync(null) : errAsync(issue)));

const requireMutableRepository = ({
  upload,
  deps,
}: QaEvidenceUploadStep): ResultAsync<void, QaEvidencePublishIssue> =>
  readQaGhJson(
    {
      cwd: upload.directory,
      command: 'api',
      endpoint: newImmutableReleasesEndpoint(upload.audience.repository),
      schema: GhImmutableReleasesSchema,
    },
    deps,
  )
    .map(({ enabled }) => enabled)
    .orElse((issue) =>
      issue.code === 'gh_not_found' || issue.code === 'gh_permission_denied'
        ? okAsync(false)
        : errAsync(issue),
    )
    .andThen((enabled) =>
      enabled ? err<void, QaEvidencePublishIssue>({ code: 'release_immutable' }) : ok(undefined),
    );

const requireRelease = (
  step: QaEvidenceUploadStep,
  issueWhenMissing: QaEvidencePublishIssue,
): ResultAsync<GhRelease, QaEvidencePublishIssue> =>
  viewRelease(step).andThen((release) => (release === null ? err(issueWhenMissing) : ok(release)));

const createRelease = (
  step: QaEvidenceUploadStep,
): ResultAsync<GhRelease, QaEvidencePublishIssue> => {
  const { upload, deps } = step;
  return runQaGh(
    {
      cwd: upload.directory,
      command: 'release create',
      args: [
        upload.tag,
        '--repo',
        upload.audience.repository,
        '--prerelease',
        '--latest=false',
        '--title',
        upload.tag,
        '--notes',
        RELEASE_NOTES,
      ],
    },
    deps,
  )
    .mapErr((issue): QaEvidencePublishIssue => issue)
    .map((): GhRelease | null => null)
    .orElse((issue) => requireRelease(step, issue))
    .andThen((found) =>
      found === null ? requireRelease(step, RELEASE_NOT_VISIBLE) : okAsync(found),
    );
};

const openRelease = (step: QaEvidenceUploadStep): ResultAsync<GhRelease, QaEvidencePublishIssue> =>
  viewRelease(step).andThen((release) =>
    release === null
      ? requireMutableRepository(step).andThen(() => createRelease(step))
      : okAsync(release),
  );

const findAsset = (
  { assets }: GhRelease,
  { assetName }: QaEvidenceUpload,
): GhReleaseAsset | undefined => assets.find(({ name }) => name === assetName);

const matchAsset = (
  asset: GhReleaseAsset | undefined,
  { bytes, sha256 }: QaEvidenceUpload,
): Result<GhReleaseAsset, QaEvidenceAssetMismatch> => {
  if (asset === undefined) {
    return err('missing');
  }
  if (asset.state !== UPLOADED_STATE) {
    return err('incomplete');
  }
  if (asset.digest === null || asset.digest === undefined) {
    return err('digest_missing');
  }
  if (asset.size !== bytes) {
    return err('size');
  }
  return asset.digest === `${DIGEST_PREFIX}${sha256}` ? ok(asset) : err('digest');
};

const newReceipt = (
  { directory: _directory, ...upload }: QaEvidenceUpload,
  method: QaEvidenceReceipt['method'],
  { url }: GhReleaseAsset,
): QaEvidenceReceipt => ({ decision: 'published', method, ...upload, url });

const requirePublished = (release: GhRelease): Result<GhRelease, QaEvidencePublishIssue> =>
  release.isDraft ? err({ code: 'release_is_draft' }) : ok(release);

const requireRoom = (release: GhRelease): Result<void, QaEvidencePublishIssue> => {
  if (release.isImmutable) {
    return err({ code: 'release_immutable' });
  }
  return release.assets.length >= MAX_RELEASE_ASSETS
    ? err({ code: 'release_full' })
    : ok(undefined);
};

const verifyUploaded = (
  step: QaEvidenceUploadStep,
): ResultAsync<QaEvidenceReceipt, QaEvidencePublishIssue> =>
  viewRelease(step).andThen((release) =>
    matchAsset(release === null ? undefined : findAsset(release, step.upload), step.upload)
      .mapErr((reason): QaEvidencePublishIssue => ({ code: 'asset_unverified', reason }))
      .map((asset) => newReceipt(step.upload, 'uploaded', asset)),
  );

const reuseUploadedMeanwhile = (
  step: QaEvidenceUploadStep,
  uploadIssue: QaEvidencePublishIssue,
): ResultAsync<QaEvidenceReceipt, QaEvidencePublishIssue> =>
  requireRelease(step, uploadIssue)
    .andThen(requirePublished)
    .andThen((release) => matchAsset(findAsset(release, step.upload), step.upload))
    .map((asset) => newReceipt(step.upload, 'reused', asset))
    .mapErr(() => uploadIssue);

const uploadAsset = (
  step: QaEvidenceUploadStep,
): ResultAsync<QaEvidenceReceipt, QaEvidencePublishIssue> =>
  runQaGh(
    {
      cwd: step.upload.directory,
      command: 'release upload',
      args: [step.upload.tag, step.upload.assetName, '--repo', step.upload.audience.repository],
      timeoutMs: UPLOAD_TIMEOUT_MS,
    },
    step.deps,
  )
    .mapErr((issue): QaEvidencePublishIssue => issue)
    .map((): QaEvidenceReceipt | null => null)
    .orElse((issue) => reuseUploadedMeanwhile(step, issue))
    .andThen((reused) => (reused === null ? verifyUploaded(step) : okAsync(reused)));

const storeAsset = (
  step: QaEvidenceUploadStep,
): ResultAsync<QaEvidenceReceipt, QaEvidencePublishIssue> =>
  openRelease(step)
    .andThen(requirePublished)
    .andThen((release) => {
      const existing = findAsset(release, step.upload);
      return existing === undefined
        ? requireRoom(release).asyncAndThen(() => uploadAsset(step))
        : matchAsset(existing, step.upload)
            .mapErr((reason): QaEvidencePublishIssue => ({ code: 'asset_conflict', reason }))
            .map((asset) => newReceipt(step.upload, 'reused', asset))
            .asyncAndThen((receipt) => okAsync(receipt));
    });

export const publishQaEvidence = (
  { file, ...request }: QaEvidencePublishRequest,
  deps: QaGhDeps,
): ResultAsync<QaEvidencePublication, QaEvidencePublishIssue> =>
  readQaEvidenceAudience(request, deps)
    .mapErr((issue): QaEvidencePublishIssue => issue)
    .andThen(
      (audience): ResultAsync<QaEvidencePublication, QaEvidencePublishIssue> =>
        audience.decision === 'withheld'
          ? okAsync(audience)
          : readUpload(file, audience).asyncAndThen((upload) => storeAsset({ upload, deps })),
    );

const MISMATCH_LABELS = {
  missing: 'アセットが見つかりません',
  incomplete: 'アップロードが終わっていません',
  digest_missing: 'GitHub がダイジェストを返しません',
  size: '大きさが違います',
  digest: 'ダイジェストが違います',
} as const satisfies Readonly<Record<QaEvidenceAssetMismatch, string>>;

const describeAssetConflict = (reason: QaEvidenceAssetMismatch): string => {
  switch (reason) {
    case 'incomplete':
      return '同じ名前で、上げ終わっていないアセットが Release に残っています。ほかの実行が上げている最中でなければ、そのアセットを Release から消して、もう一度実行してください';
    case 'digest_missing':
      return '同じ名前の証跡が既にありますが、GitHub がダイジェストを返さないので、同じ中身かを確かめられません。上書きはしません。Release のアセットを確認してください';
    case 'missing':
    case 'size':
    case 'digest':
      return `同じ名前で中身の違う証跡が既にあります（${MISMATCH_LABELS[reason]}）。上書きはしません。Release のアセットを確認してください`;
  }
};

export const describeQaEvidencePublishIssue = (issue: QaEvidencePublishIssue): string => {
  switch (issue.code) {
    case 'evidence_unreadable':
      return '証跡のまとめを読めません';
    case 'evidence_invalid':
      return `証跡のまとめが検証を通りません（${issue.reason}）。keel qa run の記録から作り直してください`;
    case 'evidence_name_mismatched':
      return '証跡のまとめのファイル名が、中の実行 ID と合いません';
    case 'evidence_kind_not_allowed':
      return '非公開でないリポジトリには、文章だけのまとめしか上げられません';
    case 'release_is_draft':
      return '証跡の Release が下書きです。公開するか、下書きを消してから実行してください';
    case 'release_immutable':
      return 'このリポジトリは Release を後から変更できない設定（Immutable releases）なので、証跡を足せません。設定を確認してください';
    case 'release_full':
      return `証跡の Release のアセットが上限（${MAX_RELEASE_ASSETS} 個）に達しています`;
    case 'asset_conflict':
      return describeAssetConflict(issue.reason);
    case 'asset_unverified':
      return `上げた証跡を確認できません（${MISMATCH_LABELS[issue.reason]}）。もう一度実行してください`;
    default:
      return describeQaEvidenceAudienceIssue(issue);
  }
};
