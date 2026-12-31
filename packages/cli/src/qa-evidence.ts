import { isUtf8 } from 'node:buffer';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { type InvalidArgumentError, validateZodSchema } from '@keel/runtime';
import { err, ok, Result } from 'neverthrow';
import {
  type QaCaseStatus,
  type QaRunId,
  QaRunIdSchema,
  type QaRunReport,
  QaRunReportSchema,
  type QaTestId,
} from './qa.type.ts';
import {
  type QaReportAttemptHistory,
  QaReportAttemptHistorySchema,
} from './qa-attempts-report.type.ts';
import {
  type QaEvidence,
  type QaEvidenceArchive,
  type QaEvidenceAssetName,
  QaEvidenceAssetNameSchema,
  type QaEvidenceCheckRequest,
  type QaEvidenceContents,
  type QaEvidenceFacts,
  type QaEvidenceInconsistency,
  type QaEvidenceIssue,
  type QaEvidenceManifest,
  QaEvidenceManifestSchema,
  type QaEvidencePath,
  QaEvidencePathSchema,
  type QaEvidenceReleaseTag,
  QaEvidenceReleaseTagSchema,
  type QaTarEntry,
} from './qa-evidence.type.ts';
import { parseQaTar, renderQaTar } from './qa-evidence-tar.ts';
import {
  type QaEvidenceSha256,
  QaEvidenceSha256Schema,
  type QaMark,
  type QaMarkCount,
  QaMarkCountSchema,
  type QaMarkItem,
} from './qa-mark.type.ts';
import { classifyQaReportVerdict } from './qa-report.ts';

const ASSET_NAME_PREFIX = 'keel-qa-evidence_';
const ASSET_NAME_SUFFIX = '.tar';
const RELEASE_TAG_PREFIX = 'qa-evidence-';

const MANIFEST_PATH = QaEvidencePathSchema.parse('manifest.json');
export const QA_EVIDENCE_REPORT_PATH = QaEvidencePathSchema.parse('qa.json');
export const QA_EVIDENCE_ATTEMPTS_PATH = QaEvidencePathSchema.parse('attempts.json');

const newByteCount = (content: Uint8Array): QaMarkCount => QaMarkCountSchema.parse(content.length);

const newDropCount = ({ dropped }: QaEvidenceManifest): QaMarkCount =>
  QaMarkCountSchema.parse(dropped.length);

export const newQaEvidenceAssetName = (runId: QaRunId): QaEvidenceAssetName =>
  QaEvidenceAssetNameSchema.parse(`${ASSET_NAME_PREFIX}${runId}${ASSET_NAME_SUFFIX}`);

export const parseQaEvidenceAssetName = (name: string): Result<QaRunId, InvalidArgumentError> =>
  validateZodSchema(
    QaRunIdSchema,
    name.startsWith(ASSET_NAME_PREFIX) && name.endsWith(ASSET_NAME_SUFFIX)
      ? name.slice(ASSET_NAME_PREFIX.length, -ASSET_NAME_SUFFIX.length)
      : null,
  );

export const parseQaEvidenceReleaseTag = (
  runId: QaRunId,
): Result<QaEvidenceReleaseTag, InvalidArgumentError> =>
  validateZodSchema(
    QaEvidenceReleaseTagSchema,
    runId.replace(/^qr_(\d{4})(\d{2}).*$/, `${RELEASE_TAG_PREFIX}$1-$2`),
  );

const newDigest = (content: Uint8Array): QaEvidenceSha256 =>
  QaEvidenceSha256Schema.parse(createHash('sha256').update(content).digest('hex'));

const compareText = (left: string, right: string): number =>
  left === right ? 0 : left < right ? -1 : 1;

export const renderQaEvidenceJson = (value: unknown): Uint8Array =>
  Buffer.from(`${JSON.stringify(value, null, 2)}\n`, 'utf8');

