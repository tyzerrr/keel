import { lstatSync, realpathSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { validateZodSchema } from '@keel/runtime';
import { err, ok, Result } from 'neverthrow';
import { QaRunIdSchema } from './qa.type.ts';
import { readQaAttemptHistory } from './qa-attempts.ts';
import type { QaAttemptHistory, QaAttemptsRequest } from './qa-attempts.type.ts';
import type {
  QaReportAttemptHistory,
  QaReportAttempts,
  QaReportAttemptsUnavailable,
} from './qa-attempts-report.type.ts';
import type { QaReportAttemptsIssue } from './qa-report-command.type.ts';
import { type DirectoryPath, DirectoryPathSchema } from './runner.type.ts';

const newStoreUnreadable = (cause: unknown): QaReportAttemptsIssue => ({
  code: 'store_unreadable',
  cause,
});

const isSymbolicLink = Result.fromThrowable(
  (path: string): boolean => lstatSync(path).isSymbolicLink(),
  newStoreUnreadable,
);

const readRealPath = Result.fromThrowable(
  (path: string): string => realpathSync(path),
  newStoreUnreadable,
);

const parseStoredRun = (path: string): Result<QaAttemptsRequest, QaReportAttemptsIssue> =>
  Result.combine([
    validateZodSchema(DirectoryPathSchema, dirname(path)),
    validateZodSchema(QaRunIdSchema, basename(path)),
  ])
    .map(([repoRunsDir, runId]) => ({ repoRunsDir, runId }))
    .mapErr(() => ({ code: 'current_run_missing' }));

const findStoredRun = (runDir: DirectoryPath): Result<QaAttemptsRequest, QaReportAttemptsIssue> =>
  isSymbolicLink(runDir)
    .andThen(
      (linked): Result<DirectoryPath, QaReportAttemptsIssue> =>
        linked ? ok(runDir) : err({ code: 'run_not_in_store' }),
    )
    .andThen(readRealPath)
    .andThen(parseStoredRun);

const newUnavailable = (issue: QaReportAttemptsIssue): QaReportAttemptsUnavailable =>
  issue.code === 'current_run_broken'
    ? { status: 'unavailable', code: issue.code, reason: issue.reason }
    : { status: 'unavailable', code: issue.code };

const newEvaluated = (history: QaAttemptHistory): QaReportAttemptHistory => ({
  status: 'evaluated',
  ...history,
  brokenRuns: history.brokenRuns.map(({ runId, reason }) => ({ runId, reason })),
});

export const readQaReportAttempts = (runDir: DirectoryPath): QaReportAttempts =>
  findStoredRun(runDir)
    .andThen(readQaAttemptHistory)
    .match<QaReportAttempts, QaReportAttempts>(newEvaluated, newUnavailable);
