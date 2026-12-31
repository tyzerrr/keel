import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, expectTypeOf, it } from 'vitest';
import { QaRunIdSchema } from './qa.type.ts';
import { readQaAttemptHistory } from './qa-attempts.ts';
import type { QaAttemptHistory, QaAttemptMark, QaAttemptsIssue } from './qa-attempts.type.ts';
import { parseQaMark, parseQaMarkValue, renderQaMark } from './qa-mark.ts';
import { QaCommentBodySchema, type QaMark, QaMarkVerdictSchema } from './qa-mark.type.ts';
import { DirectoryPathSchema } from './runner.type.ts';

const HEAD = 'a1'.repeat(20);
const OTHER_HEAD = 'b2'.repeat(20);
const QA_SHA = 'c3'.repeat(20);
const OTHER_QA_SHA = 'd4'.repeat(20);
const EVIDENCE = 'e5'.repeat(32);
const C01 = 'QA-invoices.list-C01';
const C02 = 'QA-invoices.list-C02';
const C03 = 'QA-invoices.list-C03';

const newRunIdAt = (second: number, suffix = '00000000'): string =>
  `qr_20261231_0900${String(second).padStart(2, '0')}_${suffix}`;

const newInstantAt = (second: number): string =>
  `2026-12-31T09:00:${String(second).padStart(2, '0')}.000Z`;

const FIRST = newRunIdAt(1);
const SECOND = newRunIdAt(2);
const THIRD = newRunIdAt(3);
const CURRENT = newRunIdAt(9);

type CaseStatus = 'passed' | 'failed' | 'skipped' | 'not_run';

type Cases = Readonly<Record<string, CaseStatus>>;

type Category =
  'ok' | 'check_failed' | 'guard_violation' | 'infra_error' | 'app_setup_error' | 'interrupted';

type RunParams = {
  readonly start?: Readonly<Record<string, unknown>>;
  readonly cases?: Cases;
  readonly category?: Category;
  readonly report?: Readonly<Record<string, unknown>>;
};

const EXIT_CODES = {
  ok: 0,
  check_failed: 1,
  guard_violation: 1,
  infra_error: 3,
  app_setup_error: 4,
  interrupted: 130,
} as const satisfies Readonly<Record<Category, number>>;

const newStartJson = (runId: string, overrides: Readonly<Record<string, unknown>> = {}) => ({
  schema: 'keel.qa.start/v1',
  runId,
  startedAt: newInstantAt(Number(runId.slice(16, 18))),
  headSha: HEAD,
  dirty: false,
  qaSha: QA_SHA,
  spec: null,
  grep: null,
  projectPath: '.',
  ...overrides,
});

const newCaseJson = (testId: string, status: CaseStatus, line: number) => ({
  testId,
  title: testId,
  featureId: null,
  category: null,
  oracle: null,
  oracleKind: null,
  expectation: null,
  pending: [],
  file: 'e2e/qa/invoices.list.qa.spec.ts',
  line,
  status,
  durationMs: 1,
});

const newFailureJson = (testId: string, line: number) => ({
  testId,
  oracle: null,
  file: 'e2e/qa/invoices.list.qa.spec.ts',
  line,
  kind: 'assertion_failed',
  fingerprint: 'sha1:0123456789ab',
  message: '失敗しました',
  artifacts: { trace: null, screenshots: [] },
  reproduce: `keel qa run --spec e2e/qa/invoices.list.qa.spec.ts:${line}`,
});

const newTestsJson = (cases: readonly (readonly [string, CaseStatus])[]) => {
  const count = (status: CaseStatus): number =>
    cases.filter(([, actual]) => actual === status).length;
  return {
    listed: cases.length,
    executed: count('passed') + count('failed'),
    passed: count('passed'),
    failed: count('failed'),
    skipped: count('skipped'),
    failedIds: [...new Set(cases.flatMap(([id, status]) => (status === 'failed' ? [id] : [])))],
    pending: [],
    titleWarnings: [],
    failures: cases.flatMap(([id, status], index) =>
      status === 'failed' ? [newFailureJson(id, index + 1)] : [],
    ),
    cases: cases.map(([id, status], index) => newCaseJson(id, status, index + 1)),
  };
};

const newCoverageJson = (total: 0 | 1) => ({
  status: 'evaluated',
  total,
  covered: total === 0 ? [] : [{ id: 'role_allow:GET /api/invoices:viewer', testIds: [C01] }],
  mismatched: [],
  untested: [],
  unreadable: [],
});

const newReportJson = (runId: string, params: RunParams) => {
  const statuses: Cases = params.cases ?? { [C01]: 'passed' };
  const cases = Object.entries(statuses);
  const category =
    params.category ?? (cases.some(([, status]) => status === 'failed') ? 'check_failed' : 'ok');
  const start = newStartJson(runId, params.start);
  return {
    schema: 'keel.qa.run/v1',
    command: 'keel qa run',
    ok: category === 'ok',
    exitCode: EXIT_CODES[category],
    category,
    runId,
    git: { sha: start.headSha, dirty: start.dirty },
    env: { webUrl: 'http://web', apiUrl: 'http://api', databaseUrl: 'postgresql://db' },
    phases: [],
    guard: {
      ok: category !== 'guard_violation',
      qaSha: start.qaSha,
      protectedDiff: [],
      executedEqualsListed: true,
      allExpectedPassed: true,
      skipped: 0,
    },
    tests: newTestsJson(cases),
    coverage: newCoverageJson(1),
    error:
      category === 'ok' ? null : { phase: 'TEST', code: 'test_failed', message: '失敗しました' },
    teardown: { ok: true },
    ...params.report,
  };
};

