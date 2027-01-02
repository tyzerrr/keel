import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { type InternalError, newInternalError, validateZodSchema } from '@keel/runtime';
import { err, errAsync, ok, okAsync, Result, type ResultAsync } from 'neverthrow';
import {
  type QaEnv,
  type QaFilePath,
  QaRunIdSchema,
  type QaRunReport,
  QaRunReportSchema,
  type QaSha,
  QaShaSchema,
} from './qa.type.ts';
import type { QaBrokenRunReason } from './qa-attempts.type.ts';
import { readQaReportAttempts } from './qa-attempts-report.ts';
import type {
  QaReportAttemptHistory,
  QaReportAttempts,
  QaReportAttemptsUnavailable,
} from './qa-attempts-report.type.ts';
import { readQaDelta } from './qa-delta.ts';
import type { QaDeltaIssue } from './qa-delta.type.ts';
import { listQaResultIds } from './qa-evidence-build.ts';
import { redactQaEvidenceText } from './qa-evidence-secret.ts';
import type { QaEvidenceRedaction } from './qa-evidence-secret.type.ts';
import { GITHUB_ENV_NAMES } from './qa-gh.ts';
import { parseQaMarkValue, renderQaMark } from './qa-mark.ts';
import type { QaMarkField, QaMarkIssue, QaMarkLine } from './qa-mark.type.ts';
import { readQaLocalPaths, redactLocalPaths } from './qa-redact.ts';
import type { QaLocalPaths } from './qa-redact.type.ts';
import {
  checkQaTriageCoverage,
  classifyQaReportVerdict,
  describeUnavailableQaAttempts,
  parseQaTriageNotes,
  QA_BROKEN_RUN_LABELS,
  renderQaReportMarkdown,
} from './qa-report.ts';
import {
  type QaAheadCommit,
  QaAheadCommitSchema,
  type QaPullRequestNumber,
  type QaRedactedRunReport,
  QaRedactedRunReportSchema,
  type QaReportErrorCode,
  type QaReportIssue,
  QaReportMessageSchema,
  type QaReportTarget,
  type QaTriageNotes,
} from './qa-report.type.ts';
import {
  type GhPullRequest,
  GhPullRequestSchema,
  type QaPostableDelta,
  type QaPostContent,
  type QaPostedEvidence,
  type QaPostProgress,
  type QaRedactedDelta,
  type QaRedactedNotes,
  QaRedactedNotesSchema,
  type QaRedactedPath,
  QaRedactedPathSchema,
  type QaRedactedTarget,
  QaRedactedTargetSchema,
  type QaRenderedReport,
  QaRenderedReportSchema,
  type QaReportContent,
  type QaReportDeps,
  type QaReportDestination,
  type QaReportFailure,
  type QaReportFailureExitCode,
  type QaReportOptionName,
  QaReportOptionNameSchema,
  type QaReportOptions,
  type QaReportOptionsInput,
  QaReportOptionsSchema,
  type QaReportOutcome,
  type QaReportPosted,
  QaReportPostedSchema,
  type QaReportProgress,
  type QaReportResult,
  type QaReportSource,
  type QaRunLocation,
  QaRunLocationSchema,
} from './qa-report-command.type.ts';
import { attachQaReportEvidence, newQaReportRedaction } from './qa-report-evidence.ts';
import type { QaReportAttachment, QaReportEvidenceNote } from './qa-report-evidence.type.ts';
import { parseQaReportMark } from './qa-report-mark.ts';
import type { QaReportMarkRequest } from './qa-report-mark.type.ts';
import { QaRunStartSchema } from './qa-run-store.type.ts';
import { runExec } from './runner.ts';
import {
  type CheckResult,
  type DirectoryPath,
  DirectoryPathSchema,
  ExecParamsSchema,
  type ExecRunner,
  ProcessOutputSchema,
} from './runner.type.ts';

const COMMAND_TIMEOUT_MS = 60_000;

const MAX_LISTED_ITEMS = 5;

const UNKNOWN_SHA256 = '0'.repeat(64);

const NOT_ANCESTOR_EXIT_CODE = 1;

const REPORTABLE_CATEGORIES: ReadonlySet<QaRunReport['category']> = new Set([
  'ok',
  'check_failed',
  'guard_violation',
]);

const NO_PROGRESS: QaReportProgress = {
  runId: null,
  verdict: null,
  rendered: null,
  attemptHistory: null,
  evidence: null,
  mark: null,
};

const EXIT_CODES = {
  run_not_found: 2,
  report_invalid: 2,
  notes_unreadable: 2,
  triage_invalid: 2,
  triage_unknown_test: 2,
  triage_unknown_obligation: 2,
  triage_duplicate: 2,
  triage_missing: 2,
  run_not_reportable: 2,
  run_dirty: 2,
  qa_sha_required: 2,
  coverage_incomplete: 2,
  attempts_unverifiable: 2,
  pr_lookup_failed: 3,
  pr_head_not_tested: 2,
  evidence_withheld: 2,
  evidence_invalid: 2,
  evidence_failed: 3,
  post_failed: 3,
  invalid_options: 2,
} as const satisfies Record<QaReportErrorCode, QaReportFailureExitCode>;

