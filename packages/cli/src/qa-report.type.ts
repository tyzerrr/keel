import { z } from 'zod';
import { QaObligationIdSchema, QaShaSchema, QaUrlSchema } from './qa.type.ts';

export const QaTriageVerdictSchema = z.enum(['BUG', 'ASSUMPTION_MISSING', 'ESCALATE', 'ENV']);

export type QaTriageVerdict = z.infer<typeof QaTriageVerdictSchema>;

export const QaWaiverVerdictSchema = QaTriageVerdictSchema.extract([
  'ASSUMPTION_MISSING',
  'ESCALATE',
]);

export type QaWaiverVerdict = z.infer<typeof QaWaiverVerdictSchema>;

export const QaTriageTestIdSchema = z.string().min(1).brand<'QaTriageTestId'>();

export type QaTriageTestId = z.infer<typeof QaTriageTestIdSchema>;

export const AT_SIGN_PATTERN = /@|&#0*64(?!\d);?|&#[xX]0*40(?![\dA-Fa-f]);?|&commat;/g;

export const QaReportMarkdownSchema = z
  .string()
  .min(1)
  .refine((markdown) => markdown.search(AT_SIGN_PATTERN) === -1, {
    message: '@ と、@ を表す文字参照は、全角の ＠ に置き換えてください',
  })
  .brand<'QaReportMarkdown'>();

export type QaReportMarkdown = z.infer<typeof QaReportMarkdownSchema>;

export const QaNoteTextSchema = z.string().brand<'QaNoteText'>();

export type QaNoteText = z.infer<typeof QaNoteTextSchema>;

export const QaNoteFenceMarkerSchema = z
  .string()
  .regex(/^(?:`{3,}|~{3,})$/)
  .brand<'QaNoteFenceMarker'>();

export type QaNoteFenceMarker = z.infer<typeof QaNoteFenceMarkerSchema>;

export const QaNoteIndentSchema = z.number().int().nonnegative().brand<'QaNoteIndent'>();

export type QaNoteIndent = z.infer<typeof QaNoteIndentSchema>;

export const QaNoteFenceSchema = z
  .object({
    marker: QaNoteFenceMarkerSchema,
    indent: QaNoteIndentSchema,
  })
  .strict()
  .readonly();

export type QaNoteFence = z.infer<typeof QaNoteFenceSchema>;

export const QaNoteHtmlBlockSchema = z.enum([
  'until_blank_line',
  'comment',
  'cdata',
  'instruction',
  'raw_text',
]);

export type QaNoteHtmlBlock = z.infer<typeof QaNoteHtmlBlockSchema>;

export const QaNoteContextSchema = z
  .object({
    fence: QaNoteFenceSchema.nullable(),
    htmlBlock: QaNoteHtmlBlockSchema.nullable(),
    listItemIndent: QaNoteIndentSchema.nullable(),
    isAfterBlankLine: z.boolean(),
  })
  .strict()
  .readonly();

export type QaNoteContext = z.infer<typeof QaNoteContextSchema>;

export const QaTriageEntrySchema = z
  .object({
    testId: QaTriageTestIdSchema,
    verdict: QaTriageVerdictSchema,
    body: QaNoteTextSchema,
  })
  .strict()
  .readonly();

export type QaTriageEntry = z.infer<typeof QaTriageEntrySchema>;

export const QaCoverageWaiverSchema = z
  .object({
    obligationId: QaObligationIdSchema,
    verdict: QaWaiverVerdictSchema,
    body: QaNoteTextSchema,
  })
  .strict()
  .readonly();

export type QaCoverageWaiver = z.infer<typeof QaCoverageWaiverSchema>;

export const QaTriageNotesSchema = z
  .object({
    preface: QaNoteTextSchema,
    entries: z.array(QaTriageEntrySchema).readonly(),
    waivers: z.array(QaCoverageWaiverSchema).readonly(),
  })
  .strict()
  .readonly();

export type QaTriageNotes = z.infer<typeof QaTriageNotesSchema>;

export const QaPullRequestNumberSchema = z.number().int().positive().brand<'QaPullRequestNumber'>();

export type QaPullRequestNumber = z.infer<typeof QaPullRequestNumberSchema>;

export const QaCommitSubjectSchema = z.string().brand<'QaCommitSubject'>();

export type QaCommitSubject = z.infer<typeof QaCommitSubjectSchema>;

export const QaAheadCommitSchema = z
  .object({
    sha: QaShaSchema,
    subject: QaCommitSubjectSchema,
  })
  .strict()
  .readonly();

export type QaAheadCommit = z.infer<typeof QaAheadCommitSchema>;

export const QaReportTargetSchema = z
  .object({
    pr: QaPullRequestNumberSchema,
    url: QaUrlSchema,
    headSha: QaShaSchema,
    ahead: z.array(QaAheadCommitSchema).readonly(),
  })
  .strict()
  .readonly();

export type QaReportTarget = z.infer<typeof QaReportTargetSchema>;

export const QaReportVerdictSchema = z.enum([
  'passed',
  'passed_with_pending',
  'failed',
  'guard_violation',
  'not_run',
]);

export type QaReportVerdict = z.infer<typeof QaReportVerdictSchema>;

export const QaReportErrorCodeSchema = z.enum([
  'run_not_found',
  'report_invalid',
  'notes_unreadable',
  'triage_invalid',
  'triage_unknown_test',
  'triage_unknown_obligation',
  'triage_duplicate',
  'triage_missing',
  'run_not_reportable',
  'run_dirty',
  'qa_sha_required',
  'coverage_incomplete',
  'pr_lookup_failed',
  'pr_head_not_tested',
  'post_failed',
  'invalid_options',
]);

export type QaReportErrorCode = z.infer<typeof QaReportErrorCodeSchema>;

export const QaReportMessageSchema = z.string().brand<'QaReportMessage'>();

export type QaReportMessage = z.infer<typeof QaReportMessageSchema>;

export const QaReportIssueSchema = z
  .object({
    code: QaReportErrorCodeSchema,
    message: QaReportMessageSchema,
  })
  .strict()
  .readonly();

export type QaReportIssue = z.infer<typeof QaReportIssueSchema>;

export const QaReportLimitSchema = z.number().int().positive().brand<'QaReportLimit'>();

export type QaReportLimit = z.infer<typeof QaReportLimitSchema>;

export const QaReportLimitsSchema = z
  .object({
    showPhases: z.boolean(),
    showCoverageLists: z.boolean(),
    maxCases: QaReportLimitSchema.nullable(),
    maxFailures: QaReportLimitSchema.nullable(),
    maxMessageLength: QaReportLimitSchema,
  })
  .strict()
  .readonly();

export type QaReportLimits = z.infer<typeof QaReportLimitsSchema>;
