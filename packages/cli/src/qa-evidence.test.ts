import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { QaRunIdSchema, type QaRunReport, QaRunReportSchema, QaShaSchema } from './qa.type.ts';
import { readQaAttemptHistory } from './qa-attempts.ts';
import type { QaReportAttemptHistory } from './qa-attempts-report.type.ts';
import {
  checkQaEvidence,
  newQaEvidenceArchive,
  newQaEvidenceAssetName,
  parseQaEvidenceAssetName,
  readQaEvidence,
} from './qa-evidence.ts';
import {
  type QaEvidenceArchive,
  type QaEvidenceContents,
  type QaEvidenceIssue,
  type QaEvidenceItem,
  QaEvidenceManifestSchema,
  QaEvidencePathSchema,
  type QaTarEntry,
} from './qa-evidence.type.ts';
import { renderQaTar } from './qa-evidence-tar.ts';
import { parseQaMarkValue } from './qa-mark.ts';
import type { QaMark } from './qa-mark.type.ts';
import { classifyQaReportVerdict } from './qa-report.ts';
import { DirectoryPathSchema } from './runner.type.ts';

const HEAD = 'a1'.repeat(20);
const OTHER_SHA = 'b2'.repeat(20);
const QA_SHA = 'c3'.repeat(20);
const FIRST = 'qr_20261231_090001_00000001';
const SECOND = 'qr_20261231_090002_00000002';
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

const readHistory = (reports: readonly QaRunReport[]): QaReportAttemptHistory => {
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
    runId: QaRunIdSchema.parse(reports.at(-1)?.runId),
  })._unsafeUnwrap();
  return {
    status: 'evaluated',
    ...history,
    brokenRuns: history.brokenRuns.map(({ runId, reason }) => ({ runId, reason })),
  };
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

const PASSED_ONCE = [newReport(FIRST, { [C01]: 'passed' })];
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
    content: Buffer.from(JSON.stringify(newQaEvidenceArchive(contents).manifest)),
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

  it('tar コマンドで展開できる、時刻・権限・所有者が固定のファイルになる', () => {
    const dir = createTempDir();
    const file = join(dir, 'evidence.tar');
    writeFileSync(file, newArchive(PASSED_ONCE).content);

    const names = execFileSync('tar', ['-tf', file], { encoding: 'utf8' });
    const log = execFileSync('tar', ['-xOf', file, 'logs/api.log'], { encoding: 'utf8' });
    const listing = execFileSync('tar', ['-tvf', file], {
      encoding: 'utf8',
      env: { ...process.env, TZ: 'UTC', LC_ALL: 'C' },
    });

    expect(names.trim().split('\n')).toEqual([
      'manifest.json',
      'attempts.json',
      'logs/api.log',
      'qa.json',
    ]);
    expect(log).toBe('listening\n');
    listing
      .trim()
      .split('\n')
      .forEach((line) => {
        expect(line).toMatch(/^-rw-r--r-- .*\b0\b.*\b1980\b/);
      });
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

  it.each([
    ['空', 'archive_malformed', () => Buffer.alloc(0)],
    ['終わりの印だけ', 'manifest_invalid', () => Buffer.alloc(1024)],
    [
      '途中で切れたもの',
      'archive_malformed',
      (content: Buffer) => content.subarray(0, content.length - 512),
    ],
    [
      '後ろに足したもの',
      'archive_malformed',
      (content: Buffer) => Buffer.concat([content, Buffer.alloc(512)]),
    ],
    [
      '前に足したもの',
      'archive_malformed',
      (content: Buffer) => Buffer.concat([Buffer.alloc(512), content]),
    ],
    [
      '2 つつないだもの',
      'archive_malformed',
      (content: Buffer) => Buffer.concat([content, content]),
    ],
  ])('決まった形でないバイト列（%s）は読まない', (_name, code, change) => {
    const content = Buffer.from(newArchive(PASSED_ONCE).content);

    expect(issueOf(change(content))).toEqual({ code });
  });

  it('大きさの欄が中身より大きいヘッダを、範囲の外まで読まない', () => {
    const content = Buffer.from(newArchive(PASSED_ONCE).content);
    content.write('77777777777', 124, 'latin1');

    expect(issueOf(content)).toEqual({ code: 'archive_malformed' });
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
    const changed = newItem('manifest.json', JSON.stringify({ ...manifest, files }));

    expect(issueOf(renderQaTar([changed, ...entries]))).toEqual({
      code: 'files_mismatched',
      paths: ['logs/api.log'],
    });
  });

  it('同じパスが 2 回入ったまとめと、順番の違うまとめは読まない', () => {
    const contents = newContents(PASSED_ONCE[0] ?? newReport(FIRST, {}), readHistory(PASSED_ONCE));
    const entries = listEntries(contents);
    const [manifest, ...files] = entries;

    const unmatched = { code: 'files_mismatched', paths: [] };
    const head = manifest === undefined ? [] : [manifest];

    expect(readQaEvidence(renderQaTar(entries))._unsafeUnwrap().facts.runId).toBe(FIRST);
    expect(issueOf(renderQaTar([...entries, ...files.slice(-1)]))).toEqual(unmatched);
    expect(issueOf(renderQaTar([...head, ...files.toReversed()]))).toEqual(unmatched);
    expect(issueOf(renderQaTar(files))).toEqual({ code: 'manifest_invalid' });
  });

  it('一覧と中身の両方に同じパスが 2 回あるまとめは読まない', () => {
    const [report = newReport(FIRST, {})] = PASSED_ONCE;
    const contents = newContents(report, readHistory(PASSED_ONCE));
    const items = [...contents.items, newItem('logs/api.log', 'listening\n')];

    expect(issueOf(newQaEvidenceArchive({ ...contents, items }).content)).toEqual({
      code: 'files_mismatched',
      paths: [],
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
