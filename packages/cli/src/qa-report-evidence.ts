import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { err, ok, okAsync, Result, type ResultAsync } from 'neverthrow';
import { ErrnoLikeSchema, type QaFilePath, QaFilePathSchema } from './qa.type.ts';
import { DEFAULT_DATABASE_URL } from './qa-env.ts';
import { newQaEvidenceAssetName, newQaEvidenceHistory, readQaEvidence } from './qa-evidence.ts';
import type { QaEvidence, QaEvidenceKind } from './qa-evidence.type.ts';
import { readQaEvidenceAudience } from './qa-evidence-audience.ts';
import type {
  QaEvidenceAudience,
  QaEvidenceWithheldAudience,
} from './qa-evidence-audience.type.ts';
import { buildQaEvidence, saveQaEvidence } from './qa-evidence-build.ts';
import { describeQaEvidencePublishIssue, publishQaEvidence } from './qa-evidence-release.ts';
import type { QaEvidencePublication, QaEvidencePublishIssue } from './qa-evidence-release.type.ts';
import { listQaSecretValues } from './qa-evidence-secret.ts';
import type { QaEvidenceRedaction } from './qa-evidence-secret.type.ts';
import { describeQaEvidenceSettingIssue, readQaPublicEvidence } from './qa-evidence-setting.ts';
import type { QaGhDeps } from './qa-gh.type.ts';
import { readQaLocalPaths } from './qa-redact.ts';
import { classifyQaReportVerdict } from './qa-report.ts';
import { type QaReportIssue, QaReportMessageSchema } from './qa-report.type.ts';
import { type QaRepositoryName, QaRepositoryNameSchema } from './qa-report-command.type.ts';
import type {
  QaReportAttachment,
  QaReportAttachmentRequest,
  QaReportBundle,
  QaReportBundleIssue,
  QaReportEvidence,
  QaReportEvidenceIssue,
  QaReportEvidenceRequest,
} from './qa-report-evidence.type.ts';
import { type DirectoryPath, DirectoryPathSchema } from './runner.type.ts';

const PRIVATE_DIRECTORY_MODE = 0o700;

const DEFAULT_GITHUB_HOST = 'github.com';

const PULL_REQUEST_PATH_PATTERN = /^\/([^/]+\/[^/]+)\/pull\/[1-9]\d*$/;

const newBundleFailure = (issue: QaReportBundleIssue): QaReportEvidenceIssue => ({
  stage: 'bundle',
  issue,
});

const newBundleDirectory = (
  { runDir }: QaReportEvidenceRequest,
  kind: QaEvidenceKind,
): DirectoryPath => DirectoryPathSchema.parse(join(runDir, 'evidence', kind));

const newBundlePath = ({ report }: QaReportEvidenceRequest, directory: DirectoryPath): QaFilePath =>
  QaFilePathSchema.parse(join(directory, newQaEvidenceAssetName(report.runId)));

const isMissingFile = (cause: unknown): boolean => {
  const parsed = ErrnoLikeSchema.safeParse(cause);
  return parsed.success && parsed.data.code === 'ENOENT';
};

const readFile = Result.fromThrowable(
  (path: QaFilePath): Uint8Array => readFileSync(path),
  (cause) => cause,
);

const readSavedBundle = (path: QaFilePath): Result<Uint8Array | null, QaReportBundleIssue> =>
  readFile(path)
    .map((content): Uint8Array | null => content)
    .orElse(
      (cause): Result<null, QaReportBundleIssue> =>
        isMissingFile(cause) ? ok(null) : err({ code: 'bundle_unreadable' }),
    );

const createDirectory = Result.fromThrowable(
  (path: DirectoryPath): void => {
    mkdirSync(path, { recursive: true, mode: PRIVATE_DIRECTORY_MODE });
  },
  (): QaReportBundleIssue => ({ code: 'evidence_write_failed' }),
);

const createBundle = (
  { runDir, history, redaction }: QaReportEvidenceRequest,
  kind: QaEvidenceKind,
  directory: DirectoryPath,
): Result<Uint8Array, QaReportBundleIssue> =>
  buildQaEvidence({ runDir, kind, history, redaction })
    .mapErr((issue): QaReportBundleIssue => issue)
    .andThen((archive) =>
      createDirectory(directory)
        .andThen(() => saveQaEvidence({ directory, archive }))
        .map(() => archive.content),
    );

const isBundleOfRun = (
  { manifest, facts }: QaEvidence,
  { report }: QaReportEvidenceRequest,
  kind: QaEvidenceKind,
): boolean =>
  manifest.kind === kind &&
  facts.runId === report.runId &&
  facts.testedSha === report.git.sha &&
  facts.qaSha === report.guard.qaSha &&
  facts.verdict === classifyQaReportVerdict(report);

