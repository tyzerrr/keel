import { describe, expect, it } from 'vitest';
import { QaFilePathSchema, QaRunReportSchema, QaShaSchema } from './qa.type.ts';
import { QaReportAttemptHistorySchema } from './qa-attempts-report.type.ts';
import type { QaCheckedDelta, QaDelta } from './qa-delta.type.ts';
import {
  checkQaEvidence,
  newQaEvidenceArchive,
  newQaEvidenceHistory,
  readQaEvidence,
  renderQaEvidenceJson,
} from './qa-evidence.ts';
import { QaEvidencePathSchema } from './qa-evidence.type.ts';
import { parseQaMark, renderQaMark } from './qa-mark.ts';
import { QaCommentBodySchema } from './qa-mark.type.ts';
import { classifyQaReportVerdict } from './qa-report.ts';
import { QaPullRequestNumberSchema } from './qa-report.type.ts';
import { parseQaReportMark } from './qa-report-mark.ts';

const TESTED = 'a1'.repeat(20);
const PR_HEAD = 'b2'.repeat(20);
const QA_SHA = 'c3'.repeat(20);
const RUN_ID = 'qr_20261231_235959_00000002';
const PRIOR_RUN_ID = 'qr_20261231_120000_00000001';
const FAILED_ID = 'QA-clients.list-R03';
const FILE = 'e2e/qa/clients.list.qa.spec.ts';

const NONE: QaDelta = { kind: 'none' };
const SUITE: QaDelta = { kind: 'suite' };
const OTHER: QaDelta = {
  kind: 'other',
  reason: 'not_suite_file',
  paths: [QaFilePathSchema.parse('apps/api/src/index.ts')],
};

const DROPPED = [
  { path: 'failures/001/trace.zip', reason: 'secret_found' },
  { path: 'failures/001/page.png', reason: 'not_an_image' },
] as const;

const newTarget = (headSha = PR_HEAD) => ({
  pr: QaPullRequestNumberSchema.parse(53),
  headSha: QaShaSchema.parse(headSha),
});

const newChecked = (delta: QaDelta, prHeadSha = PR_HEAD, testedSha = TESTED): QaCheckedDelta => ({
  prHeadSha: QaShaSchema.parse(prHeadSha),
  testedSha: QaShaSchema.parse(testedSha),
  delta,
});

type Outcome = 'ok' | 'check_failed' | 'guard_violation' | 'infra_error';

const EXIT_CODES = { ok: 0, check_failed: 1, guard_violation: 6, infra_error: 3 } as const;

const newReport = (category: Outcome, sha: string | null = TESTED) => {
  const failed = category === 'check_failed';
  return QaRunReportSchema.parse({
    schema: 'keel.qa.run/v1',
    command: 'keel qa run',
    ok: category === 'ok',
    exitCode: EXIT_CODES[category],
    category,
    runId: RUN_ID,
    git: { sha, dirty: false },
    env: { webUrl: 'http://web', apiUrl: 'http://api', databaseUrl: 'postgresql://db' },
    phases: [],
    guard: {
      ok: category !== 'guard_violation',
      qaSha: QA_SHA,
      protectedDiff: [],
      executedEqualsListed: true,
      allExpectedPassed: category === 'ok',
      skipped: 0,
    },
    tests: {
      listed: 1,
      executed: 1,
      passed: failed ? 0 : 1,
      failed: failed ? 1 : 0,
      skipped: 0,
      failedIds: failed ? [FAILED_ID] : [],
      pending: [],
      titleWarnings: [],
      failures: failed
        ? [
            {
              testId: FAILED_ID,
              oracle: 'B2B:error-order-401-403-400-404',
              file: FILE,
              line: 42,
              kind: 'assertion_failed',
              fingerprint: 'sha1:0123456789ab',
              message: 'Error: 201',
              artifacts: { trace: null, screenshots: [] },
              reproduce: `keel qa run --spec ${FILE}:42`,
            },
          ]
        : [],
      cases: [
        {
          testId: FAILED_ID,
          title: `[${FAILED_ID}][B2B:error-order-401-403-400-404] viewer は登録できない`,
          featureId: 'clients.list',
          category: 'R',
          oracle: 'B2B:error-order-401-403-400-404',
          oracleKind: 'b2b',
          expectation: 'viewer は登録できない',
          pending: [],
          file: FILE,
          line: 42,
          status: failed ? 'failed' : 'passed',
          durationMs: 1200,
        },
      ],
    },
    coverage: {
      status: 'evaluated',
      total: 1,
      covered: [{ id: 'role_allow:GET /api/clients:viewer', testIds: ['QA-clients.list-R01'] }],
      mismatched: [],
      untested: [],
      unreadable: [],
    },
    error:
      category === 'ok' ? null : { phase: 'TEST', code: 'test_failed', message: '失敗しました' },
    teardown: { ok: true },
  });
};

