import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { validateZodSchema } from '@keel/runtime';
import { err, ok, Result } from 'neverthrow';
import {
  ErrnoLikeSchema,
  type QaCaseStatus,
  type QaPhaseName,
  QaPhaseNameSchema,
  type QaRunId,
  QaRunIdSchema,
  type QaRunReport,
  QaRunReportSchema,
  QaShaSchema,
  type QaTestId,
} from './qa.type.ts';
import {
  type QaAttempt,
  type QaAttemptHistory,
  type QaAttemptMark,
  type QaAttemptRecord,
  type QaAttemptsIssue,
  type QaAttemptsRequest,
  type QaBrokenRun,
  type QaBrokenRunReason,
  type QaOutOfScopeRuns,
  type QaRunDirectoryName,
  QaRunDirectoryNameSchema,
  type QaScopeExclusion,
} from './qa-attempts.type.ts';
import {
  QaAttemptCountSchema,
  type QaMarkCount,
  QaMarkCountSchema,
  QaRepeatedAttemptCountSchema,
} from './qa-mark.type.ts';
import { classifyQaReportVerdict } from './qa-report.ts';
import { type QaProjectPath, type QaRunStart, QaRunStartSchema } from './qa-run-store.type.ts';
import type { DirectoryPath } from './runner.type.ts';

const RUN_ID_TIMESTAMP_LENGTH = 'qr_YYYYMMDD_hhmmss'.length;

const PHASES_BEFORE_TEST: ReadonlySet<QaPhaseName> = new Set(
  QaPhaseNameSchema.options.slice(0, QaPhaseNameSchema.options.indexOf('TEST')),
);

const newDirectoryName = (name: string): QaRunDirectoryName => QaRunDirectoryNameSchema.parse(name);

const listRunDirectories = Result.fromThrowable(
  (path: string): readonly QaRunDirectoryName[] =>
    readdirSync(path, { withFileTypes: true })
      .filter((entry) => !entry.isFile())
      .map((entry) => newDirectoryName(entry.name))
      .toSorted(),
  (cause) => cause,
);

const readText = Result.fromThrowable(
  (path: string): string => readFileSync(path, 'utf8'),
  (cause) => cause,
);

const parseJsonText = Result.fromThrowable(
  (text: string): unknown => JSON.parse(text),
  (cause) => cause,
);

const isMissingFile = (cause: unknown): boolean => {
  const parsed = ErrnoLikeSchema.safeParse(cause);
  return parsed.success && parsed.data.code === 'ENOENT';
};

const newCount = (count: number): QaMarkCount => QaMarkCountSchema.parse(count);

const newBrokenRun = (
  directoryName: QaRunDirectoryName,
  reason: QaBrokenRunReason,
): QaBrokenRun => {
  const runId = QaRunIdSchema.safeParse(directoryName);
  return { directoryName, runId: runId.success ? runId.data : null, reason };
};

const checkRunStart = (
  directoryName: string,
  start: QaRunStart,
): Result<QaRunStart, QaBrokenRunReason> => {
  if (start.runId !== directoryName) {
    return err('start_unreadable');
  }
  return start.headSha === null || QaShaSchema.safeParse(start.headSha).success
    ? ok(start)
    : err('head_sha_invalid');
};

const readRunStart = (
  repoRunsDir: DirectoryPath,
  directoryName: QaRunDirectoryName,
): Result<QaRunStart, QaBrokenRun> =>
  readText(join(repoRunsDir, directoryName, 'started.json'))
    .mapErr(
      (cause): QaBrokenRunReason => (isMissingFile(cause) ? 'start_missing' : 'start_unreadable'),
    )
    .andThen((text) =>
      parseJsonText(text)
        .andThen((raw) => validateZodSchema(QaRunStartSchema, raw))
        .mapErr((): QaBrokenRunReason => 'start_unreadable'),
    )
    .andThen((start) => checkRunStart(directoryName, start))
    .mapErr((reason) => newBrokenRun(directoryName, reason));

const readRunSecond = (runId: QaRunId): string => runId.slice(0, RUN_ID_TIMESTAMP_LENGTH);

const compareText = (left: string, right: string): number =>
  left === right ? 0 : left < right ? -1 : 1;

const compareInMarkOrder = (left: QaRunStart, right: QaRunStart): number =>
  compareText(readRunSecond(left.runId), readRunSecond(right.runId)) ||
  Date.parse(left.startedAt) - Date.parse(right.startedAt) ||
  compareText(left.runId, right.runId);

const findScopeExclusion = (
  start: QaRunStart,
  projectPath: QaProjectPath,
): QaScopeExclusion | null => {
  if (start.projectPath !== projectPath) {
    return 'otherProject';
  }
  if (start.spec !== null || start.grep !== null) {
    return 'partial';
  }
  if (start.qaSha === null) {
    return 'withoutQaSha';
  }
  return start.dirty ? 'dirty' : null;
};

