import { z } from 'zod';
import { QaRunIdSchema, type QaRunReport, QaShaSchema, QaTestIdSchema } from './qa.type.ts';
import type { QaAttemptMark } from './qa-attempts.type.ts';
import { QaReportAttemptHistorySchema } from './qa-attempts-report.type.ts';
import {
  type QaEvidenceSha256,
  QaEvidenceSha256Schema,
  type QaMark,
  QaMarkCountSchema,
  type QaMarkItem,
} from './qa-mark.type.ts';
import type { QaReportVerdict } from './qa-report.type.ts';

const PATH_MAX_LENGTH = 100;

export const QA_EVIDENCE_MAX_FILES = 5_002;

export const QA_EVIDENCE_MAX_DROPPED = 20_000;

export const QA_EVIDENCE_MAX_JSON_BYTES = 33_554_432;

export const QA_EVIDENCE_MAX_ARCHIVE_BYTES = 268_435_456;

const TEXT_PATH_PATTERN = /^(?:qa\.json|attempts\.json|logs\/[A-Za-z0-9][A-Za-z0-9._-]*\.log)$/;

const FAILURE_PATH_PATTERN =
  /^failures\/\d{3,}\/(?:trace\.zip|error-context\.md|[A-Za-z0-9][A-Za-z0-9._-]*\.(?:[Pp][Nn][Gg]|[Jj][Pp][Ee]?[Gg]))$/;

export const QaEvidenceKindSchema = z.enum(['text', 'full']);

export type QaEvidenceKind = z.infer<typeof QaEvidenceKindSchema>;

export const QaEvidencePathSchema = z
  .string()
  .max(PATH_MAX_LENGTH)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/)
  .brand<'QaEvidencePath'>();

export type QaEvidencePath = z.infer<typeof QaEvidencePathSchema>;

export const QaEvidenceDropReasonSchema = z.enum([
  'symbolic_link',
  'hard_link',
  'not_regular_file',
  'unreadable',
  'name_unsupported',
  'too_large',
  'bundle_too_large',
  'too_many_files',
  'not_an_image',
  'trace_unreadable',
  'secret_found',
]);

export type QaEvidenceDropReason = z.infer<typeof QaEvidenceDropReasonSchema>;

export const QaEvidenceFileSchema = z
  .object({
    path: QaEvidencePathSchema,
    testId: QaTestIdSchema.nullable(),
    bytes: QaMarkCountSchema,
    sha256: QaEvidenceSha256Schema,
  })
  .strict()
  .readonly();

export type QaEvidenceFile = z.infer<typeof QaEvidenceFileSchema>;

export const QaEvidenceDropSchema = z
  .object({
    path: QaEvidencePathSchema,
    testId: QaTestIdSchema.nullable(),
    reason: QaEvidenceDropReasonSchema,
  })
  .strict()
  .readonly();

export type QaEvidenceDrop = z.infer<typeof QaEvidenceDropSchema>;

export const QaEvidenceManifestSchema = z
  .object({
    schema: z.literal('keel.qa.evidence/v1'),
    kind: QaEvidenceKindSchema,
    runId: QaRunIdSchema,
    headSha: QaShaSchema,
    qaSha: QaShaSchema,
    files: z.array(QaEvidenceFileSchema).max(QA_EVIDENCE_MAX_FILES).readonly(),
    dropped: z.array(QaEvidenceDropSchema).max(QA_EVIDENCE_MAX_DROPPED).readonly(),
  })
  .strict()
  .refine(
    ({ kind, files }) =>
      files.every(
        ({ path }) =>
          TEXT_PATH_PATTERN.test(path) || (kind === 'full' && FAILURE_PATH_PATTERN.test(path)),
      ),
    {
      path: ['files'],
      message:
        'まとめに入れられるのは、qa.json・attempts.json・logs/*.log と、kind が full のときの failures/<番号>/ の trace.zip・error-context.md・画像だけです',
    },
  )
  .refine(
    ({ files }) =>
      files.every(({ path }, index) => index === 0 || (files[index - 1]?.path ?? path) < path),
    { path: ['files'], message: 'files は、パスの昇順で、重複なく並べます' },
  )
  .readonly();

export type QaEvidenceManifest = z.infer<typeof QaEvidenceManifestSchema>;

export const QaEvidenceAssetNameSchema = z
  .string()
  .regex(/^keel-qa-evidence_qr_\d{8}_\d{6}_[0-9a-f]{4,32}\.tar$/)
  .brand<'QaEvidenceAssetName'>();

export type QaEvidenceAssetName = z.infer<typeof QaEvidenceAssetNameSchema>;

export const QaEvidenceReleaseTagSchema = z
  .string()
  .regex(/^qa-evidence-\d{4}-(?:0[1-9]|1[0-2])$/)
  .brand<'QaEvidenceReleaseTag'>();

export type QaEvidenceReleaseTag = z.infer<typeof QaEvidenceReleaseTagSchema>;

export const QaEvidenceHistorySchema = QaReportAttemptHistorySchema.unwrap()
  .omit({ laterRuns: true })
  .readonly();

export type QaEvidenceHistory = z.infer<typeof QaEvidenceHistorySchema>;

export type QaTarEntry = {
  readonly path: QaEvidencePath;
  readonly content: Uint8Array;
};

export type QaEvidenceItem = QaTarEntry & Pick<QaEvidenceFile, 'testId'>;

export type QaEvidenceContents = Pick<
  QaEvidenceManifest,
  'kind' | 'runId' | 'headSha' | 'qaSha' | 'dropped'
> & {
  readonly items: readonly QaEvidenceItem[];
};

export type QaEvidenceArchive = {
  readonly manifest: QaEvidenceManifest;
  readonly content: Uint8Array;
  readonly sha256: QaEvidenceSha256;
};

export type QaEvidenceFacts = Pick<QaMark, 'runId' | 'testedSha' | 'qaSha' | 'dropped'> & {
  readonly verdict: QaReportVerdict;
  readonly evidence: QaEvidenceSha256;
  readonly attemptMark: QaAttemptMark;
};

export type QaEvidence = {
  readonly manifest: QaEvidenceManifest;
  readonly report: QaRunReport;
  readonly history: QaEvidenceHistory;
  readonly facts: QaEvidenceFacts;
};

export type QaEvidenceInconsistency =
  | 'run_identity'
  | 'uncommitted_changes'
  | 'passed_with_failures'
  | 'open_points'
  | 'current_attempt'
  | 'attempt_counts';

export type QaEvidenceIssue =
  | { readonly code: 'archive_too_large' }
  | { readonly code: 'archive_malformed' }
  | { readonly code: 'manifest_invalid' }
  | { readonly code: 'files_mismatched'; readonly paths: readonly QaEvidencePath[] }
  | { readonly code: 'text_not_utf8'; readonly paths: readonly QaEvidencePath[] }
  | { readonly code: 'report_invalid' }
  | { readonly code: 'attempts_invalid' }
  | { readonly code: 'contents_inconsistent'; readonly reason: QaEvidenceInconsistency }
  | { readonly code: 'mark_without_evidence' }
  | {
      readonly code: 'mark_mismatched';
      readonly items: readonly QaMarkItem[];
      readonly facts: QaEvidenceFacts;
    };

export type QaEvidenceCheckRequest = {
  readonly mark: QaMark;
  readonly archive: Uint8Array;
};
