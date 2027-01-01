import { constants, lstatSync, mkdirSync, realpathSync, type Stats } from 'node:fs';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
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
import { buildQaEvidence, readSavedQaEvidence, saveQaEvidence } from './qa-evidence-build.ts';
import { type QaPrivateDirectory, QaPrivateDirectorySchema } from './qa-evidence-build.type.ts';
import { describeQaEvidencePublishIssue, publishQaEvidence } from './qa-evidence-release.ts';
import type { QaEvidencePublication, QaEvidencePublishIssue } from './qa-evidence-release.type.ts';
import { listQaSecretValues } from './qa-evidence-secret.ts';
import type { QaEvidenceRedaction } from './qa-evidence-secret.type.ts';
import { describeQaEvidenceSettingIssue, readQaPublicEvidence } from './qa-evidence-setting.ts';
import type { QaGhDeps } from './qa-gh.type.ts';
import { readQaLocalPaths } from './qa-redact.ts';
import { classifyQaReportVerdict } from './qa-report.ts';
import {
  QaRedactedRunReportSchema,
  type QaReportIssue,
  QaReportMessageSchema,
} from './qa-report.type.ts';
import { QaRepositoryNameSchema } from './qa-report-command.type.ts';
import {
  type QaGitHubHost,
  QaGitHubHostSchema,
  type QaReportAttachment,
  type QaReportAttachmentRequest,
  type QaReportBundle,
  type QaReportBundleIssue,
  type QaReportEvidence,
  type QaReportEvidenceIssue,
  type QaReportEvidenceRequest,
  type QaReportEvidenceTarget,
} from './qa-report-evidence.type.ts';
import {
  type CommandArg,
  CommandArgSchema,
  type DirectoryPath,
  DirectoryPathSchema,
} from './runner.type.ts';

const PRIVATE_DIRECTORY_MODE = 0o700;
const OTHERS_WRITE_BITS = constants.S_IWGRP | constants.S_IWOTH;
const STICKY_BIT = 0o1000;
const ROOT_UID = 0;

const PULL_REQUEST_PATH_PATTERN = /^\/([^/]+\/[^/]+)\/pull\/[1-9]\d*$/;

const newBundleFailure = (issue: QaReportBundleIssue): QaReportEvidenceIssue => ({
  stage: 'bundle',
  issue,
});

const newBundlePath = ({ report }: QaReportEvidenceRequest, directory: DirectoryPath): QaFilePath =>
  QaFilePathSchema.parse(join(directory, newQaEvidenceAssetName(report.runId)));

const newDirectoryPath = (path: string): DirectoryPath => DirectoryPathSchema.parse(path);

const newPrivateDirectory = (path: string): QaPrivateDirectory =>
  QaPrivateDirectorySchema.parse(path);

const readRealPath = Result.fromThrowable(
  (path: DirectoryPath): DirectoryPath => newDirectoryPath(realpathSync(path)),
  (): QaReportBundleIssue => ({ code: 'run_dir_unreadable' }),
);

const createDirectory = Result.fromThrowable(
  (path: string): void => {
    mkdirSync(path, { mode: PRIVATE_DIRECTORY_MODE });
  },
  (cause) => cause,
);

const isAlreadyThere = (cause: unknown): boolean => {
  const parsed = ErrnoLikeSchema.safeParse(cause);
  return parsed.success && parsed.data.code === 'EEXIST';
};

const readStats = Result.fromThrowable(
  (path: string): Stats => lstatSync(path),
  (cause) => cause,
);

const isTrustedOwner = ({ uid }: Stats): boolean => [ROOT_UID, process.getuid?.()].includes(uid);

const isWritableByOthers = ({ mode }: Stats): boolean => (mode & OTHERS_WRITE_BITS) !== 0;

const isSticky = ({ mode }: Stats): boolean => (mode & STICKY_BIT) !== 0;

const listPathToRoot = (path: string): readonly string[] =>
  dirname(path) === path ? [path] : [path, ...listPathToRoot(dirname(path))];