const openBundle = (
  request: QaReportEvidenceRequest,
  kind: QaEvidenceKind,
): Result<QaReportBundle, QaReportBundleIssue> => {
  const directory = newBundleDirectory(request, kind);
  const file = newBundlePath(request, directory);
  return readSavedBundle(file)
    .andThen((saved) => (saved === null ? createBundle(request, kind, directory) : ok(saved)))
    .andThen((content) =>
      readQaEvidence(content).mapErr(
        ({ code }): QaReportBundleIssue => ({ code: 'bundle_invalid', reason: code }),
      ),
    )
    .andThen((evidence) =>
      isBundleOfRun(evidence, request, kind)
        ? ok({ file, evidence })
        : err<never, QaReportBundleIssue>({ code: 'bundle_mismatched' }),
    );
};

const matchPublication = (
  publication: QaEvidencePublication,
  evidence: QaEvidence,
): Result<QaReportEvidence, QaReportEvidenceIssue> => {
  if (publication.decision === 'withheld') {
    return ok(publication);
  }
  return publication.sha256 === evidence.facts.evidence
    ? ok({ decision: 'published', receipt: publication, evidence })
    : err(newBundleFailure({ code: 'bundle_changed' }));
};

export const publishQaReportEvidence = (
  request: QaReportEvidenceRequest,
  deps: QaGhDeps,
): ResultAsync<QaReportEvidence, QaReportEvidenceIssue> => {
  const { cwd, repository } = request;
  return readQaPublicEvidence({ cwd, repository }, deps)
    .mapErr((issue): QaReportEvidenceIssue => ({ stage: 'setting', issue }))
    .andThen((publicEvidence) => {
      const audienceRequest = { cwd, repository, publicEvidence };
      const publishBundle = (
        audience: QaEvidenceAudience,
      ): ResultAsync<QaReportEvidence, QaReportEvidenceIssue> =>
        audience.decision === 'withheld'
          ? okAsync(audience)
          : openBundle(request, audience.kind)
              .mapErr(newBundleFailure)
              .asyncAndThen(({ file, evidence }) =>
                publishQaEvidence({ ...audienceRequest, file }, deps)
                  .mapErr((issue): QaReportEvidenceIssue => ({ stage: 'publish', issue }))
                  .andThen((publication) => matchPublication(publication, evidence)),
              );
      return readQaEvidenceAudience(audienceRequest, deps)
        .mapErr((issue): QaReportEvidenceIssue => ({ stage: 'publish', issue }))
        .andThen(publishBundle);
    });
};

const isDifferentContent = (issue: QaEvidencePublishIssue): boolean =>
  issue.code === 'asset_conflict' && (issue.reason === 'size' || issue.reason === 'digest');

const describeBundleIssue = (issue: QaReportBundleIssue): string => {
  switch (issue.code) {
    case 'run_dir_unreadable':
      return '証跡のまとめを作れません。実行のディレクトリを読めません';
    case 'report_unreadable':
      return `証跡のまとめを作れません。実行の report.json を読めません（${issue.reason}）`;
    case 'report_schema_invalid':
      return '証跡のまとめを作れません。実行の report.json が、今の keel.qa.run/v1 と合いません';
    case 'run_not_identified':
      return '証跡のまとめを作れません。実行のコミットか --qa-sha を特定できません';
    case 'redaction_changed_results':
      return '証跡のまとめを作れません。秘密の値を伏せると、テストの名前や件数などの結果が変わります。秘密の値が、テスト ID などと同じ文字列になっていないか確認してください';
    case 'evidence_rejected':
      return `証跡のまとめを作れません。作ったまとめが検証を通りません（${issue.issue.code}）`;
    case 'evidence_exists_with_other_content':
      return '証跡のまとめを書く間に、同じ名前で中身の違うファイルができました。もう一度実行してください';
    case 'evidence_exists_unprotected':
      return '実行のディレクトリの evidence/ にある証跡のまとめを、ほかの利用者も読めます。ファイルの権限を 0600 にしてから実行してください';
    case 'evidence_write_failed':
      return '証跡のまとめを、実行のディレクトリの evidence/ に書けません。空き容量と権限を確認してください';
    case 'bundle_unreadable':
      return '実行のディレクトリの evidence/ にある証跡のまとめを読めません';
    case 'bundle_invalid':
      return `実行のディレクトリの evidence/ にある証跡のまとめが壊れています（${issue.reason}）。中身を確かめて、手で消してから実行してください`;
    case 'bundle_mismatched':
      return '実行のディレクトリの evidence/ にある証跡のまとめが、この実行のものではありません。keel qa run を実行し直してください';
    case 'bundle_changed':
      return '証跡を上げる間に、手元のまとめが書き換わりました。keel qa run を実行し直してください';
  }
};

