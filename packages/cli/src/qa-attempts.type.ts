import { z } from 'zod';
import type { QaRunId, QaTestId } from './qa.type.ts';
import type { QaMark, QaMarkCount } from './qa-mark.type.ts';
import { QaReportVerdictSchema } from './qa-report.type.ts';
import type { QaStartedAt } from './qa-run-store.type.ts';
import type { DirectoryPath } from './runner.type.ts';

export const QaRunDirectoryNameSchema = z.string().min(1).brand<'QaRunDirectoryName'>();

export type QaRunDirectoryName = z.infer<typeof QaRunDirectoryNameSchema>;

export const QaBrokenRunReasonSchema = z.enum([
  'start_missing',
  'start_unreadable',
  'head_sha_invalid',
  'report_unreadable',
  'report_inconsistent',
]);

export type QaBrokenRunReason = z.infer<typeof QaBrokenRunReasonSchema>;

export type QaBrokenRun = {
  readonly directoryName: QaRunDirectoryName;
  readonly runId: QaRunId | null;
  readonly reason: QaBrokenRunReason;
};

export const QaAttemptOutcomeSchema = z.enum([
  ...QaReportVerdictSchema.options,
  'unfinished',
  'unreadable',
]);

export type QaAttemptOutcome = z.infer<typeof QaAttemptOutcomeSchema>;

export type QaAttempt = {
  readonly runId: QaRunId;
  readonly startedAt: QaStartedAt;
  readonly outcome: QaAttemptOutcome;
  readonly failedTestIds: readonly QaTestId[];
};

export type QaAttemptRecord = QaAttempt & {
  readonly failed: boolean;
  readonly stoppedBeforeTest: boolean;
  readonly passedTestIds: readonly QaTestId[];
  readonly brokenReason: QaBrokenRunReason | null;
};

type PickAttemptFields<Mark> = Mark extends QaMark
  ? Pick<Mark, 'attempts' | 'flaky' | 'firstFailRunId'>
  : never;

export type QaAttemptMark = PickAttemptFields<QaMark>;

export type QaOutOfScopeRuns = {
  readonly otherProject: QaMarkCount;
  readonly partial: QaMarkCount;
  readonly withoutQaSha: QaMarkCount;
  readonly dirty: QaMarkCount;
  readonly stoppedBeforeTest: QaMarkCount;
};

export type QaScopeExclusion = Exclude<keyof QaOutOfScopeRuns, 'stoppedBeforeTest'>;

export type QaLaterRuns = {
  readonly counted: QaMarkCount;
  readonly failed: QaMarkCount;
};

export type QaAttemptHistory = {
  readonly mark: QaAttemptMark;
  readonly attempts: readonly QaAttempt[];
  readonly flakyTestIds: readonly QaTestId[];
  readonly unfinished: QaMarkCount;
  readonly outOfScope: QaOutOfScopeRuns;
  readonly laterRuns: QaLaterRuns;
  readonly brokenRuns: readonly QaBrokenRun[];
};

export type QaAttemptsIssue =
  | { readonly code: 'store_unreadable'; readonly cause: unknown }
  | { readonly code: 'current_run_missing' }
  | { readonly code: 'current_run_broken'; readonly reason: QaBrokenRunReason }
  | { readonly code: 'current_run_unfinished' }
  | { readonly code: 'current_run_out_of_scope' };

export type QaAttemptsRequest = {
  readonly repoRunsDir: DirectoryPath;
  readonly runId: QaRunId;
};
