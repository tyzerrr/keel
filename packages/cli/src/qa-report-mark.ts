import { err, ok, type Result } from 'neverthrow';
import { findQaRunInconsistency, newQaEvidenceHistory } from './qa-evidence.ts';
import type { QaEvidenceInconsistency } from './qa-evidence.type.ts';
import { parseQaMarkValue } from './qa-mark.ts';
import type { QaMark, QaMarkField, QaMarkIssue, QaMarkItem } from './qa-mark.type.ts';
import { classifyQaReportVerdict } from './qa-report.ts';
import type {
  QaReportMarkRequest,
  QaReportMarkRunField,
  QaReportMarkSource,
} from './qa-report-mark.type.ts';

const INCONSISTENT_ITEMS = {
  uncommitted_changes: 'tested',
  passed_with_failures: 'verdict',
  open_points: 'verdict',
  current_attempt: 'attempts',
  attempt_counts: 'attempts',
} as const satisfies Readonly<Record<Exclude<QaEvidenceInconsistency, 'run_identity'>, QaMarkItem>>;

const newMalformed = (item: QaMarkItem): QaMarkIssue => ({ code: 'mark_malformed', item });

const readRunFields = (
  source: QaReportMarkSource,
): Result<Readonly<Record<QaReportMarkRunField, unknown>>, QaMarkIssue> => {
  if (source.evidence === 'published') {
    const { attemptMark, ...facts } = source.facts;
    return ok({ ...facts, ...attemptMark });
  }
  const { report, history } = source;
  const inconsistency = findQaRunInconsistency({
    report,
    history: newQaEvidenceHistory(history, report.runId),
  });
  return inconsistency === null
    ? ok({
        ...history.mark,
        runId: report.runId,
        testedSha: report.git.sha,
        qaSha: report.guard.qaSha,
        verdict: classifyQaReportVerdict(report),
        evidence: null,
        dropped: 0,
      })
    : err(newMalformed(INCONSISTENT_ITEMS[inconsistency]));
};

export const parseQaReportMark = ({
  target,
  delta: { prHeadSha, testedSha, delta },
  source,
}: QaReportMarkRequest): Result<QaMark, QaMarkIssue> =>
  readRunFields(source).andThen((fields) =>
    prHeadSha === target.headSha && testedSha === fields.testedSha
      ? parseQaMarkValue({
          ...fields,
          pr: target.pr,
          prHeadSha,
          unverifiedDelta: delta.kind,
        } satisfies Readonly<Record<QaMarkField, unknown>>)
      : err(newMalformed('delta')),
  );
