import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  QaRunIdSchema,
  type QaRunReport,
  QaRunReportSchema,
  QaShaSchema,
  QaTestIdSchema,
} from './qa.type.ts';
import { readQaAttemptHistory } from './qa-attempts.ts';
import {
  checkQaEvidence,
  newQaEvidenceArchive,
  newQaEvidenceAssetName,
  newQaEvidenceHistory,
  parseQaEvidenceAssetName,
  readQaEvidence,
  renderQaEvidenceJson,
  resolveQaEvidenceReleaseTag,
} from './qa-evidence.ts';
import {
  QA_EVIDENCE_MAX_ARCHIVE_BYTES,
  QA_EVIDENCE_MAX_DROPPED,
  QA_EVIDENCE_MAX_FILES,
  QA_EVIDENCE_MAX_JSON_BYTES,
  type QaEvidenceArchive,
  QaEvidenceAssetNameSchema,
  type QaEvidenceContents,
  type QaEvidenceHistory,
  type QaEvidenceIssue,
  type QaEvidenceItem,
  QaEvidenceManifestSchema,
  QaEvidencePathSchema,
  type QaTarEntry,
} from './qa-evidence.type.ts';
import { renderQaTar } from './qa-evidence-tar.ts';
import { parseQaMarkValue } from './qa-mark.ts';
import { type QaMark, QaMarkCountSchema } from './qa-mark.type.ts';
import { classifyQaReportVerdict } from './qa-report.ts';
import { DirectoryPathSchema } from './runner.type.ts';

const HEAD = 'a1'.repeat(20);
const OTHER_SHA = 'b2'.repeat(20);
const QA_SHA = 'c3'.repeat(20);
const FIRST = 'qr_20261231_090001_00000001';
const SECOND = 'qr_20261231_090002_00000002';
const THIRD = 'qr_20261231_090003_00000003';
const C01 = 'QA-invoices.list-C01';
const C02 = 'QA-invoices.list-C02';

type CaseStatus = 'passed' | 'failed';

type Cases = Readonly<Record<string, CaseStatus>>;

type Overrides = Readonly<Record<string, unknown>>;

const newReport = (runId: string, statuses: Cases, overrides: Overrides = {}): QaRunReport => {
  const cases = Object.entries(statuses);
  const failed = cases.filter(([, status]) => status === 'failed');
  const isOk = failed.length === 0;
  const file = 'e2e/qa/invoices.list.qa.spec.ts';
  return QaRunReportSchema.parse({
    schema: 'keel.qa.run/v1',
    command: 'keel qa run',
    ok: isOk,
    exitCode: isOk ? 0 : 1,
    category: isOk ? 'ok' : 'check_failed',
    runId,
    git: { sha: HEAD, dirty: false },
    env: { webUrl: 'http://web', apiUrl: 'http://api', databaseUrl: 'postgresql://db' },
    phases: [],
    guard: {
      ok: true,
      qaSha: QA_SHA,
      protectedDiff: [],
      executedEqualsListed: true,
      allExpectedPassed: isOk,
      skipped: 0,
    },
    tests: {
      listed: cases.length,
      executed: cases.length,
      passed: cases.length - failed.length,
      failed: failed.length,
      skipped: 0,
      failedIds: failed.map(([id]) => id),
      pending: [],
      titleWarnings: [],
      failures: cases.flatMap(([testId, status], index) =>
        status === 'passed'
          ? []
          : [
              {
                testId,
                oracle: null,
                file,
                line: index + 1,
                kind: 'assertion_failed',
                fingerprint: 'sha1:0123456789ab',
                message: '失敗しました',
                artifacts: { trace: null, screenshots: [] },
                reproduce: `keel qa run --spec ${file}:${index + 1}`,
              },
            ],
      ),
      cases: cases.map(([testId, status], index) => ({
        testId,
        title: testId,
        featureId: null,
        category: null,
        oracle: null,
        oracleKind: null,
        expectation: null,
        pending: [],
        file,
        line: index + 1,
        status,
        durationMs: 1,
      })),
    },
    coverage: {
      status: 'evaluated',
      total: 1,
      covered: [{ id: 'role_allow:GET /api/invoices:viewer', testIds: [C01] }],
      mismatched: [],
      untested: [],
      unreadable: [],
    },
    error: isOk ? null : { phase: 'TEST', code: 'test_failed', message: '失敗しました' },
    teardown: { ok: true },
    ...overrides,
  });
};

const newTestId = (testId: string) => QaTestIdSchema.parse(testId);

const tempDirs: string[] = [];

afterEach(() => {
  tempDirs.splice(0).forEach((dir) => {
    rmSync(dir, { recursive: true, force: true });
  });
});

const createTempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'keel-qa-evidence-'));
  tempDirs.push(dir);
  return dir;
};

const readHistory = (
  reports: readonly QaRunReport[],
  current: QaRunReport | undefined = reports.at(-1),
): QaEvidenceHistory => {
  const store = createTempDir();
  reports.forEach((report) => {
    const dir = join(store, report.runId);
    mkdirSync(dir);
    writeFileSync(join(dir, 'report.json'), JSON.stringify(report));
    writeFileSync(
      join(dir, 'started.json'),
      JSON.stringify({
        schema: 'keel.qa.start/v1',
        runId: report.runId,
        startedAt: `2026-12-31T09:00:${report.runId.slice(16, 18)}.000Z`,
        headSha: report.git.sha,
        dirty: false,
        qaSha: report.guard.qaSha,
        spec: null,
        grep: null,
        projectPath: '.',
      }),
    );
  });
  const history = readQaAttemptHistory({
    repoRunsDir: DirectoryPathSchema.parse(store),
    runId: QaRunIdSchema.parse(current?.runId),
  })._unsafeUnwrap();
  return newQaEvidenceHistory(
    {
      status: 'evaluated',
      ...history,
      brokenRuns: history.brokenRuns.map(({ runId, reason }) => ({ runId, reason })),
    },
    QaRunIdSchema.parse(current?.runId),
  );
};

const newItem = (path: string, content: string | Uint8Array): QaEvidenceItem => ({
  path: QaEvidencePathSchema.parse(path),
  testId: null,
  content: Buffer.from(content),
});