export const describeQaReportEvidenceIssue = (failure: QaReportEvidenceIssue): string => {
  switch (failure.stage) {
    case 'setting':
      return describeQaEvidenceSettingIssue(failure.issue);
    case 'bundle':
      return describeBundleIssue(failure.issue);
    case 'publish':
      return isDifferentContent(failure.issue)
        ? `${describeQaEvidencePublishIssue(failure.issue)}。リポジトリの公開範囲や公開の設定を変えた後なら、keel qa run を流し直してください。流し直しても、前に上げた画面や trace を含む証跡（full）は隠せません`
        : describeQaEvidencePublishIssue(failure.issue);
  }
};

const newIssue = (code: QaReportIssue['code'], message: string): QaReportIssue => ({
  code,
  message: QaReportMessageSchema.parse(message),
});

const describeWithheld = ({ repository, visibility }: QaEvidenceWithheldAudience): string =>
  `${repository} は非公開でない（${visibility}）ので、証跡を上げず、投稿もしません。文章だけの証跡を誰でも見られるようにしてよければ、既定のブランチの keel.config.json に "qa": { "publicEvidence": "text" } を足してください。不合格とガード違反は、--no-evidence を付けると証跡なしで投稿できます`;

const parsePullRequestRepository = ({
  pullRequestUrl,
  env,
}: QaReportAttachmentRequest): Result<QaRepositoryName, QaReportIssue> => {
  const { GH_HOST: ghHost = '' } = env;
  const host = ghHost === '' ? DEFAULT_GITHUB_HOST : ghHost.toLowerCase();
  const { origin, pathname } = new URL(pullRequestUrl);
  const name = QaRepositoryNameSchema.safeParse(PULL_REQUEST_PATH_PATTERN.exec(pathname)?.[1]);
  return origin === `https://${host}` && name.success
    ? ok(name.data)
    : err(
        newIssue(
          'evidence_failed',
          `PR の URL（${pullRequestUrl}）から、証跡を上げるリポジトリを決められません。${host} 以外の GitHub を使うときは、GH_HOST にホスト名を設定してください`,
        ),
      );
};

export const newQaReportRedaction = ({
  env,
  localPaths,
}: Pick<QaReportAttachmentRequest, 'env' | 'localPaths'>): QaEvidenceRedaction => ({
  secrets: listQaSecretValues({ ...env, KEEL_QA_DEFAULT_DATABASE_URL: DEFAULT_DATABASE_URL }),
  localPaths,
});

const newBundleRedaction = ({
  env,
  localPaths,
  runDir,
}: QaReportAttachmentRequest): QaEvidenceRedaction =>
  newQaReportRedaction({
    env,
    localPaths: {
      ...localPaths,
      projects: [
        ...localPaths.projects,
        ...readQaLocalPaths(runDir, { homeDir: '' }).match(
          ({ projects }) => projects,
          () => [],
        ),
      ],
    },
  });

const newAttachment = (
  { receipt, evidence }: Extract<QaReportEvidence, { readonly decision: 'published' }>,
  { history }: QaReportAttachmentRequest,
): QaReportAttachment => {
  const { decision, audience: _audience, ...upload } = receipt;
  const past = newQaEvidenceHistory(history, evidence.report.runId).brokenRuns;
  return {
    record: { status: decision, ...upload, dropped: evidence.manifest.dropped },
    facts: evidence.facts,
    report: evidence.report,
    history: {
      ...evidence.history,
      laterRuns: history.laterRuns,
      brokenRuns: [
        ...evidence.history.brokenRuns,
        ...history.brokenRuns.filter((run) => !past.includes(run)),
      ],
    },
  };
};

export const attachQaReportEvidence = (
  request: QaReportAttachmentRequest,
  deps: QaGhDeps,
): ResultAsync<QaReportAttachment, QaReportIssue> =>
  parsePullRequestRepository(request)
    .asyncAndThen((repository) =>
      publishQaReportEvidence(
        { ...request, repository, redaction: newBundleRedaction(request) },
        deps,
      ).mapErr((issue) =>
        newIssue(
          issue.stage === 'bundle' ? 'evidence_invalid' : 'evidence_failed',
          describeQaReportEvidenceIssue(issue),
        ),
      ),
    )
    .andThen((published) =>
      published.decision === 'withheld'
        ? err(newIssue('evidence_withheld', describeWithheld(published)))
        : ok(newAttachment(published, request)),
    );