const newStoppedRun = (params: {
  readonly category: Category;
  readonly phase: string;
  readonly code: string;
}): RunParams => ({
  category: params.category,
  cases: { [C01]: 'not_run' },
  report: {
    phases: [
      { name: params.phase, ok: false, durationMs: 1 },
      { name: 'COLLECT', ok: true, durationMs: 1 },
      { name: 'TEARDOWN', ok: true, durationMs: 1 },
    ],
    error: { phase: params.phase, code: params.code, message: '止まりました' },
  },
});

const PORT_IN_USE = newStoppedRun({
  category: 'infra_error',
  phase: 'PREFLIGHT',
  code: 'port_in_use',
});

const NO_RUNS = {
  otherProject: 0,
  partial: 0,
  withoutQaSha: 0,
  dirty: 0,
  stoppedBeforeTest: 0,
};

const tempDirs: string[] = [];

afterEach(() => {
  tempDirs.splice(0).forEach((dir) => {
    rmSync(dir, { recursive: true, force: true });
  });
});

const createStore = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'keel-qa-attempts-'));
  tempDirs.push(dir);
  return dir;
};

const writeStart = (store: string, runId: string, params: RunParams = {}): void => {
  mkdirSync(join(store, runId));
  writeFileSync(
    join(store, runId, 'started.json'),
    JSON.stringify(newStartJson(runId, params.start)),
  );
};

const writeRun = (store: string, runId: string, params: RunParams = {}): void => {
  writeStart(store, runId, params);
  writeFileSync(join(store, runId, 'report.json'), JSON.stringify(newReportJson(runId, params)));
};

const readHistory = (store: string, runId = CURRENT) =>
  readQaAttemptHistory({
    repoRunsDir: DirectoryPathSchema.parse(store),
    runId: QaRunIdSchema.parse(runId),
  });

const historyOf = (store: string, runId = CURRENT): QaAttemptHistory =>
  readHistory(store, runId)._unsafeUnwrap();

const issueOf = (store: string, runId = CURRENT): QaAttemptsIssue =>
  readHistory(store, runId)._unsafeUnwrapErr();

const listRunIds = (history: QaAttemptHistory): readonly string[] =>
  history.attempts.map(({ runId }) => runId);

const roundTrip = (history: QaAttemptHistory, runId = CURRENT): QaMark => {
  const verdict = QaMarkVerdictSchema.parse(history.attempts.at(-1)?.outcome);
  const mark = parseQaMarkValue({
    ...history.mark,
    runId,
    testedSha: HEAD,
    qaSha: QA_SHA,
    pr: 1,
    prHeadSha: HEAD,
    unverifiedDelta: 'none',
    verdict,
    evidence: EVIDENCE,
    dropped: 0,
  })._unsafeUnwrap();
  return parseQaMark(QaCommentBodySchema.parse(renderQaMark(mark)))._unsafeUnwrap();
};