const OPTION_MESSAGES = {
  cwd: '--cwd に対象プロジェクトのディレクトリを指定してください',
  run: '--run には keel qa run の実行 ID（qr_YYYYMMDD_HHMMSS_xxxxxxxx）を指定してください',
  notes: '--notes には判定案の Markdown ファイルを指定してください',
  postPr: '--post-pr には PR 番号（正の整数）を指定してください',
  repo: '--repo は <owner/name> の形式で指定してください',
  noEvidence: '--no-evidence は --post-pr と一緒に指定してください',
} as const satisfies Record<QaReportOptionName, string>;

const QA_RUN_WITH_SHA = '--qa-sha を付けて keel qa run';

const RERUN_ADVICE = `${QA_RUN_WITH_SHA} を実行し直してください`;

const NEW_COMMIT_ADVICE = `記録は消さずに残し、新しいコミットで、${QA_RUN_WITH_SHA} を実行してください`;

const BROKEN_RUN_ADVICE = {
  start_missing: RERUN_ADVICE,
  start_unreadable: RERUN_ADVICE,
  head_sha_invalid: RERUN_ADVICE,
  report_unreadable: NEW_COMMIT_ADVICE,
  report_inconsistent: NEW_COMMIT_ADVICE,
} as const satisfies Readonly<Record<QaBrokenRunReason, string>>;

const FETCH_ADVICE = 'git fetch してから再実行してください';

const DELTA_ADVICE = {
  git_unavailable: 'git を実行できることを確かめてから、再実行してください',
  commits_not_comparable: FETCH_ADVICE,
  diff_unavailable: FETCH_ADVICE,
  diff_malformed:
    'git の出力が想定した形ではありません。git を新しくしてから再実行し、直らなければ keel の不具合として報告してください',
} as const satisfies Readonly<Record<QaDeltaIssue['code'], string>>;

const UNVERIFIABLE_ADVICE = {
  run_not_in_store: RERUN_ADVICE,
  store_unreadable:
    '実行記録の保存先があり、読める権限になっていることを確かめてから、keel qa report を実行し直してください',
  current_run_missing: RERUN_ADVICE,
  current_run_unfinished: RERUN_ADVICE,
  current_run_out_of_scope: RERUN_ADVICE,
} as const satisfies Readonly<
  Record<Exclude<QaReportAttemptsUnavailable['code'], 'current_run_broken'>, string>
>;

const newIssue = (code: QaReportErrorCode, message: string): QaReportIssue => ({
  code,
  message: QaReportMessageSchema.parse(message),
});

const describeCause = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

const failAt =
  (progress: QaReportProgress) =>
  (issue: QaReportIssue): QaReportFailure => ({ kind: 'QaReportFailure', issue, progress });

const failPost =
  (progress: QaPostProgress) =>
  (message: string): QaReportFailure =>
    failAt(progress)(newIssue('post_failed', message));

const isDirectory = Result.fromThrowable(
  (path: string): boolean => statSync(path).isDirectory(),
  (cause) => cause,
);

const listNames = Result.fromThrowable(
  (path: string): readonly string[] => readdirSync(path),
  (cause) => cause,
);

const readText = Result.fromThrowable(
  (path: string): string => readFileSync(path, 'utf8'),
  describeCause,
);

const writeText = Result.fromThrowable((path: string, content: string): void => {
  writeFileSync(path, content, 'utf8');
}, newInternalError);

const parseJsonText = Result.fromThrowable(
  (text: string): unknown => JSON.parse(text),
  () => 'JSON として解釈できません',
);

const parseReportOptions = (raw: QaReportOptionsInput): Result<QaReportOptions, QaReportIssue> => {
  const parsed = QaReportOptionsSchema.safeParse(raw);
  if (!parsed.success) {
    const name = QaReportOptionNameSchema.safeParse(parsed.error.issues[0]?.path[0]);
    return err(
      newIssue(
        'invalid_options',
        name.success ? OPTION_MESSAGES[name.data] : 'keel qa report のオプションが不正です',
      ),
    );
  }
  const cwd = resolve(parsed.data.cwd);
  const invalidCwd = newIssue(
    'invalid_options',
    `--cwd が存在するディレクトリではありません: ${cwd}`,
  );
  return isDirectory(cwd)
    .mapErr(() => invalidCwd)
    .andThen((directory) =>
      directory
        ? validateZodSchema(DirectoryPathSchema, cwd).mapErr(() => invalidCwd)
        : err(invalidCwd),
    )
    .map((directoryPath) => ({ ...parsed.data, cwd: directoryPath }));
};

const describeQaRun = ({ postPr }: QaReportOptions): string =>
  postPr === undefined ? 'keel qa run' : QA_RUN_WITH_SHA;

const findRun = (options: QaReportOptions): Result<QaRunLocation, QaReportIssue> => {
  const root = join(options.cwd, '.keel', 'qa-runs');
  const hasReport = (name: string): boolean => existsSync(join(root, name, 'report.json'));
  const missing = newIssue(
    'run_not_found',
    options.run === undefined
      ? `${root} に report.json を持つ実行がありません。先に ${describeQaRun(options)} を実行してください`
      : `${join(root, options.run)} に report.json がありません。keel qa run の実行 ID を確認してください`,
  );
  const candidates =
    options.run === undefined ? listNames(root).mapErr(() => missing) : ok([options.run]);
  return candidates.andThen((names) => {
    const name = names.filter(hasReport).toSorted().at(-1);
    return validateZodSchema(QaRunLocationSchema, {
      directory: join(root, name ?? ''),
      name,
    }).mapErr(() => missing);
  });
};

