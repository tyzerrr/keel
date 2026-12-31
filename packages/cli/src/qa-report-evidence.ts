import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { err, ok, okAsync, Result, type ResultAsync } from 'neverthrow';
import { ErrnoLikeSchema, type QaFilePath, QaFilePathSchema } from './qa.type.ts';
import { newQaEvidenceAssetName, readQaEvidence } from './qa-evidence.ts';
import type { QaEvidence, QaEvidenceKind } from './qa-evidence.type.ts';
import { readQaEvidenceAudience } from './qa-evidence-audience.ts';
import type { QaEvidenceAudience } from './qa-evidence-audience.type.ts';
import { buildQaEvidence, saveQaEvidence } from './qa-evidence-build.ts';
import { describeQaEvidencePublishIssue, publishQaEvidence } from './qa-evidence-release.ts';
import type { QaEvidencePublication, QaEvidencePublishIssue } from './qa-evidence-release.type.ts';
import { describeQaEvidenceSettingIssue, readQaPublicEvidence } from './qa-evidence-setting.ts';
import type { QaGhDeps } from './qa-gh.type.ts';
import { classifyQaReportVerdict } from './qa-report.ts';
import type {
  QaReportBundle,
  QaReportBundleIssue,
  QaReportEvidence,
  QaReportEvidenceIssue,
  QaReportEvidenceRequest,
} from './qa-report-evidence.type.ts';
import { type DirectoryPath, DirectoryPathSchema } from './runner.type.ts';

const PRIVATE_DIRECTORY_MODE = 0o700;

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