export const newQaEvidenceArchive = ({
  kind,
  runId,
  headSha,
  qaSha,
  items,
  dropped,
}: QaEvidenceContents): QaEvidenceArchive => {
  const sorted = items.toSorted((left, right) => compareText(left.path, right.path));
  const manifest: QaEvidenceManifest = {
    schema: 'keel.qa.evidence/v1',
    kind,
    runId,
    headSha,
    qaSha,
    files: sorted.map(({ path, testId, content }) => ({
      path,
      testId,
      bytes: newByteCount(content),
      sha256: newDigest(content),
    })),
    dropped,
  };
  const content = renderQaTar([
    { path: MANIFEST_PATH, content: renderQaEvidenceJson(manifest) },
    ...sorted,
  ]);
  return { manifest, content, sha256: newDigest(content) };
};

const parseJsonText = Result.fromThrowable(
  (text: string): unknown => JSON.parse(text),
  () => 'invalid_json' as const,
);

const readJson = (
  entries: readonly QaTarEntry[],
  target: QaEvidencePath,
): Result<unknown, 'missing' | 'invalid_json'> => {
  const content = entries.find(({ path }) => path === target)?.content;
  return content === undefined || !isUtf8(content)
    ? err('missing')
    : parseJsonText(Buffer.from(content).toString('utf8'));
};

const readManifest = (first: QaTarEntry | undefined): Result<QaEvidenceManifest, QaEvidenceIssue> =>
  readJson(first === undefined ? [] : [first], MANIFEST_PATH)
    .andThen((raw) => validateZodSchema(QaEvidenceManifestSchema, raw))
    .mapErr(() => ({ code: 'manifest_invalid' }));

const readReport = (entries: readonly QaTarEntry[]): Result<QaRunReport, QaEvidenceIssue> =>
  readJson(entries, QA_EVIDENCE_REPORT_PATH)
    .andThen((raw) => validateZodSchema(QaRunReportSchema, raw))
    .mapErr(() => ({ code: 'report_invalid' }));

const readHistory = (
  entries: readonly QaTarEntry[],
): Result<QaReportAttemptHistory, QaEvidenceIssue> =>
  readJson(entries, QA_EVIDENCE_ATTEMPTS_PATH)
    .andThen((raw) => validateZodSchema(QaReportAttemptHistorySchema, raw))
    .mapErr(() => ({ code: 'attempts_invalid' }));

const matchFiles = (
  { files }: QaEvidenceManifest,
  entries: readonly QaTarEntry[],
): Result<void, QaEvidenceIssue> => {
  const listed = files.map(({ path, bytes, sha256 }) => ({ path, seal: `${bytes}:${sha256}` }));
  const stored = entries.map(({ path, content }) => ({
    path,
    seal: `${content.length}:${newDigest(content)}`,
  }));
  const paths = [...new Set([...listed, ...stored].map(({ path }) => path))];
  if (paths.length === files.length && isDeepStrictEqual(listed, stored)) {
    return ok(undefined);
  }
  const listedSeals = new Map(listed.map(({ path, seal }) => [path, seal]));
  const storedSeals = new Map(stored.map(({ path, seal }) => [path, seal]));
  return err({
    code: 'files_mismatched',
    paths: paths.filter((path) => listedSeals.get(path) !== storedSeals.get(path)),
  });
};

const listTestIds = ({ tests }: QaRunReport, status: QaCaseStatus): readonly QaTestId[] => [
  ...new Set(tests.cases.filter((item) => item.status === status).map(({ testId }) => testId)),
];

const hasSameItems = (left: readonly string[], right: readonly string[]): boolean =>
  isDeepStrictEqual(new Set(left), new Set(right));