const newJsonItem = (path: string, value: unknown): QaEvidenceItem =>
  newItem(path, `${JSON.stringify(value, null, 2)}\n`);

const newContents = (
  report: QaRunReport,
  history: unknown,
  overrides: Partial<QaEvidenceContents> = {},
): QaEvidenceContents => ({
  kind: 'text',
  runId: report.runId,
  headSha: QaShaSchema.parse(HEAD),
  qaSha: QaShaSchema.parse(QA_SHA),
  items: [
    newJsonItem('qa.json', report),
    newJsonItem('attempts.json', history),
    newItem('logs/api.log', 'listening\n'),
  ],
  dropped: [],
  ...overrides,
});

const newArchive = (
  reports: readonly QaRunReport[],
  overrides: Partial<QaEvidenceContents> = {},
): QaEvidenceArchive => {
  const report = reports.at(-1) ?? newReport(FIRST, {});
  return newQaEvidenceArchive(newContents(report, readHistory(reports), overrides));
};

const withItem = (path: string, content = 'x'): readonly QaEvidenceItem[] => {
  const [report = newReport(FIRST, {})] = PASSED_ONCE;
  return [...newContents(report, readHistory(PASSED_ONCE)).items, newItem(path, content)];
};

const TITLE_WARNING = {
  file: 'e2e/qa/invoices.list.qa.spec.ts',
  line: 1,
  title: '決まりに合わない題名',
  reason: 'malformed_title',
};

const UNTESTED = {
  id: 'unauthenticated:GET /api/invoices',
  kind: 'unauthenticated',
  category: 'R',
  featureIds: [],
  apiFeature: 'invoices',
  method: 'GET',
  route: '/api/invoices',
  role: null,
  expect: { status: 401, code: 'UNAUTHENTICATED' },
};

const MISMATCHED = {
  obligation: {
    ...UNTESTED,
    id: 'role_deny:GET /api/invoices:viewer',
    kind: 'role_deny',
    role: 'viewer',
    expect: { status: 403, code: 'PERMISSION_DENIED' },
  },
  observed: [{ status: 200, testId: C01 }],
};

const readLast = (reports: readonly QaRunReport[]): QaRunReport =>
  reports.at(-1) ?? newReport(FIRST, {});

const PASSED_ONCE = [newReport(FIRST, { [C01]: 'passed' })];
const newPendingReport = (overrides: Overrides = {}): QaRunReport => {
  const { tests, coverage } = newReport(FIRST, { [C01]: 'passed', [C02]: 'passed' });
  return newReport(
    FIRST,
    { [C01]: 'passed', [C02]: 'passed' },
    {
      tests: {
        ...tests,
        pending: ['A1', 'A2'],
        cases: tests.cases.map((item, index) => ({
          ...item,
          pending: index === 0 ? ['A1'] : ['A1', 'A2'],
        })),
      },
      coverage: { ...coverage, total: 3, mismatched: [MISMATCHED], untested: [UNTESTED] },
      ...overrides,
    },
  );
};

const FLAKY_PASS = [
  newReport(FIRST, { [C01]: 'failed', [C02]: 'passed' }),
  newReport(SECOND, { [C01]: 'passed', [C02]: 'passed' }),
];
const FAILED_TWICE = [
  newReport(FIRST, { [C01]: 'failed', [C02]: 'failed' }),
  newReport(SECOND, { [C01]: 'failed', [C02]: 'passed' }),
];

const newMark = (archive: QaEvidenceArchive, overrides: Overrides = {}): QaMark => {
  const { facts } = readQaEvidence(archive.content)._unsafeUnwrap();
  return parseQaMarkValue({
    ...facts.attemptMark,
    runId: facts.runId,
    testedSha: facts.testedSha,
    qaSha: facts.qaSha,
    pr: 1,
    prHeadSha: HEAD,
    unverifiedDelta: 'none',
    verdict: facts.verdict,
    evidence: facts.evidence,
    dropped: facts.dropped,
    ...overrides,
  })._unsafeUnwrap();
};

const issueOf = (archive: Uint8Array): QaEvidenceIssue =>
  readQaEvidence(archive)._unsafeUnwrapErr();

const listEntries = (contents: QaEvidenceContents): readonly QaTarEntry[] => [
  {
    path: QaEvidencePathSchema.parse('manifest.json'),
    content: renderQaEvidenceJson(newQaEvidenceArchive(contents).manifest),
  },
  ...contents.items.toSorted((left, right) => (left.path < right.path ? -1 : 1)),
];

describe('newQaEvidenceAssetName', () => {
  it('runId から名前を決め、名前から runId を取り出せる', () => {
    const runId = QaRunIdSchema.parse(FIRST);
    const name = newQaEvidenceAssetName(runId);

    expect(name).toBe('keel-qa-evidence_qr_20261231_090001_00000001.tar');
    expect(parseQaEvidenceAssetName(name)._unsafeUnwrap()).toBe(runId);
  });

  it.each([
    '',
    FIRST,
    `${FIRST}.tar`,
    `keel-qa-evidence_${FIRST}`,
    `keel-qa-evidence_${FIRST}.tar.gz`,
    `keel-qa-evidence_${FIRST}.tar\n`,
    ` keel-qa-evidence_${FIRST}.tar`,
    `x/keel-qa-evidence_${FIRST}.tar`,
    `fake-qa-evidence_${FIRST}.tar`,
    'keel-qa-evidence_qr_1.tar',
  ])('決まった形でない名前 "%s" からは取り出さない', (name) => {
    expect(parseQaEvidenceAssetName(name)._unsafeUnwrapErr().kind).toBe('InvalidArgument');
  });
});