const adviseUnreadableReport = (location: QaRunLocation, options: QaReportOptions): string => {
  const attempts = readQaReportAttempts(location.directory);
  return attempts.status === 'unavailable' &&
    attempts.code === 'current_run_broken' &&
    attempts.reason === 'report_unreadable'
    ? NEW_COMMIT_ADVICE
    : `${describeQaRun(options)} を実行し直してください`;
};

const readRunReport = (
  location: QaRunLocation,
  options: QaReportOptions,
): Result<QaRunReport, QaReportIssue> => {
  const path = join(location.directory, 'report.json');
  return readText(path)
    .andThen(parseJsonText)
    .andThen((raw) => {
      const parsed = QaRunReportSchema.safeParse(raw);
      return parsed.success
        ? ok(parsed.data)
        : err(
            parsed.error.issues
              .slice(0, 3)
              .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
              .join(', '),
          );
    })
    .mapErr((detail) =>
      newIssue(
        'report_invalid',
        `${path} を現在の keel.qa.run/v1 として読めません。${adviseUnreadableReport(location, options)}（${detail}）`,
      ),
    );
};

const readNotes = (options: QaReportOptions): Result<QaTriageNotes | null, QaReportIssue> => {
  if (options.notes === undefined) {
    return ok(null);
  }
  const path = resolve(options.cwd, options.notes);
  return readText(path)
    .mapErr((detail) => newIssue('notes_unreadable', `--notes を読めません: ${path}（${detail}）`))
    .andThen(parseQaTriageNotes);
};

const requirePostableRun = (report: QaRunReport): Result<QaSha, QaReportIssue> => {
  if (!REPORTABLE_CATEGORIES.has(report.category)) {
    return err(
      newIssue(
        'run_not_reportable',
        `QA が最後まで実行されていないため投稿できません（category: ${report.category}）`,
      ),
    );
  }
  const dirtyRun = newIssue(
    'run_dirty',
    `未コミットの変更がある、またはコミットを特定できない実行は投稿できません。コミットしてから、${RERUN_ADVICE}`,
  );
  if (report.git.dirty) {
    return err(dirtyRun);
  }
  return validateZodSchema(QaShaSchema, report.git.sha)
    .mapErr(() => dirtyRun)
    .andThen((testedSha) =>
      report.guard.qaSha === null
        ? err(
            newIssue(
              'qa_sha_required',
              '--qa-sha 付きで実行した結果だけを投稿できます。keel qa run --qa-sha <sha> を実行してください',
            ),
          )
        : ok(testedSha),
    );
};

const checkCoverageWaivers = (params: {
  readonly report: QaRunReport;
  readonly notes: QaTriageNotes | null;
}): Result<void, QaReportIssue> => {
  const { coverage } = params.report;
  if (coverage.status === 'unavailable') {
    return ok(undefined);
  }
  const untested = new Set(coverage.untested.map((obligation) => obligation.id));
  const unknown = (params.notes?.waivers ?? [])
    .map((waiver) => waiver.obligationId)
    .filter((id) => !untested.has(id));
  return unknown.length === 0
    ? ok(undefined)
    : err(
        newIssue(
          'triage_unknown_obligation',
          `未実施ではない必須ケースの申告があります。--notes のファイルから削除してください: ${unknown.join(', ')}`,
        ),
      );
};

const listItems = (items: readonly string[]): string =>
  `${items.slice(0, MAX_LISTED_ITEMS).join(', ')}${items.length > MAX_LISTED_ITEMS ? ' ほか' : ''}`;

const requireCompleteCoverage = (params: {
  readonly report: QaRunReport;
  readonly notes: QaTriageNotes | null;
}): Result<void, QaReportIssue> => {
  const { category, coverage } = params.report;
  if (category !== 'ok') {
    return ok(undefined);
  }
  if (coverage.status === 'unavailable') {
    return err(
      newIssue(
        'coverage_incomplete',
        `権限マトリクスの網羅を判定できない実行は、合格として投稿できません（${coverage.reason}）: ${coverage.message}`,
      ),
    );
  }
  if (coverage.unreadable.length > 0) {
    return err(
      newIssue(
        'coverage_incomplete',
        `API 観測を読めないテストが ${coverage.unreadable.length} 件あるため、合格として投稿できません。@keel/e2e のフィクスチャを確認して、${RERUN_ADVICE}: ${listItems(
          coverage.unreadable.map(
            ({ caseKey, testId, reason }) => `${testId ?? caseKey}（${reason}）`,
          ),
        )}`,
      ),
    );
  }
  const waived = new Set<string>(params.notes?.waivers.map((waiver) => waiver.obligationId));
  const missing = coverage.untested
    .map((obligation) => obligation.id)
    .filter((id) => !waived.has(id));
  return missing.length === 0
    ? ok(undefined)
    : err(
        newIssue(
          'coverage_incomplete',
          `権限マトリクスの必須ケースのうち、未実施で申告も無いものが ${missing.length} 件あります。テストを追加するか、--notes のファイルに "### 未実施: <id>" の申告を書いてください: ${listItems(missing)}`,
        ),
      );
};