const listTestIds = (report: QaRunReport, status: QaCaseStatus): readonly QaTestId[] =>
  [
    ...new Set(
      report.tests.cases
        .filter((testCase) => testCase.status === status)
        .map(({ testId }) => testId),
    ),
  ].toSorted();

const hasFailedCase = (report: QaRunReport): boolean =>
  report.tests.cases.some(({ status }) => status === 'failed');

const hasSameItems = (left: readonly string[], right: readonly string[]): boolean => {
  const leftItems = new Set(left);
  const rightItems = new Set(right);
  return leftItems.size === rightItems.size && [...leftItems].every((item) => rightItems.has(item));
};

const newSpecPosition = ({ file, line }: { readonly file: string; readonly line: number }) =>
  `${file}:${line}`;

const hasConsistentFailures = ({ tests }: QaRunReport): boolean =>
  tests.failed === tests.failures.length &&
  hasSameItems(
    tests.failedIds,
    tests.failures.map(({ testId }) => testId),
  ) &&
  hasSameItems(
    tests.cases.filter(({ status }) => status === 'failed').map(newSpecPosition),
    tests.failures.map(newSpecPosition),
  );

const isReportOfRun = (report: QaRunReport, start: QaRunStart): boolean =>
  report.runId === start.runId &&
  report.git.sha === start.headSha &&
  report.git.dirty === start.dirty &&
  report.guard.qaSha === start.qaSha &&
  hasConsistentFailures(report) &&
  !(report.ok && hasFailedCase(report));

const isStoppedByEnvironmentBeforeTest = (report: QaRunReport): boolean =>
  !report.ok &&
  report.category === 'infra_error' &&
  PHASES_BEFORE_TEST.has(report.error.phase) &&
  report.phases.some((phase) => phase.name === report.error.phase && !phase.ok) &&
  report.phases.every(({ name }) => name !== 'TEST') &&
  report.tests.executed === 0 &&
  !hasFailedCase(report);

const newReportlessRecord = (
  start: QaRunStart,
  brokenReason: QaBrokenRunReason | null,
): QaAttemptRecord => ({
  runId: start.runId,
  startedAt: start.startedAt,
  outcome: brokenReason === null ? 'unfinished' : 'unreadable',
  failedTestIds: [],
  failed: false,
  stoppedBeforeTest: false,
  passedTestIds: [],
  brokenReason,
});

const newReportedRecord = (start: QaRunStart, report: QaRunReport): QaAttemptRecord => {
  const outcome = classifyQaReportVerdict(report);
  return {
    runId: start.runId,
    startedAt: start.startedAt,
    outcome,
    failedTestIds: listTestIds(report, 'failed'),
    failed: outcome === 'failed' || hasFailedCase(report),
    stoppedBeforeTest: isStoppedByEnvironmentBeforeTest(report),
    passedTestIds: listTestIds(report, 'passed'),
    brokenReason: null,
  };
};

const readAttempt = (repoRunsDir: DirectoryPath, start: QaRunStart): QaAttemptRecord =>
  readText(join(repoRunsDir, start.runId, 'report.json'))
    .mapErr((cause): QaBrokenRunReason | null =>
      isMissingFile(cause) ? null : 'report_unreadable',
    )
    .andThen((text) =>
      parseJsonText(text)
        .andThen((raw) => validateZodSchema(QaRunReportSchema, raw))
        .mapErr((): QaBrokenRunReason => 'report_unreadable'),
    )
    .andThen(
      (report): Result<QaRunReport, QaBrokenRunReason> =>
        isReportOfRun(report, start) ? ok(report) : err('report_inconsistent'),
    )
    .match(
      (report) => newReportedRecord(start, report),
      (reason) => newReportlessRecord(start, reason),
    );

const newAttemptMark = (params: {
  readonly count: number;
  readonly flaky: number;
  readonly firstFailRunId: QaRunId | null;
}): QaAttemptMark => {
  const { count, flaky, firstFailRunId } = params;
  if (firstFailRunId === null) {
    return { attempts: QaAttemptCountSchema.parse(count), flaky: 0, firstFailRunId };
  }
  return count === 1
    ? { attempts: 1, flaky: 0, firstFailRunId }
    : {
        attempts: QaRepeatedAttemptCountSchema.parse(count),
        flaky: newCount(flaky),
        firstFailRunId,
      };
};

const listFlakyTestIds = (
  current: QaAttemptRecord,
  priors: readonly QaAttemptRecord[],
): readonly QaTestId[] => {
  const failedBefore = new Set(priors.flatMap(({ failedTestIds }) => failedTestIds));
  const failedNow = new Set(current.failedTestIds);
  return current.passedTestIds.filter((id) => failedBefore.has(id) && !failedNow.has(id));
};

const newAttempt = ({ runId, startedAt, outcome, failedTestIds }: QaAttemptRecord): QaAttempt => ({
  runId,
  startedAt,
  outcome,
  failedTestIds,
});