describe('QaEvidenceAssetNameSchema', () => {
  it('まとめの名前の形をした文字列だけを受け付ける', () => {
    const isAssetName = (name: string): boolean =>
      QaEvidenceAssetNameSchema.safeParse(name).success;

    expect(isAssetName(`keel-qa-evidence_${FIRST}.tar`)).toBe(true);
    expect(
      ['', 'x', `${FIRST}.tar`, `../keel-qa-evidence_${FIRST}.tar`, 'keel-qa-evidence_qr_1.tar']
        .concat(`keel-qa-evidence_${FIRST}.tar\n`)
        .concat(
          ['0000000g', '0000000A', '000', '0'.repeat(33)].map(
            (suffix) => `keel-qa-evidence_qr_20261231_090001_${suffix}.tar`,
          ),
        )
        .filter(isAssetName),
    ).toEqual([]);
  });
});

describe('newQaEvidenceHistory', () => {
  it('後の実行が増えても変わらない', () => {
    const [first = newReport(FIRST, {}), second = newReport(SECOND, {})] = FLAKY_PASS;
    const broken = newReport(THIRD, { [C01]: 'passed' }, { git: { sha: OTHER_SHA, dirty: false } });
    const history = readHistory([first], first);
    const { runId } = first;
    const live = {
      ...history,
      laterRuns: { counted: QaMarkCountSchema.parse(2), failed: QaMarkCountSchema.parse(1) },
      brokenRuns: [
        { runId: null, reason: 'start_unreadable' as const },
        { runId, reason: 'report_unreadable' as const },
        { runId: broken.runId, reason: 'report_unreadable' as const },
      ],
    };

    expect(readHistory([first, second], first)).toEqual(history);
    expect(newQaEvidenceHistory(live, runId)).toEqual({
      ...history,
      brokenRuns: live.brokenRuns.slice(0, 2),
    });
  });
});

describe('resolveQaEvidenceReleaseTag', () => {
  it.each([
    ['qr_20261231_235959_00000001', 'qa-evidence-2026-12'],
    ['qr_20270101_000000_00000002', 'qa-evidence-2027-01'],
    ['qr_20270930_120000_00000003', 'qa-evidence-2027-09'],
  ])('%s の証跡を置く Release のタグは、runId の UTC の月から %s に決まる', (runId, tag) => {
    expect(resolveQaEvidenceReleaseTag(QaRunIdSchema.parse(runId))._unsafeUnwrap()).toBe(tag);
  });

  it.each(['qr_20260001_000000_00000001', 'qr_20261301_000000_00000001'])(
    '無い月の %s からは、タグを決めない',
    (runId) => {
      expect(resolveQaEvidenceReleaseTag(QaRunIdSchema.parse(runId))._unsafeUnwrapErr().kind).toBe(
        'InvalidArgument',
      );
    },
  );
});

describe('newQaEvidenceArchive', () => {
  it('入れたファイルの大きさと SHA-256 と、落としたものを、一覧に書く', () => {
    const dropped = [
      {
        path: QaEvidencePathSchema.parse('failures/001/trace.zip'),
        testId: null,
        reason: 'secret_found',
      },
    ] as const;
    const archive = newArchive(PASSED_ONCE, { dropped });
    const log = archive.manifest.files.find(({ path }) => path === 'logs/api.log');

    expect(archive.manifest).toMatchObject({
      schema: 'keel.qa.evidence/v1',
      kind: 'text',
      runId: FIRST,
      headSha: HEAD,
      qaSha: QA_SHA,
      dropped,
    });
    expect(log).toEqual({
      path: 'logs/api.log',
      testId: null,
      bytes: 10,
      sha256: createHash('sha256').update('listening\n').digest('hex'),
    });
    expect(archive.sha256).toBe(createHash('sha256').update(archive.content).digest('hex'));
  });

  it('渡す順番が違っても、同じ中身なら同じバイト列になる', () => {
    const report = newReport(FIRST, { [C01]: 'passed' });
    const contents = newContents(report, readHistory([report]));
    const reversed = { ...contents, items: contents.items.toReversed() };

    expect(newQaEvidenceArchive(reversed).sha256).toBe(newQaEvidenceArchive(contents).sha256);
    expect(newQaEvidenceArchive(contents).manifest.files.map(({ path }) => path)).toEqual([
      'attempts.json',
      'logs/api.log',
      'qa.json',
    ]);
  });
});

describe('QaEvidenceManifestSchema', () => {
  it('文章だけのまとめに、failures/ のファイルを入れられない', () => {
    const { manifest } = newArchive(PASSED_ONCE);
    const [file] = manifest.files;
    const files = [{ ...file, path: 'failures/001/trace.zip' }];

    expect(QaEvidenceManifestSchema.safeParse({ ...manifest, files }).success).toBe(false);
    expect(QaEvidenceManifestSchema.safeParse({ ...manifest, kind: 'full', files }).success).toBe(
      true,
    );
  });

  it.each([
    'logs/trace.zip',
    'trace.zip',
    'Failures/x.png',
    'Failures/001/x.png',
    'failures/001/trace.zip',
    'logs/a/b.log',
    'report.json',
  ])('文章だけのまとめに、置き場所の決まっていない "%s" を入れられない', (path) => {
    expect(issueOf(newArchive(PASSED_ONCE, { items: withItem(path) }).content)).toEqual({
      code: 'manifest_invalid',
    });
  });

  it.each([
    'failures/x/y/z/evil.sh',
    'failures/x.png',
    'failures/01/x.png',
    'failures/001/evil.sh',
    'failures/001/TRACE.zip',
    'failures/001/a/x.png',
    'Failures/001/x.png',
    'logs/trace.zip',
  ])('全部のまとめにも、置き場所の決まっていない "%s" は入れられない', (path) => {
    expect(
      issueOf(newArchive(PASSED_ONCE, { kind: 'full', items: withItem(path) }).content),
    ).toEqual({ code: 'manifest_invalid' });
  });

  it.each([
    'failures/001/trace.zip',
    'failures/1000/test-failed-1.PNG',
    'failures/001/a.jpeg',
    'failures/001/error-context.md',
    'logs/web.1.log',
  ])('全部のまとめに、決まった置き場所の "%s" を入れられる', (path) => {
    const archive = newArchive(PASSED_ONCE, { kind: 'full', items: withItem(path) });

    expect(
      readQaEvidence(archive.content)
        ._unsafeUnwrap()
        .manifest.files.map((file) => file.path),
    ).toContain(path);
  });

  it('ファイルの数が上限を超える一覧を受け付けない', () => {
    const { manifest } = newArchive(PASSED_ONCE);
    const [file] = manifest.files;
    const listFiles = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        ...file,
        path: `logs/${String(index).padStart(5, '0')}.log`,
      }));
    const isAccepted = (count: number): boolean =>
      QaEvidenceManifestSchema.safeParse({ ...manifest, files: listFiles(count) }).success;

    expect(isAccepted(QA_EVIDENCE_MAX_FILES)).toBe(true);
    expect(isAccepted(QA_EVIDENCE_MAX_FILES + 1)).toBe(false);
  });

  it.each([
    '/etc/passwd',
    '../a',
    'a/../b',
    'a//b',
    './a',
    '.hidden',
    'a/',
    '~/a',
    'a b',
    'あ',
    '',
  ])('絶対パスや、外を指しうるパス "%s" を受け付けない', (path) => {
    expect(QaEvidencePathSchema.safeParse(path).success).toBe(false);
  });
});