const requireEvidenceForAccepted = (params: {
  readonly options: QaReportOptions;
  readonly report: QaRunReport;
}): Result<void, QaReportIssue> =>
  params.options.noEvidence === true && params.report.ok
    ? err(
        newIssue(
          'invalid_options',
          '--no-evidence は、不合格かガード違反の実行だけに使えます。合格は、証跡なしでは投稿できません',
        ),
      )
    : ok(undefined);

const isStartedOnOtherCommit = (runDir: DirectoryPath, testedSha: QaSha): boolean =>
  readText(join(runDir, 'started.json'))
    .andThen(parseJsonText)
    .andThen((raw) => validateZodSchema(QaRunStartSchema, raw))
    .andThen(({ headSha }) => validateZodSchema(QaShaSchema, headSha))
    .match(
      (startSha) => startSha !== testedSha,
      () => false,
    );

const adviseUnavailableAttempts = (params: {
  readonly attempts: QaReportAttemptsUnavailable;
  readonly runDir: DirectoryPath;
  readonly testedSha: QaSha;
}): string => {
  const { attempts, runDir, testedSha } = params;
  if (attempts.code !== 'current_run_broken') {
    return UNVERIFIABLE_ADVICE[attempts.code];
  }
  return isStartedOnOtherCommit(runDir, testedSha)
    ? `報告のコミット ${testedSha} で、${RERUN_ADVICE}`
    : BROKEN_RUN_ADVICE[attempts.reason];
};

const requireVerifiableAttempts = (params: {
  readonly attempts: QaReportAttempts;
  readonly runDir: DirectoryPath;
  readonly testedSha: QaSha;
}): Result<QaReportAttemptHistory, QaReportIssue> => {
  const { attempts, runDir, testedSha } = params;
  if (attempts.status === 'unavailable') {
    return err(
      newIssue(
        'attempts_unverifiable',
        `同じコミットでの試行の回数を確かめられないため投稿できません: ${describeUnavailableQaAttempts(attempts)}。${adviseUnavailableAttempts({ attempts, runDir, testedSha })}`,
      ),
    );
  }
  const unreadable = new Set(
    attempts.attempts.filter(({ outcome }) => outcome === 'unreadable').map(({ runId }) => runId),
  );
  const broken = attempts.brokenRuns.flatMap(({ runId, reason }) =>
    runId !== null && unreadable.has(runId) ? [`${runId}（${QA_BROKEN_RUN_LABELS[reason]}）`] : [],
  );
  return unreadable.size === 0
    ? ok(attempts)
    : err(
        newIssue(
          'attempts_unverifiable',
          `同じコミットでの前の試行のうち ${unreadable.size} 回は、報告が壊れていて合格か不合格かを確かめられないため投稿できません: ${listItems(broken)}。${NEW_COMMIT_ADVICE}`,
        ),
      );
};

const newRedactedCheckResult = (params: {
  readonly result: CheckResult;
  readonly redaction: QaEvidenceRedaction;
}): CheckResult => ({
  ...params.result,
  stderr: ProcessOutputSchema.parse(redactQaEvidenceText(params.result.stderr, params.redaction)),
});

const newRedactingExec =
  (params: { readonly exec: ExecRunner; readonly redaction: QaEvidenceRedaction }): ExecRunner =>
  (execParams) =>
    params
      .exec(execParams)
      .map((result) => newRedactedCheckResult({ result, redaction: params.redaction }));

const runCommand = (params: {
  readonly exec: ExecRunner;
  readonly cwd: DirectoryPath;
  readonly name: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly passEnv?: readonly string[];
}): ResultAsync<CheckResult, string> =>
  validateZodSchema(ExecParamsSchema, {
    name: params.name,
    command: params.command,
    args: params.args,
    cwd: params.cwd,
    timeoutMs: COMMAND_TIMEOUT_MS,
    passEnv: params.passEnv,
  })
    .mapErr(newInternalError)
    .asyncAndThen(params.exec)
    .mapErr((error) => `${params.name} を実行できません: ${describeCause(error.cause)}`);

const requireSuccess =
  (name: string) =>
  (result: CheckResult): Result<string, string> =>
    result.ok
      ? ok(result.stdout)
      : err(`${name} に失敗しました (exit ${result.exitCode}): ${result.stderr.slice(-1_000)}`);

const runGhPr = (params: {
  readonly exec: ExecRunner;
  readonly options: QaReportOptions;
  readonly pr: QaPullRequestNumber;
  readonly action: 'view' | 'comment';
  readonly args: readonly string[];
}): ResultAsync<string, string> => {
  const name = `gh pr ${params.action}`;
  const { cwd, repo } = params.options;
  return runCommand({
    exec: params.exec,
    cwd,
    name,
    command: 'env',
    args: [
      'GH_PAGER=cat',
      'gh',
      'pr',
      params.action,
      String(params.pr),
      ...(repo === undefined ? [] : ['--repo', repo]),
      ...params.args,
    ],
    passEnv: GITHUB_ENV_NAMES,
  }).andThen(requireSuccess(name));
};

