import { z } from 'zod';
import type { QaEnv, QaFilePath, QaRunReport, QaUrl } from './qa.type.ts';
import type { QaReportAttemptHistory } from './qa-attempts-report.type.ts';
import type {
  QaEvidence,
  QaEvidenceDrop,
  QaEvidenceFacts,
  QaEvidenceIssue,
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
import type { QaLocalPaths } from './qa-redact.type.ts';
import type { QaRedactedRunReport } from './qa-report.type.ts';
import type { DirectoryPath } from './runner.type.ts';

export const QaGitHubHostSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9.-]*(?::\d+)?$/)
  .brand<'QaGitHubHost'>();

export type QaGitHubHost = z.infer<typeof QaGitHubHostSchema>;

export type QaReportEvidenceTarget = Pick<QaEvidenceAudienceRequest, 'repository'> & {
  readonly host: QaGitHubHost;
};

export type QaReportEvidenceRequest = QaReportEvidenceTarget & {
  readonly cwd: DirectoryPath;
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
  | (Pick<QaEvidenceReceipt, 'assetName' | 'bytes' | 'url' | 'kind'> & {
      readonly status: 'published';
      readonly dropped: readonly QaEvidenceDrop[];
    })
  | { readonly status: 'omitted' };

export type QaReportAttachmentRequest = Omit<
  QaReportEvidenceRequest,
  'host' | 'repository' | 'redaction'
> & {
  readonly pullRequestUrl: QaUrl;
  readonly env: QaEnv;
  readonly localPaths: QaLocalPaths;
};

export type QaReportAttachment = {
  readonly receipt: QaEvidenceReceipt;
  readonly dropped: readonly QaEvidenceDrop[];
  readonly facts: QaEvidenceFacts;
  readonly report: QaRedactedRunReport;
  readonly history: QaReportAttemptHistory;
};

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
  | { readonly code: 'run_dir_unprotected' }
  | { readonly code: 'bundle_changed' };

export type QaReportEvidenceIssue =
  | { readonly stage: 'setting'; readonly issue: QaEvidenceSettingIssue }
  | { readonly stage: 'bundle'; readonly issue: QaReportBundleIssue }
  | { readonly stage: 'publish'; readonly issue: QaEvidencePublishIssue };
