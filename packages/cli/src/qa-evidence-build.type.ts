import type { Result } from 'neverthrow';
import { z } from 'zod';
import type { QaRunId } from './qa.type.ts';
import type { QaReportAttemptHistory } from './qa-attempts-report.type.ts';
import type {
  QaEvidenceArchive,
  QaEvidenceContents,
  QaEvidenceDropReason,
  QaEvidenceIssue,
  QaEvidenceItem,
  QaEvidenceKind,
} from './qa-evidence.type.ts';
import type { QaEvidenceRedaction } from './qa-evidence-secret.type.ts';
import { type DirectoryPath, DirectoryPathSchema } from './runner.type.ts';

const QaEvidenceLimitSchema = z.number().int().nonnegative().brand<'QaEvidenceLimit'>();

export const QaEvidenceLimitsSchema = z
  .object({
    textBytes: QaEvidenceLimitSchema,
    imageBytes: QaEvidenceLimitSchema,
    traceBytes: QaEvidenceLimitSchema,
    bundleBytes: QaEvidenceLimitSchema,
    files: QaEvidenceLimitSchema,
  })
  .strict()
  .readonly();

export type QaEvidenceLimits = z.infer<typeof QaEvidenceLimitsSchema>;

export type QaEvidenceRequest = {
  readonly runDir: DirectoryPath;
  readonly kind: QaEvidenceKind;
  readonly history: QaReportAttemptHistory;
  readonly redaction: QaEvidenceRedaction;
  readonly limits?: QaEvidenceLimits;
};

export type QaEvidenceBuildIssue =
  | { readonly code: 'run_dir_unreadable' }
  | { readonly code: 'report_unreadable'; readonly reason: QaEvidenceDropReason }
  | { readonly code: 'report_schema_invalid' }
  | { readonly code: 'run_not_identified' }
  | { readonly code: 'redaction_changed_results' }
  | { readonly code: 'evidence_rejected'; readonly issue: QaEvidenceIssue };

export type QaEvidenceLoader = () => Result<Uint8Array, QaEvidenceDropReason>;

export type QaEvidenceCandidate = Pick<QaEvidenceItem, 'path' | 'testId'> & {
  readonly load: QaEvidenceLoader;
};

export type QaEvidenceSource = {
  readonly runDir: DirectoryPath;
  readonly redaction: QaEvidenceRedaction;
  readonly limits: QaEvidenceLimits;
};

export type QaEvidenceSelection = Pick<QaEvidenceContents, 'items' | 'dropped'>;

export type QaEvidenceSaveRequest = {
  readonly directory: DirectoryPath;
  readonly archive: QaEvidenceArchive;
};

export const QaPrivateDirectorySchema = DirectoryPathSchema.brand<'QaPrivateDirectory'>();

export type QaPrivateDirectory = z.infer<typeof QaPrivateDirectorySchema>;

export type QaEvidenceSavedRequest = {
  readonly directory: QaPrivateDirectory;
  readonly runId: QaRunId;
  readonly redaction: QaEvidenceRedaction;
};

export type QaEvidenceSavedIssue = {
  readonly code: 'bundle_unreadable' | 'bundle_has_secret' | 'evidence_exists_unprotected';
};

export type QaEvidenceSaveIssue = {
  readonly code:
    | 'evidence_exists_with_other_content'
    | 'evidence_exists_unprotected'
    | 'evidence_write_failed';
};