describe('readQaAttemptHistory の数える範囲', () => {
  it('1 回目の合格は attempts=1・flaky=0・first-fail なしになる', () => {
    const store = createStore();
    writeRun(store, CURRENT);

    expect(historyOf(store)).toEqual({
      mark: { attempts: 1, flaky: 0, firstFailRunId: null },
      attempts: [
        { runId: CURRENT, startedAt: newInstantAt(9), outcome: 'passed', failedTestIds: [] },
      ],
      flakyTestIds: [],
      unfinished: 0,
      outOfScope: NO_RUNS,
      laterRuns: { counted: 0, failed: 0 },
      brokenRuns: [],
    });
  });

  it('qaSha が違っても、同じ headSha の全体実行を時刻順に数える', () => {
    const store = createStore();
    writeRun(store, CURRENT);
    writeRun(store, SECOND, { start: { qaSha: OTHER_QA_SHA } });
    writeRun(store, FIRST);

    const history = historyOf(store);

    expect(history.mark.attempts).toBe(3);
    expect(listRunIds(history)).toEqual([FIRST, SECOND, CURRENT]);
  });

  it('headSha が違う実行と、git の外の実行は、どの数にも入れない', () => {
    const store = createStore();
    writeRun(store, FIRST, { start: { headSha: OTHER_HEAD }, cases: { [C01]: 'failed' } });
    writeRun(store, SECOND, { start: { headSha: null } });
    writeRun(store, THIRD, { start: { headSha: OTHER_HEAD, spec: 'a.spec.ts' } });
    writeRun(store, CURRENT);

    expect(historyOf(store)).toMatchObject({
      mark: { attempts: 1, flaky: 0, firstFailRunId: null },
      outOfScope: NO_RUNS,
      brokenRuns: [],
    });
  });

  it('今の実行より後に始まった実行は、範囲の内と外のどちらにも数えず、範囲の内の数だけを別に返す', () => {
    const store = createStore();
    writeRun(store, SECOND);
    writeRun(store, THIRD, { cases: { [C01]: 'failed' } });
    writeRun(store, newRunIdAt(4), { start: { grep: 'C01' } });
    writeRun(store, newRunIdAt(5), { start: { qaSha: null } });

    expect(historyOf(store, SECOND)).toMatchObject({
      mark: { attempts: 1, flaky: 0, firstFailRunId: null },
      outOfScope: NO_RUNS,
      laterRuns: { counted: 1, failed: 1 },
    });
  });

  it('後の実行も、前の実行と同じ範囲で数え、壊れた報告は一覧に残す', () => {
    const store = createStore();
    const cases: Cases = { [C01]: 'failed' };
    writeRun(store, FIRST);
    writeRun(store, SECOND, { cases });
    writeRun(store, THIRD, { category: 'check_failed' });
    writeRun(store, newRunIdAt(4));
    writeStart(store, newRunIdAt(5));
    writeStart(store, newRunIdAt(6));
    writeFileSync(join(store, newRunIdAt(6), 'report.json'), '{');
    writeRun(store, newRunIdAt(7), PORT_IN_USE);
    writeRun(store, newRunIdAt(8), { start: { dirty: true }, cases });
    writeRun(store, newRunIdAt(10), { start: { grep: 'C01' }, cases });
    writeRun(store, newRunIdAt(11), { start: { projectPath: 'apps/other' }, cases });
    writeRun(store, newRunIdAt(12), { start: { headSha: OTHER_HEAD }, cases });

    expect(historyOf(store, FIRST)).toMatchObject({
      mark: { attempts: 1, flaky: 0, firstFailRunId: null },
      attempts: [{ runId: FIRST }],
      unfinished: 0,
      outOfScope: NO_RUNS,
      laterRuns: { counted: 5, failed: 2 },
      brokenRuns: [{ runId: newRunIdAt(6), reason: 'report_unreadable' }],
    });
  });

  it('部分実行と --qa-sha なしの全体実行は、落ちていても回数だけを別に返す', () => {
    const store = createStore();
    const cases: Cases = { [C01]: 'failed' };
    writeRun(store, FIRST, { start: { spec: 'a.spec.ts' }, cases });
    writeRun(store, SECOND, { start: { grep: 'C01', qaSha: null }, cases });
    writeStart(store, newRunIdAt(4), { start: { spec: 'a.spec.ts', grep: 'C01' } });
    writeRun(store, THIRD, { start: { qaSha: null }, cases });
    writeRun(store, CURRENT);

    expect(historyOf(store)).toMatchObject({
      mark: { attempts: 1, flaky: 0, firstFailRunId: null },
      outOfScope: { ...NO_RUNS, partial: 3, withoutQaSha: 1 },
    });
  });

  it('別の案件の実行は、落ちていても、部分実行でも、別の案件の回数にだけ数える', () => {
    const store = createStore();
    const cases: Cases = { [C01]: 'failed' };
    writeRun(store, FIRST, { start: { projectPath: 'apps/other' }, cases });
    writeRun(store, SECOND, { start: { projectPath: 'apps/other', grep: 'C01' }, cases });
    writeStart(store, THIRD, { start: { projectPath: '.' } });
    writeRun(store, newRunIdAt(4), { start: { projectPath: 'apps/other', headSha: OTHER_HEAD } });
    writeRun(store, CURRENT, { start: { projectPath: 'apps/invoice' } });

    expect(historyOf(store)).toMatchObject({
      mark: { attempts: 1, flaky: 0, firstFailRunId: null },
      outOfScope: { ...NO_RUNS, otherProject: 3 },
    });
  });

  it('同じ案件の実行は、案件がルートでなくても数える', () => {
    const store = createStore();
    const start = { projectPath: 'apps/invoice' };
    writeRun(store, FIRST, { start, cases: { [C01]: 'failed' } });
    writeRun(store, CURRENT, { start });

    expect(historyOf(store)).toMatchObject({
      mark: { attempts: 2, flaky: 1, firstFailRunId: FIRST },
      outOfScope: NO_RUNS,
    });
  });

  it('dirty の前の実行は、落ちていても、開始の記録だけでも、回数だけを別に返す', () => {
    const store = createStore();
    writeRun(store, FIRST, { start: { dirty: true }, cases: { [C01]: 'failed' } });
    writeStart(store, SECOND, { start: { dirty: true } });
    writeRun(store, THIRD, { start: { dirty: true, grep: 'C01' } });
    writeRun(store, CURRENT);

    expect(historyOf(store)).toMatchObject({
      mark: { attempts: 1, flaky: 0, firstFailRunId: null },
      unfinished: 0,
      outOfScope: { ...NO_RUNS, dirty: 2, partial: 1 },
    });
  });

  it.each([
    ['PREFLIGHT', 'port_in_use'],
    ['DB_PREPARE', 'docker_unavailable'],
    ['LIST', 'playwright_list_failed'],
  ])('TEST の前の %s で環境の都合（%s）により止まった実行は、回数だけを別に返す', (phase, code) => {
    const store = createStore();
    writeRun(store, FIRST, newStoppedRun({ category: 'infra_error', phase, code }));
    writeRun(store, CURRENT);

    const history = historyOf(store);

    expect(history).toMatchObject({
      mark: { attempts: 1, flaky: 0, firstFailRunId: null },
      outOfScope: { ...NO_RUNS, stoppedBeforeTest: 1 },
      brokenRuns: [],
    });
    expect(listRunIds(history)).toEqual([CURRENT]);
  });

  it.each([
    {
      name: '--qa-sha の検査で止まったガード違反',
      run: newStoppedRun({
        category: 'guard_violation',
        phase: 'PREFLIGHT',
        code: 'protected_e2e_modified',
      }),
      outcome: 'guard_violation',
    },
    {
      name: 'アプリのビルドの失敗',
      run: newStoppedRun({
        category: 'app_setup_error',
        phase: 'WEB_BUILD',
        code: 'web_build_failed',
      }),
      outcome: 'not_run',
    },
    {
      name: '利用者による中断',
      run: newStoppedRun({ category: 'interrupted', phase: 'LIST', code: 'interrupted' }),
      outcome: 'not_run',
    },
    {
      name: 'TEST の段での環境の失敗',
      run: newStoppedRun({
        category: 'infra_error',
        phase: 'TEST',
        code: 'playwright_report_invalid',
      }),
      outcome: 'not_run',
    },
    {
      name: '後片付けだけが失敗と記録された実行',
      run: newStoppedRun({ category: 'infra_error', phase: 'TEARDOWN', code: 'internal_error' }),
      outcome: 'not_run',
    },
    {
      name: '止まった段が phases に無い実行',
      run: { ...PORT_IN_USE, report: { ...PORT_IN_USE.report, phases: [] } },
      outcome: 'not_run',
    },
    {
      name: '止まった段が phases で成功になっている実行',
      run: {
        ...PORT_IN_USE,
        report: {
          ...PORT_IN_USE.report,
          phases: [{ name: 'PREFLIGHT', ok: true, durationMs: 1 }],
        },
      },
      outcome: 'not_run',
    },
    {
      name: 'TEST の段も phases にある実行',
      run: {
        ...PORT_IN_USE,
        report: {
          ...PORT_IN_USE.report,
          phases: [
            { name: 'PREFLIGHT', ok: false, durationMs: 1 },
            { name: 'TEST', ok: true, durationMs: 1 },
          ],
        },
      },
      outcome: 'not_run',
    },
    {
      name: '失敗と記録された段が error.phase とは別の段である実行',
      run: {
        ...PORT_IN_USE,
        report: {
          ...PORT_IN_USE.report,
          phases: [
            { name: 'PREFLIGHT', ok: true, durationMs: 1 },
            { name: 'COLLECT', ok: false, durationMs: 1 },
          ],
        },
      },
      outcome: 'not_run',
    },
    {
      name: 'テストを実行した数が残っている実行',
      run: { ...PORT_IN_USE, cases: { [C01]: 'passed' } satisfies Cases },
      outcome: 'not_run',
    },
  ])('$nameは、attempts に数え、落ちた試行には数えない', ({ run, outcome }) => {
    const store = createStore();
    writeRun(store, FIRST, run);
    writeRun(store, CURRENT);

    const history = historyOf(store);

    expect(history).toMatchObject({
      mark: { attempts: 2, flaky: 0, firstFailRunId: null },
      outOfScope: NO_RUNS,
    });
    expect(history.attempts[0]?.outcome).toBe(outcome);
  });

  it('環境の都合で止まったとされていても、落ちたケースが残っていれば落ちた試行に数える', () => {
    const store = createStore();
    writeRun(store, FIRST, {
      ...PORT_IN_USE,
      report: { ...PORT_IN_USE.report, tests: { ...newTestsJson([[C01, 'failed']]), executed: 0 } },
    });
    writeRun(store, CURRENT);

    expect(historyOf(store).mark).toEqual({ attempts: 2, flaky: 1, firstFailRunId: FIRST });
  });

  it('runId の時刻と startedAt の順が食い違うときは、印の決まりと同じ runId の時刻で並べる', () => {
    const store = createStore();
    writeRun(store, SECOND, { start: { startedAt: newInstantAt(20) }, cases: { [C01]: 'failed' } });
    writeRun(store, THIRD, { start: { startedAt: newInstantAt(10) } });

    expect(historyOf(store, THIRD).mark).toEqual({
      attempts: 2,
      flaky: 1,
      firstFailRunId: SECOND,
    });
    expect(historyOf(store, SECOND).mark.attempts).toBe(1);
  });

  it('runId の時刻が同じ秒なら startedAt、それも同じなら runId で並べる', () => {
    const store = createStore();
    const late = newRunIdAt(5, '00000000');
    const early = newRunIdAt(5, 'ffffffff');
    const tied = newRunIdAt(5, 'eeeeeeee');
    writeRun(store, late, { start: { startedAt: '2026-12-31T09:00:05.900Z' } });
    writeRun(store, early, { start: { startedAt: '2026-12-31T09:00:05Z' } });
    writeRun(store, tied, { start: { startedAt: '2026-12-31T09:00:05.000Z' } });

    expect(listRunIds(historyOf(store, late))).toEqual([tied, early, late]);
    expect(listRunIds(historyOf(store, early))).toEqual([tied, early]);
    expect(listRunIds(historyOf(store, tied))).toEqual([tied]);
  });
});

