import { z } from 'zod';
import { QaRunIdSchema, QaShaSchema } from './qa.type.ts';
import { QaPullRequestNumberSchema, QaReportVerdictSchema } from './qa-report.type.ts';

export const QaMarkItemSchema = z.enum([
  'v',
  'run',
  'tested',
  'qa-sha',
  'pr',
  'pr-head',
  'delta',
  'verdict',
  'attempts',
  'flaky',
  'first-fail',
  'evidence',
  'dropped',
]);

export type QaMarkItem = z.infer<typeof QaMarkItemSchema>;

export const QaMarkVerdictSchema = QaReportVerdictSchema.exclude(['not_run']);

export type QaMarkVerdict = z.infer<typeof QaMarkVerdictSchema>;

export const QaAcceptedVerdictSchema = QaMarkVerdictSchema.extract([
  'passed',
  'passed_with_pending',
]);

export type QaAcceptedVerdict = z.infer<typeof QaAcceptedVerdictSchema>;

export const QaRejectedVerdictSchema = QaMarkVerdictSchema.exclude(QaAcceptedVerdictSchema.options);

export type QaRejectedVerdict = z.infer<typeof QaRejectedVerdictSchema>;

export const QaFailurelessRejectedVerdictSchema = QaRejectedVerdictSchema.exclude(['failed']);

export type QaFailurelessRejectedVerdict = z.infer<typeof QaFailurelessRejectedVerdictSchema>;

export const QaUnverifiedDeltaSchema = z
  .enum(['none', 'suite', 'other'])
  .brand<'QaUnverifiedDelta'>();

export type QaUnverifiedDelta = z.infer<typeof QaUnverifiedDeltaSchema>;

export const QaEvidenceSha256Schema = z
  .string()
  .regex(/^[0-9a-f]{64}$/)
  .brand<'QaEvidenceSha256'>();

export type QaEvidenceSha256 = z.infer<typeof QaEvidenceSha256Schema>;

export const QaMarkCountSchema = z.number().int().nonnegative().safe().brand<'QaMarkCount'>();

export type QaMarkCount = z.infer<typeof QaMarkCountSchema>;

export const QaAttemptCountSchema = z.number().int().positive().safe().brand<'QaAttemptCount'>();

export type QaAttemptCount = z.infer<typeof QaAttemptCountSchema>;

export const QaRepeatedAttemptCountSchema = z
  .number()
  .int()
  .min(2)
  .safe()
  .brand<'QaAttemptCount'>()
  .brand<'QaRepeatedAttemptCount'>();

export type QaRepeatedAttemptCount = z.infer<typeof QaRepeatedAttemptCountSchema>;

const QaMarkBaseSchema = z
  .object({
    runId: QaRunIdSchema,
    testedSha: QaShaSchema,
    qaSha: QaShaSchema,
    pr: QaPullRequestNumberSchema.refine((pr) => Number.isSafeInteger(pr)),
    prHeadSha: QaShaSchema,
    unverifiedDelta: QaUnverifiedDeltaSchema,
    dropped: QaMarkCountSchema,
  })
  .strict();

const QaNoFailureSchema = QaMarkBaseSchema.extend({
  attempts: QaAttemptCountSchema,
  flaky: z.literal(0),
  firstFailRunId: z.null(),
}).strict();

const QaSingleAttemptFailureSchema = QaMarkBaseSchema.extend({
  attempts: z.literal(1),
  flaky: z.literal(0),
  firstFailRunId: QaRunIdSchema,
}).strict();

const QaRepeatedAttemptFailureSchema = QaMarkBaseSchema.extend({
  attempts: QaRepeatedAttemptCountSchema,
  flaky: QaMarkCountSchema,
  firstFailRunId: QaRunIdSchema,
}).strict();

const acceptedOutcome = { verdict: QaAcceptedVerdictSchema, evidence: QaEvidenceSha256Schema };

const rejectedOutcome = {
  verdict: QaRejectedVerdictSchema,
  evidence: QaEvidenceSha256Schema.nullable(),
};