const newOutOfScopeRuns = (params: {
  readonly exclusions: readonly (QaScopeExclusion | null)[];
  readonly stoppedBeforeTest: number;
}): QaOutOfScopeRuns => {
  const count = (target: QaScopeExclusion): QaMarkCount =>
    newCount(params.exclusions.filter((exclusion) => exclusion === target).length);
  return {
    otherProject: count('otherProject'),
    partial: count('partial'),
    withoutQaSha: count('withoutQaSha'),
    dirty: count('dirty'),
    stoppedBeforeTest: newCount(params.stoppedBeforeTest),
  };
};

const newAttemptHistory = (params: {
  readonly current: QaAttemptRecord;
  readonly priors: readonly QaAttemptRecord[];
  readonly laters: readonly QaAttemptRecord[];
  readonly outOfScope: QaOutOfScopeRuns;
  readonly brokenStarts: readonly QaBrokenRun[];
}): QaAttemptHistory => {
  const { current, priors, laters, outOfScope, brokenStarts } = params;
  const records = [...priors, current];
  const flakyTestIds = listFlakyTestIds(current, priors);
  return {
    mark: newAttemptMark({
      count: records.length,
      flaky: flakyTestIds.length,
      firstFailRunId: records.find(({ failed }) => failed)?.runId ?? null,
    }),
    attempts: records.map(newAttempt),
    flakyTestIds,
    unfinished: newCount(records.filter(({ outcome }) => outcome === 'unfinished').length),
    outOfScope,
    laterRuns: {
      counted: newCount(laters.length),
      failed: newCount(laters.filter(({ failed }) => failed).length),
    },
    brokenRuns: [
      ...brokenStarts,
      ...[...records, ...laters].flatMap(({ runId, brokenReason }) =>
        brokenReason === null ? [] : [newBrokenRun(newDirectoryName(runId), brokenReason)],
      ),
    ],
  };
};

const findCurrentStart = (params: {
  readonly runId: QaRunId;
  readonly starts: readonly QaRunStart[];
  readonly brokenStarts: readonly QaBrokenRun[];
}): Result<QaRunStart, QaAttemptsIssue> => {
  const { runId, starts, brokenStarts } = params;
  const broken = brokenStarts.find((run) => run.runId === runId);
  if (broken !== undefined) {
    return err({ code: 'current_run_broken', reason: broken.reason });
  }
  const start = starts.find((candidate) => candidate.runId === runId);
  if (start === undefined) {
    return err({ code: 'current_run_missing' });
  }
  return start.headSha !== null && findScopeExclusion(start, start.projectPath) === null
    ? ok(start)
    : err({ code: 'current_run_out_of_scope' });
};

const readCurrentAttempt = (
  repoRunsDir: DirectoryPath,
  start: QaRunStart,
): Result<QaAttemptRecord, QaAttemptsIssue> => {
  const record = readAttempt(repoRunsDir, start);
  if (record.brokenReason !== null) {
    return err({ code: 'current_run_broken', reason: record.brokenReason });
  }
  if (record.outcome === 'unfinished') {
    return err({ code: 'current_run_unfinished' });
  }
  return record.stoppedBeforeTest ? err({ code: 'current_run_out_of_scope' }) : ok(record);
};

export const readQaAttemptHistory = ({
  repoRunsDir,
  runId,
}: QaAttemptsRequest): Result<QaAttemptHistory, QaAttemptsIssue> =>
  listRunDirectories(repoRunsDir)
    .mapErr((cause): QaAttemptsIssue => ({ code: 'store_unreadable', cause }))
    .andThen((names) => {
      const entries = names.map((name) => readRunStart(repoRunsDir, name));
      const starts = entries.flatMap((entry) => (entry.isOk() ? [entry.value] : []));
      const brokenStarts = entries.flatMap((entry) => (entry.isErr() ? [entry.error] : []));
      return findCurrentStart({ runId, starts, brokenStarts }).andThen((currentStart) =>
        readCurrentAttempt(repoRunsDir, currentStart).map((current) => {
          const { headSha, projectPath } = currentStart;
          const siblings = starts
            .filter((start) => start.headSha === headSha)
            .toSorted(compareInMarkOrder);
          const earlier = siblings.filter((start) => compareInMarkOrder(start, currentStart) < 0);
          const later = siblings.filter((start) => compareInMarkOrder(start, currentStart) > 0);
          const readInScope = (targets: readonly QaRunStart[]): readonly QaAttemptRecord[] =>
            targets
              .filter((start) => findScopeExclusion(start, projectPath) === null)
              .map((start) => readAttempt(repoRunsDir, start));
          const records = readInScope(earlier);
          const priors = records.filter(({ stoppedBeforeTest }) => !stoppedBeforeTest);
          return newAttemptHistory({
            current,
            priors,
            laters: readInScope(later).filter(({ stoppedBeforeTest }) => !stoppedBeforeTest),
            outOfScope: newOutOfScopeRuns({
              exclusions: earlier.map((start) => findScopeExclusion(start, projectPath)),
              stoppedBeforeTest: records.length - priors.length,
            }),
            brokenStarts,
          });
        }),
      );
    });
