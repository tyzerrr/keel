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
import {
  QaEvidenceSha256Schema,
  QaMarkCountSchema,
  type QaMarkLine,
  QaMarkLineSchema,
} from './qa-mark.type.ts';
import {
  QaPullRequestNumberSchema,
  type QaRedactedRunReport,
  type QaReportIssue,
  QaReportIssueSchema,
  QaReportMarkdownSchema,
  type QaReportTarget,
  QaReportTargetSchema,
  type QaReportVerdict,
  QaReportVerdictSchema,
  type QaTriageNotes,
  QaTriageNotesSchema,
} from './qa-report.type.ts';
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
    url: QaUrlSchema,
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

export type QaPostProgress = QaReportProgress & {
  readonly attemptHistory: QaReportAttemptHistory;
  readonly evidence: QaPostedEvidence;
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

export type QaPostableDelta = Exclude<QaDelta, { readonly reason: 'not_descendant' }>;

export type QaReportDestination = {
  readonly target: QaReportTarget;
  readonly delta: Omit<QaCheckedDelta, 'delta'> & { readonly delta: QaPostableDelta };
  readonly history: QaReportAttemptHistory;
};

export const QaRedactedNotesSchema = QaTriageNotesSchema.brand<'QaRedactedNotes'>();

export type QaRedactedNotes = z.infer<typeof QaRedactedNotesSchema>;

export const QaRedactedTargetSchema = QaReportTargetSchema.brand<'QaRedactedTarget'>();

export type QaRedactedTarget = z.infer<typeof QaRedactedTargetSchema>;

export type QaPreviewContent = {
  readonly report: QaRunReport;
  readonly notes: QaTriageNotes | null;
  readonly target: null;
  readonly delta: null;
  readonly attempts: QaReportAttempts;
  readonly evidence: null;
  readonly mark: null;
};

export const QaRedactedPathSchema = QaFilePathSchema.brand<'QaRedactedPath'>();

export type QaRedactedPath = z.infer<typeof QaRedactedPathSchema>;

type QaPathDelta = Extract<QaPostableDelta, { readonly reason: 'not_suite_file' }>;

export type QaRedactedDelta =
  | Exclude<QaPostableDelta, QaPathDelta>
  | (Omit<QaPathDelta, 'paths'> & {
      readonly paths: readonly [QaRedactedPath, ...QaRedactedPath[]];
    });

export type QaPostContent = {
  readonly report: QaRedactedRunReport;
  readonly notes: QaRedactedNotes | null;
  readonly target: QaRedactedTarget;
  readonly delta: QaRedactedDelta;
  readonly attempts: QaReportAttemptHistory;
  readonly evidence: QaPostedEvidence;
  readonly mark: QaMarkLine;
};

export type QaReportContent = QaPreviewContent | QaPostContent;

export type QaReportOutcome = {
  readonly rendered: QaRenderedReport;
  readonly posted: QaReportPosted | null;
};