const parsePullRequest = (text: string): Result<GhPullRequest, string> =>
  parseJsonText(text)
    .andThen((raw) =>
      validateZodSchema(GhPullRequestSchema, raw).mapErr((error): string => error.message),
    )
    .mapErr((detail) => `gh pr view の出力を解釈できません: ${detail}`);

const requireTestedHead = (params: {
  readonly exec: ExecRunner;
  readonly cwd: DirectoryPath;
  readonly pullRequest: GhPullRequest;
  readonly testedSha: QaSha;
}): ResultAsync<void, QaReportIssue> => {
  const { exec, cwd, pullRequest, testedSha } = params;
  const headSha = pullRequest.headRefOid;
  return runCommand({
    exec,
    cwd,
    name: 'git merge-base',
    command: 'git',
    args: ['--no-pager', 'merge-base', '--is-ancestor', headSha, testedSha],
  })
    .mapErr((detail) => newIssue('pr_lookup_failed', detail))
    .andThen((ancestry) => {
      if (ancestry.ok) {
        return ok(undefined);
      }
      return err(
        ancestry.exitCode === NOT_ANCESTOR_EXIT_CODE
          ? newIssue(
              'pr_head_not_tested',
              `PR #${pullRequest.number} の head ${headSha} は QA 実行コミット ${testedSha} に含まれていません。head を取り込んで、${RERUN_ADVICE}`,
            )
          : newIssue(
              'pr_lookup_failed',
              `PR の head ${headSha} が QA 実行コミットの祖先か判定できません。head がローカルに無い場合は git fetch してから再実行してください (exit ${ancestry.exitCode}): ${ancestry.stderr.slice(-1_000)}`,
            ),
      );
    });
};

const parseAheadCommits = (output: string): Result<readonly QaAheadCommit[], string> =>
  Result.combine(
    output
      .split('\n')
      .filter((line) => line.length > 0)
      .map((line) => {
        const [sha, ...subject] = line.split('\t');
        return validateZodSchema(QaAheadCommitSchema, { sha, subject: subject.join('\t') });
      }),
  )
    .map((commits) => commits.toReversed())
    .mapErr((error) => `git log の出力を解釈できません: ${error.message}`);

const listAheadCommits = (params: {
  readonly exec: ExecRunner;
  readonly cwd: DirectoryPath;
  readonly pullRequest: GhPullRequest;
  readonly testedSha: QaSha;
}): ResultAsync<readonly QaAheadCommit[], QaReportIssue> =>
  runCommand({
    exec: params.exec,
    cwd: params.cwd,
    name: 'git log',
    command: 'git',
    args: [
      '--no-pager',
      'log',
      '--format=%H%x09%s',
      '--no-show-signature',
      '--encoding=UTF-8',
      `${params.pullRequest.headRefOid}..${params.testedSha}`,
    ],
  })
    .andThen(requireSuccess('git log'))
    .andThen(parseAheadCommits)
    .mapErr((detail) => newIssue('pr_lookup_failed', detail));

const compareWithHead = (params: {
  readonly exec: ExecRunner;
  readonly cwd: DirectoryPath;
  readonly pullRequest: GhPullRequest;
  readonly testedSha: QaSha;
}): ResultAsync<QaReportDestination['delta'], QaReportIssue> => {
  const { exec, cwd, pullRequest, testedSha } = params;
  const commits = { prHeadSha: pullRequest.headRefOid, testedSha };
  return readQaDelta({ cwd, ...commits }, { exec })
    .mapErr(({ code }) =>
      newIssue(
        'pr_lookup_failed',
        `PR の head ${pullRequest.headRefOid} と QA 実行コミット ${testedSha} の差分を調べられません（${code}）。${DELTA_ADVICE[code]}`,
      ),
    )
    .andThen((delta) =>
      delta.kind === 'other' && delta.reason === 'not_descendant'
        ? err(
            newIssue(
              'pr_head_not_tested',
              `PR #${pullRequest.number} の head ${pullRequest.headRefOid} は QA 実行コミット ${testedSha} に含まれていません。git replace か grafts で履歴を置き換えているなら外し、head を取り込んで、${RERUN_ADVICE}`,
            ),
          )
        : ok({ ...commits, delta }),
    );
};

const lookUpTarget = (params: {
  readonly exec: ExecRunner;
  readonly options: QaReportOptions;
  readonly pr: QaPullRequestNumber;
  readonly testedSha: QaSha;
}): ResultAsync<Pick<QaReportDestination, 'target' | 'delta'>, QaReportIssue> => {
  const { exec, options, testedSha } = params;
  const { cwd } = options;
  return runGhPr({ ...params, action: 'view', args: ['--json', 'number,url,headRefOid'] })
    .andThen(parsePullRequest)
    .mapErr((detail) => newIssue('pr_lookup_failed', detail))
    .andThen((pullRequest) =>
      requireTestedHead({ exec, cwd, pullRequest, testedSha })
        .andThen(() => listAheadCommits({ exec, cwd, pullRequest, testedSha }))
        .andThen((ahead) =>
          compareWithHead({ exec, cwd, pullRequest, testedSha }).map((delta) => ({
            target: {
              pr: pullRequest.number,
              url: pullRequest.url,
              headSha: pullRequest.headRefOid,
              ahead,
            },
            delta,
          })),
        ),
    );
};