const failurelessRejectedOutcome = {
  ...rejectedOutcome,
  verdict: QaFailurelessRejectedVerdictSchema,
};

const RUN_ID_TIMESTAMP_LENGTH = 'qr_YYYYMMDD_hhmmss'.length;

export const QaMarkSchema = z
  .union([
    QaSingleAttemptFailureSchema.extend(rejectedOutcome).strict(),
    QaRepeatedAttemptFailureSchema.extend(rejectedOutcome).strict(),
    QaNoFailureSchema.extend(acceptedOutcome).strict(),
    QaRepeatedAttemptFailureSchema.extend(acceptedOutcome).strict(),
    QaNoFailureSchema.extend(failurelessRejectedOutcome).strict(),
  ])
  .refine((mark) => (mark.unverifiedDelta === 'none') === (mark.testedSha === mark.prHeadSha), {
    path: ['unverifiedDelta'],
    message: 'delta=none は、tested と pr-head が同じときだけ使えます',
  })
  .refine(
    (mark) =>
      mark.firstFailRunId !== mark.runId ||
      (mark.flaky === 0 && QaRejectedVerdictSchema.safeParse(mark.verdict).success),
    {
      path: ['firstFailRunId'],
      message: '合格した実行と、揺れのある実行は、first-fail にできません',
    },
  )
  .refine(
    (mark) =>
      mark.attempts !== 1 || mark.firstFailRunId === null || mark.firstFailRunId === mark.runId,
    {
      path: ['firstFailRunId'],
      message: '1 回目の first-fail は、今回の実行だけです',
    },
  )
  .refine(
    (mark) =>
      mark.firstFailRunId === null ||
      mark.firstFailRunId.slice(0, RUN_ID_TIMESTAMP_LENGTH) <=
        mark.runId.slice(0, RUN_ID_TIMESTAMP_LENGTH),
    {
      path: ['firstFailRunId'],
      message: '今回より後の実行は first-fail にできません',
    },
  )
  .readonly()
  .brand<'QaMark'>();

export type QaMark = z.infer<typeof QaMarkSchema>;

export type QaMarkField = Exclude<keyof QaMark, symbol>;

const QaMarkIntegerTextSchema = z
  .string()
  .regex(/^(?:0|[1-9]\d{0,15})$/)
  .transform(Number);

export const QaMarkTextItemsSchema = z
  .object({
    v: z.literal('2'),
    run: z.string(),
    tested: z.string(),
    'qa-sha': z.string(),
    pr: QaMarkIntegerTextSchema,
    'pr-head': z.string(),
    delta: z.string(),
    verdict: z.string(),
    attempts: QaMarkIntegerTextSchema,
    flaky: QaMarkIntegerTextSchema,
    'first-fail': z.union([z.literal('none'), QaRunIdSchema]),
    evidence: z.string().regex(/^(?:none|github-release:[0-9a-f]{64})$/),
    dropped: QaMarkIntegerTextSchema,
  } satisfies Readonly<Record<QaMarkItem, z.ZodTypeAny>>)
  .strict()
  .readonly();

export type QaMarkTextItems = z.infer<typeof QaMarkTextItemsSchema>;

export const QaMarkLineSchema = z.string().brand<'QaMarkLine'>();

export type QaMarkLine = z.infer<typeof QaMarkLineSchema>;

export const QaCommentBodySchema = z.string().brand<'QaCommentBody'>();

export type QaCommentBody = z.infer<typeof QaCommentBodySchema>;

export const QaMarkIssueSchema = z
  .discriminatedUnion('code', [
    z.object({ code: z.literal('mark_missing') }).strict(),
    z.object({ code: z.literal('mark_version_unsupported') }).strict(),
    z.object({ code: z.literal('mark_malformed'), item: QaMarkItemSchema.nullable() }).strict(),
  ])
  .readonly();

export type QaMarkIssue = z.infer<typeof QaMarkIssueSchema>;