const requireProtectedRunDir = (
  runDir: DirectoryPath,
): Result<DirectoryPath, QaReportBundleIssue> =>
  Result.combine(listPathToRoot(runDir).map((path) => readStats(path)))
    .mapErr((): QaReportBundleIssue => ({ code: 'run_dir_unreadable' }))
    .andThen((steps) =>
      steps.every(
        (stats, depth) =>
          isTrustedOwner(stats) && (!isWritableByOthers(stats) || (depth > 0 && isSticky(stats))),
      )
        ? ok(runDir)
        : err<never, QaReportBundleIssue>({ code: 'run_dir_unprotected' }),
    );

const openPrivateDirectory = (path: string): Result<QaPrivateDirectory, QaReportBundleIssue> =>
  createDirectory(path)
    .orElse((cause) => (isAlreadyThere(cause) ? ok(undefined) : err(cause)))
    .andThen(() => readStats(path))
    .mapErr((): QaReportBundleIssue => ({ code: 'evidence_write_failed' }))
    .andThen((stats) => {
      if (!stats.isDirectory()) {
        return err<never, QaReportBundleIssue>({ code: 'bundle_unreadable' });
      }
      return isTrustedOwner(stats) && !isWritableByOthers(stats)
        ? ok(newPrivateDirectory(path))
        : err<never, QaReportBundleIssue>({ code: 'evidence_exists_unprotected' });
    });

const openBundleDirectory = (
  runDir: DirectoryPath,
  kind: QaEvidenceKind,
): Result<QaPrivateDirectory, QaReportBundleIssue> =>
  requireProtectedRunDir(runDir)
    .andThen(() => openPrivateDirectory(join(runDir, 'evidence')))
    .andThen((directory) => openPrivateDirectory(join(directory, kind)));

const createBundle = (
  { runDir, history, redaction }: QaReportEvidenceRequest,
  kind: QaEvidenceKind,
  directory: QaPrivateDirectory,
): Result<Uint8Array, QaReportBundleIssue> =>
  buildQaEvidence({ runDir, kind, history, redaction })
    .mapErr((issue): QaReportBundleIssue => issue)
    .andThen((archive) => saveQaEvidence({ directory, archive }).map(() => archive.content));

const isBundleOfRun = (
  { manifest, facts }: QaEvidence,
  { report, history }: QaReportEvidenceRequest,
  kind: QaEvidenceKind,
): boolean =>
  manifest.kind === kind &&
  facts.runId === report.runId &&
  facts.testedSha === report.git.sha &&
  facts.qaSha === report.guard.qaSha &&
  facts.verdict === classifyQaReportVerdict(report) &&
  isDeepStrictEqual(facts.attemptMark, history.mark);