const parseCommentUrl = (params: {
  readonly pr: QaPullRequestNumber;
  readonly output: string;
}): Result<QaReportPosted, string> =>
  validateZodSchema(QaReportPostedSchema, {
    pr: params.pr,
    url: params.output.trim().split(/\s+/).at(-1),
  }).mapErr(
    () =>
      `gh pr comment は成功しましたが、コメント URL を読み取れません。PR #${params.pr} に投稿済みか確認してから再実行してください`,
  );

const resolveDestination = (params: {
  readonly exec: ExecRunner;
  readonly options: QaReportOptions;
  readonly source: QaReportSource;
  readonly notes: QaTriageNotes | null;
  readonly attempts: QaReportAttempts;
}): ResultAsync<QaReportDestination | null, QaReportIssue> => {
  const { exec, options, source, notes, attempts } = params;
  const { location, report } = source;
  const { postPr } = options;
  const { failedIds } = report.tests;
  if (postPr === undefined) {
    return checkQaTriageCoverage({ notes, failedIds, requireAll: false })
      .andThen(() => checkCoverageWaivers({ report, notes }))
      .map(() => null)
      .asyncAndThen((target) => okAsync(target));
  }
  return requirePostableRun(report)
    .andThen((testedSha) =>
      checkQaTriageCoverage({ notes, failedIds, requireAll: true })
        .andThen(() => checkCoverageWaivers({ report, notes }))
        .andThen(() => requireCompleteCoverage({ report, notes }))
        .andThen(() => requireEvidenceForAccepted({ options, report }))
        .andThen(() =>
          requireVerifiableAttempts({ attempts, runDir: location.directory, testedSha }),
        )
        .map((history) => ({ testedSha, history })),
    )
    .asyncAndThen(({ testedSha, history }) =>
      lookUpTarget({ exec, options, pr: postPr, testedSha }).map((destination) => ({
        ...destination,
        history,
      })),
    );
};

const redactReport = (params: {
  readonly report: QaRunReport;
  readonly history: QaReportAttemptHistory;
  readonly redaction: QaEvidenceRedaction;
}): Result<QaRedactedRunReport, QaReportIssue> => {
  const { report, history, redaction } = params;
  const changed = newIssue(
    'evidence_invalid',
    '秘密の値を伏せると、テスト ID やコミットが変わるため投稿できません。秘密の値が、テスト ID などと同じ文字列になっていないか確認してください',
  );
  const serializedHistory = JSON.stringify(history);
  if (redactQaEvidenceText(serializedHistory, redaction) !== serializedHistory) {
    return err(changed);
  }
  return parseJsonText(redactQaEvidenceText(JSON.stringify(report), redaction))
    .andThen((raw) => validateZodSchema(QaRedactedRunReportSchema, raw))
    .mapErr(() => changed)
    .andThen((redacted) =>
      isDeepStrictEqual(
        [redacted.git, listQaResultIds(redacted)],
        [report.git, listQaResultIds(report)],
      )
        ? ok(redacted)
        : err(changed),
    );
};

const newRedactedNotes = (
  notes: QaTriageNotes | null,
  redaction: QaEvidenceRedaction,
): QaRedactedNotes | null =>
  notes === null
    ? null
    : QaRedactedNotesSchema.parse({
        preface: redactQaEvidenceText(notes.preface, redaction),
        entries: notes.entries.map((entry) => ({
          ...entry,
          body: redactQaEvidenceText(entry.body, redaction),
        })),
        waivers: notes.waivers.map((waiver) => ({
          ...waiver,
          obligationId: redactQaEvidenceText(waiver.obligationId, redaction),
          body: redactQaEvidenceText(waiver.body, redaction),
        })),
      });

const newRedactedTarget = (
  target: QaReportTarget,
  redaction: QaEvidenceRedaction,
): QaRedactedTarget =>
  QaRedactedTargetSchema.parse({
    ...target,
    ahead: target.ahead.map(({ sha, subject }) => ({
      sha,
      subject: redactQaEvidenceText(subject, redaction),
    })),
  });

const newRedactedPath = (path: QaFilePath, redaction: QaEvidenceRedaction): QaRedactedPath =>
  QaRedactedPathSchema.parse(redactQaEvidenceText(path, redaction));

const newRedactedDelta = (
  delta: QaPostableDelta,
  redaction: QaEvidenceRedaction,
): QaRedactedDelta => {
  if (delta.kind !== 'other') {
    return delta;
  }
  const [first, ...rest] = delta.paths;
  return {
    ...delta,
    paths: [
      newRedactedPath(first, redaction),
      ...rest.map((path) => newRedactedPath(path, redaction)),
    ],
  };
};

const newPublishedEvidence = ({
  receipt,
  dropped,
}: Pick<QaReportAttachment, 'receipt' | 'dropped'>): QaPostedEvidence &
  Extract<QaReportEvidenceNote, { readonly status: 'published' }> => {
  const { decision, audience: _audience, ...upload } = receipt;
  return { status: decision, ...upload, dropped };
};

const describeMarkIssue = (issue: QaMarkIssue): string =>
  issue.code === 'mark_malformed' && issue.item !== null
    ? `${issue.code}: ${issue.item}`
    : issue.code;