describe('readQaAttemptHistory の落ちた試行と揺れ', () => {
  it('前に落ちて今は通ったケースを flaky に数え、最初に落ちた試行を返す', () => {
    const store = createStore();
    writeRun(store, FIRST, { cases: { [C01]: 'passed', [C02]: 'passed', [C03]: 'passed' } });
    writeRun(store, SECOND, { cases: { [C01]: 'passed', [C02]: 'failed', [C03]: 'failed' } });
    writeRun(store, THIRD, { cases: { [C01]: 'passed', [C02]: 'passed', [C03]: 'failed' } });
    writeRun(store, CURRENT, { cases: { [C01]: 'passed', [C02]: 'passed', [C03]: 'passed' } });

    const history = historyOf(store);

    expect(history.mark).toEqual({ attempts: 4, flaky: 2, firstFailRunId: SECOND });
    expect(history.flakyTestIds).toEqual([C02, C03]);
    expect(history.attempts.map(({ outcome, failedTestIds }) => [outcome, failedTestIds])).toEqual([
      ['passed', []],
      ['failed', [C02, C03]],
      ['failed', [C03]],
      ['passed', []],
    ]);
  });

  it('今の実行が初めて落ちたときは、今の実行が first-fail になり flaky は 0 になる', () => {
    const store = createStore();
    writeRun(store, FIRST);
    writeRun(store, CURRENT, { cases: { [C01]: 'failed', [C02]: 'passed' } });

    expect(historyOf(store).mark).toEqual({ attempts: 2, flaky: 0, firstFailRunId: CURRENT });
  });

  it('今の実行が不合格でも、前に落ちて今は通ったケースは flaky に数える', () => {
    const store = createStore();
    writeRun(store, FIRST, { cases: { [C01]: 'failed', [C02]: 'failed' } });
    writeRun(store, CURRENT, { cases: { [C01]: 'passed', [C02]: 'failed' } });

    const history = historyOf(store);

    expect(history.mark).toEqual({ attempts: 2, flaky: 1, firstFailRunId: FIRST });
    expect(roundTrip(history)).toMatchObject({ verdict: 'failed', flaky: 1 });
  });

  it.each(['skipped', 'not_run'] as const)(
    '今の実行で %s のケースは flaky に数えない',
    (status) => {
      const store = createStore();
      writeRun(store, FIRST, { cases: { [C01]: 'failed' } });
      writeRun(store, CURRENT, { cases: { [C01]: status }, category: 'guard_violation' });

      expect(historyOf(store).mark).toEqual({ attempts: 2, flaky: 0, firstFailRunId: FIRST });
    },
  );

  it('同じ testId のケースが複数あるときは 1 件と数え、今も落ちているものがあれば数えない', () => {
    const store = createStore();
    const tests = (cases: readonly (readonly [string, CaseStatus])[]) => ({
      report: { tests: newTestsJson(cases) },
    });
    writeRun(store, FIRST, {
      category: 'check_failed',
      ...tests([
        [C01, 'failed'],
        [C01, 'passed'],
        [C02, 'failed'],
      ]),
    });
    writeRun(store, CURRENT, {
      category: 'check_failed',
      ...tests([
        [C01, 'passed'],
        [C01, 'passed'],
        [C02, 'passed'],
        [C02, 'failed'],
      ]),
    });

    expect(historyOf(store).flakyTestIds).toEqual([C01]);
  });

  it('全ケースが通っても check_failed の実行は落ちた試行に数える', () => {
    const store = createStore();
    writeRun(store, FIRST, { category: 'check_failed' });
    writeRun(store, CURRENT);

    const history = historyOf(store);

    expect(history.mark).toEqual({ attempts: 2, flaky: 0, firstFailRunId: FIRST });
    expect(history.attempts[0]).toMatchObject({ outcome: 'failed', failedTestIds: [] });
  });

  it.each([
    ['guard_violation', 'guard_violation'],
    ['interrupted', 'not_run'],
  ] as const)('%s でも落ちたケースがあれば、落ちた試行に数える', (category, outcome) => {
    const store = createStore();
    writeRun(store, FIRST, { category, cases: { [C01]: 'failed' } });
    writeRun(store, CURRENT);

    const history = historyOf(store);

    expect(history.mark).toEqual({ attempts: 2, flaky: 1, firstFailRunId: FIRST });
    expect(history.attempts[0]?.outcome).toBe(outcome);
  });

  it('題名が規約外で failedIds と cases の ID が違うケースも、cases の testId で突き合わせる', () => {
    const store = createStore();
    const fallbackId = 'e2e/qa/invoices.list.qa.spec.ts:1';
    writeRun(store, FIRST, {
      category: 'guard_violation',
      report: {
        tests: {
          ...newTestsJson([[fallbackId, 'failed']]),
          failedIds: ['規約外の題名'],
          failures: [newFailureJson('規約外の題名', 1)],
        },
      },
    });
    writeRun(store, CURRENT, { cases: { [fallbackId]: 'passed' } });

    expect(historyOf(store).flakyTestIds).toEqual([fallbackId]);
  });

  it('開始の記録だけの実行は attempts に数え、落ちたとはせずに unfinished で返す', () => {
    const store = createStore();
    writeStart(store, FIRST);
    writeStart(store, SECOND);
    writeRun(store, CURRENT);

    const history = historyOf(store);

    expect(history.mark).toEqual({ attempts: 3, flaky: 0, firstFailRunId: null });
    expect(history.unfinished).toBe(2);
    expect(history.attempts[0]).toEqual({
      runId: FIRST,
      startedAt: newInstantAt(1),
      outcome: 'unfinished',
      failedTestIds: [],
    });
    expect(history.brokenRuns).toEqual([]);
  });
});

