import { z } from 'zod';
import { QaRunIdSchema, QaTestIdSchema } from './qa.type.ts';
import {
  QaAttemptOutcomeSchema,
  type QaAttemptsIssue,
  QaBrokenRunReasonSchema,
} from './qa-attempts.type.ts';
import {
  QaAttemptCountSchema,
  QaMarkCountSchema,
  QaRepeatedAttemptCountSchema,
} from './qa-mark.type.ts';
import { QaStartedAtSchema } from './qa-run-store.type.ts';

const QaReportAttemptMarkSchema = z.union([
  z
    .object({
      attempts: QaAttemptCountSchema,
      flaky: z.literal(0),
      firstFailRunId: z.null(),
    })
    .strict()
    .readonly(),
  z
    .object({
      attempts: z.literal(1),
      flaky: z.literal(0),
      firstFailRunId: QaRunIdSchema,
    })
    .strict()
    .readonly(),
  z
    .object({
      attempts: QaRepeatedAttemptCountSchema,
      flaky: QaMarkCountSchema,
      firstFailRunId: QaRunIdSchema,
    })
    .strict()
    .readonly(),
]);

const QaReportAttemptSchema = z
  .object({
    runId: QaRunIdSchema,
    startedAt: QaStartedAtSchema,
    outcome: QaAttemptOutcomeSchema,
    failedTestIds: z.array(QaTestIdSchema).readonly(),
  })
  .strict()
  .readonly();

const QaReportOutOfScopeRunsSchema = z
  .object({
    otherProject: QaMarkCountSchema,
    partial: QaMarkCountSchema,
    withoutQaSha: QaMarkCountSchema,
    dirty: QaMarkCountSchema,
    stoppedBeforeTest: QaMarkCountSchema,
  })
  .strict()
  .readonly();

const QaReportLaterRunsSchema = z
  .object({ counted: QaMarkCountSchema, failed: QaMarkCountSchema })
  .strict()
  .readonly();

export const QaReportBrokenRunSchema = z
  .object({ runId: QaRunIdSchema.nullable(), reason: QaBrokenRunReasonSchema })
  .strict()
  .readonly();

export type QaReportBrokenRun = z.infer<typeof QaReportBrokenRunSchema>;

export const QaReportAttemptHistorySchema = z
  .object({
    status: z.literal('evaluated'),
    mark: QaReportAttemptMarkSchema,
    attempts: z.array(QaReportAttemptSchema).readonly(),
    flakyTestIds: z.array(QaTestIdSchema).readonly(),
    unfinished: QaMarkCountSchema,
    outOfScope: QaReportOutOfScopeRunsSchema,
    laterRuns: QaReportLaterRunsSchema,
    brokenRuns: z.array(QaReportBrokenRunSchema).readonly(),
  })
  .strict()
  .readonly();

export type QaReportAttemptHistory = z.infer<typeof QaReportAttemptHistorySchema>;

const unavailableFields = { status: z.literal('unavailable') };

export const QaReportAttemptsUnavailableSchema = z
  .discriminatedUnion('code', [
    z.object({ ...unavailableFields, code: z.literal('run_not_in_store') }).strict(),
    z.object({ ...unavailableFields, code: z.literal('store_unreadable') }).strict(),
    z.object({ ...unavailableFields, code: z.literal('current_run_missing') }).strict(),
    z
      .object({
        ...unavailableFields,
        code: z.literal('current_run_broken'),
        reason: QaBrokenRunReasonSchema,
      })
      .strict(),
    z.object({ ...unavailableFields, code: z.literal('current_run_unfinished') }).strict(),
    z.object({ ...unavailableFields, code: z.literal('current_run_out_of_scope') }).strict(),
  ])
  .readonly();

export type QaReportAttemptsUnavailable = z.infer<typeof QaReportAttemptsUnavailableSchema>;

export const QaReportAttemptsSchema = z.union([
  QaReportAttemptHistorySchema,
  QaReportAttemptsUnavailableSchema,
]);

export type QaReportAttempts = z.infer<typeof QaReportAttemptsSchema>;

export type QaReportAttemptsIssue = QaAttemptsIssue | { readonly code: 'run_not_in_store' };