const newHistory = (category: Outcome) => {
  const failed = category === 'check_failed';
  return QaReportAttemptHistorySchema.parse({
    status: 'evaluated',
    mark: { attempts: 2, flaky: failed ? 0 : 1, firstFailRunId: PRIOR_RUN_ID },
    attempts: [
      {
        runId: PRIOR_RUN_ID,
        startedAt: '2026-12-31T12:00:00.000Z',
        outcome: 'failed',
        failedTestIds: [FAILED_ID],
      },
      {
        runId: RUN_ID,
        startedAt: '2026-12-31T23:59:59.000Z',
        outcome: classifyQaReportVerdict(newReport(category)),
        failedTestIds: failed ? [FAILED_ID] : [],
      },
    ],
    flakyTestIds: failed ? [] : [FAILED_ID],
    unfinished: 0,
    outOfScope: { otherProject: 0, partial: 0, withoutQaSha: 0, dirty: 0, stoppedBeforeTest: 0 },
    laterRuns: { counted: 0, failed: 0 },
    brokenRuns: [],
  });
};

const newArchive = (category: Outcome) => {
  const report = newReport(category);
  return newQaEvidenceArchive({
    kind: 'full',
    runId: report.runId,
    headSha: QaShaSchema.parse(TESTED),
    qaSha: QaShaSchema.parse(QA_SHA),
    items: [
      { path: 'qa.json', value: report },
      { path: 'attempts.json', value: newQaEvidenceHistory(newHistory(category), report.runId) },
    ].map(({ path, value }) => ({
      path: QaEvidencePathSchema.parse(path),
      testId: null,
      content: Buffer.from(renderQaEvidenceJson(value)),
    })),
    dropped: DROPPED.map(({ path, reason }) => ({
      path: QaEvidencePathSchema.parse(path),
      testId: null,
      reason,
    })),
  });
};

const newPublished = (category: Outcome) => {
  const archive = newArchive(category);
  const { facts } = readQaEvidence(archive.content)._unsafeUnwrap();
  return { archive, source: { evidence: 'published', facts } as const };
};

const newOmitted = (category: Outcome, sha: string | null = TESTED) =>
  ({
    evidence: 'omitted',
    report: newReport(category, sha),
    history: newHistory(category),
  }) as const;

const newHistoryWith = (changes: object) =>
  QaReportAttemptHistorySchema.parse({ ...newHistory('check_failed'), ...changes });

describe('parseQaReportMark（証跡を上げたとき）', () => {
  it('まとめと PR から、すべての項目を埋める', () => {
    const { archive, source } = newPublished('ok');

    const mark = parseQaReportMark({ target: newTarget(), delta: newChecked(SUITE), source });

    expect(renderQaMark(mark._unsafeUnwrap())).toBe(
      `<!-- keel-qa v=2 run=${RUN_ID} tested=${TESTED} qa-sha=${QA_SHA} pr=53 pr-head=${PR_HEAD} delta=suite verdict=passed attempts=2 flaky=1 first-fail=${PRIOR_RUN_ID} evidence=github-release:${archive.sha256} dropped=2 -->`,
    );
  });

  it.each(['ok', 'check_failed', 'guard_violation'] as const)(
    '%s の印は、読み直しても同じで、まとめとの照合を通る',
    (category) => {
      const { archive, source } = newPublished(category);

      const mark = parseQaReportMark({
        target: newTarget(),
        delta: newChecked(OTHER),
        source,
      })._unsafeUnwrap();

      const body = QaCommentBodySchema.parse(`${renderQaMark(mark)}\n## 本文`);
      expect(parseQaMark(body)._unsafeUnwrap()).toEqual(mark);
      expect(checkQaEvidence({ mark, archive: archive.content })._unsafeUnwrap().facts).toEqual(
        source.facts,
      );
      expect(mark.unverifiedDelta).toBe('other');
    },
  );

  it('PR の head そのものを検証したときは delta=none にする', () => {
    const { source } = newPublished('ok');

    const mark = parseQaReportMark({
      target: newTarget(TESTED),
      delta: newChecked(NONE, TESTED),
      source,
    });

    expect(mark._unsafeUnwrap()).toMatchObject({ unverifiedDelta: 'none', prHeadSha: TESTED });
  });

  it.each([
    { label: 'コミットが違うのに none', target: newTarget(), delta: newChecked(NONE) },
    {
      label: '同じコミットなのに suite',
      target: newTarget(TESTED),
      delta: newChecked(SUITE, TESTED),
    },
  ])('$label の分類では印を作らない', ({ target, delta }) => {
    const { source } = newPublished('ok');

    expect(parseQaReportMark({ target, delta, source })._unsafeUnwrapErr()).toEqual({
      code: 'mark_malformed',
      item: 'delta',
    });
  });
});

