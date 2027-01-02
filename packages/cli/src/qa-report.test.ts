import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  QaFilePathSchema,
  type QaRunReport,
  QaRunReportSchema,
  type QaUrl,
  QaUrlSchema,
} from './qa.type.ts';
import type { QaAttemptHistory } from './qa-attempts.type.ts';
import {
  type QaReportAttemptHistory,
  type QaReportAttempts,
  QaReportAttemptsSchema,
} from './qa-attempts-report.type.ts';
import type { QaDelta } from './qa-delta.type.ts';
import { QaEvidenceAssetNameSchema, QaEvidencePathSchema } from './qa-evidence.type.ts';
import { QaEvidenceUrlSchema } from './qa-evidence-release.type.ts';
import { QaMarkCountSchema } from './qa-mark.type.ts';
import { type QaLocalPaths, QaLocalPathsSchema } from './qa-redact.type.ts';
import {
  checkQaTriageCoverage,
  classifyQaReportVerdict,
  parseQaTriageNotes,
  renderQaReportMarkdown,
} from './qa-report.ts';
import {
  type QaMarkdownBlock,
  type QaMarkdownInline,
  QaNoteTextSchema,
  type QaReportMarkdown,
  QaReportMarkdownSchema,
  type QaReportTarget,
  QaReportTargetSchema,
  type QaTriageNotes,
  QaTriageNotesSchema,
} from './qa-report.type.ts';
import type { QaReportEvidenceNote } from './qa-report-evidence.type.ts';

const SHA = '1111111111111111111111111111111111111111';
const QA_SHA = '2222222222222222222222222222222222222222';
const HEAD_SHA = '3333333333333333333333333333333333333333';
const RUN_ID = 'qr_20261229_101500_ab12cd34';
const SPEC = 'e2e/qa/clients.list.qa.spec.ts';

const ESCAPED_SPEC = 'e2e\\/qa\\/clients\\.list\\.qa\\.spec\\.ts';

const newTarget = (ahead: readonly unknown[] = []): QaReportTarget =>
  QaReportTargetSchema.parse({
    pr: 53,
    url: 'https://github.com/example/app/pull/53',
    headSha: HEAD_SHA,
    ahead,
  });

const TARGET = newTarget();

const LOCAL_PATHS = QaLocalPathsSchema.parse({
  projects: ['/home/tester/work/app'],
  homes: ['/home/tester'],
});

const AT_SIGN_PATTERN = /@|&#0*64(?![0-9])|&#[xX]0*40(?![0-9a-fA-F])|&commat;/;

const newNotes = (
  params: {
    readonly preface?: string;
    readonly entries?: readonly unknown[];
    readonly waivers?: readonly unknown[];
  } = {},
): QaTriageNotes => QaTriageNotesSchema.parse({ preface: '', entries: [], waivers: [], ...params });

const COVERED = {
  status: 'evaluated',
  total: 1,
  covered: [{ id: 'a', testIds: ['QA-a-R01'] }],
  mismatched: [],
  untested: [],
  unreadable: [],
};

const UNREADABLE = [
  { caseKey: `${SPEC}:10:一覧`, testId: 'QA-clients.list-H01', reason: 'invalid_json' },
  { caseKey: `${SPEC}:80:@octocat の|題名`, testId: null, reason: 'schema_mismatch' },
];

const DELETE_CLIENT = {
  featureIds: ['clients.list'],
  apiFeature: 'clients',
  method: 'DELETE',
  route: '/api/clients/{id}',
};

const ALLOW_ACCOUNTING = {
  ...DELETE_CLIENT,
  id: 'role_allow:DELETE /api/clients/{id}:accounting',
  kind: 'role_allow',
  category: 'R',
  role: 'accounting',
  expect: { status: '2xx' },
};

const DENY_VIEWER = {
  ...DELETE_CLIENT,
  id: 'role_deny:DELETE /api/clients/{id}:viewer',
  kind: 'role_deny',
  category: 'R',
  role: 'viewer',
  expect: { status: 403, code: 'PERMISSION_DENIED' },
};

const UNAUTHENTICATED = {
  ...DELETE_CLIENT,
  id: 'unauthenticated:DELETE /api/clients/{id}',
  kind: 'unauthenticated',
  category: 'R',
  role: null,
  expect: { status: 401, code: 'UNAUTHENTICATED' },
};

const CROSS_TENANT = {
  ...DELETE_CLIENT,
  id: 'cross_tenant:DELETE /api/clients/{id}',
  kind: 'cross_tenant',
  category: 'T',
  role: null,
  expect: { status: 404, code: 'NOT_FOUND' },
};

const UNAVAILABLE = {
  status: 'unavailable',
  reason: 'featuremap_unavailable',
  message: 'Feature Map を\n抽出できません',
};

const newCase = (overrides: Readonly<Record<string, unknown>> = {}) => ({
  testId: 'QA-clients.list-H01',
  title: '[QA-clients.list-H01][SPEC:"一覧が見られること"] 一覧に 20 件表示される',
  featureId: 'clients.list',
  category: 'H',
  oracle: 'SPEC:"一覧が見られること"',
  oracleKind: 'spec',
  expectation: '一覧に 20 件表示される',
  pending: [],
  file: SPEC,
  line: 10,
  status: 'passed',
  durationMs: 1200,
  ...overrides,
});

const newFailure = (overrides: Readonly<Record<string, unknown>> = {}) => ({
  testId: 'QA-clients.list-R03',
  oracle: 'B2B:error-order-401-403-400-404',
  file: SPEC,
  line: 42,
  kind: 'assertion_failed',
  fingerprint: 'sha1:0123456789ab',
  message: 'Error: expect(received).toBe(expected)',
  artifacts: { trace: null, screenshots: [] },
  reproduce: `keel qa run --spec ${SPEC}:42`,
  ...overrides,
});

const FAILED_CASE = newCase({
  testId: 'QA-clients.list-R03',
  category: 'R',
  oracle: 'B2B:error-order-401-403-400-404',
  oracleKind: 'b2b',
  expectation: 'viewer は取引先を登録できない',
  line: 42,
  status: 'failed',
});

const newReport = (
  params: {
    readonly category?: string;
    readonly exitCode?: number;
    readonly message?: string;
    readonly error?: Readonly<Record<string, unknown>>;
    readonly git?: unknown;
    readonly guard?: Readonly<Record<string, unknown>>;
    readonly phases?: readonly unknown[];
    readonly cases?: readonly unknown[];
    readonly failures?: readonly { readonly testId: string }[];
    readonly tests?: Readonly<Record<string, unknown>>;
    readonly coverage?: Readonly<Record<string, unknown>>;
  } = {},
): QaRunReport => {
  const cases = params.cases ?? [newCase()];
  const failures = params.failures ?? [];
  const category = params.category ?? (failures.length > 0 ? 'check_failed' : 'ok');
  const passed = category === 'ok';
  return QaRunReportSchema.parse({
    schema: 'keel.qa.run/v1',
    command: 'keel qa run',
    ok: passed,
    exitCode: params.exitCode ?? (passed ? 0 : 1),
    category,
    runId: RUN_ID,
    git: params.git ?? { sha: SHA, dirty: false },
    env: { webUrl: 'http://web', apiUrl: 'http://api', databaseUrl: 'postgresql://db' },
    phases: params.phases ?? [{ name: 'PREFLIGHT', ok: true, durationMs: 29 }],
    guard: {
      ok: true,
      qaSha: QA_SHA,
      protectedDiff: [],
      executedEqualsListed: true,
      allExpectedPassed: passed,
      skipped: 0,
      ...params.guard,
    },
    tests: {
      listed: cases.length,
      executed: cases.length,
      passed: Math.max(0, cases.length - failures.length),
      failed: failures.length,
      skipped: 0,
      failedIds: [...new Set(failures.map((failure) => failure.testId))],
      pending: [],
      titleWarnings: [],
      failures,
      cases,
      ...params.tests,
    },
    coverage: params.coverage ?? COVERED,
    error: passed
      ? null
      : {
          phase: 'TEST',
          code: 'test_failed',
          message: params.message ?? 'テストが失敗しました',
          ...params.error,
        },
    teardown: { ok: true },
  });
};

const RUN_NOT_IN_STORE = QaReportAttemptsSchema.parse({
  status: 'unavailable',
  code: 'run_not_in_store',
});

const render = (
  report: QaRunReport,
  notes: QaTriageNotes | null = null,
  target: QaReportTarget | null = null,
  localPaths: QaLocalPaths = LOCAL_PATHS,
  delta: QaDelta | null = null,
): string => {
  const markdown = renderQaReportMarkdown({
    report,
    notes,
    target,
    delta,
    attempts: RUN_NOT_IN_STORE,
    evidence: null,
    localPaths,
  });
  expect(markdown).not.toMatch(AT_SIGN_PATTERN);
  return markdown;
};

const rowOf = (markdown: string, label: string): string | undefined =>
  markdown.split('\n').find((line) => line.startsWith(`| ${label} |`));

const markerOf = (markdown: string): string => markdown.split('\n')[0] ?? '';

