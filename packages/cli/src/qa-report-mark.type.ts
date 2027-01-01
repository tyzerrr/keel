import type { QaRunReport } from './qa.type.ts';
import type { QaReportAttemptHistory } from './qa-attempts-report.type.ts';
import type { QaCheckedDelta } from './qa-delta.type.ts';
import type { QaEvidenceFacts } from './qa-evidence.type.ts';
import type { QaMarkField } from './qa-mark.type.ts';
import type { QaReportTarget } from './qa-report.type.ts';

export type QaReportMarkSource =
  | { readonly evidence: 'published'; readonly facts: QaEvidenceFacts }
  | {
      readonly evidence: 'omitted';
      readonly report: QaRunReport;
      readonly history: QaReportAttemptHistory;
    };

export type QaReportMarkRequest = {
  readonly target: Pick<QaReportTarget, 'pr' | 'headSha'>;
  readonly delta: QaCheckedDelta;
  readonly source: QaReportMarkSource;
};

export type QaReportMarkRunField = Exclude<QaMarkField, 'pr' | 'prHeadSha' | 'unverifiedDelta'>;