const newMarkIssue = (issue: QaMarkIssue): QaReportIssue =>
  newIssue(
    'evidence_invalid',
    `QA コメントの 1 行目の印を作れないため、投稿できません（${describeMarkIssue(issue)}）。報告（report.json）・試行の履歴・PR の番号と head のどれかが食い違っています。${RERUN_ADVICE}`,
  );

const newMark = (request: QaReportMarkRequest): Result<QaMarkLine, QaReportIssue> =>
  parseQaReportMark(request).map(renderQaMark).mapErr(newMarkIssue);

const requireMarkable = (params: {
  readonly report: QaRunReport;
  readonly destination: QaReportDestination;
}): Result<void, QaReportIssue> => {
  const { report, destination } = params;
  const { target, delta, history } = destination;
  return parseQaMarkValue({
    ...history.mark,
    runId: report.runId,
    testedSha: report.git.sha,
    qaSha: report.guard.qaSha,
    pr: target.pr,
    prHeadSha: target.headSha,
    unverifiedDelta: delta.delta.kind,
    verdict: classifyQaReportVerdict(report),
    evidence: UNKNOWN_SHA256,
    dropped: 0,
  } satisfies Readonly<Record<QaMarkField, unknown>>)
    .map(() => undefined)
    .mapErr(newMarkIssue);
};

const prepareContent = (params: {
  readonly exec: ExecRunner;
  readonly options: QaReportOptions;
  readonly env: QaEnv;
  readonly source: QaReportSource;
  readonly notes: QaTriageNotes | null;
  readonly destination: QaReportDestination | null;
  readonly attempts: QaReportAttempts;
  readonly localPaths: QaLocalPaths;
  readonly progress: QaReportProgress;
}): ResultAsync<
  QaReportContent & { readonly evidence: QaReportEvidenceNote | null },
  QaReportFailure
> => {
  const { exec, options, env, source, destination, attempts, localPaths, progress } = params;
  const { cwd, location, report } = source;
  if (destination === null) {
    return okAsync({
      report,
      notes: params.notes,
      target: null,
      delta: null,
      attempts,
      evidence: null,
      mark: null,
    });
  }
  const { history } = destination;
  const redaction = newQaReportRedaction({ env, localPaths });
  const notes = newRedactedNotes(params.notes, redaction);
  const target = newRedactedTarget(destination.target, redaction);
  const delta = newRedactedDelta(destination.delta.delta, redaction);
  if (options.noEvidence === true) {
    return redactReport({ report, history, redaction })
      .andThen((redacted) =>
        newMark({
          target,
          delta: destination.delta,
          source: { evidence: 'omitted', report: redacted, history },
        }).map((mark) => ({
          report: redacted,
          notes,
          target,
          delta,
          attempts: history,
          evidence: { status: 'omitted' as const },
          mark,
        })),
      )
      .mapErr(failAt(progress))
      .asyncAndThen((content) => okAsync(content));
  }
  return requireMarkable({ report, destination })
    .asyncAndThen(() =>
      attachQaReportEvidence(
        {
          cwd,
          pullRequestUrl: target.url,
          runDir: location.directory,
          report,
          history,
          env,
          localPaths,
        },
        { exec },
      ),
    )
    .mapErr(failAt(progress))
    .andThen((attachment) => {
      const evidence = newPublishedEvidence(attachment);
      return newMark({
        target,
        delta: destination.delta,
        source: { evidence: 'published', facts: attachment.facts },
      })
        .map((mark) => ({
          report: attachment.report,
          notes,
          target,
          delta,
          attempts: attachment.history,
          evidence,
          mark,
        }))
        .mapErr(({ message }) =>
          failPost({ ...progress, attemptHistory: attachment.history, evidence })(
            `証跡は上げてあります。${message}`,
          ),
        );
    });
};

const saveMarkdown = (params: {
  readonly source: QaReportSource;
  readonly content: QaReportContent & { readonly evidence: QaReportEvidenceNote | null };
  readonly localPaths: QaLocalPaths;
}): Result<QaRenderedReport, InternalError> => {
  const { source, content, localPaths } = params;
  const markdown = renderQaReportMarkdown({ ...content, localPaths });
  const markdownFile = join(source.location.directory, 'qa-report.md');
  return validateZodSchema(QaRenderedReportSchema, {
    markdown,
    markdownFile,
    markdownPath: relative(source.cwd, markdownFile).split(sep).join('/'),
  })
    .mapErr(newInternalError)
    .andThen((rendered) => writeText(markdownFile, markdown).map(() => rendered));
};

const describeSaveFailure = (evidence: QaPostedEvidence, cause: unknown): string => {
  const [uploaded, reused] =
    evidence.status === 'published'
      ? ['証跡は上げてあります。', '（証跡は上げ直しません）']
      : ['', ''];
  return `本文（qa-report.md）を保存できないため、コメントしていません。${uploaded}保存先の権限と空きを確かめて、もう一度実行してください${reused}: ${describeCause(cause)}`;
};