const sectionOf = (markdown: string, heading: string): string => {
  const [, rest] = markdown.split(`\n${heading}\n`);
  return rest?.split(/\n(?=### |<details>)/)[0]?.trim() ?? '';
};

describe('parseQaTriageNotes', () => {
  it('最初の見出しより前を前文、各見出しの判定案と残りの行を項目として取り出す', () => {
    const markdown = [
      '権限まわりに不具合があります。',
      '',
      '### QA-clients.list-R03',
      '- 判定案: BUG',
      '- 期待: 403',
      '- 実際: 201',
      '',
      '### QA-clients.list-T02',
      '- 期待: 404',
      '- 判定案: ESCALATE',
      '',
    ].join('\n');

    expect(parseQaTriageNotes(markdown)._unsafeUnwrap()).toEqual({
      preface: '権限まわりに不具合があります。',
      entries: [
        { testId: 'QA-clients.list-R03', verdict: 'BUG', body: '- 期待: 403\n- 実際: 201' },
        { testId: 'QA-clients.list-T02', verdict: 'ESCALATE', body: '- 期待: 404' },
      ],
      waivers: [],
    });
  });

  it.each(['BUG', 'ASSUMPTION_MISSING', 'ESCALATE', 'ENV'])('判定案 %s を受け付ける', (verdict) => {
    const notes = parseQaTriageNotes(`### QA-a-H01\n- 判定案: ${verdict}`)._unsafeUnwrap();

    expect(notes.entries).toEqual([{ testId: 'QA-a-H01', verdict, body: '' }]);
  });

  it('CRLF の改行でも同じ結果になる', () => {
    expect(
      parseQaTriageNotes('所見\r\n\r\n### QA-a-H01\r\n- 判定案: ENV\r\n- 実際: 停止\r\n'),
    ).toEqual(parseQaTriageNotes('所見\n\n### QA-a-H01\n- 判定案: ENV\n- 実際: 停止\n'));
  });

  it('CR だけの改行でも、見出しと判定案と未実施の申告を LF と同じに読む', () => {
    const lines = ['所見', '', '### QA-a-H01', '- 判定案: ENV', '- 実際: 停止', '### 未実施: x'];
    const markdown = [...lines, '- 判定案: ESCALATE'].join('\n');

    expect(parseQaTriageNotes(markdown.replaceAll('\n', '\r'))._unsafeUnwrap()).toEqual(
      parseQaTriageNotes(markdown)._unsafeUnwrap(),
    );
    expect(parseQaTriageNotes('### QA-a-H01\r- 判定案: X')._unsafeUnwrapErr().code).toBe(
      'triage_invalid',
    );
  });

  it('見出しが無ければ全体を前文として扱う', () => {
    expect(parseQaTriageNotes('## 概要\n問題なし\n')._unsafeUnwrap()).toEqual({
      preface: '## 概要\n問題なし',
      entries: [],
      waivers: [],
    });
  });

  it.each([
    { label: '判定案の行が無い', markdown: '### QA-a-H01\n- 期待: 403', fragment: 'QA-a-H01' },
    { label: '語彙外の判定案', markdown: '### QA-a-H01\n- 判定案: FLAKY', fragment: 'FLAKY' },
    {
      label: '判定案の行が 2 つある',
      markdown: '### QA-a-H01\n- 判定案: BUG\n- 判定案: ENV',
      fragment: 'QA-a-H01',
    },
    { label: 'testId の無い見出し', markdown: '### \n- 判定案: BUG', fragment: 'testId' },
  ])('$label 場合は triage_invalid を返す', ({ markdown, fragment }) => {
    const issue = parseQaTriageNotes(markdown)._unsafeUnwrapErr();

    expect(issue.code).toBe('triage_invalid');
    expect(issue.message).toContain(fragment);
  });

  it('同じ testId の見出しが 2 つある場合は triage_duplicate を返す', () => {
    const issue = parseQaTriageNotes(
      '### QA-a-H01\n- 判定案: BUG\n\n### QA-a-H01\n- 判定案: ENV',
    )._unsafeUnwrapErr();

    expect(issue.code).toBe('triage_duplicate');
    expect(issue.message).toContain('QA-a-H01');
  });

  it('重複した testId を、2 回目に現れた順に 1 回ずつ並べる', () => {
    const markdown = ['a', 'b', 'c', 'b', 'a', 'b', '__proto__', '__proto__']
      .map((testId) => `### ${testId}\n- 判定案: BUG`)
      .join('\n');

    expect(parseQaTriageNotes(markdown)._unsafeUnwrapErr().message).toMatch(/: b, a, __proto__$/);
  });
});

describe('parseQaTriageNotes の先頭と末尾の空行', () => {
  it.each([
    { label: '空行が無い', text: '  a\n\nb', body: '  a\n\nb' },
    { label: '先頭の空行', text: '\n\n  a', body: '  a' },
    { label: '空白だけの行', text: '  \n \na', body: 'a' },
    { label: 'タブだけの行', text: '\t\n \t \n\ta', body: '\ta' },
    { label: '全角空白だけの行', text: '\n\u3000\n\na', body: '\u3000\n\na' },
    { label: '途中と末尾の空行', text: '\na\n \nb \n\n \n', body: 'a\n \nb' },
    { label: 'すべて空の行', text: '\n \n\t\n  ', body: '' },
    { label: '全角空白だけ', text: '\n\u3000\n', body: '' },
    { label: '空文字', text: '', body: '' },
  ])('$labelのとき、先頭の空白とタブだけの行と、末尾の空白だけを除く', ({ text, body }) => {
    const notes = parseQaTriageNotes(
      `${text}\n### QA-a-H01\n- 判定案: BUG\n${text}`,
    )._unsafeUnwrap();

    expect(notes.preface).toBe(body);
    expect(notes.entries.map((entry) => entry.body)).toEqual([body]);
  });

  it('先頭の空行が 4,000,000 行あっても、例外にせずに除く', () => {
    expect(parseQaTriageNotes(`${'\n'.repeat(4_000_000)}x`)._unsafeUnwrap().preface).toBe('x');
  });
});

describe('parseQaTriageNotes の未実施の申告', () => {
  it('「### 未実施: <id>」の見出しを申告として、失敗の判定案とは別に取り出す', () => {
    const markdown = [
      '所見',
      '',
      `### 未実施: ${ALLOW_ACCOUNTING.id}  `,
      '- 判定案: ASSUMPTION_MISSING',
      '- 理由: 削除の可否が決まっていない',
      '',
      '### QA-a-H01',
      '- 判定案: BUG',
      '',
      `### 未実施:${CROSS_TENANT.id}`,
      '- 判定案: ESCALATE',
    ].join('\n');

    expect(parseQaTriageNotes(markdown)._unsafeUnwrap()).toEqual({
      preface: '所見',
      entries: [{ testId: 'QA-a-H01', verdict: 'BUG', body: '' }],
      waivers: [
        {
          obligationId: 'role_allow:DELETE /api/clients/{id}:accounting',
          verdict: 'ASSUMPTION_MISSING',
          body: '- 理由: 削除の可否が決まっていない',
        },
        {
          obligationId: 'cross_tenant:DELETE /api/clients/{id}',
          verdict: 'ESCALATE',
          body: '',
        },
      ],
    });
  });

  it.each([
    { label: 'BUG', lines: ['### 未実施: a', '- 判定案: BUG'], fragment: 'BUG' },
    { label: 'ENV', lines: ['### 未実施: a', '- 判定案: ENV'], fragment: 'ENV' },
    { label: '語彙外', lines: ['### 未実施: a', '- 判定案: LATER'], fragment: 'LATER' },
    { label: '判定案の行なし', lines: ['### 未実施: a', '- 理由: x'], fragment: '未実施: a' },
    { label: 'id なし', lines: ['### 未実施: ', '- 判定案: ESCALATE'], fragment: 'id' },
  ])('$label の申告は triage_invalid とし、使える判定案を示す', ({ lines, fragment }) => {
    const issue = parseQaTriageNotes(lines.join('\n'))._unsafeUnwrapErr();

    expect(issue.code).toBe('triage_invalid');
    expect(issue.message).toContain(fragment);
    expect(issue.message).not.toContain('ASSUMPTION_MISSING|ESCALATE|ENV');
  });

  it('同じ id の申告が 2 つある場合は triage_duplicate を返す', () => {
    const waiver = `### 未実施: ${DENY_VIEWER.id}\n- 判定案: ESCALATE\n`;
    const issue = parseQaTriageNotes(`${waiver}\n${waiver}`)._unsafeUnwrapErr();

    expect(issue.code).toBe('triage_duplicate');
    expect(issue.message).toContain(DENY_VIEWER.id);
  });
});

describe('checkQaTriageCoverage', () => {
  const notes = newNotes({ entries: [{ testId: 'QA-a-H01', verdict: 'BUG', body: '' }] });

  it('失敗した全テストに判定案があれば ok を返す', () => {
    expect(
      checkQaTriageCoverage({
        notes,
        failedIds: ['QA-a-H01'],
        requireAll: true,
      })._unsafeUnwrap(),
    ).toBeUndefined();
  });

  it.each([true, false])(
    '失敗していない testId の見出しがあれば requireAll=%s でも triage_unknown_test を返す',
    (requireAll) => {
      const issue = checkQaTriageCoverage({
        notes,
        failedIds: ['QA-a-H02'],
        requireAll,
      })._unsafeUnwrapErr();

      expect(issue.code).toBe('triage_unknown_test');
      expect(issue.message).toContain('QA-a-H01');
    },
  );

  it('requireAll が真なら不足している testId だけを列挙して triage_missing を返す', () => {
    const issue = checkQaTriageCoverage({
      notes,
      failedIds: ['QA-a-H01', 'QA-a-H02', 'QA-a-H03'],
      requireAll: true,
    })._unsafeUnwrapErr();

    expect(issue.code).toBe('triage_missing');
    expect(issue.message).toContain('QA-a-H02, QA-a-H03');
    expect(issue.message).not.toContain('QA-a-H01');
  });

  it('notes が無く失敗がある場合、requireAll が真のときだけ triage_missing を返す', () => {
    const params = { notes: null, failedIds: ['QA-a-H01'] };

    expect(checkQaTriageCoverage({ ...params, requireAll: true })._unsafeUnwrapErr().code).toBe(
      'triage_missing',
    );
    expect(checkQaTriageCoverage({ ...params, requireAll: false })._unsafeUnwrap()).toBeUndefined();
  });

  it('失敗も notes も無ければ requireAll が真でも ok を返す', () => {
    expect(
      checkQaTriageCoverage({ notes: null, failedIds: [], requireAll: true })._unsafeUnwrap(),
    ).toBeUndefined();
  });
});

describe('classifyQaReportVerdict と判定見出し', () => {
  it.each([
    { report: newReport(), verdict: 'passed', heading: '✅ 合格' },
    {
      report: newReport({ tests: { pending: ['A3', 'A5'] } }),
      verdict: 'passed_with_pending',
      heading: '⚠️ 合格（人間承認待ち: A3, A5）',
    },
    {
      report: newReport({ coverage: { ...COVERED, total: 2, untested: [DENY_VIEWER] } }),
      verdict: 'passed_with_pending',
      heading: '⚠️ 合格（権限マトリクス未実施 1 件）',
    },
    {
      report: newReport({ coverage: UNAVAILABLE }),
      verdict: 'passed_with_pending',
      heading: '⚠️ 合格（権限マトリクス判定不能）',
    },
    {
      report: newReport({ coverage: { ...COVERED, total: 0, covered: [] } }),
      verdict: 'passed_with_pending',
      heading: '⚠️ 合格（権限マトリクス必須 0 件）',
    },
    {
      report: newReport({ coverage: { ...COVERED, unreadable: UNREADABLE } }),
      verdict: 'passed_with_pending',
      heading: '⚠️ 合格（観測を読めないテスト 2 件）',
    },
    {
      report: newReport({
        tests: { pending: ['A3'] },
        coverage: { ...COVERED, total: 2, untested: [DENY_VIEWER], unreadable: UNREADABLE },
      }),
      verdict: 'passed_with_pending',
      heading: '⚠️ 合格（人間承認待ち: A3 / 権限マトリクス未実施 1 件 / 観測を読めないテスト 2 件）',
    },
    {
      report: newReport({
        tests: { pending: ['A3'] },
        coverage: { ...COVERED, total: 3, untested: [DENY_VIEWER, ALLOW_ACCOUNTING] },
      }),
      verdict: 'passed_with_pending',
      heading: '⚠️ 合格（人間承認待ち: A3 / 権限マトリクス未実施 2 件）',
    },
    {
      report: newReport({
        coverage: {
          ...COVERED,
          total: 2,
          mismatched: [{ obligation: DENY_VIEWER, observed: [{ status: 200, testId: null }] }],
        },
      }),
      verdict: 'passed',
      heading: '✅ 合格',
    },
    {
      report: newReport({ cases: [FAILED_CASE], failures: [newFailure()] }),
      verdict: 'failed',
      heading: '⛔ 不合格（失敗 1 件）',
    },
    {
      report: newReport({ category: 'guard_violation', exitCode: 6, guard: { ok: false } }),
      verdict: 'guard_violation',
      heading: '🚫 ガード違反',
    },
    {
      report: newReport({ category: 'infra_error', exitCode: 3 }),
      verdict: 'not_run',
      heading: '❔ 実行不能（infra\\_error）',
    },
  ])('$verdict は「$heading」と描画する', ({ report, verdict, heading }) => {
    expect(classifyQaReportVerdict(report)).toBe(verdict);
    expect(render(report).split('\n')[1]).toBe(`## keel QA — ${heading}`);
  });
});

describe('renderQaReportMarkdown の冒頭', () => {
  it('1 行目に機械可読マーカーを置き、改行で終わる', () => {
    const markdown = render(newReport(), null, TARGET);

    expect(markdown.split('\n')[0]).toBe(
      `<!-- keel-qa run=${RUN_ID} tested=${SHA} qa-sha=${QA_SHA} pr-head=${HEAD_SHA} -->`,
    );
    expect(markdown.endsWith('\n')).toBe(true);
    expect(markdown.endsWith('\n\n')).toBe(false);
  });

  it('値が無い項目は unknown / none / 未指定 とし、対象 PR の行と再現の節を出さない', () => {
    const markdown = render(
      newReport({ git: { sha: null, dirty: false }, guard: { qaSha: null } }),
    );

    expect(markdown.split('\n')[0]).toBe(
      `<!-- keel-qa run=${RUN_ID} tested=unknown qa-sha=none pr-head=none -->`,
    );
    expect(rowOf(markdown, 'QA 実行コミット')).toBe('| QA 実行コミット | `unknown` |');
    expect(rowOf(markdown, 'QA_SHA（凍結スイート）')).toBe('| QA_SHA（凍結スイート） | 未指定 |');
    expect(rowOf(markdown, '対象 PR')).toBeUndefined();
    expect(markdown).not.toContain('### 再現');
  });

  it('表の全行を固定の順で描画する', () => {
    const markdown = render(
      newReport({
        cases: [newCase(), FAILED_CASE],
        failures: [newFailure()],
        tests: { pending: ['A3', 'A5'] },
      }),
      null,
      TARGET,
    );

    expect(markdown.split('\n').slice(3, 15)).toEqual([
      '| 項目 | 値 |',
      '|---|---|',
      `| 対象 PR | #53（head \`${HEAD_SHA}\`） |`,
      '| PR head との差 | なし（PR head そのものを検証） |',
      `| QA 実行コミット | \`${SHA}\` |`,
      `| QA_SHA（凍結スイート） | \`${QA_SHA}\` |`,
      `| 実行 ID | \`${RUN_ID}\` |`,
      '| 終了コード | `1`（`check_failed`） |',
      '| テスト | listed 2 / executed 2 / passed 1 / failed 1 / skipped 0 |',
      '| 改ざんガード | ✅ 違反なし |',
      '| 権限マトリクス | 必須 1 件 / 宣言どおり 1 / 宣言と不一致 0 / 未実施 0 |',
      '| 人間承認待ち（`＠pending`） | A3, A5 |',
    ]);
  });

  it('未コミット変更と承認待ちなしを明記する', () => {
    const markdown = render(newReport({ git: { sha: SHA, dirty: true } }));

    expect(rowOf(markdown, 'QA 実行コミット')).toBe(
      `| QA 実行コミット | \`${SHA}\`（未コミット変更あり） |`,
    );
    expect(rowOf(markdown, '人間承認待ち（`＠pending`）')).toBe(
      '| 人間承認待ち（`＠pending`） | なし |',
    );
  });

  it('ガード違反は理由と保護対象の差分を続けて書く', () => {
    const report = newReport({
      category: 'guard_violation',
      exitCode: 6,
      message: '保護対象の\nファイルが変更されています',
      guard: { ok: false, protectedDiff: ['e2e/a.ts', 'e2e/b.ts'] },
    });

    expect(rowOf(render(report), '改ざんガード')).toBe(
      '| 改ざんガード | 🚫 違反あり: 保護対象の ファイルが変更されています（`e2e/a.ts`, `e2e/b.ts`） |',
    );
  });
});

describe('renderQaReportMarkdown の実行エラー', () => {
  const blockAfterSummary = (markdown: string): string | undefined => markdown.split('\n\n')[2];

  it('実行不能のとき、冒頭の表の直後にコード・フェーズ・メッセージ・ログのパスを 1 段落で出す', () => {
    const report = newReport({
      category: 'app_setup_error',
      exitCode: 4,
      error: {
        phase: 'READINESS',
        code: 'readiness_timeout',
        message: 'API が起動しません\n  GET /health: 503\n',
        logPath: '.keel/qa-runs/x/api.log',
      },
    });

    expect(blockAfterSummary(render(report))).toBe(
      '> **実行エラー** `readiness_timeout`（フェーズ `READINESS`）: API が起動しません GET \\/health\\: 503（ログ: `.keel/qa-runs/x/api.log`）',
    );
  });

  it('ガード違反でも出し、ログのパスが無ければ省く', () => {
    const report = newReport({
      category: 'guard_violation',
      exitCode: 6,
      guard: { ok: false },
      error: { phase: 'GUARD', code: 'post_run_guard_failed', message: 'skip があります' },
    });

    expect(blockAfterSummary(render(report))).toBe(
      '> **実行エラー** `post_run_guard_failed`（フェーズ `GUARD`）: skip があります',
    );
  });

  it('メッセージ内の絶対パスも取り除く', () => {
    const report = newReport({
      category: 'infra_error',
      exitCode: 3,
      message: 'ENOENT: /home/tester/work/app/a.json /home/tester/.npmrc',
    });

    const block = blockAfterSummary(render(report));

    expect(block).toContain('npmrc');
    expect(block).not.toContain('/home/tester');
  });

  it.each([
    { label: '合格', report: newReport() },
    { label: 'テスト失敗', report: newReport({ cases: [FAILED_CASE], failures: [newFailure()] }) },
  ])('$label のときは出さない', ({ report }) => {
    expect(render(report)).not.toContain('実行エラー');
  });
});

describe('renderQaReportMarkdown の PR head との差', () => {
  const newCommits = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      sha: String(index + 10).padEnd(40, '0'),
      subject: `commit ${index + 1}`,
    }));

  it('差があるとき、表に件数を書き、表の直後にコミットを古い順に並べた注意書きを出す', () => {
    const markdown = render(
      newReport(),
      null,
      newTarget([
        { sha: '10f05e2000000000000000000000000000000000', subject: 'qa(clients.list): suite v1' },
        { sha: 'abc1234000000000000000000000000000000000', subject: 'fix(web): a|b を直す' },
      ]),
    );

    expect(rowOf(markdown, 'PR head との差')).toBe(
      '| PR head との差 | PR head より **2 コミット先**を検証（下記） |',
    );
    expect(markdown.split('\n\n')[2]).toBe(
      [
        '> ⚠️ この結果は PR #53 の head そのものではなく、その上に 2 コミットを積んだ `1111111` に対するものです。下のコミットが取り込まれるまで、この PR 単体には当てはまりません。',
        '>',
        '> - `10f05e2` qa\\(clients\\.list\\)\\: suite v1',
        '> - `abc1234` fix\\(web\\)\\: a\\|b を直す',
      ].join('\n'),
    );
  });

  it.each([
    { count: 20, listed: 20, rest: undefined },
    { count: 23, listed: 20, rest: '> - …ほか 3 件' },
  ])('$count 件のとき古い順に $listed 件だけ並べる', ({ count, listed, rest }) => {
    const lines = render(newReport(), null, newTarget(newCommits(count))).split('\n');

    expect(lines.filter((line) => line.startsWith('> - `'))).toHaveLength(listed);
    expect(lines).toContain('> - `1000000` commit 1');
    expect(lines.find((line) => line.startsWith('> - …'))).toBe(rest);
  });

  it('差が無ければ注意書きを出さず、対象 PR が分からなければ行も出さない', () => {
    expect(render(newReport(), null, TARGET)).not.toContain('⚠️');
    expect(rowOf(render(newReport()), 'PR head との差')).toBeUndefined();
  });

  const HEADING = '> ⚠️ **PR の head から、QA スイート（`e2e/qa/`）のテスト以外も変わっています';

  const newOther = (paths: readonly string[]): QaDelta => {
    const [first = '', ...rest] = paths;
    return {
      kind: 'other',
      reason: 'not_suite_file',
      paths: [QaFilePathSchema.parse(first), ...rest.map((path) => QaFilePathSchema.parse(path))],
    };
  };

  const renderDelta = (delta: QaDelta, report = newReport()): string =>
    render(report, null, newTarget(newCommits(1)), LOCAL_PATHS, delta);

  it('スイートのテスト以外も変わっていれば、変わったファイルを、コミットの注意書きの次に並べる', () => {
    const markdown = renderDelta(newOther(['apps/api/src/index.ts', 'e2e/qa/a|`b`.ts']));

    expect(markdown.split('\n\n')[3]).toBe(
      [
        `${HEADING}（2 件）。** この合否は、PR #53 だけの内容に対するものではありません。`,
        '>',
        '> - `apps/api/src/index.ts`',
        '> - `` e2e/qa/a|`b`.ts ``',
      ].join('\n'),
    );
  });

  it.each([
    { count: 20, listed: 20, rest: undefined },
    { count: 23, listed: 20, rest: '> - …ほか 3 件' },
  ])('変わったファイルが $count 件なら $listed 件だけ並べる', ({ count, listed, rest }) => {
    const paths = Array.from({ length: count }, (_, index) => `apps/a${index + 1}.ts`);
    const lines = renderDelta(newOther(paths)).split('\n');

    expect(lines.find((line) => line.startsWith(HEADING))).toContain(`（${count} 件）。**`);
    expect(lines.filter((line) => line.startsWith('> - `apps/'))).toHaveLength(listed);
    expect(lines.find((line) => line.startsWith('> - …'))).toBe(rest);
  });

  it('200 文字のパスはそのまま出し、201 文字のパスは 200 文字と … に縮める', () => {
    const lines = renderDelta(newOther(['a'.repeat(200), 'b'.repeat(201)])).split('\n');

    expect(lines).toContain(`> - \`${'a'.repeat(200)}\``);
    expect(lines).toContain(`> - \`${'b'.repeat(200)}…\``);
  });

  it('長いパスは縮め、本文が上限を超えても注意書きを残す', () => {
    const paths = Array.from({ length: 20 }, (_, index) => `apps/${index}/${'x'.repeat(4_000)}.ts`);
    const report = newReport({
      cases: Array.from({ length: 3_000 }, () => newCase()),
    });

    const markdown = renderDelta(newOther(paths), report);

    expect(markdown.length).toBeLessThanOrEqual(60_000);
    expect(markdown).toContain(HEADING);
    expect(markdown).toContain('> - `apps/19/xxx');
    expect(markdown).toContain('### 実施内容');
  });

  it('縮めた所でローカルのパスが途中まで残らないよう、伏せてから縮める', () => {
    const markdown = renderDelta(newOther([`${'x'.repeat(190)}/home/tester/work/app/a.ts`]));

    expect(markdown).toContain(HEADING);
    expect(markdown).not.toContain('/home/');
  });

  it.each([
    { kind: 'none' },
    { kind: 'suite' },
    { kind: 'other', reason: 'not_descendant' },
  ] as const)('差分が $kind で、変わったファイルが無ければ、何も足さない', (delta) => {
    expect(renderDelta(delta)).toBe(
      render(newReport(), null, newTarget(newCommits(1)), LOCAL_PATHS),
    );
  });
});