const readBundle = (
  request: QaReportEvidenceRequest,
  kind: QaEvidenceKind,
  directory: QaPrivateDirectory,
): Result<QaReportBundle, QaReportBundleIssue> => {
  const file = newBundlePath(request, directory);
  return readSavedQaEvidence({
    directory,
    runId: request.report.runId,
    redaction: request.redaction,
  })
    .mapErr((issue): QaReportBundleIssue => issue)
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

const openBundle = (
  request: QaReportEvidenceRequest,
  kind: QaEvidenceKind,
): Result<QaReportBundle, QaReportBundleIssue> =>
  readRealPath(request.runDir).andThen((runDir) =>
    openBundleDirectory(runDir, kind).andThen((directory) =>
      readBundle({ ...request, runDir }, kind, directory),
    ),
  );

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

const newHostArg = (host: QaGitHubHost): CommandArg => CommandArgSchema.parse(`GH_HOST=${host}`);

const newHostBoundDeps = ({ exec }: QaGhDeps, host: QaGitHubHost): QaGhDeps => ({
  exec: (params) => exec({ ...params, args: [newHostArg(host), ...params.args] }),
});

export const publishQaReportEvidence = (
  request: QaReportEvidenceRequest,
  unboundDeps: QaGhDeps,
): ResultAsync<QaReportEvidence, QaReportEvidenceIssue> => {
  const { cwd, repository, host } = request;
  const deps = newHostBoundDeps(unboundDeps, host);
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
      return '実行のディレクトリの evidence/ にある証跡のまとめか、置くディレクトリを、ほかの利用者が読み書きできます。まとめがあれば中身を確かめ、ファイルの権限を 0600、evidence/ とその中のディレクトリの権限を 0700 にしてから実行してください';
    case 'run_dir_unprotected':
      return '証跡のまとめを置けません。実行のディレクトリか、それより上のディレクトリに、ほかの利用者が書き込めるか、ほかの利用者のものがあります。グループとその他の利用者の書き込みの権限を外すか、KEEL_QA_RUNS_DIR に自分だけが書き込める保存先を指定して、--qa-sha を付けて keel qa run を実行し直してください';
    case 'evidence_write_failed':
      return '証跡のまとめを、実行のディレクトリの evidence/ に書けません。空き容量と権限を確認してください';
    case 'bundle_unreadable':
      return '実行のディレクトリの evidence/ にある証跡のまとめを読めません。evidence/ とその中のディレクトリがリンクでないことと、まとめがリンクでない通常のファイルで、大きさが上限（256 MiB）以下なことを確かめてください';
    case 'bundle_has_secret':
      return '実行のディレクトリの evidence/ にある証跡のまとめに、今の環境で伏せる値が入っているか、中を確かめられない trace があります。中身を確かめて、手で消してから実行してください';
    case 'bundle_invalid':
      return `実行のディレクトリの evidence/ にある証跡のまとめが壊れています（${issue.reason}）。中身を確かめて、手で消してから実行してください`;
    case 'bundle_mismatched':
      return '実行のディレクトリの evidence/ にある証跡のまとめが、この実行のものではないか、試行の数が今の記録と違います。--qa-sha を付けて keel qa run を実行し直してください';
    case 'bundle_changed':
      return '証跡を上げる間に、手元のまとめが書き換わりました。--qa-sha を付けて keel qa run を実行し直してください';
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
        ? `${describeQaEvidencePublishIssue(failure.issue)}。リポジトリの公開範囲や公開の設定を変えた後なら、--qa-sha を付けて keel qa run を流し直してください。流し直しても、前に上げた画面や trace を含む証跡（full）は隠せません`
        : describeQaEvidencePublishIssue(failure.issue);
  }
};

const newIssue = (code: QaReportIssue['code'], message: string): QaReportIssue => ({
  code,
  message: QaReportMessageSchema.parse(message),
});

const describeWithheld = ({ repository, visibility }: QaEvidenceWithheldAudience): string =>
  `${repository} は非公開でない（${visibility}）ので、証跡を上げず、投稿もしません。文章だけの証跡を誰でも見られるようにしてよければ、既定のブランチの keel.config.json に "qa": { "publicEvidence": "text" } を足してください。不合格とガード違反は、--no-evidence を付けると証跡なしで投稿できます`;

const parsePullRequestTarget = ({
  pullRequestUrl,
  env,
}: QaReportAttachmentRequest): Result<QaReportEvidenceTarget, QaReportIssue> => {
  const { GH_HOST: ghHost = '' } = env;
  const url = new URL(pullRequestUrl);
  const host = QaGitHubHostSchema.safeParse(url.host);
  const repository = QaRepositoryNameSchema.safeParse(
    PULL_REQUEST_PATH_PATTERN.exec(url.pathname)?.[1],
  );
  const isSameHost = ghHost === '' || ghHost.toLowerCase() === url.host;
  return url.protocol === 'https:' && isSameHost && host.success && repository.success
    ? ok({ host: host.data, repository: repository.data })
    : err(
        newIssue(
          'evidence_failed',
          `PR の URL（${pullRequestUrl}）から、証跡を上げるリポジトリを決められません。GH_HOST を設定しているときは、PR と同じホスト名にしてください`,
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
  const past = newQaEvidenceHistory(history, evidence.report.runId).brokenRuns;
  return {
    receipt,
    dropped: evidence.manifest.dropped,
    facts: evidence.facts,
    report: QaRedactedRunReportSchema.parse(evidence.report),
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
  parsePullRequestTarget(request)
    .asyncAndThen((target) =>
      publishQaReportEvidence(
        { ...request, ...target, redaction: newBundleRedaction(request) },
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