describe('readQaAttemptHistory の壊れた記録', () => {
  it.each([
    { name: 'JSON でない', content: '{' },
    { name: '必須の項目が無い', content: JSON.stringify({ schema: 'keel.qa.start/v1' }) },
    { name: '知らない版', content: JSON.stringify(newStartJson(FIRST, { schema: 'x/v2' })) },
    { name: 'runId がディレクトリ名と違う', content: JSON.stringify(newStartJson(SECOND)) },
  ])('started.json が$nameディレクトリは、数えずに runId を返す', ({ content }) => {
    const store = createStore();
    mkdirSync(join(store, FIRST));
    writeFileSync(join(store, FIRST, 'started.json'), content);
    writeRun(store, CURRENT);

    expect(historyOf(store)).toMatchObject({
      mark: { attempts: 1 },
      brokenRuns: [{ directoryName: FIRST, runId: FIRST, reason: 'start_unreadable' }],
    });
  });

  it('started.json がディレクトリで読めないものは、start_missing ではなく start_unreadable で返す', () => {
    const store = createStore();
    mkdirSync(join(store, FIRST, 'started.json'), { recursive: true });
    writeRun(store, CURRENT);

    expect(historyOf(store).brokenRuns).toEqual([
      { directoryName: FIRST, runId: FIRST, reason: 'start_unreadable' },
    ]);
  });

  it('started.json が無いディレクトリは、報告があっても数えずに start_missing で返す', () => {
    const store = createStore();
    mkdirSync(join(store, FIRST));
    writeRun(store, SECOND, { cases: { [C01]: 'failed' } });
    rmSync(join(store, SECOND, 'started.json'));
    writeRun(store, CURRENT);

    expect(historyOf(store)).toMatchObject({
      mark: { attempts: 1, firstFailRunId: null },
      brokenRuns: [
        { runId: FIRST, reason: 'start_missing' },
        { runId: SECOND, reason: 'start_missing' },
      ],
    });
  });

  it('実行 ID の形でないディレクトリは runId を null にして返し、ただのファイルは無視する', () => {
    const store = createStore();
    mkdirSync(join(store, 'backup'));
    writeFileSync(join(store, '.DS_Store'), '');
    writeRun(store, CURRENT);

    expect(historyOf(store).brokenRuns).toEqual([
      { directoryName: 'backup', runId: null, reason: 'start_missing' },
    ]);
  });

  it.each(['abc123', 'A1'.repeat(20), 'a1'.repeat(21)])(
    'headSha が印に書けない形（%s）の記録は、壊れた記録として返す',
    (headSha) => {
      const store = createStore();
      writeRun(store, FIRST, { start: { headSha } });
      writeRun(store, CURRENT);

      expect(historyOf(store)).toMatchObject({
        mark: { attempts: 1 },
        brokenRuns: [{ runId: FIRST, reason: 'head_sha_invalid' }],
      });
    },
  );

  it.each([
    { name: 'JSON でない', content: '{', reason: 'report_unreadable' },
    { name: 'スキーマに合わない', content: '{}', reason: 'report_unreadable' },
    {
      name: '別の実行のもの',
      content: JSON.stringify(newReportJson(SECOND, {})),
      reason: 'report_inconsistent',
    },
    {
      name: '別のコミットのもの',
      content: JSON.stringify(newReportJson(FIRST, { start: { headSha: OTHER_HEAD } })),
      reason: 'report_inconsistent',
    },
    {
      name: '別の qaSha のもの',
      content: JSON.stringify(newReportJson(FIRST, { start: { qaSha: OTHER_QA_SHA } })),
      reason: 'report_inconsistent',
    },
    {
      name: 'dirty が開始の記録と違うもの',
      content: JSON.stringify(newReportJson(FIRST, { start: { dirty: true } })),
      reason: 'report_inconsistent',
    },
    {
      name: '落ちたケースがあるのに合格のもの',
      content: JSON.stringify(newReportJson(FIRST, { cases: { [C01]: 'failed' }, category: 'ok' })),
      reason: 'report_inconsistent',
    },
  ])('report.json が$name実行は attempts に数え、壊れた記録としても返す', ({ content, reason }) => {
    const store = createStore();
    writeStart(store, FIRST);
    writeFileSync(join(store, FIRST, 'report.json'), content);
    writeRun(store, CURRENT);

    expect(historyOf(store)).toMatchObject({
      mark: { attempts: 2, flaky: 0, firstFailRunId: null },
      attempts: [{ outcome: 'unreadable', failedTestIds: [] }, { outcome: 'passed' }],
      unfinished: 0,
      brokenRuns: [{ runId: FIRST, reason }],
    });
  });

  it.each([
    { name: 'failed の件数だけにある', tests: { failed: 1 } },
    { name: 'failedIds だけにある', tests: { failedIds: [C02] } },
    { name: 'failures だけにある', tests: { failures: [newFailureJson(C01, 1)] } },
    {
      name: 'cases だけに無い',
      tests: { failed: 1, failedIds: [C01], failures: [newFailureJson(C01, 1)] },
    },
    { name: 'cases だけにある', tests: { cases: newTestsJson([[C01, 'failed']]).cases } },
    {
      name: 'cases と failures で別のケースにある',
      tests: { ...newTestsJson([[C01, 'failed']]), failures: [newFailureJson(C01, 2)] },
    },
    {
      name: 'failedIds と failures で別の ID にある',
      tests: { ...newTestsJson([[C01, 'failed']]), failedIds: [C02] },
    },
  ])('落ちた記録が$name報告は、壊れた記録として返す', ({ tests }) => {
    const store = createStore();
    writeRun(store, FIRST, {
      category: 'guard_violation',
      report: { tests: { ...newTestsJson([[C01, 'passed']]), ...tests } },
    });
    writeRun(store, CURRENT);

    expect(historyOf(store)).toMatchObject({
      mark: { attempts: 2, flaky: 0, firstFailRunId: null },
      attempts: [{ outcome: 'unreadable' }, { outcome: 'passed' }],
      brokenRuns: [{ runId: FIRST, reason: 'report_inconsistent' }],
    });
  });

  it('report.json がディレクトリで読めない実行は、unfinished ではなく壊れた記録として返す', () => {
    const store = createStore();
    writeStart(store, FIRST);
    mkdirSync(join(store, FIRST, 'report.json'));
    writeRun(store, CURRENT);

    expect(historyOf(store)).toMatchObject({
      mark: { attempts: 2 },
      attempts: [{ outcome: 'unreadable' }, { outcome: 'passed' }],
      unfinished: 0,
      brokenRuns: [{ runId: FIRST, reason: 'report_unreadable' }],
    });
  });

  it('別のコミットの実行の report.json は、壊れていても報告しない', () => {
    const store = createStore();
    writeStart(store, FIRST, { start: { headSha: OTHER_HEAD } });
    writeFileSync(join(store, FIRST, 'report.json'), '{');
    writeRun(store, CURRENT);

    expect(historyOf(store).brokenRuns).toEqual([]);
  });
});

