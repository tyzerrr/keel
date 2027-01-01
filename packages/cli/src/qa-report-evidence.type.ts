import type { QaFilePath, QaRunReport } from './qa.type.ts';
import type { QaReportAttemptHistory } from './qa-attempts-report.type.ts';
import type {
  QaEvidence,
  QaEvidenceDrop,
  QaEvidenceIssue,
  QaEvidenceKind,
} from './qa-evidence.type.ts';
import type {
  QaEvidenceAudienceRequest,
  QaEvidenceWithheldAudience,
} from './qa-evidence-audience.type.ts';
import type {
  QaEvidenceBuildIssue,
  QaEvidenceSavedIssue,
  QaEvidenceSaveIssue,
} from './qa-evidence-build.type.ts';
import type { QaEvidencePublishIssue, QaEvidenceReceipt } from './qa-evidence-release.type.ts';
import type { QaEvidenceRedaction } from './qa-evidence-secret.type.ts';
import type { QaEvidenceSettingIssue } from './qa-evidence-setting.type.ts';
import type { DirectoryPath } from './runner.type.ts';

export type QaReportEvidenceRequest = Pick<QaEvidenceAudienceRequest, 'cwd' | 'repository'> & {
  readonly runDir: DirectoryPath;
  readonly report: QaRunReport;
  readonly history: QaReportAttemptHistory;
  readonly redaction: QaEvidenceRedaction;
};

export type QaReportEvidence =
  | {
      readonly decision: 'published';
      readonly receipt: QaEvidenceReceipt;
      readonly evidence: QaEvidence;
    }
  | QaEvidenceWithheldAudience;

export type QaReportEvidenceNote =
  | (Pick<QaEvidenceReceipt, 'assetName' | 'bytes' | 'url'> & {
      readonly status: 'published';
      readonly kind: QaEvidenceKind;
      readonly dropped: readonly QaEvidenceDrop[];
    })
  | { readonly status: 'omitted' };

export type QaReportBundle = {
  readonly file: QaFilePath;
  readonly evidence: QaEvidence;
};

export type QaReportBundleIssue =
  | QaEvidenceBuildIssue
  | QaEvidenceSaveIssue
  | QaEvidenceSavedIssue
  | { readonly code: 'bundle_invalid'; readonly reason: QaEvidenceIssue['code'] }
  | { readonly code: 'bundle_mismatched' }
  | { readonly code: 'bundle_changed' };

export type QaReportEvidenceIssue =
  | { readonly stage: 'setting'; readonly issue: QaEvidenceSettingIssue }
  | { readonly stage: 'bundle'; readonly issue: QaReportBundleIssue }
  | { readonly stage: 'publish'; readonly issue: QaEvidencePublishIssue };