describe('readQaEvidence', () => {
  it('1 回目の合格から、判定と試行の値を計算し直す', () => {
    const archive = newArchive(PASSED_ONCE);

    expect(readQaEvidence(archive.content)._unsafeUnwrap().facts).toEqual({
      runId: FIRST,
      testedSha: HEAD,
      qaSha: QA_SHA,
      verdict: 'passed',
      evidence: archive.sha256,
      dropped: 0,
      attemptMark: { attempts: 1, flaky: 0, firstFailRunId: null },
    });
  });

  it('落ちた後の合格から、揺れと最初に落ちた実行を計算し直す', () => {
    expect(readQaEvidence(newArchive(FLAKY_PASS).content)._unsafeUnwrap().facts).toMatchObject({
      verdict: 'passed',
      attemptMark: { attempts: 2, flaky: 1, firstFailRunId: FIRST },
    });
  });

  it('続けて落ちた実行から、不合格と、今回は通ったケースの数を計算し直す', () => {
    expect(readQaEvidence(newArchive(FAILED_TWICE).content)._unsafeUnwrap().facts).toMatchObject({
      runId: SECOND,
      verdict: 'failed',
      attemptMark: { attempts: 2, flaky: 1, firstFailRunId: FIRST },
    });
  });

  it('落ちたケースの無い不合格も、最初に落ちた実行として数える', () => {
    const report = newReport(
      FIRST,
      { [C01]: 'passed' },
      {
        ok: false,
        exitCode: 1,
        category: 'check_failed',
        error: { phase: 'TEST', code: 'test_failed', message: '失敗しました' },
      },
    );

    expect(readQaEvidence(newArchive([report]).content)._unsafeUnwrap().facts).toMatchObject({
      verdict: 'failed',
      attemptMark: { attempts: 1, flaky: 0, firstFailRunId: FIRST },
    });
  });

  it('同じ ID のケースが今回 1 つでも落ちていれば、揺れに数えない', () => {
    const failed = newReport(SECOND, { [C01]: 'failed' });
    const cases = [
      ...failed.tests.cases,
      ...newReport(SECOND, { [C02]: 'passed', [C01]: 'passed' }).tests.cases.slice(1),
    ];
    const report = newReport(SECOND, { [C01]: 'failed' }, { tests: { ...failed.tests, cases } });
    const archive = newArchive([newReport(FIRST, { [C01]: 'failed' }), report]);

    expect(readQaEvidence(archive.content)._unsafeUnwrap().facts).toMatchObject({
      attemptMark: { attempts: 2, flaky: 0, firstFailRunId: FIRST },
    });
  });

  it('1 バイトでも変えると、どの位置でも、元と同じまとめとしては読めない', () => {
    const archive = newArchive(PASSED_ONCE);
    const positions = Array.from(
      { length: Math.ceil(archive.content.length / 7) },
      (_, index) => index * 7,
    );

    const accepted = positions.filter((position) => {
      const changed = Buffer.from(archive.content);
      changed.writeUInt8((changed.readUInt8(position) + 1) % 256, position);
      return readQaEvidence(changed).isOk();
    });

    expect(accepted).toEqual([]);
  });

  it('決まった形でないバイト列と、一覧の無いまとめは読まない', () => {
    expect(issueOf(Buffer.alloc(0))).toEqual({ code: 'archive_malformed' });
    expect(issueOf(renderQaTar([]))).toEqual({ code: 'manifest_invalid' });
  });

  it('大きさの上限を超えるバイト列は、中を読まずに止める', () => {
    expect(issueOf(Buffer.alloc(QA_EVIDENCE_MAX_ARCHIVE_BYTES + 1))).toEqual({
      code: 'archive_too_large',
    });
    expect(issueOf(Buffer.alloc(QA_EVIDENCE_MAX_ARCHIVE_BYTES))).toEqual({
      code: 'archive_malformed',
    });
  });

  it.each<[string, QaEvidenceIssue['code'], (testId: string) => QaEvidenceContents]>([
    [
      'manifest.json',
      'manifest_invalid',
      (testId) => {
        const contents = newContents(readLast(FLAKY_PASS), readHistory(FLAKY_PASS));
        const items = contents.items.map((item, index) =>
          index === 0 ? { ...item, testId: newTestId(testId) } : item,
        );
        return { ...contents, items };
      },
    ],
    [
      'qa.json',
      'report_invalid',
      (testId) => {
        const report = readLast(FLAKY_PASS);
        const cases = report.tests.cases.map((item) =>
          item.testId === C02 ? { ...item, testId: newTestId(testId) } : item,
        );
        const tests = { ...report.tests, cases };
        return newContents({ ...report, tests }, readHistory(FLAKY_PASS));
      },
    ],
    [
      'attempts.json',
      'attempts_invalid',
      (testId) => {
        const history = readHistory(FLAKY_PASS);
        const [first, second] = history.attempts;
        const attempts = [{ ...first, failedTestIds: [C01, testId] }, second];
        return newContents(readLast(FLAKY_PASS), { ...history, attempts });
      },
    ],
  ])('%s が大きさの上限ちょうどなら読み、超えれば読まない', (path, code, newPadded) => {
    const measure = (length: number): number =>
      listEntries(newPadded('a'.repeat(length))).find((entry) => entry.path === path)?.content
        .length ?? 0;
    const longest = 1 + QA_EVIDENCE_MAX_JSON_BYTES - measure(1);
    const read = (length: number) =>
      readQaEvidence(newQaEvidenceArchive(newPadded('a'.repeat(length))).content);

    expect(measure(longest)).toBe(QA_EVIDENCE_MAX_JSON_BYTES);
    expect(read(longest)._unsafeUnwrap().facts.runId).toBe(SECOND);
    expect(read(longest + 1)._unsafeUnwrapErr()).toEqual({ code });
  });

  it('一覧に、落としたファイルを上限より多く書けない', () => {
    const { manifest } = newArchive(PASSED_ONCE);
    const isAccepted = (count: number): boolean =>
      QaEvidenceManifestSchema.safeParse({
        ...manifest,
        dropped: Array.from({ length: count }, () => ({
          path: 'logs/web.log',
          testId: null,
          reason: 'too_large',
        })),
      }).success;

    expect(isAccepted(QA_EVIDENCE_MAX_DROPPED)).toBe(true);
    expect(isAccepted(QA_EVIDENCE_MAX_DROPPED + 1)).toBe(false);
  });

  it('一覧に manifest.json を載せ、2 つ目の manifest.json を入れたまとめは読まない', () => {
    const archive = newArchive(PASSED_ONCE, { items: withItem('manifest.json', '{}\n') });

    expect(issueOf(archive.content)).toEqual({ code: 'manifest_invalid' });
  });

  it('一覧のファイルがパスの昇順でなければ、中が同じ順でも読まない', () => {
    const [report = newReport(FIRST, {})] = PASSED_ONCE;
    const contents = newContents(report, readHistory(PASSED_ONCE));
    const { manifest } = newQaEvidenceArchive(contents);
    const [, ...entries] = listEntries(contents);
    const changed = newJsonItem('manifest.json', {
      ...manifest,
      files: manifest.files.toReversed(),
    });

    expect(issueOf(renderQaTar([changed, ...entries.toReversed()]))).toEqual({
      code: 'manifest_invalid',
    });
  });

  it('決まった書き方でない JSON は、開けても読まない', () => {
    const [report = newReport(FIRST, {})] = PASSED_ONCE;
    const history = readHistory(PASSED_ONCE);
    const contents = newContents(report, history);
    const [manifest, ...entries] = listEntries(contents);
    const manifestText = Buffer.from(manifest?.content ?? []).toString('utf8');
    const repeated = manifestText.replace('"dropped": []', '"dropped": [{}],\n  "dropped": []');
    const withReport = (text: string): QaEvidenceItem[] => [
      newItem('qa.json', text),
      newJsonItem('attempts.json', history),
    ];
    const reportText = `${JSON.stringify(report, null, 2)}\n`;

    expect(repeated).not.toBe(manifestText);
    [repeated, manifestText.trim(), JSON.stringify(JSON.parse(manifestText))].forEach((text) => {
      expect(issueOf(renderQaTar([newItem('manifest.json', text), ...entries]))).toEqual({
        code: 'manifest_invalid',
      });
    });
    [reportText.replace('"ok": true', '"ok": false,\n  "ok": true'), reportText.trim()].forEach(
      (text) => {
        expect(
          issueOf(newQaEvidenceArchive({ ...contents, items: withReport(text) }).content),
        ).toEqual({ code: 'report_invalid' });
      },
    );
    expect(
      issueOf(
        newQaEvidenceArchive({
          ...contents,
          items: [
            newJsonItem('qa.json', report),
            newItem('attempts.json', JSON.stringify(history)),
          ],
        }).content,
      ),
    ).toEqual({ code: 'attempts_invalid' });
  });

  it('ログと説明の中身が UTF-8 でなければ、パスを示して止める', () => {
    const items = [
      ...withItem('failures/001/trace.zip'),
      { ...newItem('failures/001/error-context.md', Buffer.from([0xff])) },
      { ...newItem('failures/001/test-failed-1.png', Buffer.from([0xff])) },
      { ...newItem('logs/web.log', Buffer.from([0xff])) },
    ];

    expect(issueOf(newArchive(PASSED_ONCE, { kind: 'full', items }).content)).toEqual({
      code: 'text_not_utf8',
      paths: ['failures/001/error-context.md', 'logs/web.log'],
    });
  });

  it('一覧に無いファイル、足りないファイル、中身が違うファイルを、パスで示す', () => {
    const contents = newContents(PASSED_ONCE[0] ?? newReport(FIRST, {}), readHistory(PASSED_ONCE));
    const entries = listEntries(contents);
    const extra: QaTarEntry = newItem('logs/zzz.log', 'x');
    const withoutLog = entries.filter(({ path }) => path !== 'logs/api.log');
    const replaced = entries.map((entry) =>
      entry.path === 'logs/api.log' ? newItem('logs/api.log', 'LISTENING\n') : entry,
    );

    expect(issueOf(renderQaTar([...entries, extra]))).toEqual({
      code: 'files_mismatched',
      paths: ['logs/zzz.log'],
    });
    expect(issueOf(renderQaTar(withoutLog))).toEqual({
      code: 'files_mismatched',
      paths: ['logs/api.log'],
    });
    expect(issueOf(renderQaTar(replaced))).toEqual({
      code: 'files_mismatched',
      paths: ['logs/api.log'],
    });
  });

  it('一覧の大きさだけが違うファイルも、パスで示す', () => {
    const contents = newContents(PASSED_ONCE[0] ?? newReport(FIRST, {}), readHistory(PASSED_ONCE));
    const { manifest } = newQaEvidenceArchive(contents);
    const files = manifest.files.map((file) =>
      file.path === 'logs/api.log' ? { ...file, bytes: file.bytes + 1 } : file,
    );
    const [, ...entries] = listEntries(contents);
    const changed = newJsonItem('manifest.json', { ...manifest, files });

    expect(issueOf(renderQaTar([changed, ...entries]))).toEqual({
      code: 'files_mismatched',
      paths: ['logs/api.log'],
    });
  });

  it('同じパスが 2 回入ったまとめと、順番の違うまとめは読まない', () => {
    const contents = newContents(PASSED_ONCE[0] ?? newReport(FIRST, {}), readHistory(PASSED_ONCE));
    const entries = listEntries(contents);
    const [manifest, ...files] = entries;

    const head = manifest === undefined ? [] : [manifest];

    expect(readQaEvidence(renderQaTar(entries))._unsafeUnwrap().facts.runId).toBe(FIRST);
    expect(issueOf(renderQaTar([...entries, ...files.slice(-1)]))).toEqual({
      code: 'files_mismatched',
      paths: ['qa.json'],
    });
    expect(issueOf(renderQaTar([...head, ...files.slice(0, 1), ...files]))).toEqual({
      code: 'files_mismatched',
      paths: ['attempts.json'],
    });
    expect(issueOf(renderQaTar([...head, ...files.toReversed()]))).toEqual({
      code: 'files_mismatched',
      paths: ['qa.json', 'attempts.json'],
    });
    expect(issueOf(renderQaTar(files))).toEqual({ code: 'manifest_invalid' });
    expect(issueOf(renderQaTar([...files.toReversed(), ...head]))).toEqual({
      code: 'manifest_invalid',
    });
  });

  it('一覧と中身の両方に同じパスが 2 回あるまとめは読まない', () => {
    const [report = newReport(FIRST, {})] = PASSED_ONCE;
    const contents = newContents(report, readHistory(PASSED_ONCE));
    const items = [...contents.items, newItem('logs/api.log', 'listening\n')];

    expect(issueOf(newQaEvidenceArchive({ ...contents, items }).content)).toEqual({
      code: 'manifest_invalid',
    });
  });

  it.each([
    ['qa.json', 'report_invalid'],
    ['attempts.json', 'attempts_invalid'],
  ])('%s が無いか、形が違えば読まない', (path, code) => {
    const [report = newReport(FIRST, {})] = PASSED_ONCE;
    const contents = newContents(report, readHistory(PASSED_ONCE));
    const others = contents.items.filter((item) => item.path !== path);

    expect(issueOf(newQaEvidenceArchive({ ...contents, items: others }).content)).toEqual({ code });
    [newItem(path, '{'), newJsonItem(path, {}), newItem(path, Buffer.from([0xff]))].forEach(
      (broken) => {
        expect(
          issueOf(newQaEvidenceArchive({ ...contents, items: [...others, broken] }).content),
        ).toEqual({ code });
      },
    );
  });

  it.each<[string, Partial<QaEvidenceContents>]>([
    ['runId', { runId: QaRunIdSchema.parse(SECOND) }],
    ['headSha', { headSha: QaShaSchema.parse(OTHER_SHA) }],
    ['qaSha', { qaSha: QaShaSchema.parse(OTHER_SHA) }],
  ])('一覧の %s が中の報告と違えば読まない', (_name, overrides) => {
    expect(issueOf(newArchive(PASSED_ONCE, overrides).content)).toEqual({
      code: 'contents_inconsistent',
      reason: 'run_identity',
    });
  });

  it('未コミットの変更がある実行の報告は読まない', () => {
    const history = readHistory(PASSED_ONCE);
    const report = newReport(FIRST, { [C01]: 'passed' }, { git: { sha: HEAD, dirty: true } });

    expect(issueOf(newQaEvidenceArchive(newContents(report, history)).content)).toEqual({
      code: 'contents_inconsistent',
      reason: 'uncommitted_changes',
    });
  });

  it('合格と書いてあるのに落ちたケースがある報告は読まない', () => {
    const passed = newReport(FIRST, { [C01]: 'passed' });
    const failed = newReport(FIRST, { [C01]: 'failed' });
    const history = readHistory([passed]);

    [failed.tests, { ...failed.tests, failed: 0 }, { ...passed.tests, failed: 1 }].forEach(
      (tests) => {
        const report = newReport(FIRST, { [C01]: 'passed' }, { tests });
        expect(classifyQaReportVerdict(report)).toBe('passed');
        expect(issueOf(newQaEvidenceArchive(newContents(report, history)).content)).toEqual({
          code: 'contents_inconsistent',
          reason: 'passed_with_failures',
        });
      },
    );
  });

  it.each<[string, (report: QaRunReport) => Overrides]>([
    ['ガードが不合格の', ({ guard }) => ({ guard: { ...guard, ok: false } })],
    ['検査の設定が変わった', ({ guard }) => ({ guard: { ...guard, protectedDiff: ['e2e/x.ts'] } })],
    ['一覧と実行が違う', ({ guard }) => ({ guard: { ...guard, executedEqualsListed: false } })],
    [
      '期待どおりに通っていない',
      ({ guard }) => ({ guard: { ...guard, allExpectedPassed: false } }),
    ],
    [
      '題名の決まりに合わないケースがある',
      ({ tests }) => ({
        tests: { ...tests, titleWarnings: [TITLE_WARNING] },
      }),
    ],
    ['ガードが飛ばしを数えた', ({ guard }) => ({ guard: { ...guard, skipped: 5 } })],
    [
      '1 件も動いていない',
      ({ tests }) => ({ tests: { ...tests, listed: 76, executed: 0, passed: 0, cases: [] } }),
    ],
    [
      '一覧が空の',
      ({ tests }) => ({ tests: { ...tests, listed: 0, executed: 0, passed: 0, cases: [] } }),
    ],
    [
      '動いていないケースがある',
      ({ tests }) => ({ tests: { ...tests, listed: 2, cases: [...tests.cases, ...tests.cases] } }),
    ],
    [
      '一覧に無いケースがある',
      ({ tests }) => ({ tests: { ...tests, cases: [...tests.cases, ...tests.cases] } }),
    ],
    [
      '失敗の一覧がある',
      ({ tests }) => ({
        tests: {
          ...tests,
          failures: newReport(FIRST, { [C01]: 'failed' }).tests.failures,
        },
      }),
    ],
    ['落ちた ID がある', ({ tests }) => ({ tests: { ...tests, failedIds: [C01] } })],
    ['通っていない段階がある', () => ({ phases: [{ name: 'TEST', ok: false, durationMs: 1 }] })],
    ['後始末に失敗した', () => ({ teardown: { ok: false } })],
    [
      '飛ばしたケースがある',
      ({ tests }) => ({
        tests: {
          ...tests,
          skipped: 1,
          passed: 0,
          cases: tests.cases.map((item) => ({ ...item, status: 'skipped' })),
        },
      }),
    ],
    ['飛ばした数だけがある', ({ tests }) => ({ tests: { ...tests, skipped: 1 } })],
    [
      '通っていないケースがある',
      ({ tests }) => ({
        tests: { ...tests, cases: tests.cases.map((item) => ({ ...item, status: 'skipped' })) },
      }),
    ],
    ['通った数がケースと違う', ({ tests }) => ({ tests: { ...tests, passed: 99 } })],
  ])('合格と書いてあるのに、%s報告は読まない', (_name, newOverrides) => {
    const passed = newReport(FIRST, { [C01]: 'passed' });
    const report = newReport(FIRST, { [C01]: 'passed' }, newOverrides(passed));
    const contents = newContents(report, readHistory([passed]));

    expect(classifyQaReportVerdict(report)).toBe('passed');
    expect(issueOf(newQaEvidenceArchive(contents).content)).toEqual({
      code: 'contents_inconsistent',
      reason: 'passed_with_failures',
    });
  });

  it('保留つきの合格を、保留つきの合格として読む', () => {
    const archive = newArchive([newPendingReport()]);

    expect(readQaEvidence(archive.content)._unsafeUnwrap().facts.verdict).toBe(
      'passed_with_pending',
    );
  });

  it.each<[string, (report: QaRunReport) => Overrides]>([
    ['保留の一覧だけを空にした', ({ tests }) => ({ tests: { ...tests, pending: [] } })],
    [
      'ケースに無い保留がある',
      ({ tests }) => ({ tests: { ...tests, pending: [...tests.pending, 'A99'] } }),
    ],
    [
      '未実施の権限を一覧から消した',
      ({ coverage }) => ({ coverage: { ...coverage, untested: [] } }),
    ],
    [
      '権限の行き先が 1 つも無い',
      ({ coverage }) => ({ coverage: { ...coverage, covered: [], mismatched: [], untested: [] } }),
    ],
    [
      '権限の件数の合計より、必須の数が少ない',
      ({ coverage }) => ({ coverage: { ...coverage, total: 2 } }),
    ],
  ])('%s報告は読まない', (_name, newOverrides) => {
    const pending = newPendingReport();
    const report = newPendingReport(newOverrides(pending));

    expect(issueOf(newArchive([report]).content)).toEqual({
      code: 'contents_inconsistent',
      reason: 'open_points',
    });
  });

  it.each<[string, Cases, string]>([
    ['合格', { [C01]: 'passed' }, 'passed_with_pending'],
    ['不合格', { [C01]: 'failed' }, 'failed'],
  ])('権限マトリクスを判定できなかった%sの報告も読む', (_name, cases, verdict) => {
    const coverage = {
      status: 'unavailable',
      reason: 'featuremap_unavailable',
      message: '判定できません',
    };
    const archive = newArchive([newReport(FIRST, cases, { coverage })]);

    expect(readQaEvidence(archive.content)._unsafeUnwrap().facts.verdict).toBe(verdict);
  });

  it('飛ばしたケースのある実行は、合格にせず、ガード違反の記録として読む', () => {
    const { guard, tests } = newReport(FIRST, { [C01]: 'passed', [C02]: 'passed' });
    const [first, second] = tests.cases;
    const report = newReport(
      FIRST,
      {},
      {
        ok: false,
        exitCode: 3,
        category: 'guard_violation',
        guard: { ...guard, ok: false, executedEqualsListed: false, skipped: 1 },
        tests: {
          ...tests,
          executed: 1,
          passed: 1,
          skipped: 1,
          cases: [first, { ...second, status: 'skipped' }],
        },
        error: { phase: 'TEST', code: 'post_run_guard_failed', message: 'skipped_tests' },
      },
    );
    const evidence = readQaEvidence(newArchive([report]).content)._unsafeUnwrap();

    expect(evidence.facts).toMatchObject({
      verdict: 'guard_violation',
      attemptMark: { attempts: 1, flaky: 0 },
    });
    expect(evidence.report.tests).toMatchObject({ skipped: 1, passed: 1 });
  });

  it('前の試行どうしが食い違う履歴は読まない', () => {
    const report = newReport(THIRD, { [C01]: 'passed', [C02]: 'passed' });
    const history = readHistory([...FLAKY_PASS, report]);
    const [first, second, third] = history.attempts;
    const unread = { ...second, outcome: 'unreadable' };
    const counted = { mark: { attempts: 3, flaky: 1, firstFailRunId: FIRST } };

    expect(history).toMatchObject(counted);
    [
      { attempts: [first, { ...first, startedAt: second?.startedAt }, third] },
      { attempts: [{ ...first, outcome: 'passed' }, second, third] },
      { attempts: [{ ...first, outcome: 'passed_with_pending' }, second, third] },
      { attempts: [{ ...first, runId: 'qr_20261231_090004_00000004' }, second, third] },
      { attempts: [second, first, third] },
      { unfinished: 9 },
      { attempts: [first, { ...second, outcome: 'unfinished' }, third] },
      { attempts: [{ ...first, outcome: 'unfinished' }, second, third], unfinished: 1 },
      { attempts: [first, unread, third] },
      {
        attempts: [first, { ...unread, failedTestIds: [C01] }, third],
        brokenRuns: [{ runId: SECOND, reason: 'report_unreadable' }],
      },
      { flakyTestIds: [C01, C01, C01] },
      { brokenRuns: [{ runId: 'qr_20261231_090004_00000004', reason: 'report_unreadable' }] },
    ].forEach((overrides) => {
      expect(
        issueOf(newQaEvidenceArchive(newContents(report, { ...history, ...overrides })).content),
      ).toEqual({ code: 'contents_inconsistent', reason: 'attempt_counts' });
    });
  });

  it('同じ秒に始まった試行は、開始の時刻の順なら読む', () => {
    const report = newReport(SECOND, { [C01]: 'passed' });
    const history = readHistory([newReport(FIRST, { [C01]: 'passed' }), report]);
    const [first, second] = history.attempts;
    const earlier = 'qr_20261231_090002_ffffffff';
    const read = (startedAt: string) =>
      readQaEvidence(
        newQaEvidenceArchive(
          newContents(report, {
            ...history,
            attempts: [{ ...first, runId: earlier, startedAt }, second],
          }),
        ).content,
      ).map(({ facts }) => facts.attemptMark.attempts);

    expect(read('2026-12-31T09:00:01.900Z')._unsafeUnwrap()).toBe(2);
    expect(read('2026-12-31T09:00:02.100Z')._unsafeUnwrapErr()).toEqual({
      code: 'contents_inconsistent',
      reason: 'attempt_counts',
    });
  });

  it('後の実行の数が書いてある履歴は読まない', () => {
    const [report = newReport(FIRST, {})] = PASSED_ONCE;
    const history = { ...readHistory(PASSED_ONCE), laterRuns: { counted: 1, failed: 0 } };

    expect(issueOf(newQaEvidenceArchive(newContents(report, history)).content)).toEqual({
      code: 'attempts_invalid',
    });
  });

  it('履歴の最後の試行が、中の報告の実行・判定・落ちたケースと違えば読まない', () => {
    const [report = newReport(FIRST, {})] = PASSED_ONCE;
    const history = readHistory(PASSED_ONCE);
    const [attempt] = history.attempts;

    [
      [],
      [{ ...attempt, runId: SECOND }],
      [{ ...attempt, outcome: 'failed' }],
      [{ ...attempt, failedTestIds: [C01] }],
    ].forEach((attempts) => {
      expect(
        issueOf(newQaEvidenceArchive(newContents(report, { ...history, attempts })).content),
      ).toEqual({ code: 'contents_inconsistent', reason: 'current_attempt' });
    });
  });

  it('履歴に書いてある回数・揺れ・最初の失敗が、試行の一覧から数えた値と違えば読まない', () => {
    const [, report = newReport(SECOND, {})] = FLAKY_PASS;
    const history = readHistory(FLAKY_PASS);
    const [first, second] = history.attempts;

    [
      { mark: { attempts: 1, flaky: 0, firstFailRunId: null } },
      { mark: { attempts: 3, flaky: 1, firstFailRunId: FIRST } },
      { mark: { attempts: 2, flaky: 0, firstFailRunId: FIRST } },
      { mark: { attempts: 2, flaky: 1, firstFailRunId: SECOND } },
      { mark: { attempts: 2, flaky: 0, firstFailRunId: null } },
      { flakyTestIds: [] },
      { flakyTestIds: [C02] },
      { attempts: [second] },
      { attempts: [{ ...first, outcome: 'passed', failedTestIds: [] }, second] },
      { attempts: [{ ...first, runId: SECOND }, second] },
    ].forEach((overrides) => {
      expect(
        issueOf(newQaEvidenceArchive(newContents(report, { ...history, ...overrides })).content),
      ).toEqual({ code: 'contents_inconsistent', reason: 'attempt_counts' });
    });
  });
});