describe('renderQaReportMarkdown の権限マトリクスの網羅', () => {
  const HEADING = '### 権限マトリクスの網羅';
  const blockOf = (markdown: string): string =>
    markdown.slice(markdown.indexOf(HEADING), markdown.indexOf('<details><summary>全テストケース'));

  it('未実施・申告・宣言との不一致を、表と折りたたみで描画する', () => {
    const markdown = render(
      newReport({
        coverage: {
          ...COVERED,
          total: 5,
          untested: [ALLOW_ACCOUNTING, DENY_VIEWER, UNAUTHENTICATED],
          mismatched: [
            {
              obligation: CROSS_TENANT,
              observed: [
                { status: 200, testId: 'QA-clients.list-T01' },
                { status: 500, testId: null },
              ],
            },
          ],
        },
      }),
      newNotes({
        waivers: [
          { obligationId: UNAUTHENTICATED.id, verdict: 'ESCALATE', body: '' },
          {
            obligationId: ALLOW_ACCOUNTING.id,
            verdict: 'ASSUMPTION_MISSING',
            body: '- 理由: 削除の可否が決まっていない。',
          },
        ],
      }),
    );

    expect(rowOf(markdown, '権限マトリクス')).toBe(
      '| 権限マトリクス | 必須 5 件 / 宣言どおり 1 / 宣言と不一致 1 / 未実施 3 |',
    );
    expect(blockOf(markdown)).toBe(
      [
        HEADING,
        '',
        'Feature Map の宣言（API ごとの許可ロール）から導出した必須ケースを、実行中の API 観測と突き合わせた結果。',
        '',
        '**未実施（3 件）** — スイートが試していない組み合わせ',
        '',
        '| 種別 | API | 操作者 | 宣言上の期待 | 判定案 |',
        '|---|---|---|---|---|',
        '| ロール許可 | `DELETE /api/clients/{id}` | accounting | 2xx | ASSUMPTION\\_MISSING |',
        '| ロール拒否 | `DELETE /api/clients/{id}` | viewer | 403 `PERMISSION_DENIED` | （未記入） |',
        '| 未認証 | `DELETE /api/clients/{id}` | 未認証 | 401 `UNAUTHENTICATED` | ESCALATE |',
        '',
        '<details><summary>未実施の申告（2 件）</summary>',
        '',
        '**`role_allow:DELETE /api/clients/{id}:accounting`** — ASSUMPTION\\_MISSING',
        '',
        '> - 理由: 削除の可否が決まっていない。',
        '',
        '**`unauthenticated:DELETE /api/clients/{id}`** — ESCALATE',
        '',
        '</details>',
        '',
        '**宣言と不一致（1 件）** — 試したが、宣言どおりの応答が 1 回も観測されなかった組み合わせ',
        '',
        '| 種別 | API | 操作者 | 宣言上の期待 | 観測 |',
        '|---|---|---|---|---|',
        '| 他テナント | `DELETE /api/clients/{id}` | 他テナント | 404 `NOT_FOUND` | 200（QA\\-clients\\.list\\-T01）, 500 |',
        '',
        '',
      ].join('\n'),
    );
  });

  it('申告も不一致も無ければ、その折りたたみと表を出さない', () => {
    const block = blockOf(
      render(newReport({ coverage: { ...COVERED, total: 2, untested: [DENY_VIEWER] } })),
    );

    expect(block).toContain('**未実施（1 件）**');
    expect(block).not.toContain('未実施の申告');
    expect(block).not.toContain('宣言と不一致');
  });

  it('全件が宣言どおりなら節を出さない', () => {
    const markdown = render(newReport());

    expect(rowOf(markdown, '権限マトリクス')).toBe(
      '| 権限マトリクス | 必須 1 件 / 宣言どおり 1 / 宣言と不一致 0 / 未実施 0 |',
    );
    expect(markdown).not.toContain(HEADING);
  });

  it('観測を読めなかったテストがあれば、他が宣言どおりでも件数と理由の表を出す', () => {
    const markdown = render(newReport({ coverage: { ...COVERED, unreadable: UNREADABLE } }));

    expect(rowOf(markdown, '権限マトリクス')).toBe(
      '| 権限マトリクス | 必須 1 件 / 宣言どおり 1 / 宣言と不一致 0 / 未実施 0 / 観測を読めないテスト 2 件 |',
    );
    expect(blockOf(markdown)).toBe(
      [
        HEADING,
        '',
        'Feature Map の宣言（API ごとの許可ロール）から導出した必須ケースを、実行中の API 観測と突き合わせた結果。',
        '',
        '**観測を読めなかったテスト（2 件）** — このテストの API 呼び出しは網羅の判定に入っていない',
        '',
        '| テスト | 理由 |',
        '|---|---|',
        '| QA\\-clients\\.list\\-H01 | `invalid_json` |',
        `| ${ESCAPED_SPEC}\\:80\\:＠octocat の\\|題名 | \`schema_mismatch\` |`,
        '',
        '',
      ].join('\n'),
    );
  });

  it('判定できなかったときは理由を 1 行で書き、申告は描画しない', () => {
    const markdown = render(
      newReport({ coverage: UNAVAILABLE }),
      newNotes({
        waivers: [{ obligationId: DENY_VIEWER.id, verdict: 'ESCALATE', body: '申告の本文' }],
      }),
    );

    expect(rowOf(markdown, '権限マトリクス')).toBe(
      '| 権限マトリクス | 判定できず（featuremap\\_unavailable） |',
    );
    expect(sectionOf(markdown, HEADING)).toBe(
      '網羅を判定できなかった（featuremap\\_unavailable）: Feature Map を 抽出できません',
    );
    expect(markdown).not.toContain('申告の本文');
  });
});

describe('renderQaReportMarkdown の実施内容', () => {
  it('featureId 昇順にカテゴリ別件数と失敗数を集計し、規約外は 1 行にまとめる', () => {
    const unparsed = {
      testId: `${SPEC}:80`,
      title: '取引先を登録できる',
      featureId: null,
      category: null,
      oracle: null,
      oracleKind: null,
      expectation: null,
    };
    const markdown = render(
      newReport({
        cases: [
          newCase({ ...unparsed, line: 80 }),
          newCase({ ...unparsed, line: 81, status: 'failed' }),
          newCase({ featureId: 'invoices.new', category: 'C' }),
          newCase(),
          newCase({ category: 'V' }),
          FAILED_CASE,
        ],
      }),
    );

    expect(sectionOf(markdown, '### 実施内容（カテゴリ別件数）').split('\n')).toEqual([
      '| featureId | H 正常系 | V 検証 | B 境界値 | R 権限 | T テナント越え | S 状態遷移 | C 競合・発散 | G 仕様ギャップ | 計 | 失敗 |',
      '|---|---|---|---|---|---|---|---|---|---|---|',
      '| clients\\.list | 1 | 1 | 0 | 1 | 0 | 0 | 0 | 0 | 3 | 1 |',
      '| invoices\\.new | 0 | 0 | 0 | 0 | 0 | 0 | 1 | 0 | 1 | 0 |',
      '| （タイトル規約外） | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | 1 |',
    ]);
  });

  it('該当データの無い節は出さず、冒頭の表と実施内容だけは常に出す', () => {
    const markdown = render(
      newReport({
        category: 'infra_error',
        exitCode: 3,
        guard: { qaSha: null },
        phases: [],
        cases: [],
      }),
    );

    expect(markdown.match(/^#+ .*$/gm)).toEqual([
      '## keel QA — ❔ 実行不能（infra\\_error）',
      '### 実施内容（カテゴリ別件数）',
    ]);
    expect(markdown).not.toContain('<details>');
  });
});

describe('renderQaReportMarkdown の失敗', () => {
  const failedReport = newReport({
    cases: [newCase(), FAILED_CASE],
    failures: [
      newFailure({
        artifacts: { trace: 'out/trace.zip', screenshots: ['out/1.png', 'out/2.png'] },
      }),
    ],
  });
  const notes = newNotes({
    entries: [
      { testId: 'QA-clients.list-R03', verdict: 'BUG', body: '- 期待: 403\n- 実際: 201 が返った' },
    ],
  });

  it('判定案・期待挙動・notes の本文・証跡・エラーメッセージを固定の順で描画する', () => {
    const markdown = render(failedReport, notes);

    expect(markdown).toContain(
      [
        '### 失敗（1 件）',
        '',
        '#### QA\\-clients\\.list\\-R03 — `assertion_failed`',
        '',
        '- 判定案: **BUG**',
        '- oracle: `B2B:error-order-401-403-400-404`',
        '- 期待挙動: viewer は取引先を登録できない',
        '',
        '> - 期待: 403',
        '> - 実際: 201 が返った',
        '',
        `- 再現コマンド: \`keel qa run --spec ${SPEC}:42\``,
        '- 証跡: trace `out/trace.zip` / screenshot `out/1.png` / screenshot `out/2.png`',
        '- fingerprint: `sha1:0123456789ab`',
        '',
        '<details><summary>エラーメッセージ</summary>',
        '',
        '```text',
        'Error: expect(received).toBe(expected)',
        '```',
        '',
        '</details>',
      ].join('\n'),
    );
  });

  it.each([
    { label: 'notes が無い', value: null },
    { label: 'notes に該当の見出しが無い', value: newNotes({ preface: '所見' }) },
  ])('$label 失敗は判定案を（未記入）とする', ({ value }) => {
    expect(render(failedReport, value)).toContain('- 判定案: （未記入）\n- oracle:');
  });

  it('証跡・oracle・期待挙動が無い行は省略する', () => {
    const markdown = render(
      newReport({ cases: [], failures: [newFailure({ testId: '規約外の題名', oracle: null })] }),
    );

    expect(markdown).toContain('#### 規約外の題名 — `assertion_failed`');
    expect(markdown).not.toContain('- 証跡:');
    expect(markdown).not.toContain('- oracle:');
    expect(markdown).not.toContain('- 期待挙動:');
  });

  it('testId が一致しなくても file と line で cases と突き合わせ、別ファイルの同じ行は使わない', () => {
    const markdown = render(
      newReport({
        cases: [
          newCase({ file: 'e2e/qa/a.qa.spec.ts', line: 42, expectation: '別ファイルの期待挙動' }),
          FAILED_CASE,
        ],
        failures: [newFailure({ testId: '題名そのもの' })],
      }),
    );

    expect(markdown).toContain('- 期待挙動: viewer は取引先を登録できない');
    expect(markdown).not.toContain('- 期待挙動: 別ファイルの期待挙動');
  });

  it('同じ行から生成された複数のケースは testId が一致するものを優先する', () => {
    const markdown = render(
      newReport({
        cases: [
          newCase({ testId: 'QA-clients.list-R02', line: 42, expectation: 'member の期待挙動' }),
          FAILED_CASE,
        ],
        failures: [newFailure()],
      }),
    );

    expect(markdown).toContain('- 期待挙動: viewer は取引先を登録できない\n');
  });

  it('同じ行・同じ testId で期待挙動が異なる失敗ケースは併記し、成功したケースは含めない', () => {
    const markdown = render(
      newReport({
        cases: [
          { ...FAILED_CASE, expectation: 'viewer は登録できない' },
          { ...FAILED_CASE, expectation: 'guest は登録できない' },
          { ...FAILED_CASE, expectation: 'admin は登録できる', status: 'passed' },
        ],
        failures: [newFailure(), newFailure()],
      }),
    );

    expect(markdown).toContain('- 期待挙動: viewer は登録できない / guest は登録できない\n');
  });

  it('testId が一致したケースに期待挙動が無ければ、同じ行の別のケースの期待挙動は使わない', () => {
    const markdown = render(
      newReport({
        cases: [
          { ...FAILED_CASE, expectation: null },
          { ...FAILED_CASE, testId: 'QA-clients.list-R02', expectation: 'member の期待挙動' },
        ],
        failures: [newFailure()],
      }),
    );

    expect(markdown).not.toContain('- 期待挙動: ');
  });

  it('testId が一致しなければ、同じ行の失敗ケースの期待挙動を現れた順に重複なく並べる', () => {
    const markdown = render(
      newReport({
        cases: ['乙', '甲', '乙'].map((expectation, index) => ({
          ...FAILED_CASE,
          testId: `QA-a-R0${index}`,
          expectation,
        })),
        failures: [newFailure({ testId: 'x' }), newFailure({ testId: 'y' })],
      }),
    );

    expect(markdown.match(/^- 期待挙動: .*$/gm)).toEqual([
      '- 期待挙動: 乙 / 甲',
      '- 期待挙動: 乙 / 甲',
    ]);
  });

  it('エラーメッセージを 1,500 文字で切り、超えない場合はそのまま載せる', () => {
    const renderMessage = (message: string): string =>
      render(newReport({ cases: [FAILED_CASE], failures: [newFailure({ message })] }));

    expect(renderMessage('x'.repeat(1500))).toContain(`\n${'x'.repeat(1500)}\n`);
    expect(renderMessage('x'.repeat(1501))).toContain(`\n${'x'.repeat(1500)}…\n`);
  });

  it('エラーメッセージ内のコードフェンスより長いフェンスで囲む', () => {
    const markdown = render(
      newReport({ cases: [FAILED_CASE], failures: [newFailure({ message: '```\nabc\n```' })] }),
    );

    expect(markdown).toContain('````text\n```\nabc\n```\n````');
  });
});