const hasCountedAttempts = (report: QaRunReport, history: QaReportAttemptHistory): boolean => {
  const { attempts, mark, flakyTestIds } = history;
  const failedBefore = new Set(attempts.slice(0, -1).flatMap(({ failedTestIds }) => failedTestIds));
  const failedNow = new Set(listTestIds(report, 'failed'));
  const flaky = listTestIds(report, 'passed').filter(
    (id) => failedBefore.has(id) && !failedNow.has(id),
  );
  const firstFailed = attempts.find(
    ({ outcome, failedTestIds }) => outcome === 'failed' || failedTestIds.length > 0,
  );
  return (
    mark.attempts === attempts.length &&
    mark.flaky === flaky.length &&
    mark.firstFailRunId === (firstFailed?.runId ?? null) &&
    hasSameItems(flakyTestIds, flaky)
  );
};

const findInconsistency = (params: {
  readonly manifest: QaEvidenceManifest;
  readonly report: QaRunReport;
  readonly history: QaReportAttemptHistory;
}): QaEvidenceInconsistency | null => {
  const { manifest, report, history } = params;
  const failedTestIds = listTestIds(report, 'failed');
  const current = history.attempts.at(-1);
  if (
    report.runId !== manifest.runId ||
    report.git.sha !== manifest.headSha ||
    report.guard.qaSha !== manifest.qaSha
  ) {
    return 'run_identity';
  }
  if (report.git.dirty) {
    return 'uncommitted_changes';
  }
  if (report.ok && (report.tests.failed > 0 || failedTestIds.length > 0)) {
    return 'passed_with_failures';
  }
  if (
    current?.runId !== report.runId ||
    current.outcome !== classifyQaReportVerdict(report) ||
    !hasSameItems(current.failedTestIds, failedTestIds)
  ) {
    return 'current_attempt';
  }
  return hasCountedAttempts(report, history) ? null : 'attempt_counts';
};

export const readQaEvidence = (archive: Uint8Array): Result<QaEvidence, QaEvidenceIssue> =>
  parseQaTar(archive).andThen(([first, ...entries]) =>
    readManifest(first).andThen((manifest) =>
      matchFiles(manifest, entries)
        .andThen(() => readReport(entries))
        .andThen((report) => readHistory(entries).map((history) => ({ report, history })))
        .andThen(({ report, history }): Result<QaEvidence, QaEvidenceIssue> => {
          const reason = findInconsistency({ manifest, report, history });
          return reason === null
            ? ok({
                manifest,
                report,
                history,
                facts: {
                  runId: manifest.runId,
                  testedSha: manifest.headSha,
                  qaSha: manifest.qaSha,
                  verdict: classifyQaReportVerdict(report),
                  evidence: newDigest(archive),
                  dropped: newDropCount(manifest),
                  attemptMark: history.mark,
                },
              })
            : err({ code: 'contents_inconsistent', reason });
        }),
    ),
  );

const listMismatchedItems = (mark: QaMark, facts: QaEvidenceFacts): readonly QaMarkItem[] => {
  const { attemptMark } = facts;
  const matches: readonly (readonly [item: QaMarkItem, isMatched: boolean])[] = [
    ['run', mark.runId === facts.runId],
    ['tested', mark.testedSha === facts.testedSha],
    ['qa-sha', mark.qaSha === facts.qaSha],
    ['verdict', mark.verdict === facts.verdict],
    ['attempts', mark.attempts === attemptMark.attempts],
    ['flaky', mark.flaky === attemptMark.flaky],
    ['first-fail', mark.firstFailRunId === attemptMark.firstFailRunId],
    ['evidence', mark.evidence === facts.evidence],
    ['dropped', mark.dropped === facts.dropped],
  ];
  return matches.flatMap(([item, isMatched]) => (isMatched ? [] : [item]));
};

export const checkQaEvidence = ({
  mark,
  archive,
}: QaEvidenceCheckRequest): Result<QaEvidence, QaEvidenceIssue> =>
  mark.evidence === null
    ? err({ code: 'mark_without_evidence' })
    : readQaEvidence(archive).andThen((evidence): Result<QaEvidence, QaEvidenceIssue> => {
        const items = listMismatchedItems(mark, evidence.facts);
        return items.length === 0 ? ok(evidence) : err({ code: 'mark_mismatched', items });
      });