describe('checkQaEvidence', () => {
  it.each([
    ['1 回目の合格', PASSED_ONCE],
    ['揺れた合格', FLAKY_PASS],
    ['不合格', FAILED_TWICE],
  ])('%s の印は、対応するまとめと一致する', (_name, reports) => {
    const archive = newArchive(reports);

    const { manifest, facts } = checkQaEvidence({
      mark: newMark(archive),
      archive: archive.content,
    })._unsafeUnwrap();

    expect(manifest).toEqual(archive.manifest);
    expect(facts.runId).toBe(reports.at(-1)?.runId);
  });

  it('証跡なしの印は、まとめがあっても一致しない', () => {
    const archive = newArchive(FAILED_TWICE);
    const mark = newMark(archive, { evidence: null });

    expect(checkQaEvidence({ mark, archive: archive.content })._unsafeUnwrapErr()).toEqual({
      code: 'mark_without_evidence',
    });
  });

  it.each([
    ['run', { runId: 'qr_20261231_090002_000000ff' }],
    ['tested', { testedSha: OTHER_SHA, prHeadSha: OTHER_SHA }],
    ['qa-sha', { qaSha: OTHER_SHA }],
    ['verdict', { verdict: 'passed' }],
    ['attempts', { attempts: 3 }],
    ['flaky', { flaky: 0 }],
    ['first-fail', { firstFailRunId: 'qr_20261231_090001_000000ff' }],
    ['evidence', { evidence: 'e5'.repeat(32) }],
    ['dropped', { dropped: 1 }],
  ])('印の %s だけが違えば、その項目を示して不一致にする', (item, overrides) => {
    const archive = newArchive(FAILED_TWICE);
    const mark = newMark(archive, overrides);

    expect(checkQaEvidence({ mark, archive: archive.content })._unsafeUnwrapErr()).toEqual({
      code: 'mark_mismatched',
      items: [item],
      facts: readQaEvidence(archive.content)._unsafeUnwrap().facts,
    });
  });

  it('別の実行のまとめを付けた印は、違う項目をすべて示す', () => {
    const passed = newArchive(PASSED_ONCE);
    const failed = newArchive(FAILED_TWICE);

    expect(
      checkQaEvidence({ mark: newMark(passed), archive: failed.content })._unsafeUnwrapErr(),
    ).toEqual({
      code: 'mark_mismatched',
      items: ['run', 'verdict', 'attempts', 'flaky', 'first-fail', 'evidence'],
      facts: readQaEvidence(failed.content)._unsafeUnwrap().facts,
    });
  });

  it('壊れたまとめは、印と比べる前に止める', () => {
    const archive = newArchive(PASSED_ONCE);

    expect(
      checkQaEvidence({
        mark: newMark(archive),
        archive: archive.content.subarray(512),
      })._unsafeUnwrapErr(),
    ).toEqual({ code: 'archive_malformed' });
  });
});