describe('renderQaReportMarkdown の一覧', () => {
  it('Assumption ごとに接頭辞なし（番号順）→接頭辞文字列順→同接頭辞内番号順で testId を重複なく集める', () => {
    const markdown = render(
      newReport({
        cases: [
          newCase({ testId: 'QA-a-T02', pending: ['W3-A12', 'P2A1-A10', 'A10', 'A3'] }),
          newCase({ testId: 'QA-a-R05', pending: ['P2A1-A2', 'A3', 'W3-A2'] }),
          newCase({ testId: 'QA-a-R05', pending: ['A3'] }),
        ],
        tests: { pending: ['A3', 'A10', 'P2A1-A2', 'P2A1-A10', 'W3-A2', 'W3-A12'] },
      }),
    );

    expect(sectionOf(markdown, '### 人間承認待ち（`＠pending`）').split('\n')).toEqual([
      '- A3: QA\\-a\\-T02, QA\\-a\\-R05',
      '- A10: QA\\-a\\-T02',
      '- P2A1\\-A2: QA\\-a\\-R05',
      '- P2A1\\-A10: QA\\-a\\-T02',
      '- W3\\-A2: QA\\-a\\-R05',
      '- W3\\-A12: QA\\-a\\-T02',
    ]);
  });

  it('タイトル規約違反を表にし、縦棒と改行をエスケープする', () => {
    const markdown = render(
      newReport({
        tests: {
          titleWarnings: [
            { file: SPEC, line: 12, title: 'a|b\nc', reason: 'malformed_title' },
            {
              file: SPEC,
              line: 20,
              title: '[QA-clients.list-R01][A4] 検証 @pending:a4',
              reason: 'invalid_pending',
            },
          ],
        },
      }),
    );

    expect(sectionOf(markdown, '### タイトル規約違反（2 件）').split('\n')).toEqual([
      '| ファイル | 行 | 理由 | タイトル |',
      '|---|---|---|---|',
      `| ${ESCAPED_SPEC} | 12 | \`malformed_title\` | a\\|b c |`,
      `| ${ESCAPED_SPEC} | 20 | \`invalid_pending\` | \\[QA\\-clients\\.list\\-R01\\]\\[A4\\] 検証 ＠pending\\:a4 |`,
    ]);
  });

  it('全テストケースの結果と所要時間を書式どおりに描画する', () => {
    const markdown = render(
      newReport({
        cases: [
          newCase({ oracle: 'SPEC:"a|b"', durationMs: 999 }),
          newCase({ status: 'failed', durationMs: 1000 }),
          newCase({ status: 'skipped', durationMs: 61_240 }),
          newCase({ status: 'not_run', durationMs: null, oracle: null, expectation: null }),
        ],
      }),
    );

    expect(markdown).toContain(
      [
        '<details><summary>全テストケース（4 件）</summary>',
        '',
        '| ID | 結果 | oracle | 期待挙動 | 所要 |',
        '|---|---|---|---|---|',
        '| QA\\-clients\\.list\\-H01 | ✅ | `SPEC:"a\\|b"` | 一覧に 20 件表示される | 999ms |',
        '| QA\\-clients\\.list\\-H01 | ❌ | `SPEC:"一覧が見られること"` | 一覧に 20 件表示される | 1.0s |',
        '| QA\\-clients\\.list\\-H01 | ⏭ | `SPEC:"一覧が見られること"` | 一覧に 20 件表示される | 61.2s |',
        '| QA\\-clients\\.list\\-H01 | ➖ | - | - | - |',
        '',
        '</details>',
      ].join('\n'),
    );
  });

  it('期待挙動に残る @pending タグを GitHub のメンションにならない形で描画する', () => {
    const markdown = render(
      newReport({ cases: [newCase({ expectation: '切り捨てる @pending:A3', pending: ['A3'] })] }),
    );

    expect(markdown).toContain('| 切り捨てる ＠pending\\:A3 |');
  });

  it('フェーズ・所見・再現を最後に固定の順で描画する', () => {
    const markdown = render(
      newReport({
        phases: [
          { name: 'PREFLIGHT', ok: true, durationMs: 29 },
          { name: 'TEST', ok: false, durationMs: 2500 },
        ],
      }),
      newNotes({ preface: '所見の 1 行目\n\n- 箇条書き | そのまま' }),
    );

    expect(markdown.slice(markdown.indexOf('<details><summary>フェーズ'))).toBe(
      [
        '<details><summary>フェーズ</summary>',
        '',
        '| フェーズ | 結果 | 所要 |',
        '|---|---|---|',
        '| PREFLIGHT | ✅ | 29ms |',
        '| TEST | ❌ | 2.5s |',
        '',
        '</details>',
        '',
        '### QA Agent 所見',
        '',
        '> 所見の 1 行目',
        '>',
        '> - 箇条書き | そのまま',
        '',
        '### 再現',
        '',
        `\`pnpm exec keel qa run --json --qa-sha ${QA_SHA}\`（コミット \`${SHA}\` 上で実行）`,
        '',
      ].join('\n'),
    );
  });
});

const newHostileReport = (text: string, evidence: string): QaRunReport =>
  newReport({
    category: 'guard_violation',
    exitCode: 6,
    message: text,
    error: { logPath: text },
    git: { sha: text, dirty: false },
    guard: { ok: false, protectedDiff: [text] },
    cases: [
      { ...FAILED_CASE, testId: text, featureId: text, oracle: evidence, expectation: text },
      { ...FAILED_CASE, testId: text, expectation: null, pending: ['A3'] },
    ],
    failures: [
      newFailure({
        testId: text,
        oracle: evidence,
        message: text,
        artifacts: { trace: evidence, screenshots: [text, 'a`<details>b'] },
        reproduce: text,
      }),
    ],
    tests: {
      pending: ['A3'],
      titleWarnings: [{ file: text, line: 1, title: text, reason: 'malformed_title' }],
    },
    coverage: {
      status: 'evaluated',
      total: 2,
      covered: [],
      untested: [{ ...DENY_VIEWER, id: text, role: text, route: text }],
      mismatched: [
        {
          obligation: { ...ALLOW_ACCOUNTING, role: text, route: text },
          observed: [{ status: 200, testId: text }],
        },
      ],
      unreadable: [
        { caseKey: text, testId: text, reason: 'invalid_json' },
        { caseKey: text, testId: null, reason: 'schema_mismatch' },
      ],
    },
  });

const renderHostile = (
  text: string,
  localPaths: QaLocalPaths = LOCAL_PATHS,
  evidence: string = text,
): string =>
  render(
    newHostileReport(text, evidence),
    newNotes({
      preface: text,
      entries: [{ testId: text, verdict: 'BUG', body: text }],
      waivers: [{ obligationId: text, verdict: 'ESCALATE', body: text }],
    }),
    newTarget([{ sha: SHA, subject: text }]),
    localPaths,
  );

const renderUnavailable = (message: string): string =>
  render(newReport({ coverage: { ...UNAVAILABLE, message } }));

describe('renderQaReportMarkdown のメンションの無効化', () => {
  it('戻り値を、@ を含まないことを検査したブランド付きの型にする', () => {
    expectTypeOf(renderQaReportMarkdown).returns.toEqualTypeOf<QaReportMarkdown>();
    expectTypeOf<string>().not.toMatchTypeOf<QaReportMarkdown>();
  });

  it.each([
    '@octocat',
    '&#64;octocat',
    '&#64octocat',
    '&#00064;octocat',
    '&#0000000064;octocat',
    '&#x40;octocat',
    '&#x40octocat',
    '&#X40;octocat',
    '&#x00040;octocat',
    '&commat;octocat',
  ])('%s は、notes では全角の ＠ にし、どの欄に入れても残さない', (text) => {
    expect(QaReportMarkdownSchema.safeParse(text).success).toBe(false);
    expect(render(newReport(), newNotes({ preface: `所見 ${text} さん` }))).toContain(
      '\n> 所見 ＠octocat さん\n',
    );
    expect(renderHostile(text)).toContain('＠octocat');
    expect(renderUnavailable(text)).toContain('octocat');
  });

  it.each(['&#640;', '&#0641;', '&#x40a;', '&#x40F;', '&#65;', '&commat', '＠octocat'])(
    '@ を表さない %s は変えない',
    (text) => {
      expect(QaReportMarkdownSchema.safeParse(text).success).toBe(true);
      expect(render(newReport(), newNotes({ preface: text }))).toContain(`\n> ${text}\n`);
    },
  );

  it.each([
    { label: '行をまたぐ 3 連バッククォート', text: 'a ```\n``` @octocat ```' },
    { label: '行をまたいで対になる 3 連バッククォート', text: 'foo ```bar\nbaz ```@octocat```' },
    { label: '属性の中の >', text: 'x <a title=">`">x</a> @octocat `y`' },
    { label: 'コメントの中の >', text: 'x <!-- > ` --> @octocat `y`' },
    { label: 'リンクの題名の中の )', text: '[a](/u ")`") @octocat `y`' },
    { label: 'リンクの URL の中の括弧', text: '[a](/u(x) "`") @octocat `y`' },
    { label: '山括弧の URL の中の )', text: '[a](<http://example.com/)`>) @octocat `y`' },
    { label: '- の水平線の後の字下げ', text: '- - -\n  text\n    ~~~\n    @octocat\n    ~~~' },
    { label: '* の水平線の後の字下げ', text: '* * *\n  text\n    ~~~\n    @octocat\n    ~~~' },
    { label: 'エスケープした @', text: '\\@octocat' },
  ])('$labelがあっても、どの欄にも @ を残さない', ({ text }) => {
    expect(renderHostile(text)).toContain('＠octocat');
    expect(renderUnavailable(text)).toContain('＠octocat');
  });
});