describe('readQaAttemptHistory の失敗', () => {
  it('保存先を一覧できなければ store_unreadable を返し、作らない', () => {
    const missing = join(createStore(), 'none');

    expect(issueOf(missing).code).toBe('store_unreadable');
    expect(existsSync(missing)).toBe(false);
  });

  it('今の実行の記録が無ければ current_run_missing を返す', () => {
    const store = createStore();
    writeRun(store, FIRST);

    expect(issueOf(store)).toEqual({ code: 'current_run_missing' });
  });

  it('今の実行の開始の記録が壊れていれば、理由を付けて返す', () => {
    const store = createStore();
    mkdirSync(join(store, CURRENT));

    expect(issueOf(store)).toEqual({ code: 'current_run_broken', reason: 'start_missing' });
  });

  it('今の実行の報告が壊れていれば、理由を付けて返す', () => {
    const store = createStore();
    writeRun(store, CURRENT, { cases: { [C01]: 'failed' }, category: 'ok' });

    expect(issueOf(store)).toEqual({ code: 'current_run_broken', reason: 'report_inconsistent' });
  });

  it('今の実行が終わっていなければ current_run_unfinished を返す', () => {
    const store = createStore();
    writeStart(store, CURRENT);

    expect(issueOf(store)).toEqual({ code: 'current_run_unfinished' });
  });

  it.each([
    { spec: 'a.spec.ts' },
    { grep: 'C01' },
    { qaSha: null },
    { headSha: null },
    { dirty: true },
  ])('今の実行が数える範囲の外（%o）なら current_run_out_of_scope を返す', (start) => {
    const store = createStore();
    writeRun(store, CURRENT, { start });

    expect(issueOf(store)).toEqual({ code: 'current_run_out_of_scope' });
  });

  it('今の実行が TEST の前に環境の都合で止まっていれば current_run_out_of_scope を返す', () => {
    const store = createStore();
    writeRun(store, CURRENT, PORT_IN_USE);

    expect(issueOf(store)).toEqual({ code: 'current_run_out_of_scope' });
  });
});

