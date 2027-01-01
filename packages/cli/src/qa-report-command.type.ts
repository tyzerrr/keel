import { z } from 'zod';
import {
  type QaEnv,
  QaFilePathSchema,
  type QaRunId,
  QaRunIdSchema,
  type QaRunReport,
  QaShaSchema,
  QaUrlSchema,
} from './qa.type.ts';
import {
  type QaReportAttemptHistory,
  type QaReportAttempts,
  QaReportAttemptsSchema,
} from './qa-attempts-report.type.ts';
import type { QaCheckedDelta, QaDelta } from './qa-delta.type.ts';
import {
  QaEvidenceAssetNameSchema,
  QaEvidenceDropSchema,
  QaEvidenceKindSchema,
  QaEvidenceReleaseTagSchema,
} from './qa-evidence.type.ts';
import { QaEvidenceUrlSchema } from './qa-evidence-release.type.ts';
import {
  QaEvidenceSha256Schema,
  QaMarkCountSchema,
  type QaMarkLine,
  QaMarkLineSchema,
} from './qa-mark.type.ts';
import {
  QaPullRequestNumberSchema,
  type QaReportIssue,
  QaReportIssueSchema,
  QaReportMarkdownSchema,
  type QaReportTarget,
  type QaReportVerdict,
  QaReportVerdictSchema,
} from './qa-report.type.ts';
import type { QaReportMarkRequest } from './qa-report-mark.type.ts';
import { type DirectoryPath, DirectoryPathSchema, type ExecRunner } from './runner.type.ts';

export const QaRepositoryNameSchema = z
  .string()
  .regex(/^[A-Za-z0-9][\w.-]*\/(?!\.{1,2}$)[\w.-]+$/)
  .brand<'QaRepositoryName'>();

export type QaRepositoryName = z.infer<typeof QaRepositoryNameSchema>;

export const QaRunDirectoryNameSchema = z.string().min(1).brand<'QaRunDirectoryName'>();

export type QaRunDirectoryName = z.infer<typeof QaRunDirectoryNameSchema>;

export const QaReportOptionsSchema = z
  .object({
    cwd: DirectoryPathSchema,
    run: QaRunIdSchema.optional(),
    notes: QaFilePathSchema.optional(),
    postPr: z
      .string()
      .regex(/^[1-9]\d{0,8}$/)
      .transform(Number)
      .pipe(QaPullRequestNumberSchema)
      .optional(),
    repo: QaRepositoryNameSchema.optional(),
    noEvidence: z.boolean().optional(),
  })
  .strict()
  .refine(({ noEvidence, postPr }) => noEvidence !== true || postPr !== undefined, {
    path: ['noEvidence'],
  })
  .readonly();

export type QaReportOptionsInput = z.input<typeof QaReportOptionsSchema>;

export type QaReportOptions = z.infer<typeof QaReportOptionsSchema>;

export const QaReportOptionNameSchema = z.enum([
  'cwd',
  'run',
  'notes',
  'postPr',
  'repo',
  'noEvidence',
]);

export type QaReportOptionName = z.infer<typeof QaReportOptionNameSchema>;

export const QaReportFailureExitCodeSchema = z.union([z.literal(2), z.literal(3)]);

export type QaReportFailureExitCode = z.infer<typeof QaReportFailureExitCodeSchema>;

export const QaReportPostedSchema = z
  .object({
    pr: QaPullRequestNumberSchema,
    url: QaUrlSchema,
  })
  .strict()
  .readonly();

export type QaReportPosted = z.infer<typeof QaReportPostedSchema>;

const QaPublishedEvidenceSchema = z
  .object({
    status: z.literal('published'),
    method: z.enum(['uploaded', 'reused']),
    kind: QaEvidenceKindSchema,
    tag: QaEvidenceReleaseTagSchema,
    assetName: QaEvidenceAssetNameSchema,
    url: QaEvidenceUrlSchema,
    bytes: QaMarkCountSchema,
    sha256: QaEvidenceSha256Schema,
    dropped: z.array(QaEvidenceDropSchema).readonly(),
  })
  .strict()
  .readonly();

