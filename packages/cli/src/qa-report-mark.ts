import type { Result } from 'neverthrow';
import { parseQaMarkValue } from './qa-mark.ts';
import type { QaMark, QaMarkField, QaMarkIssue } from './qa-mark.type.ts';
import { classifyQaReportVerdict } from './qa-report.ts';
import type {
  QaReportMarkRequest,
  QaReportMarkRunField,
  QaReportMarkSource,
} from './qa-report-mark.type.ts';

const readRunFields = (
  source: QaReportMarkSource,
): Readonly<Record<QaReportMarkRunField, unknown>> => {
  if (source.evidence === 'published') {
    const { attemptMark, ...facts } = source.facts;
    return { ...facts, ...attemptMark };
  }
  const { report, attemptMark } = source;
  return {
    ...attemptMark,
    runId: report.runId,
    testedSha: report.git.sha,
    qaSha: report.guard.qaSha,
    verdict: classifyQaReportVerdict(report),
    evidence: null,
    dropped: 0,
  };
};

export const parseQaReportMark = ({
  target,
  delta,
  source,
}: QaReportMarkRequest): Result<QaMark, QaMarkIssue> =>
  parseQaMarkValue({
    ...readRunFields(source),
    pr: target.pr,
    prHeadSha: target.headSha,
    unverifiedDelta: delta.kind,
  } satisfies Readonly<Record<QaMarkField, unknown>>);