const newRandom = (seed: number): (() => number) => {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
};

const pick = <T>(random: () => number, items: readonly [T, ...(readonly T[])]): T =>
  items[Math.floor(random() * items.length)] ?? items[0];

const HISTORY_COUNT = 400;

const HISTORY_TIMEOUT_MS = 30_000;

const MAX_PRIOR_RUNS = 6;

const MAX_LATER_RUNS = 2;

type GeneratedRun = {
  readonly runId: string;
  readonly kind:
    | 'finished'
    | 'unfinished'
    | 'broken_report'
    | 'partial'
    | 'other_head'
    | 'other_project'
    | 'dirty'
    | 'environment';
  readonly cases: Cases;
  readonly category: Category;
  readonly coverageTotal: 0 | 1;
};

const generateRun = (random: () => number, runId: string, current: boolean): GeneratedRun => {
  const statuses = ['passed', 'passed', 'failed', 'skipped', 'not_run'] as const;
  const cases: Cases = {
    [C01]: pick(random, statuses),
    [C02]: pick(random, statuses),
    [C03]: pick(random, statuses),
  };
  const failed = Object.values(cases).includes('failed');
  const rejected = ['check_failed', 'guard_violation'] as const;
  const kinds = [
    'finished',
    'finished',
    'unfinished',
    'broken_report',
    'partial',
    'other_head',
    'other_project',
    'dirty',
    'environment',
  ] as const;
  return {
    runId,
    cases,
    coverageTotal: pick(random, [0, 1] as const),
    kind: current ? 'finished' : pick(random, kinds),
    category: current
      ? pick(random, failed ? rejected : ['ok', 'ok', ...rejected])
      : pick(random, failed ? [...rejected, 'interrupted'] : ['ok', ...rejected, 'infra_error']),
  };
};

const writeGeneratedRun = (store: string, run: GeneratedRun, startedAt: string): void => {
  const { runId, cases, category } = run;
  if (run.kind === 'unfinished' || run.kind === 'broken_report') {
    writeStart(store, runId, { start: { startedAt } });
    if (run.kind === 'broken_report') {
      writeFileSync(join(store, runId, 'report.json'), '{');
    }
    return;
  }
  if (run.kind === 'environment') {
    writeRun(store, runId, { ...PORT_IN_USE, start: { startedAt } });
    return;
  }
  writeRun(store, runId, {
    cases,
    category,
    report: { coverage: newCoverageJson(run.coverageTotal) },
    start: {
      startedAt,
      ...(run.kind === 'partial' ? { grep: 'C0' } : {}),
      ...(run.kind === 'other_head' ? { headSha: OTHER_HEAD } : {}),
      ...(run.kind === 'other_project' ? { projectPath: 'apps/other' } : {}),
      ...(run.kind === 'dirty' ? { dirty: true } : {}),
    },
  });
};