describe('renderQaReportMarkdown の 1 行の文字', () => {
  const SYMBOLS = '!"#$%&\'()*+,-./:;<=>?[\\]^_`{|}~';
  const ESCAPED =
    '\\!\\"\\#\\$\\%\\&\\\'\\(\\)\\*\\+\\,\\-\\.\\/\\:\\;\\<\\=\\>\\?\\[\\\\\\]\\^\\_\\`\\{\\|\\}\\~';

  it('生の文字列は、行にも表のセルにも置けない型にする', () => {
    expectTypeOf<string>().not.toMatchTypeOf<QaMarkdownInline>();
    expectTypeOf<string>().not.toMatchTypeOf<QaMarkdownBlock>();
    expectTypeOf<QaMarkdownBlock>().not.toMatchTypeOf<QaMarkdownInline>();
    expectTypeOf<QaMarkdownInline>().toMatchTypeOf<QaMarkdownBlock>();
  });

  it('@ 以外の ASCII の記号を、置く場所によらず、すべて \\ でエスケープする', () => {
    const markdown = renderHostile(`x${SYMBOLS}@`);
    const text = `x${ESCAPED}＠`;

    [
      `\n#### ${text} — \``,
      `\n- 期待挙動: ${text}\n`,
      `\n- A3: ${text}\n`,
      `\n> - \`1111111\` ${text}\n`,
      `（フェーズ \`TEST\`）: ${text}（ログ: `,
      `\n| 改ざんガード | 🚫 違反あり: ${text}（`,
      `\n| ${text} | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 1 | 1 |\n`,
      `\n| ${text} | 1 | \`malformed_title\` | ${text} |\n`,
      `\n| ${text} | \`invalid_json\` |\n| ${text} | \`schema_mismatch\` |\n`,
      `| 200（${text}） |\n`,
      `| ${text} | 403 \`PERMISSION_DENIED\` | ESCALATE |\n`,
      `\n| ${text} | ❌ | `,
    ].forEach((fragment) => {
      expect(markdown).toContain(fragment);
    });
    expect(renderUnavailable(`x${SYMBOLS}@`)).toContain(`: ${text}\n`);
  });

  it.each(['\n', '\r\n', '\r', '  \r\n \n '])(
    '改行 %j を空白 1 つにし、前後の空白を除く',
    (newline) => {
      const subject = ` ${newline}# a${newline}~~~${newline}b${newline}`;

      expect(render(newReport(), null, newTarget([{ sha: SHA, subject }]))).toContain(
        '\n> - `1111111` \\# a \\~\\~\\~ b\n',
      );
    },
  );

  it('エスケープする前にローカルパスを伏せ、エスケープを外しても表記が残らない', () => {
    const text = 'at /home/tester/work/app/a-b.ts /home/tester/.npmrc';
    const unescaped = [renderHostile(text), renderUnavailable(text)]
      .join('\n')
      .replace(/\\([!-/:-?[-`{-~])/g, '$1');

    expect(unescaped).toContain('a-b.ts');
    expect(unescaped).not.toContain('/home/tester');
  });
});

describe('renderQaReportMarkdown のコードスパン', () => {
  const renderEvidence = (oracle: string, trace: string, screenshots: readonly string[]): string =>
    render(
      newReport({
        cases: [{ ...FAILED_CASE, oracle }],
        failures: [newFailure({ oracle, artifacts: { trace, screenshots } })],
      }),
    );

  it('空文字は、後ろのコードスパンを巻き込まないように、（空）と書く', () => {
    const markdown = renderEvidence('', '', ['a`<details>`b', '']);

    expect(markdown).toContain('\n- oracle: （空）\n');
    expect(markdown).toContain(
      '\n- 証跡: trace （空） / screenshot `` a`<details>`b `` / screenshot （空）\n',
    );
    expect(markdown).toContain('\n| QA\\-clients\\.list\\-R03 | ❌ | （空） | ');
  });

  it.each([' ', '\n', ' \r\n '])('空白だけの %j は、空白 1 つのコードスパンにする', (text) => {
    const markdown = renderEvidence(text, text, []);

    expect(markdown).toContain('\n- oracle: ` `\n');
    expect(markdown).toContain('\n- 証跡: trace ` `\n');
  });
});

describe('renderQaReportMarkdown の改行と縦棒の変換', () => {
  const renderOracle = (oracle: string): string =>
    render(
      newReport({
        cases: [{ ...FAILED_CASE, oracle, expectation: oracle }],
        failures: [newFailure({ oracle })],
      }),
    );

  it.each([
    { text: 'a\nb', line: 'a b' },
    { text: 'a\r\nb', line: 'a b' },
    { text: 'a\rb', line: 'a b' },
    { text: 'a \t\n \t b', line: 'a b' },
    { text: 'a\n\n\r\n\nb', line: 'a b' },
    { text: 'a\n  \n\t\nb', line: 'a b' },
    { text: 'a\nb\nc', line: 'a b c' },
    { text: '\n a', line: ' a' },
    { text: 'a \n', line: 'a ' },
    { text: ' \n a \n ', line: ' a ' },
    { text: '  a  b  ', line: '  a  b  ' },
    { text: '  a \n b  ', line: '  a b  ' },
    { text: 'a\t\tb', line: 'a\t\tb' },
  ])('$text の改行を、前後の空白ごと空白 1 つにし、ほかの空白は変えない', ({ text, line }) => {
    const markdown = renderOracle(text);

    expect(markdown).toContain(`\n- oracle: \`${line}\`\n`);
    expect(markdown).toContain(`\n- 期待挙動: ${line.trim()}\n`);
  });

  it.each([
    { text: 'a|b', cell: 'a\\|b' },
    { text: 'a\\|b', cell: 'a\\|b' },
    { text: 'a\\\\|b', cell: 'a\\\\\\|b' },
    { text: 'a\\\\\\|b', cell: 'a\\\\\\|b' },
    { text: '|a||b|', cell: '\\|a\\|\\|b\\|' },
    { text: '$1\\\\a', cell: '$1\\\\a' },
  ])('表のセルの $text は、縦棒の前の \\ を奇数個にし、ほかは変えない', ({ text, cell }) => {
    const markdown = renderOracle(text);

    expect(markdown).toContain(` | ❌ | \`${cell}\` | `);
    expect(markdown).toContain(`\n- oracle: \`${text}\`\n`);
  });
});

describe('renderQaReportMarkdown の notes の引用', () => {
  const LINES = [
    '```ts',
    'const x = <T>() => 1;',
    '',
    '<!-- 閉じていない',
    '~~~',
    '<details><summary>x</summary>',
    '    @octocat',
    '- | ` |',
  ];
  const QUOTED = [
    '> ```ts',
    '> const x = ＜T>() => 1;',
    '>',
    '> ＜!-- 閉じていない',
    '> ~~~',
    '> ＜details>＜summary>x＜/summary>',
    '>     ＠octocat',
    '> - | ` |',
  ];

  it('前文・判定案の本文・申告の本文を、すべての行に > を付け、前後に空行を置いて載せる', () => {
    const body = LINES.join('\n');
    const markdown = render(
      newReport({
        cases: [FAILED_CASE],
        failures: [newFailure()],
        coverage: { ...COVERED, total: 2, untested: [DENY_VIEWER] },
      }),
      newNotes({
        preface: body,
        entries: [{ testId: 'QA-clients.list-R03', verdict: 'BUG', body }],
        waivers: [{ obligationId: DENY_VIEWER.id, verdict: 'ESCALATE', body }],
      }),
    );

    expect(markdown).toContain(['### QA Agent 所見', '', ...QUOTED, '', '### 再現'].join('\n'));
    expect(markdown).toContain(
      ['- 期待挙動: viewer は取引先を登録できない', '', ...QUOTED, '', '- 再現コマンド: '].join(
        '\n',
      ),
    );
    expect(markdown).toContain(['— ESCALATE', '', ...QUOTED, '', '</details>'].join('\n'));
  });

  it('空の本文は、引用の記号も出さない', () => {
    const markdown = render(
      newReport({
        cases: [FAILED_CASE],
        failures: [newFailure()],
        coverage: { ...COVERED, total: 2, untested: [DENY_VIEWER] },
      }),
      newNotes({
        entries: [{ testId: 'QA-clients.list-R03', verdict: 'BUG', body: '' }],
        waivers: [{ obligationId: DENY_VIEWER.id, verdict: 'ESCALATE', body: '' }],
      }),
    );

    expect(markdown).not.toMatch(/^>/m);
    expect(markdown).not.toContain('### QA Agent 所見');
    expect(markdown).toContain('— ESCALATE\n\n</details>');
  });

  it('改行に CR を含む文字列は、notes の本文の型にできない', () => {
    expect(QaNoteTextSchema.safeParse('a\r# b').success).toBe(false);
    expect(QaNoteTextSchema.safeParse('a\r\nb').success).toBe(false);
    expect(QaNoteTextSchema.safeParse('a\nb').success).toBe(true);
  });
});

describe('renderQaReportMarkdown のローカルパスの秘匿', () => {
  const PROJECT = '/home/tester/work/app';

  it('失敗のメッセージ・notes・証跡・ガードの理由のどこにあっても絶対パスを残さない', () => {
    const report = newReport({
      cases: [FAILED_CASE],
      category: 'guard_violation',
      message: `${PROJECT}/keel.config.json が変更されています`,
      guard: { ok: false },
      coverage: { ...COVERED, total: 2, untested: [ALLOW_ACCOUNTING] },
      failures: [
        newFailure({
          message: `Error: x\n    at ${PROJECT}/${SPEC}:30:51\n    at /home/tester/work/keel/packages/e2e/dist/index.js:1:2`,
          artifacts: { trace: `${PROJECT}/trace.zip`, screenshots: [] },
        }),
      ],
    });
    const markdown = render(
      report,
      newNotes({
        preface: `${PROJECT}/a.ts を確認した`,
        entries: [
          { testId: 'QA-clients.list-R03', verdict: 'BUG', body: `- 実際: ${PROJECT}/b.ts` },
        ],
        waivers: [
          {
            obligationId: ALLOW_ACCOUNTING.id,
            verdict: 'ESCALATE',
            body: `- 理由: ${PROJECT}/c.ts`,
          },
        ],
      }),
      newTarget([{ sha: SHA, subject: `fix: ${PROJECT}/d.ts を直す` }]),
    );

    expect(markdown).not.toContain('/home/tester');
    ['30:51', 'index.js:1:2', 'trace.zip', 'a.ts', 'b.ts', 'c.ts', 'd\\.ts'].forEach((rest) => {
      expect(markdown).toContain(rest);
    });
  });

  it('@ で始まるディレクトリの下のプロジェクトでも、メンションの無効化より先に伏せる', () => {
    const file = '/var/ci/@org/app/keel.config.json';
    const cases = [{ ...FAILED_CASE, testId: `${file}#id`, expectation: `${file}#expectation` }];
    const localPaths = QaLocalPathsSchema.parse({
      projects: ['/var/ci/@org/app'],
      homes: ['/home/@tester'],
    });
    const renderReport = (report: QaRunReport): string =>
      render(
        report,
        newNotes({ preface: `${file}#preface` }),
        newTarget([{ sha: SHA, subject: `fix: ${file}#subject /home/@tester/b.ts` }]),
        localPaths,
      );
    const markdown = [
      newReport({ category: 'infra_error', message: `ENOENT: ${file}#error` }),
      newReport({
        category: 'guard_violation',
        message: `${file}#guard`,
        guard: { ok: false },
        cases,
        failures: [newFailure({ testId: `${file}#id` })],
        tests: {
          titleWarnings: [
            { file: SPEC, line: 1, title: `${file}#title`, reason: 'malformed_title' },
          ],
        },
        coverage: {
          ...COVERED,
          unreadable: [{ caseKey: `${file}#case`, testId: null, reason: 'invalid_json' }],
        },
      }),
      newReport({ coverage: { ...UNAVAILABLE, message: `ENOENT: ${file}#coverage` } }),
    ]
      .map(renderReport)
      .join('\n');

    expect(markdown).not.toContain('/var/ci');
    expect(markdown).not.toContain('/home/');
    expect(markdown).toContain('keel.config.json#preface');
    'id expectation subject error guard title case coverage'.split(' ').forEach((label) => {
      expect(markdown).toContain(`keel\\.config\\.json\\#${label}`);
    });
    expect(markdown).toContain('b\\.ts');
  });

  it.each([
    { label: 'ホームに @', projects: [], homes: ['/srv/user@corp.example.com'] },
    { label: 'プロジェクトに @', projects: ['/srv/@org/app'], homes: [] },
    { label: 'ホームに |', projects: [], homes: ['/srv/a|b'] },
    { label: 'プロジェクトに |', projects: ['/srv/a|b/app'], homes: [] },
  ])('$labelを含むパスは、どの欄に入れても、変換した形でも断片でも残さない', (paths) => {
    const localPaths = QaLocalPathsSchema.parse({ projects: paths.projects, homes: paths.homes });
    const markdown = [...paths.projects, ...paths.homes]
      .map((path) => renderHostile(`${path}/trace.zip`, localPaths))
      .join('\n');

    expect(markdown).toContain('trace.zip');
    expect(markdown).not.toContain('/srv');
    expect(markerOf(markdown)).not.toMatch(/srv|user|corp|example|org|app/);
  });

  it.each([
    '/home/alice/work/secret-app/a.ts',
    '/home/alice/work/secret-app',
    '/home/alice/.npmrc',
    '/srv/user@corp.example.com/trace.zip',
    '/srv/@org/app/trace.zip',
    'x /home/alice/a /srv/@org/app/b',
  ])('git.sha が %s でも、1 行目のマーカーにパスの成分を残さない', (sha) => {
    const localPaths = QaLocalPathsSchema.parse({
      projects: ['/home/alice/work/secret-app', '/srv/@org/app'],
      homes: ['/home/alice', '/srv/user@corp.example.com'],
    });
    const markdown = render(newReport({ git: { sha, dirty: false } }), null, TARGET, localPaths);

    expect(markerOf(markdown)).toMatch(
      /^<!-- keel-qa run=\S+ tested=\S+ qa-sha=\S+ pr-head=\S+ -->$/,
    );
    expect(markerOf(markdown)).not.toMatch(/home|alice|work|secret|srv|user|corp|example|org|app/);
  });

  it('全角の ＠ を含むパスは、@ を置き換えた後で初めて一致する表記も残さない', () => {
    const localPaths = QaLocalPathsSchema.parse({ projects: ['/srv/＠org/app'], homes: [] });

    ['/srv/＠org/app/trace.zip', '/srv/@org/app/trace.zip'].forEach((text) => {
      const markdown = renderHostile(text, localPaths);

      expect(markdown).toContain('trace.zip');
      expect(markdown).not.toContain('/srv/＠org/app');
    });
  });

  it.each([1, 10, 14, 20, 30])(
    '1,500 文字の切り詰め位置から %i 文字前に始まるパスも断片を残さない',
    (offset) => {
      const message = `${'x'.repeat(1499 - offset)} ${PROJECT}/${SPEC}:30:51`;

      expect(
        render(newReport({ cases: [FAILED_CASE], failures: [newFailure({ message })] })),
      ).not.toContain('/hom');
    },
  );
});

describe('renderQaReportMarkdown の文字数上限', () => {
  const MAX_LENGTH = 60_000;
  const newCases = (count: number, width: number) =>
    Array.from({ length: count }, (_, index) =>
      newCase({ line: index + 1, expectation: 'x'.repeat(width) }),
    );
  const newFailures = (count: number, messageLength: number) =>
    Array.from({ length: count }, (_, index) =>
      newFailure({
        testId: `QA-clients.list-R${index}`,
        line: 1000 + index,
        message: 'm'.repeat(messageLength),
      }),
    );
  const noticeOf = (markdown: string): string | undefined =>
    markdown.split('\n').find((line) => line.startsWith('> 60,000 文字'));
  const caseRowsOf = (markdown: string): number =>
    markdown.split('\n').filter((line) => line.startsWith('| QA\\-clients\\.list\\-H01 |')).length;

  it('上限に収まる場合は何も削らず、省略の注記も出さない', () => {
    const markdown = render(newReport({ cases: newCases(250, 10) }));

    expect(caseRowsOf(markdown)).toBe(250);
    expect(markdown).toContain('<summary>フェーズ</summary>');
    expect(noticeOf(markdown)).toBeUndefined();
  });

  it('最初にフェーズだけを省く', () => {
    const base = render(newReport({ cases: newCases(100, 10), phases: [] })).length;
    const width = 10 + Math.floor((MAX_LENGTH - base - 80) / 100);
    const phases = Array.from({ length: 11 }, () => ({
      name: 'PREFLIGHT',
      ok: true,
      durationMs: 29,
    }));
    const markdown = render(newReport({ cases: newCases(100, width), phases }));

    expect(markdown.length).toBeLessThanOrEqual(MAX_LENGTH);
    expect(markdown.includes('<summary>フェーズ</summary>')).toBe(false);
    expect(caseRowsOf(markdown)).toBe(100);
    expect(noticeOf(markdown)).toBe('> 60,000 文字の上限に収めるため省略しました: フェーズ');
  });

  it('次に全テストケースを先頭 200 行に切り、件数の見出しは総数のままにする', () => {
    const markdown = render(newReport({ cases: newCases(300, 150) }));

    expect(markdown.length).toBeLessThanOrEqual(MAX_LENGTH);
    expect(caseRowsOf(markdown)).toBe(200);
    expect(markdown).toContain('全テストケース（300 件）');
    expect(noticeOf(markdown)).toBe(
      '> 60,000 文字の上限に収めるため省略しました: フェーズ / 全テストケース（先頭 200 件のみ）',
    );
  });

  it('次に権限マトリクスの表と折りたたみを省き、件数だけを残す', () => {
    const untested = Array.from({ length: 400 }, (_, index) => ({
      ...DENY_VIEWER,
      id: `role_deny:${index}`,
      route: `/api/${'r'.repeat(100)}/${index}`,
    }));
    const markdown = render(
      newReport({
        cases: newCases(250, 10),
        coverage: { ...COVERED, total: 401, untested, unreadable: UNREADABLE },
      }),
      newNotes({
        waivers: [{ obligationId: 'role_deny:0', verdict: 'ESCALATE', body: '申告の本文' }],
      }),
    );

    expect(markdown.length).toBeLessThanOrEqual(MAX_LENGTH);
    expect(caseRowsOf(markdown)).toBe(200);
    expect(markdown).toContain('**未実施（400 件）**');
    expect(markdown).toContain('**観測を読めなかったテスト（2 件）**');
    expect(markdown).not.toContain('| ロール拒否 |');
    expect(markdown).not.toContain('`invalid_json`');
    expect(markdown).not.toContain('申告の本文');
    expect(noticeOf(markdown)).toBe(
      '> 60,000 文字の上限に収めるため省略しました: フェーズ / 全テストケース（先頭 200 件のみ） / 権限マトリクスの一覧（件数のみ）',
    );
  });

  it('次に失敗の詳細を先頭 30 件に切り、エラーメッセージは 1,500 文字のまま残す', () => {
    const markdown = render(newReport({ failures: newFailures(40, 1500) }));

    expect(markdown.length).toBeLessThanOrEqual(MAX_LENGTH);
    expect(markdown.match(/^#### /gm)).toHaveLength(30);
    expect(markdown).toContain('### 失敗（40 件）');
    expect(markdown).toContain(`\n${'m'.repeat(1500)}\n`);
    expect(noticeOf(markdown)).toBe(
      '> 60,000 文字の上限に収めるため省略しました: フェーズ / 失敗の詳細（先頭 30 件のみ）',
    );
  });

  it('最後にエラーメッセージを 300 文字に切る', () => {
    const markdown = render(
      newReport({ cases: newCases(200, 100), failures: newFailures(30, 1500) }),
    );

    expect(markdown.length).toBeLessThanOrEqual(MAX_LENGTH);
    expect(markdown.match(/^#### /gm)).toHaveLength(30);
    expect(markdown).toContain(`\n${'m'.repeat(300)}…\n`);
    expect(noticeOf(markdown)).toBe(
      '> 60,000 文字の上限に収めるため省略しました: フェーズ / エラーメッセージ（300 文字まで）',
    );
  });

  it('5 段階で収まらない場合は末尾を行単位で切り、上限を必ず守る', () => {
    const markdown = render(
      newReport(),
      newNotes({
        preface: Array.from({ length: 2000 }, () => 'y'.repeat(50)).join('\n'),
      }),
    );

    expect(markdown.length).toBeLessThanOrEqual(MAX_LENGTH);
    expect(markdown.length).toBeGreaterThan(MAX_LENGTH - 100);
    expect(noticeOf(markdown)).toBe(
      '> 60,000 文字の上限に収めるため省略しました: フェーズ / 本文の末尾',
    );
    expect(markdown).toContain('### 実施内容（カテゴリ別件数）');
  });

  it('上限の判定は置換後の文字列に対して行う', () => {
    const line = '/home/tester/work/app/a.ts';
    const markdown = render(
      newReport(),
      newNotes({
        preface: Array.from({ length: 2500 }, () => line).join('\n'),
      }),
    );

    expect(markdown.match(/a\.ts$/gm)).toHaveLength(2500);
    expect(noticeOf(markdown)).toBeUndefined();
  });

  it('同じ入力からは常に同じ Markdown を返す', () => {
    const report = newReport({ cases: newCases(300, 150), failures: newFailures(40, 1500) });

    expect(render(report, null, TARGET)).toBe(render(report, null, TARGET));
  });
});

describe('renderQaReportMarkdown のマーカーの値', () => {
  it.each([
    { sha: 'a --> <b>\n# x', expected: 'a--bx' },
    { sha: 'feat/x_1\r\n', expected: 'featx_1' },
    { sha: ' >\n@', expected: 'invalid' },
    { sha: SHA, expected: SHA },
  ])('git.sha が $sha でも、1 行目は 1 行のままで形を変えない', ({ sha, expected }) => {
    const [marker, heading] = render(newReport({ git: { sha, dirty: false } }), null, TARGET).split(
      '\n',
    );

    expect(marker).toBe(
      `<!-- keel-qa run=${RUN_ID} tested=${expected} qa-sha=${QA_SHA} pr-head=${HEAD_SHA} -->`,
    );
    expect(heading).toBe('## keel QA — ✅ 合格');
  });

  it('64 文字の SHA は、そのまま載せる', () => {
    const sha = 'a'.repeat(64);

    expect(markerOf(render(newReport({ git: { sha, dirty: false } })))).toContain(
      ` tested=${sha} `,
    );
  });

  it.each([65, 59_000, 60_000, 200_000])(
    'git.sha が %i 文字でも、閉じたマーカーを 1 行目に置き、上限に収める',
    (length) => {
      const markdown = render(
        newReport({ git: { sha: 'a'.repeat(length), dirty: false } }),
        null,
        TARGET,
      );

      expect(markerOf(markdown)).toBe(
        `<!-- keel-qa run=${RUN_ID} tested=${'a'.repeat(64)} qa-sha=${QA_SHA} pr-head=${HEAD_SHA} -->`,
      );
      expect(markdown).toContain('\n## keel QA — ✅ 合格\n');
      expect(markdown.length).toBeLessThanOrEqual(60_000);
    },
  );
});

describe('renderQaReportMarkdown のすべての欄に敵対的な値を入れたとき', () => {
  const HOSTILE = [
    '# x <details><summary>y</summary> <!-- `a` ``` | \\| @octocat &#64;octocat',
    '~~~',
    '| a | b |',
    '<div title="',
    'at /home/tester/work/app/a.ts:1:2 /home/tester/.npmrc /srv/user@corp.example.com/.npmrc',
  ].join('\n');
  const HOSTILE_PATHS = QaLocalPathsSchema.parse({
    ...LOCAL_PATHS,
    homes: [...LOCAL_PATHS.homes, '/srv/user@corp.example.com'],
  });
  const EVIDENCES = [
    { label: '敵対的な値', evidence: HOSTILE },
    { label: '空文字', evidence: '' },
  ];

  it.each(EVIDENCES)(
    'ローカルパスを残さず、最後の節まで出力する（証跡と oracle が $label）',
    ({ evidence }) => {
      const markdown = renderHostile(HOSTILE, HOSTILE_PATHS, evidence);

      expect(markdown).not.toContain('/home/tester');
      expect(markdown).not.toContain('/srv');
      expect(markdown.match(/^#{2,3} .*$/gm)).toEqual([
        '## keel QA — 🚫 ガード違反',
        '### 実施内容（カテゴリ別件数）',
        '### 権限マトリクスの網羅',
        '### 失敗（1 件）',
        '### 人間承認待ち（`＠pending`）',
        '### タイトル規約違反（1 件）',
        '### QA Agent 所見',
        '### 再現',
      ]);
    },
  );

  it.each(EVIDENCES)(
    'CLI が書いた折りたたみとマーカーのほかに、HTML をコードの外へ出さない（証跡と oracle が $label）',
    ({ evidence }) => {
      const markdown = renderHostile(HOSTILE, HOSTILE_PATHS, evidence);

      const withoutCode = markdown.replace(
        /^(`{3,})text\n[\s\S]*?\n\1$|(?<![\\`])(`+)(?!`).*?(?<!`)\2(?!`)/gm,
        '',
      );

      expect(withoutCode.match(/(?<!\\)<[^\s>]+/g)).toEqual([
        '<!--',
        ...['未実施の申告', 'エラーメッセージ', '全テストケース', 'フェーズ'].flatMap(() => [
          '<details',
          '<summary',
          '</summary',
          '</details',
        ]),
      ]);
    },
  );

  it.each(EVIDENCES)(
    'どの表も、すべての行の列数が見出しの行と一致する（証跡と oracle が $label）',
    ({ evidence }) => {
      const markdown = renderHostile(HOSTILE, HOSTILE_PATHS, evidence);

      const tables = markdown
        .split('\n\n')
        .filter((block) => block.startsWith('| '))
        .map((block) => block.split('\n').map((line) => line.split(/(?<!\\)\|/).length - 2));

      expect(tables.map((columns) => columns.length)).toEqual([12, 4, 3, 3, 4, 3, 4, 3]);
      expect(tables.map((columns) => [...new Set(columns)])).toEqual(
        [2, 11, 5, 5, 2, 4, 5, 3].map((count) => [count]),
      );
    },
  );
});

describe('renderQaReportMarkdown の長い入力', () => {
  const renderLong = (text: string): string =>
    render(
      newReport({
        cases: [{ ...FAILED_CASE, oracle: text, expectation: text }],
        failures: [newFailure({ artifacts: { trace: text, screenshots: [] } })],
      }),
    );

  it('バッククォートの並びが 200,000 個あっても、例外にせずに描画する', () => {
    expect(renderLong('`a'.repeat(200_000))).toContain('本文の末尾');
  });

  it.each([
    { label: '改行の無い空白', text: `a${' '.repeat(300_000)}b` },
    { label: '縦棒の無い \\', text: '\\'.repeat(300_000) },
  ])('$labelが 300,000 文字続いても、時間内に描画する', ({ text }) => {
    expect(renderLong(text)).toContain('本文の末尾');
  });
});

describe('renderQaReportMarkdown の期待挙動の上限', () => {
  const TEN = 'e1 / e2 / e3 / e4 / e5 / e6 / e7 / e8 / e9 / e10';
  const newExpectations = (count: number): readonly string[] =>
    Array.from({ length: count }, (_, index) => `e${index + 1}`);

  it.each([
    { label: '10 件', expectations: newExpectations(10), line: TEN },
    { label: '11 件', expectations: newExpectations(11), line: `${TEN} / ほか 1 件` },
    { label: '12 件', expectations: newExpectations(12), line: `${TEN} / ほか 2 件` },
    {
      label: '重複を除くと 10 件',
      expectations: ['e1', 'e1', ...newExpectations(10).slice(1), 'e10'],
      line: TEN,
    },
    {
      label: '重複を除くと 11 件',
      expectations: [...newExpectations(11), 'e1', 'e11'],
      line: `${TEN} / ほか 1 件`,
    },
  ])('$label のとき、testId が一致してもしなくても、先頭の 10 件までを並べる', (params) => {
    const cases = params.expectations.map((expectation) => ({ ...FAILED_CASE, expectation }));
    const failures = [newFailure(), newFailure({ testId: 'x' })];

    expect(render(newReport({ cases, failures })).match(/^- 期待挙動: .*$/gm)).toEqual([
      `- 期待挙動: ${params.line}`,
      `- 期待挙動: ${params.line}`,
    ]);
  });
});

describe('renderQaReportMarkdown の失敗の件数と上限', () => {
  it.each([499, 500])('失敗が %i 件あれば、最短の内容でも先頭 30 件に切る', (count) => {
    const failures = Array.from({ length: count }, (_, index) =>
      newFailure({
        testId: 'a',
        oracle: null,
        line: index,
        kind: 'timed_out',
        message: '',
        reproduce: 'r',
      }),
    );
    const markdown = render(newReport({ cases: [], failures }));

    expect(markdown).toContain('省略しました: フェーズ / 失敗の詳細（先頭 30 件のみ）\n');
    expect(markdown).toContain(`\n### 失敗（${count} 件）\n`);
    expect(markdown.match(/^#### /gm)).toHaveLength(30);
  });
});

describe('件数の多い入力', () => {
  const COUNT = 4_000;
  const newIds = (prefix: string, count: number = COUNT): readonly string[] =>
    Array.from({ length: count }, (_, index) => `${prefix}${index}`);
  const newManyCases = (count: number, overrides: Readonly<Record<string, unknown>> = {}) =>
    newIds('QA-a-R', count).map((testId, line) => ({
      ...FAILED_CASE,
      testId,
      line,
      expectation: testId,
      ...overrides,
    }));

  it('featureId がすべて違うケースが多くても、時間内に描画する', () => {
    const cases = newIds('f').map((featureId) => newCase({ featureId }));

    expect(render(newReport({ cases }))).toContain('\n| f0 | 1 | ');
  });

  it('行がすべて違う失敗が多くても、時間内に描画する', () => {
    const cases = newManyCases(6_000);
    const failures = cases.map(({ testId, line }) => newFailure({ testId, line }));

    expect(render(newReport({ cases, failures }))).toContain('\n- 期待挙動: QA\\-a\\-R0\n');
  });

  it.each([
    { title: '一致する', prefix: 'QA-a-R', count: COUNT },
    { title: '一致しない', prefix: 'x', count: 1_000 },
  ])('同じ行の失敗とケースが多く、testId が $title ときも、時間内に描画する', (params) => {
    const cases = newManyCases(params.count, { line: 42 });
    const failures = newIds(params.prefix, params.count).map((testId) => newFailure({ testId }));

    expect(render(newReport({ cases, failures }))).toContain('\n- 期待挙動: QA\\-a\\-R0');
  });

  it('同じ行のケースが多く、testId が一致しない失敗が 499 件あっても、例外にせずに描画する', () => {
    const cases = newIds('e', 3_000).map((id) => ({
      ...FAILED_CASE,
      expectation: `${id}${'x'.repeat(500)}`,
    }));
    const failures = newIds('x', 499).map((testId) => newFailure({ testId }));

    expect(render(newReport({ cases, failures }))).toContain(' / ほか 2990 件\n');
  });

  it('@pending の ID が多くても、時間内に描画する', () => {
    const cases = newIds('A').map((id) => newCase({ pending: [id] }));

    expect(render(newReport({ cases }))).toContain('\n- A0: QA\\-clients\\.list\\-H01\n');
  });

  it('notes の見出しが多くても、時間内に読む', () => {
    const markdown = newIds('QA-a-R', 100_000)
      .map((testId) => `### ${testId}\n- 判定案: BUG`)
      .join('\n');

    expect(parseQaTriageNotes(markdown)._unsafeUnwrap().entries).toHaveLength(100_000);
  });

  it('失敗と判定案が多くても、時間内に突き合わせる', () => {
    const ids = newIds('QA-a-R', 100_000);
    const notes = newNotes({
      entries: ids.map((testId) => ({ testId, verdict: 'BUG', body: '' })),
    });

    expect(
      checkQaTriageCoverage({
        notes,
        failedIds: ids.toReversed(),
        requireAll: true,
      })._unsafeUnwrap(),
    ).toBeUndefined();
  });

  it('featureId がすべて違う 15,000 件でも、既定のタイムアウト内に描画する', () => {
    const cases = newIds('f', 15_000).map((featureId) => newCase({ featureId }));
    const markdown = render(newReport({ cases }));

    expect(markdown).toContain('\n| f0 | 1 | ');
    expect(markdown).toContain('本文の末尾');
  });
});

describe('renderQaReportMarkdown のやり直しの履歴', () => {
  const HEADING = '### 同じ案件・同じコミットでの QA のやり直し';
  const WARNING_HEAD = '> ⚠️ **同じコミットで QA の結果が変わっています。**';
  const LATER_WARNING_HEAD = '> ⚠️ **この報告は、最新の実行のものではありません。**';
  const UNVERIFIED_HEAD = '> ⚠️ **前の試行のうち';
  const LIST_HEAD = '> 前に落ちて今回通ったケース';
  const CURRENT = RUN_ID;
  const FIRST_FAIL = 'qr_20261229_100100_00000001';
  const FLAKY_ID = 'QA-clients.list-H01';
  const PASSED_AGAIN = { attempts: 2, flaky: 1, firstFailRunId: FIRST_FAIL };
  const REPORT = newReport();
  const FAILED_REPORT = newReport({ cases: [FAILED_CASE], failures: [newFailure()] });

  const newRunIdOf = (order: number): string =>
    `qr_20261229_101500_${String(order).padStart(8, '0')}`;

  const newAttempt = (overrides: Readonly<Record<string, unknown>> = {}) => ({
    runId: CURRENT,
    startedAt: '2026-12-29T01:15:00.000Z',
    outcome: 'passed',
    failedTestIds: [],
    ...overrides,
  });

  const FAILED_ATTEMPT = newAttempt({
    runId: FIRST_FAIL,
    startedAt: '2026-12-29T01:01:00.000Z',
    outcome: 'failed',
    failedTestIds: [FLAKY_ID],
  });

  const newHistory = (overrides: Readonly<Record<string, unknown>> = {}): QaReportAttempts =>
    QaReportAttemptsSchema.parse({
      status: 'evaluated',
      mark: { attempts: 1, flaky: 0, firstFailRunId: null },
      attempts: [newAttempt()],
      flakyTestIds: [],
      unfinished: 0,
      outOfScope: { otherProject: 0, partial: 0, withoutQaSha: 0, dirty: 0, stoppedBeforeTest: 0 },
      laterRuns: { counted: 0, failed: 0 },
      brokenRuns: [],
      ...overrides,
    });

  const newRetried = (overrides: Readonly<Record<string, unknown>> = {}): QaReportAttempts =>
    newHistory({
      mark: PASSED_AGAIN,
      attempts: [FAILED_ATTEMPT, newAttempt()],
      flakyTestIds: [FLAKY_ID],
      ...overrides,
    });

  const renderWith = (attempts: QaReportAttempts, report = REPORT): string => {
    const markdown = renderQaReportMarkdown({
      report,
      notes: null,
      target: null,
      delta: null,
      attempts,
      evidence: null,
      localPaths: LOCAL_PATHS,
    });
    expect(markdown).not.toMatch(AT_SIGN_PATTERN);
    return markdown;
  };

  const lineOf = (markdown: string, head: string): string | undefined =>
    markdown.split('\n').find((line) => line.startsWith(head));

  it('集計の型から、壊れた記録のディレクトリ名だけを除いた型にする', () => {
    expectTypeOf<Omit<QaReportAttemptHistory, 'status' | 'brokenRuns'>>().toEqualTypeOf<
      Omit<QaAttemptHistory, 'brokenRuns'>
    >();
    expectTypeOf<QaReportAttemptHistory['brokenRuns'][number]>().toEqualTypeOf<
      Omit<QaAttemptHistory['brokenRuns'][number], 'directoryName'>
    >();
  });

  it('1 回目で、ほかに何も無ければ、保存先に無い実行と同じ本文にする', () => {
    expect(renderWith(newHistory())).toBe(render(REPORT));
  });

  it('1 回目の不合格も、保存先に無い実行と同じ本文にする', () => {
    const history = newHistory({
      mark: { attempts: 1, flaky: 0, firstFailRunId: CURRENT },
      attempts: [newAttempt({ outcome: 'failed', failedTestIds: ['QA-clients.list-R03'] })],
    });

    expect(renderWith(history, FAILED_REPORT)).toBe(render(FAILED_REPORT));
  });

  it('前に落ちて今回通ったら、見出しのすぐ下で警告し、表の後にやり直しの節を置く', () => {
    const plain = render(REPORT);
    const [head = '', summary = '', ...rest] = plain.split('\n\n');

    expect(renderWith(newRetried())).toBe(
      [
        head,
        [
          `${WARNING_HEAD} この実行は 2 回目の試行です。最初に落ちた実行: \`${FIRST_FAIL}\``,
          '>',
          `${LIST_HEAD}（1 件）: QA\\-clients\\.list\\-H01`,
        ].join('\n'),
        summary,
        HEADING,
        [
          '| 試行 | 実行 ID | 開始時刻（UTC） | 結果 | 落ちたケース |',
          '|---|---|---|---|---|',
          `| 1 | \`${FIRST_FAIL}\` | \`2026-12-29T01:01:00.000Z\` | ⛔ 不合格 | 1 |`,
          `| 2（今回） | \`${CURRENT}\` | \`2026-12-29T01:15:00.000Z\` | ✅ 合格 | 0 |`,
        ].join('\n'),
        ...rest,
      ].join('\n\n'),
    );
  });

  it('マーカーの行・見出し・判定は、警告が出ても変えない', () => {
    const headOf = (markdown: string) => markdown.split('\n').slice(0, 2);

    expect(headOf(renderWith(newRetried()))).toEqual(headOf(render(REPORT)));
  });

  it('落ちたケースが今回の実行に無い合格も警告し、0 件と書く', () => {
    const markdown = renderWith(
      newRetried({ mark: { ...PASSED_AGAIN, flaky: 0 }, flakyTestIds: [] }),
    );

    expect(lineOf(markdown, WARNING_HEAD)).toContain(FIRST_FAIL);
    expect(lineOf(markdown, LIST_HEAD)).toBe(`${LIST_HEAD}: 0 件`);
  });

  it('承認待ちのある合格も、前に落ちていれば警告する', () => {
    const report = newReport({
      cases: [newCase({ pending: ['A3'] })],
      tests: { pending: ['A3'] },
    });
    const history = newRetried({ mark: { ...PASSED_AGAIN, flaky: 0 }, flakyTestIds: [] });

    expect(classifyQaReportVerdict(report)).toBe('passed_with_pending');
    expect(lineOf(renderWith(history, report), WARNING_HEAD)).toBeDefined();
  });

  it('今回が不合格のとき、前に落ちて今回通ったケースがあるときだけ警告する', () => {
    const warningOf = (flaky: number) =>
      lineOf(
        renderWith(
          newRetried({
            mark: { ...PASSED_AGAIN, flaky },
            flakyTestIds: flaky === 0 ? [] : [FLAKY_ID],
          }),
          FAILED_REPORT,
        ),
        WARNING_HEAD,
      );

    expect(warningOf(1)).toBeDefined();
    expect(warningOf(0)).toBeUndefined();
  });

  it.each([
    { count: 10, tail: 'QA\\-a\\-H10' },
    { count: 11, tail: 'QA\\-a\\-H10 ほか 1 件' },
    { count: 25, tail: 'QA\\-a\\-H10 ほか 15 件' },
  ])('前に落ちて今回通った $count 件は、先頭 10 件と残りの数を書く', ({ count, tail }) => {
    const flakyTestIds = Array.from({ length: count }, (_, index) => `QA-a-H${index + 1}`);
    const markdown = renderWith(
      newRetried({ mark: { ...PASSED_AGAIN, flaky: count }, flakyTestIds }),
    );
    const line = lineOf(markdown, LIST_HEAD);

    expect(line).toContain(`（${count} 件）: QA\\-a\\-H1, `);
    expect(line?.endsWith(tail)).toBe(true);
  });

  it('testId は、記号をエスケープし、パスと @ を伏せ、1 行に収めて 200 文字で切る', () => {
    const line = (testId: string) =>
      lineOf(renderWith(newRetried({ flakyTestIds: [testId] })), LIST_HEAD);

    expect(line('a\n### x <b> /home/tester/work/app/a.ts @octocat')).toBe(
      `${LIST_HEAD}（1 件）: a \\#\\#\\# x \\<b\\> \\.\\/a\\.ts ＠octocat`,
    );
    expect(line('x'.repeat(201))).toBe(`${LIST_HEAD}（1 件）: ${'x'.repeat(200)}…`);
    expect(line(`${'x'.repeat(190)} /home/tester/work/app/a.ts`)).not.toContain('home');
  });

  it('試行の結果を、種類ごとの言葉で書く', () => {
    const outcomes = [
      'passed',
      'passed_with_pending',
      'failed',
      'guard_violation',
      'not_run',
      'unfinished',
      'unreadable',
    ];
    const markdown = renderWith(
      newHistory({
        mark: { attempts: outcomes.length, flaky: 0, firstFailRunId: null },
        attempts: outcomes.map((outcome) => newAttempt({ outcome })),
      }),
    );

    expect(
      sectionOf(markdown, HEADING)
        .split('\n')
        .slice(2)
        .map((row) => row.split(' | ')[3]),
    ).toEqual([
      '✅ 合格',
      '⚠️ 合格（未確定の点あり）',
      '⛔ 不合格',
      '🚫 ガード違反',
      '❔ 実行不能',
      '➖ 終わらなかった',
      '❔ 報告を読めない',
    ]);
  });

  it.each([
    { count: 20, rows: 20, first: '| 1 |', note: undefined },
    {
      count: 23,
      rows: 20,
      first: '| 4 |',
      note: '- 表は新しい 20 回だけです。これより前の 3 回は省きました。',
    },
  ])(
    '試行が $count 回なら、新しい $rows 回を番号を保って並べる',
    ({ count, rows, first, note }) => {
      const markdown = renderWith(
        newHistory({
          mark: { attempts: count, flaky: 0, firstFailRunId: null },
          attempts: Array.from({ length: count }, (_, index) =>
            newAttempt({ runId: newRunIdOf(index + 1) }),
          ),
        }),
      );
      const lines = sectionOf(markdown, HEADING).split('\n');
      const tableRows = lines.filter((line) => /^\| \d/.test(line));

      expect(tableRows).toHaveLength(rows);
      expect(tableRows[0]).toContain(`${first} \`${newRunIdOf(count - rows + 1)}\` |`);
      expect(tableRows.at(-1)).toContain(`| ${count}（今回） | \`${newRunIdOf(count)}\` |`);
      expect(lines.find((line) => line.startsWith('- 表は'))).toBe(note);
    },
  );

  it.each([
    { label: '合格', report: REPORT, lastOutcome: 'passed' },
    { label: '不合格', report: FAILED_REPORT, lastOutcome: 'failed' },
  ])(
    '省いた試行の中に落ちたものがあれば、今回が$labelでも、回数と最初に落ちた実行を書く',
    ({ report, lastOutcome }) => {
      const failedOrders: ReadonlySet<number> = new Set([2, 5, 24]);
      const attempts = Array.from({ length: 25 }, (_, index) => {
        const order = index + 1;
        const failed = failedOrders.has(order);
        return newAttempt({
          runId: newRunIdOf(order),
          outcome:
            order === 25
              ? lastOutcome
              : order === 5
                ? 'guard_violation'
                : failed
                  ? 'failed'
                  : 'passed',
          failedTestIds: order === 5 ? [FLAKY_ID] : [],
        });
      });
      const markdown = renderWith(
        newHistory({
          mark: { attempts: 25, flaky: 0, firstFailRunId: newRunIdOf(2) },
          attempts,
        }),
        report,
      );

      expect(lineOf(markdown, '- 表は')).toBe(
        `- 表は新しい 20 回だけです。これより前の 5 回は省きました。うち 2 回は落ちています。最初に落ちた実行: \`${newRunIdOf(2)}\`。省いた中には、ガード違反 1 回があります。`,
      );
    },
  );

  it.each([
    { label: '合格', report: REPORT, lastOutcome: 'passed' },
    { label: '不合格', report: FAILED_REPORT, lastOutcome: 'failed' },
  ])(
    '省いた試行の中に合格か不合格かを確かめられないものがあれば、今回が$labelでも、種類ごとの回数を書く',
    ({ report, lastOutcome }) => {
      const omitted = ['unreadable', 'unfinished', 'guard_violation', 'not_run', 'unreadable'];
      const shown = [...Array.from({ length: 19 }, () => 'unfinished'), lastOutcome];
      const outcomes = [...omitted, ...shown];
      const markdown = renderWith(
        newHistory({
          mark: { attempts: outcomes.length, flaky: 0, firstFailRunId: null },
          attempts: outcomes.map((outcome, index) =>
            newAttempt({ runId: newRunIdOf(index + 1), outcome }),
          ),
        }),
        report,
      );

      expect(lineOf(markdown, '- 表は')).toBe(
        '- 表は新しい 20 回だけです。これより前の 5 回は省きました。省いた中には、ガード違反 1 回 / 実行不能 1 回 / 終わらなかった 1 回 / 報告を読めない 2 回があります。',
      );
    },
  );

  it('数えなかった実行を、1 件以上ある種類だけ、種類ごとの回数で書く', () => {
    const lineFor = (outOfScope: Readonly<Record<string, number>>) =>
      lineOf(
        renderWith(
          newHistory({
            outOfScope: {
              otherProject: 0,
              partial: 0,
              withoutQaSha: 0,
              dirty: 0,
              stoppedBeforeTest: 0,
              ...outOfScope,
            },
          }),
        ),
        '- 試行に数えなかった',
      );

    expect(
      lineFor({ otherProject: 1, partial: 2, withoutQaSha: 3, dirty: 4, stoppedBeforeTest: 5 }),
    ).toBe(
      '- 試行に数えなかった、これより前の実行: 別の案件 1 回 / 部分実行 2 回 / `--qa-sha` なし 3 回 / 未コミットの変更あり 4 回 / テストの前に環境の都合で停止 5 回',
    );
    expect(lineFor({ dirty: 1 })).toBe(
      '- 試行に数えなかった、これより前の実行: 未コミットの変更あり 1 回',
    );
  });

  it('1 回目でも、後の実行があれば節を出し、数と落ちた数を書く', () => {
    const markdown = renderWith(newHistory({ laterRuns: { counted: 3, failed: 1 } }));

    expect(sectionOf(markdown, HEADING)).toContain('| 1（今回） |');
    expect(lineOf(markdown, '- この実行より後')).toBe(
      '- この実行より後に始まった実行: 3 回（うち落ちた実行 1 回）',
    );
    expect(markdown).not.toContain(WARNING_HEAD);
  });

  it.each([
    { label: '合格', report: REPORT },
    { label: '不合格', report: FAILED_REPORT },
  ])(
    '後の実行が落ちていれば、今回が$labelでも、見出しのすぐ下で最新でないと警告する',
    ({ report }) => {
      const markdown = renderWith(newHistory({ laterRuns: { counted: 3, failed: 1 } }), report);
      const [head, warning, summary] = markdown.split('\n\n');

      expect(head).toBe(render(report).split('\n\n')[0]);
      expect(warning).toBe(
        `${LATER_WARNING_HEAD} この実行より後に、同じ案件・同じコミットで 3 回流し、うち 1 回が落ちています。`,
      );
      expect(summary?.startsWith('| 項目 | 値 |')).toBe(true);
    },
  );

  it('後の実行が 1 回も落ちていなければ、節の 1 行だけにして警告しない', () => {
    const markdown = renderWith(newHistory({ laterRuns: { counted: 3, failed: 0 } }));

    expect(markdown).not.toContain(LATER_WARNING_HEAD);
    expect(lineOf(markdown, '- この実行より後')).toBe(
      '- この実行より後に始まった実行: 3 回（うち落ちた実行 0 回）',
    );
  });

  it('前に落ちて今回通り、後の実行も落ちていれば、2 つの警告を別々に出す', () => {
    const blocks = renderWith(newRetried({ laterRuns: { counted: 1, failed: 1 } })).split('\n\n');

    expect(blocks[1]?.startsWith(WARNING_HEAD)).toBe(true);
    expect(blocks[2]?.startsWith(LATER_WARNING_HEAD)).toBe(true);
    expect(blocks[3]?.startsWith('| 項目 | 値 |')).toBe(true);
  });

  it('前の試行に合格か不合格かを確かめられないものがあり、今回が合格なら、種類ごとの回数で警告する', () => {
    const outcomes = [
      'unreadable',
      'unfinished',
      'guard_violation',
      'not_run',
      'unreadable',
      'passed',
      'passed',
    ];
    const history = newHistory({
      mark: { attempts: outcomes.length, flaky: 0, firstFailRunId: null },
      attempts: outcomes.map((outcome) => newAttempt({ outcome })),
    });
    const blocks = renderWith(history).split('\n\n');

    expect(blocks[0]).toBe(render(REPORT).split('\n\n')[0]);
    expect(blocks[1]).toBe(
      '> ⚠️ **前の試行のうち 5 回は、合格か不合格かを確かめられません。** 同じ案件・同じコミットで前に流した実行の内訳: ガード違反 1 回 / 実行不能 1 回 / 終わらなかった 1 回 / 報告を読めない 2 回',
    );
    expect(blocks[2]?.startsWith('| 項目 | 値 |')).toBe(true);
    expect(renderWith(history, FAILED_REPORT)).not.toContain(UNVERIFIED_HEAD);
  });

  it.each(['unreadable', 'unfinished', 'guard_violation', 'not_run'])(
    '前の試行が %s の 1 回だけでも、今回が合格なら警告する',
    (outcome) => {
      const markdown = renderWith(
        newHistory({
          mark: { attempts: 2, flaky: 0, firstFailRunId: null },
          attempts: [newAttempt({ outcome }), newAttempt()],
        }),
      );

      expect(lineOf(markdown, UNVERIFIED_HEAD)).toMatch(/内訳: \S+ 1 回$/);
    },
  );

  it.each(['passed', 'passed_with_pending', 'failed'])(
    '前の試行が %s なら、合格か不合格かを確かめられないとは警告しない',
    (outcome) => {
      const markdown = renderWith(
        newHistory({
          mark: { attempts: 2, flaky: 0, firstFailRunId: null },
          attempts: [newAttempt({ outcome }), newAttempt()],
        }),
      );

      expect(markdown).not.toContain(UNVERIFIED_HEAD);
    },
  );

  it('3 つの警告がすべて当てはまれば、別々の引用で並べる', () => {
    const blocks = renderWith(
      newRetried({
        mark: { ...PASSED_AGAIN, attempts: 3 },
        attempts: [FAILED_ATTEMPT, newAttempt({ outcome: 'unreadable' }), newAttempt()],
        laterRuns: { counted: 1, failed: 1 },
      }),
    ).split('\n\n');

    expect(blocks[1]?.startsWith(WARNING_HEAD)).toBe(true);
    expect(blocks[2]?.startsWith(UNVERIFIED_HEAD)).toBe(true);
    expect(blocks[3]?.startsWith(LATER_WARNING_HEAD)).toBe(true);
    expect(blocks[4]?.startsWith('| 項目 | 値 |')).toBe(true);
  });

  it('壊れた記録の数と、runId と理由を書き、runId が読めないものは後ろに件数でまとめる', () => {
    const markdown = renderWith(
      newHistory({
        brokenRuns: [
          { runId: null, reason: 'start_missing' },
          { runId: null, reason: 'start_unreadable' },
          { runId: null, reason: 'start_missing' },
          { runId: FIRST_FAIL, reason: 'report_unreadable' },
        ],
      }),
    );

    expect(sectionOf(markdown, HEADING).split('\n').slice(-3)).toEqual([
      '- 壊れた記録: 4 件（開始の記録が壊れたものは、どのコミットの実行か分からないため、別のコミットの実行も含みます）',
      `  - \`${FIRST_FAIL}\`: \`report_unreadable\`（報告を読めない）`,
      '  - 実行 ID 不明: 3 件（開始の記録が無い 2 件 / 開始の記録を読めない 1 件）',
    ]);
  });

  it('報告が壊れた記録を、開始の記録が壊れたものより先に並べ、10 件で切っても残す', () => {
    const startReasons = ['start_missing', 'start_unreadable', 'head_sha_invalid'];
    const markdown = renderWith(
      newHistory({
        brokenRuns: [
          ...Array.from({ length: 15 }, (_, index) => ({
            runId: newRunIdOf(index + 1),
            reason: startReasons[index % startReasons.length],
          })),
          { runId: newRunIdOf(16), reason: 'report_inconsistent' },
          { runId: newRunIdOf(17), reason: 'report_unreadable' },
        ],
      }),
    );
    const rows = sectionOf(markdown, HEADING)
      .split('\n')
      .filter((line) => line.startsWith('  - '));

    expect(rows).toHaveLength(11);
    expect(rows.slice(0, 4)).toEqual([
      `  - \`${newRunIdOf(16)}\`: \`report_inconsistent\`（報告の内容が食い違う）`,
      `  - \`${newRunIdOf(17)}\`: \`report_unreadable\`（報告を読めない）`,
      `  - \`${newRunIdOf(1)}\`: \`start_missing\`（開始の記録が無い）`,
      `  - \`${newRunIdOf(2)}\`: \`start_unreadable\`（開始の記録を読めない）`,
    ]);
    expect(rows.at(-1)).toBe('  - 実行 ID のある記録が、ほか 7 件');
  });

  it.each([
    { count: 10, rest: [] },
    { count: 12, rest: ['  - 実行 ID のある記録が、ほか 2 件'] },
  ])(
    '実行 ID のある壊れた記録が $count 件なら、不明なものが先にあっても、先頭 10 件と残りの数を書く',
    ({ count, rest }) => {
      const brokenRuns = [
        ...Array.from({ length: 15 }, () => ({ runId: null, reason: 'start_missing' })),
        ...Array.from({ length: count }, (_, index) => ({
          runId: newRunIdOf(index + 1),
          reason: 'start_missing',
        })),
      ];
      const lines = sectionOf(renderWith(newHistory({ brokenRuns })), HEADING).split('\n');

      expect(lines.slice(lines.findIndex((line) => line.startsWith('- 壊れた記録')) + 1)).toEqual([
        ...Array.from(
          { length: 10 },
          (_, index) => `  - \`${newRunIdOf(index + 1)}\`: \`start_missing\`（開始の記録が無い）`,
        ),
        ...rest,
        '  - 実行 ID 不明: 15 件（開始の記録が無い 15 件）',
      ]);
    },
  );

  it.each([
    { issue: { code: 'store_unreadable' }, reason: '実行記録の保存先を読めない' },
    { issue: { code: 'current_run_missing' }, reason: '保存先に、この実行の記録が無い' },
    { issue: { code: 'current_run_unfinished' }, reason: 'この実行の報告が、保存先に無い' },
    {
      issue: { code: 'current_run_broken', reason: 'start_missing' },
      reason: 'この実行の記録が壊れている（開始の記録が無い）',
    },
    {
      issue: { code: 'current_run_broken', reason: 'report_inconsistent' },
      reason: 'この実行の記録が壊れている（報告の内容が食い違う）',
    },
    {
      issue: { code: 'current_run_out_of_scope' },
      reason:
        'この実行が数える対象でない（部分実行、`--qa-sha` なし、未コミットの変更あり、コミット不明、テストの前に環境の都合で停止、のどれか）',
    },
  ])('$issue で数えられなければ、理由の 1 行だけを足す', ({ issue, reason }) => {
    const attempts = QaReportAttemptsSchema.parse({ status: 'unavailable', ...issue });
    const line = `> 同じコミットでのやり直しは数えていません: ${reason}`;
    const [head = '', summary = '', ...rest] = render(REPORT).split('\n\n');

    expect(renderWith(attempts)).toBe([head, summary, line, ...rest].join('\n\n'));
  });

  it('リンクでない古い形式の実行だけは、警告も節も理由も出さない', () => {
    expect(
      renderWith(RUN_NOT_IN_STORE)
        .split('\n\n')
        .map((block) => block.split('\n')[0]),
    ).toEqual([
      markerOf(render(REPORT)),
      '| 項目 | 値 |',
      '### 実施内容（カテゴリ別件数）',
      expect.stringMatching(/^\| featureId \|/),
      '<details><summary>全テストケース（1 件）</summary>',
      '| ID | 結果 | oracle | 期待挙動 | 所要 |',
      '</details>',
      '<details><summary>フェーズ</summary>',
      '| フェーズ | 結果 | 所要 |',
      '</details>',
      '### 再現',
      expect.stringContaining('pnpm exec keel qa run'),
    ]);
  });

  it('本文が上限を超えても、警告とやり直しの節は残し、上限を守る', () => {
    const report = newReport({
      cases: Array.from({ length: 250 }, (_, index) =>
        newCase({ testId: 'x'.repeat(400), featureId: `f${index}`, line: index + 1 }),
      ),
    });
    const markdown = renderWith(
      newRetried({
        flakyTestIds: Array.from({ length: 30 }, () => 'y'.repeat(70_000)),
        brokenRuns: Array.from({ length: 3_000 }, () => ({
          runId: FIRST_FAIL,
          reason: 'start_missing',
        })),
      }),
      report,
    );

    expect(markdown.length).toBeLessThanOrEqual(60_000);
    expect(lineOf(markdown, WARNING_HEAD)).toBeDefined();
    expect(markdown).toContain(`${HEADING}\n`);
    expect(markdown).toContain('壊れた記録: 3000 件');
    expect(markdown).toContain('  - 実行 ID のある記録が、ほか 2990 件');
  });
});

describe('renderQaReportMarkdown の証跡', () => {
  const ASSET = `keel-qa-evidence_${RUN_ID}.tar`;
  const ASSET_URL = `https://github.com/example/app/releases/download/qa-evidence-2026-12/${ASSET}`;
  const REPORT = newReport();
  const OMITTED: QaReportEvidenceNote = { status: 'omitted' };
  const WARNING = '> ⚠️ **証跡なしで投稿しています。**';

  type Published = Extract<QaReportEvidenceNote, { readonly status: 'published' }>;

  const newPublished = (
    params: {
      readonly kind?: Published['kind'];
      readonly bytes?: number;
      readonly url?: string;
      readonly reasons?: readonly Published['dropped'][number]['reason'][];
    } = {},
  ): Published => ({
    status: 'published',
    kind: params.kind ?? 'full',
    assetName: QaEvidenceAssetNameSchema.parse(ASSET),
    bytes: QaMarkCountSchema.parse(params.bytes ?? 512_001),
    url: QaEvidenceUrlSchema.parse(params.url ?? ASSET_URL),
    dropped: (params.reasons ?? []).map((reason, index) => ({
      path: QaEvidencePathSchema.parse(`failures/00${index}/trace.zip`),
      testId: null,
      reason,
    })),
  });

  const renderWith = (evidence: QaReportEvidenceNote | null, report = REPORT): string =>
    renderQaReportMarkdown({
      report,
      notes: null,
      target: TARGET,
      delta: null,
      attempts: RUN_NOT_IN_STORE,
      evidence,
      localPaths: LOCAL_PATHS,
    });

  const listAddedLines = (evidence: QaReportEvidenceNote): readonly string[] => {
    const plain = new Set(renderWith(null).split('\n'));
    return renderWith(evidence)
      .split('\n')
      .filter((line) => !plain.has(line));
  };

  it('証跡を渡さなければ、証跡の行を出さない', () => {
    expect(renderWith(null)).not.toContain('| 証跡 |');
    expect(renderWith(null)).not.toContain(WARNING);
  });

  it.each([
    { kind: 'full', label: '画面と trace を含む種類' },
    { kind: 'text', label: '文章だけの種類' },
  ] as const)(
    '$kind の証跡は、表に、開けるリンクと種類と大きさを 1 行足すだけ',
    ({ kind, label }) => {
      expect(listAddedLines(newPublished({ kind }))).toEqual([
        `| 証跡 | [\`${ASSET}\`](<${ASSET_URL}>)（${label}、513 KB） |`,
      ]);
    },
  );

  it('証跡の行は、実行 ID の次に置く', () => {
    const lines = renderWith(newPublished()).split('\n');

    expect(lines[lines.findIndex((line) => line.startsWith('| 実行 ID |')) + 1]).toMatch(
      /^\| 証跡 \|/,
    );
  });

  it('リンクや表を壊す文字のある URL は、エスケープする', () => {
    const url = 'https://github.com/example/app/a|b<c> d';

    expect(renderWith(newPublished({ url }))).toContain(
      '](<https://github.com/example/app/a\\|b%3Cc%3E%20d>)',
    );
  });

  it.each([
    'x:a>)[別のリンク](https://example.com/',
    'javascript:alert(1)',
    'http://example.com/a',
    'HTTPS:example.com',
  ])('%s は URL でも、証跡の URL としては受け取らない', (url) => {
    expect(QaUrlSchema.safeParse(url).success).toBe(true);
    expect(QaEvidenceUrlSchema.safeParse(url).success).toBe(false);
  });

  it('https と確かめていない URL は、本文の証跡に渡せない', () => {
    expectTypeOf<QaUrl>().not.toExtend<Published['url']>();
    expectTypeOf<string>().not.toExtend<Published['url']>();
  });

  it.each([
    'https://example.com/a>)[別](https://example.org/',
    'https://example.com/?q=a>)[別](https://example.org/',
    'https://example.com/#a>)[別](https://example.org/',
  ])('https の URL に > があっても、リンク先は途中で閉じない（%s）', (url) => {
    const row = renderWith(newPublished({ url }))
      .split('\n')
      .find((line) => line.startsWith('| 証跡 |'));

    expect(row?.match(/>/g)).toEqual(['>']);
    expect(row).toMatch(/%3E\)[^>]*>\)（画面と trace を含む種類、513 KB） \|$/);
  });

  it('入れなかったものがあれば、数と理由の内訳を書く', () => {
    const added = listAddedLines(
      newPublished({ reasons: ['secret_found', 'too_large', 'secret_found'] }),
    );

    expect(added).toHaveLength(2);
    expect(added[1]).toBe(
      '> 証跡に入れなかったもの: 3 件（大きすぎる 1 件 / 既知の秘密がある 2 件）。パスは、証跡の中の `manifest.json` にあります。',
    );
  });

  it('入れなかったもののパスは、本文に出さない', () => {
    expect(renderWith(newPublished({ reasons: ['secret_found'] }))).not.toContain('failures/000');
  });

  it('証跡なしの投稿は、表と警告の両方で分かる', () => {
    expect(listAddedLines(OMITTED)).toEqual([
      '| 証跡 | なし（`--no-evidence`） |',
      `${WARNING} 実行の報告・ログ・画面を、この PR から確かめることはできません。`,
    ]);
  });

  it.each([
    { label: '上げた証跡', evidence: newPublished({ reasons: ['secret_found'] }) },
    { label: '証跡なし', evidence: OMITTED },
  ])('本文が上限を超えても、$label の行は残し、上限を守る', ({ evidence }) => {
    const report = newReport({
      cases: Array.from({ length: 250 }, (_, index) =>
        newCase({ testId: 'x'.repeat(400), featureId: `f${index}`, line: index + 1 }),
      ),
    });

    const markdown = renderWith(evidence, report);

    expect(markdown.length).toBeLessThanOrEqual(60_000);
    expect(markdown).toContain('省略しました');
    expect(listAddedLines(evidence)).toHaveLength(2);
    listAddedLines(evidence).forEach((line) => {
      expect(markdown).toContain(line);
    });
  });
});