export const QaPostedEvidenceSchema = z.union([
  QaPublishedEvidenceSchema,
  z
    .object({ status: z.literal('omitted') })
    .strict()
    .readonly(),
]);

export type QaPostedEvidence = z.infer<typeof QaPostedEvidenceSchema>;

const headFields = {
  schema: z.literal('keel.qa.report/v1'),
  command: z.literal('keel qa report'),
  attemptHistory: QaReportAttemptsSchema.optional(),
  evidence: QaPostedEvidenceSchema.nullable().optional(),
  mark: QaMarkLineSchema.nullable().optional(),
};

export const QaReportResultSchema = z
  .discriminatedUnion('ok', [
    z
      .object({
        ...headFields,
        ok: z.literal(true),
        exitCode: z.literal(0),
        runId: QaRunIdSchema,
        verdict: QaReportVerdictSchema,
        markdownPath: QaFilePathSchema,
        markdown: QaReportMarkdownSchema,
        posted: QaReportPostedSchema.nullable(),
        error: z.null(),
      })
      .strict(),
    z
      .object({
        ...headFields,
        ok: z.literal(false),
        exitCode: QaReportFailureExitCodeSchema,
        runId: QaRunIdSchema.nullable(),
        verdict: QaReportVerdictSchema.nullable(),
        markdownPath: QaFilePathSchema.nullable(),
        markdown: QaReportMarkdownSchema.nullable(),
        posted: z.null(),
        error: QaReportIssueSchema,
      })
      .strict(),
  ])
  .readonly();

export type QaReportResult = z.infer<typeof QaReportResultSchema>;

export const GhPullRequestSchema = z
  .object({
    number: QaPullRequestNumberSchema,
    url: QaUrlSchema,
    headRefOid: QaShaSchema,
  })
  .strict()
  .readonly();

export type GhPullRequest = z.infer<typeof GhPullRequestSchema>;

export const QaRunLocationSchema = z
  .object({
    directory: DirectoryPathSchema,
    name: QaRunDirectoryNameSchema,
  })
  .strict()
  .readonly();

export type QaRunLocation = z.infer<typeof QaRunLocationSchema>;

export const QaRenderedReportSchema = z
  .object({
    markdown: QaReportMarkdownSchema,
    markdownPath: QaFilePathSchema,
    markdownFile: QaFilePathSchema,
  })
  .strict()
  .readonly();

export type QaRenderedReport = z.infer<typeof QaRenderedReportSchema>;

export type QaReportDeps = {
  readonly exec?: ExecRunner;
  readonly env: QaEnv;
  readonly homeDir: DirectoryPath;
};

export type QaReportProgress = {
  readonly runId: QaRunId | null;
  readonly verdict: QaReportVerdict | null;
  readonly rendered: QaRenderedReport | null;
  readonly attemptHistory: QaReportAttempts | null;
  readonly evidence: QaPostedEvidence | null;
  readonly mark: QaMarkLine | null;
};

export type QaReportFailure = {
  readonly kind: 'QaReportFailure';
  readonly issue: QaReportIssue;
  readonly progress: QaReportProgress;
};

export type QaReportSource = {
  readonly cwd: DirectoryPath;
  readonly location: QaRunLocation;
  readonly report: QaRunReport;
};

export type QaReportDestination = {
  readonly target: QaReportTarget;
  readonly delta: QaCheckedDelta;
  readonly history: QaReportAttemptHistory;
};

export type QaReportContent = {
  readonly report: QaRunReport;
  readonly target: QaReportTarget | null;
  readonly delta: QaDelta | null;
  readonly attempts: QaReportAttempts;
  readonly evidence: QaPostedEvidence | null;
  readonly markRequest: QaReportMarkRequest | null;
};