describe('印の整合の決まりとの性質', () => {
  it('QaAttemptMark は印の項目と同じ型で、合う組み合わせだけを表す', () => {
    expectTypeOf<QaAttemptMark['attempts']>().toEqualTypeOf<QaMark['attempts']>();
    expectTypeOf<QaAttemptMark['flaky']>().toEqualTypeOf<QaMark['flaky']>();
    expectTypeOf<QaAttemptMark['firstFailRunId']>().toEqualTypeOf<QaMark['firstFailRunId']>();
    expectTypeOf<
      Extract<QaAttemptMark, { readonly firstFailRunId: null }>['flaky']
    >().toEqualTypeOf<0>();
  });

  it(
    `${HISTORY_COUNT} 通りの履歴で、計算した値が印の生成と解析を通り、素朴な数え方と一致する`,
    () => {
      const random = newRandom(20_261_231);
      const seen = new Set<string>();
      Array.from({ length: HISTORY_COUNT }).forEach(() => {
        const store = createStore();
        const priorCount = Math.floor(random() * (MAX_PRIOR_RUNS + 1));
        const seconds = Array.from({ length: priorCount }, () =>
          Math.floor(random() * 5),
        ).toSorted();
        const priors = seconds.map((second, index) =>
          generateRun(random, newRunIdAt(second, `0000000${index}`), false),
        );
        const current = generateRun(random, newRunIdAt(5), true);
        const laterCount = Math.floor(random() * (MAX_LATER_RUNS + 1));
        const laters = Array.from({ length: laterCount }, (_, index) =>
          generateRun(random, newRunIdAt(6 + index), false),
        );
        const runs = [...priors, current];
        [...runs, ...laters].forEach((run, index) => {
          writeGeneratedRun(store, run, newInstantAt(index));
        });
        const countKind = (kind: GeneratedRun['kind']): number =>
          runs.filter((run) => run.kind === kind).length;
        const isCounted = ({ kind }: GeneratedRun): boolean =>
          ['finished', 'unfinished', 'broken_report'].includes(kind);
        const isFailed = ({ kind, cases, category }: GeneratedRun): boolean =>
          kind === 'finished' &&
          (category === 'check_failed' || Object.values(cases).includes('failed'));
        const counted = runs.filter(isCounted);
        const finished = counted.filter(({ kind }) => kind === 'finished');
        const firstFail = runs.find(isFailed);
        const flaky = [C01, C02, C03].filter(
          (id) =>
            current.cases[id] === 'passed' && finished.some(({ cases }) => cases[id] === 'failed'),
        );

        const history = historyOf(store, current.runId);
        const mark = roundTrip(history, current.runId);

        expect(mark).toMatchObject({
          ...history.mark,
          attempts: counted.length,
          flaky: flaky.length,
          firstFailRunId: firstFail?.runId ?? null,
        });
        expect(history.flakyTestIds).toEqual(flaky);
        expect(history.outOfScope).toEqual({
          otherProject: countKind('other_project'),
          partial: countKind('partial'),
          withoutQaSha: 0,
          dirty: countKind('dirty'),
          stoppedBeforeTest: countKind('environment'),
        });
        expect(history.laterRuns).toEqual({
          counted: laters.filter(isCounted).length,
          failed: laters.filter(isFailed).length,
        });
        expect(history.brokenRuns.map(({ runId }) => runId)).toEqual(
          [...runs, ...laters]
            .filter(({ kind }) => kind === 'broken_report')
            .map(({ runId }) => runId),
        );
        seen.add(
          [
            mark.verdict,
            mark.attempts > 1 ? 'repeated' : 'single',
            mark.flaky > 0 ? 'flaky' : 'stable',
            firstFail === undefined ? 'none' : firstFail === current ? 'current' : 'earlier',
          ].join(' '),
        );
      });

      expect([...seen].toSorted()).toEqual([
        'failed repeated flaky earlier',
        'failed repeated stable current',
        'failed repeated stable earlier',
        'failed single stable current',
        'guard_violation repeated flaky earlier',
        'guard_violation repeated stable current',
        'guard_violation repeated stable earlier',
        'guard_violation repeated stable none',
        'guard_violation single stable current',
        'guard_violation single stable none',
        'passed repeated flaky earlier',
        'passed repeated stable earlier',
        'passed repeated stable none',
        'passed single stable none',
        'passed_with_pending repeated flaky earlier',
        'passed_with_pending repeated stable earlier',
        'passed_with_pending repeated stable none',
        'passed_with_pending single stable none',
      ]);
    },
    HISTORY_TIMEOUT_MS,
  );

  it('集計は保存先に何も書かない', () => {
    const store = createStore();
    writeRun(store, FIRST, { cases: { [C01]: 'failed' } });
    writeRun(store, CURRENT);
    const snapshot = () =>
      readdirSync(store, { recursive: true, withFileTypes: true })
        .map((entry) => join(entry.parentPath, entry.name))
        .toSorted()
        .map((path) => [path, path.endsWith('.json') ? readFileSync(path, 'utf8') : null]);
    const before = snapshot();

    expect(historyOf(store).mark.attempts).toBe(2);
    expect(snapshot()).toEqual(before);
  });
});