describe('parseQaReportMark（証跡を上げないとき）', () => {
  it.each([
    { category: 'check_failed', verdict: 'failed' },
    { category: 'guard_violation', verdict: 'guard_violation' },
  ] as const)('$verdict なら、実行の報告から evidence=none の印を作る', ({ category, verdict }) => {
    const mark = parseQaReportMark({
      target: newTarget(),
      delta: newChecked(SUITE),
      source: newOmitted(category),
    });

    expect(renderQaMark(mark._unsafeUnwrap())).toBe(
      `<!-- keel-qa v=2 run=${RUN_ID} tested=${TESTED} qa-sha=${QA_SHA} pr=53 pr-head=${PR_HEAD} delta=suite verdict=${verdict} attempts=2 flaky=${verdict === 'failed' ? 0 : 1} first-fail=${PRIOR_RUN_ID} evidence=none dropped=0 -->`,
    );
  });

  it.each([
    { label: '合格', source: newOmitted('ok') },
    { label: '実行不能', source: newOmitted('infra_error') },
    { label: 'コミットの分からない実行', source: newOmitted('check_failed', null) },
  ])('$label の印は作らない', ({ source }) => {
    const mark = parseQaReportMark({ target: newTarget(), delta: newChecked(SUITE), source });

    expect(mark._unsafeUnwrapErr().code).toBe('mark_malformed');
  });

  it('後の実行が増えても、この実行までの試行が合っていれば印を作る', () => {
    const history = newHistoryWith({
      laterRuns: { counted: 1, failed: 1 },
      brokenRuns: [{ runId: 'qr_20270101_000000_00000003', reason: 'start_missing' }],
    });
    const source = { ...newOmitted('check_failed'), history };

    const mark = parseQaReportMark({ target: newTarget(), delta: newChecked(SUITE), source });

    expect(mark._unsafeUnwrap()).toMatchObject({ attempts: 2, flaky: 0 });
  });

  const failedReport = newReport('check_failed');
  const otherRun = newHistoryWith({
    mark: { attempts: 1, flaky: 0, firstFailRunId: PRIOR_RUN_ID },
    attempts: newHistory('check_failed').attempts.slice(0, 1),
  });

  it.each([
    {
      label: '未コミットの変更がある報告',
      report: { ...failedReport, git: { ...failedReport.git, dirty: true } },
      history: newHistory('check_failed'),
      item: 'tested',
    },
    {
      label: '最後の試行が別の実行である履歴',
      report: failedReport,
      history: otherRun,
      item: 'attempts',
    },
    {
      label: '今回の判定が報告と違う履歴',
      report: failedReport,
      history: newHistoryWith({
        attempts: newHistory('check_failed').attempts.map((attempt) =>
          attempt.runId === RUN_ID ? { ...attempt, outcome: 'guard_violation' } : attempt,
        ),
      }),
      item: 'attempts',
    },
    {
      label: '試行の数が、試行の一覧と合わない履歴',
      report: failedReport,
      history: newHistoryWith({ mark: { attempts: 5, flaky: 3, firstFailRunId: PRIOR_RUN_ID } }),
      item: 'attempts',
    },
    {
      label: '保留の一覧が、テストの保留と合わない報告',
      report: {
        ...failedReport,
        tests: {
          ...failedReport.tests,
          cases: failedReport.tests.cases.map((testCase) => ({
            ...testCase,
            pending: ['A1'],
          })),
        },
      },
      history: newHistory('check_failed'),
      item: 'verdict',
    },
  ])('$label からは、印を作らない', ({ report, history, item }) => {
    const mark = parseQaReportMark({
      target: newTarget(),
      delta: newChecked(SUITE),
      source: { evidence: 'omitted', report: QaRunReportSchema.parse(report), history },
    });

    expect(mark._unsafeUnwrapErr()).toEqual({ code: 'mark_malformed', item });
  });
});

describe('parseQaReportMark（差分を調べたコミットの組）', () => {
  it.each([
    { label: 'PR の head が違う', delta: newChecked(SUITE, 'd4'.repeat(20)) },
    { label: '検証したコミットが違う', delta: newChecked(SUITE, PR_HEAD, 'd4'.repeat(20)) },
  ])('$label 組で調べた差分では、証跡の有無によらず印を作らない', ({ delta }) => {
    const sources = [newPublished('ok').source, newOmitted('check_failed')];

    const issues = sources.map((source) =>
      parseQaReportMark({ target: newTarget(), delta, source })._unsafeUnwrapErr(),
    );

    expect(issues).toEqual(sources.map(() => ({ code: 'mark_malformed', item: 'delta' })));
  });
});