const postContent = (params: {
  readonly exec: ExecRunner;
  readonly options: QaReportOptions;
  readonly source: QaReportSource;
  readonly content: QaPostContent & { readonly evidence: QaReportEvidenceNote };
  readonly localPaths: QaLocalPaths;
  readonly progress: QaReportProgress;
}): ResultAsync<QaReportOutcome, QaReportFailure> => {
  const { exec, options, content } = params;
  const { pr } = content.target;
  const progress: QaPostProgress = {
    ...params.progress,
    attemptHistory: content.attempts,
    evidence: content.evidence,
  };
  return saveMarkdown(params)
    .mapErr(({ cause }) => failPost(progress)(describeSaveFailure(content.evidence, cause)))
    .asyncAndThen((rendered) =>
      runGhPr({
        exec,
        options,
        pr,
        action: 'comment',
        args: ['--body-file', rendered.markdownFile],
      })
        .andThen((output) => parseCommentUrl({ pr, output }))
        .mapErr(failPost({ ...progress, rendered, mark: content.mark }))
        .map((posted) => ({ rendered, posted })),
    );
};

const newFailureResult = (params: {
  readonly failure: QaReportFailure;
  readonly localPaths: QaLocalPaths;
}): QaReportResult => {
  const { issue, progress } = params.failure;
  return {
    schema: 'keel.qa.report/v1',
    command: 'keel qa report',
    ok: false,
    exitCode: EXIT_CODES[issue.code],
    runId: progress.runId,
    verdict: progress.verdict,
    markdownPath: progress.rendered?.markdownPath ?? null,
    markdown: progress.rendered?.markdown ?? null,
    posted: null,
    error: newIssue(issue.code, redactLocalPaths(issue.message, params.localPaths)),
    ...(progress.attemptHistory === null ? {} : { attemptHistory: progress.attemptHistory }),
    evidence: progress.evidence,
    mark: progress.mark,
  };
};

export const parseQaReportUsageFailure = (params: {
  readonly message: string;
  readonly cwd: string;
  readonly homeDir: DirectoryPath;
}): Result<QaReportResult, InternalError> =>
  readQaLocalPaths(params.cwd, { homeDir: params.homeDir }).map((localPaths) =>
    newFailureResult({
      failure: failAt(NO_PROGRESS)(newIssue('invalid_options', params.message)),
      localPaths,
    }),
  );

const loadSource = (options: QaReportOptions): Result<QaReportSource, QaReportFailure> =>
  findRun(options)
    .mapErr(failAt(NO_PROGRESS))
    .andThen((location) => {
      const runId = QaRunIdSchema.safeParse(location.name);
      return readRunReport(location, options)
        .mapErr(failAt({ ...NO_PROGRESS, runId: runId.success ? runId.data : null }))
        .map((report) => ({ cwd: options.cwd, location, report }));
    });

const publishReport = (params: {
  readonly exec: ExecRunner;
  readonly env: QaEnv;
  readonly options: QaReportOptions;
  readonly source: QaReportSource;
  readonly localPaths: QaLocalPaths;
}): ResultAsync<QaReportResult, QaReportFailure | InternalError> => {
  const { exec, env, options, source, localPaths } = params;
  const { report } = source;
  const verdict = classifyQaReportVerdict(report);
  const attempts = readQaReportAttempts(source.location.directory);
  const progress: QaReportProgress = {
    ...NO_PROGRESS,
    runId: report.runId,
    verdict,
    attemptHistory: attempts,
  };
  return readNotes(options)
    .asyncAndThen((notes) =>
      resolveDestination({ exec, options, source, notes, attempts }).map((destination) => ({
        notes,
        destination,
      })),
    )
    .mapErr(failAt(progress))
    .andThen((resolved) =>
      prepareContent({ ...resolved, exec, options, env, source, attempts, localPaths, progress }),
    )
    .mapErr((failure): QaReportFailure | InternalError => failure)
    .andThen((content) =>
      (content.target === null
        ? saveMarkdown({ source, content, localPaths }).asyncAndThen((rendered) =>
            okAsync<QaReportOutcome, QaReportFailure | InternalError>({ rendered, posted: null }),
          )
        : postContent({ exec, options, source, content, localPaths, progress })
      ).map(
        ({ rendered, posted }): QaReportResult => ({
          schema: 'keel.qa.report/v1',
          command: 'keel qa report',
          ok: true,
          exitCode: 0,
          runId: report.runId,
          verdict,
          markdownPath: rendered.markdownPath,
          markdown: rendered.markdown,
          posted,
          error: null,
          attemptHistory: content.attempts,
          evidence: content.evidence,
          mark: content.mark,
        }),
      ),
    );
};

export const runQaReport = (
  rawOptions: QaReportOptionsInput,
  deps: QaReportDeps,
): ResultAsync<QaReportResult, InternalError> =>
  readQaLocalPaths(rawOptions.cwd, { homeDir: deps.homeDir }).asyncAndThen((localPaths) =>
    parseReportOptions(rawOptions)
      .mapErr(failAt(NO_PROGRESS))
      .andThen((options) => loadSource(options).map((source) => ({ options, source })))
      .asyncAndThen((loaded) =>
        publishReport({
          ...loaded,
          env: deps.env,
          exec: newRedactingExec({
            exec: deps.exec ?? runExec,
            redaction: newQaReportRedaction({ env: deps.env, localPaths }),
          }),
          localPaths,
        }),
      )
      .orElse((failure) =>
        failure.kind === 'Internal'
          ? errAsync(failure)
          : okAsync(newFailureResult({ failure, localPaths })),
      ),
  );
