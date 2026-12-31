import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { QaRunIdSchema } from './qa.type.ts';
import { readQaReportAttempts } from './qa-attempts-report.ts';
import {
  type QaReportAttemptHistory,
  QaReportAttemptHistorySchema,
} from './qa-attempts-report.type.ts';
import { checkQaEvidence, newQaEvidenceAssetName, readQaEvidence } from './qa-evidence.ts';
import type { QaEvidenceArchive, QaEvidenceKind } from './qa-evidence.type.ts';
import { buildQaEvidence, QA_EVIDENCE_LIMITS, saveQaEvidence } from './qa-evidence-build.ts';
import { type QaEvidenceLimits, QaEvidenceLimitsSchema } from './qa-evidence-build.type.ts';
import { QaSecretValueSchema } from './qa-evidence-secret.type.ts';
import { parseQaTar } from './qa-evidence-tar.ts';
import { parseQaMarkValue } from './qa-mark.ts';
import { readQaLocalPaths } from './qa-redact.ts';
import { DirectoryPathSchema } from './runner.type.ts';

const HEAD = 'a1'.repeat(20);
const QA_SHA = 'c3'.repeat(20);
const RUN_ID = 'qr_20261231_090009_00000009';
const SECRET = 'fake-secret-value';
const OUTSIDE = 'outside-of-the-run';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
const SPEC = 'e2e/qa/invoices.list.qa.spec.ts';
const FAILED_DIR = 'qa-invoices-01-請求書を作成できる-chromium';
const OTHER_DIR = 'qa-invoices-02-一覧を開ける-chromium';

const tempDirs: string[] = [];

afterEach(() => {
  tempDirs.splice(0).forEach((dir) => {
    rmSync(dir, { recursive: true, force: true });
  });
});

const createTempDir = (): string => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'keel-qa-evidence-build-')));
  tempDirs.push(dir);
  return dir;
};

const newTrace = (text: string): Buffer => {
  const name = Buffer.from('test.trace');
  const content = Buffer.from(text);
  const fields = Buffer.alloc(26);
  fields.writeUInt32LE(crc32(content), 10);
  fields.writeUInt32LE(content.length, 14);
  fields.writeUInt32LE(content.length, 18);
  fields.writeUInt16LE(name.length, 22);
  const local = Buffer.concat([Buffer.from('PK\x03\x04'), fields, name, content]);
  const central = Buffer.concat([Buffer.from('PK\x01\x02\0\0'), fields, Buffer.alloc(14), name]);
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 'latin1');
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(local.length, 16);
  return Buffer.concat([local, central, end]);
};

const newCase = (testId: string, status: 'passed' | 'failed', line: number) => ({
  testId,
  title: testId,
  featureId: null,
  category: null,
  oracle: null,
  oracleKind: null,
  expectation: null,
  pending: [],
  file: SPEC,
  line,
  status,
  durationMs: 1,
});

const newFailure = (testId: string, directory: string, line: number) => ({
  testId,
  oracle: null,
  file: SPEC,
  line,
  kind: 'assertion_failed',
  fingerprint: 'sha1:0123456789ab',
  message: `応答が違います: {"password":"fake"} ${SECRET}`,
  artifacts: {
    trace: `.keel/qa-runs/${RUN_ID}/test-results/${directory}/trace.zip`,
    screenshots: [`.keel/qa-runs/${RUN_ID}/test-results/${directory}/test-failed-1.png`],
  },
  reproduce: `keel qa run --spec ${SPEC}:${line}`,
});

type Overrides = Readonly<Record<string, unknown>>;

const newReportJson = (overrides: Overrides = {}) => ({
  schema: 'keel.qa.run/v1',
  command: 'keel qa run',
  ok: false,
  exitCode: 1,
  category: 'check_failed',
  runId: RUN_ID,
  git: { sha: HEAD, dirty: false },
  env: { webUrl: 'http://web', apiUrl: 'http://api', databaseUrl: 'postgresql://***@db:5432/x' },
  phases: [],
  guard: {
    ok: true,
    qaSha: QA_SHA,
    protectedDiff: [],
    executedEqualsListed: true,
    allExpectedPassed: false,
    skipped: 0,
  },
  tests: {
    listed: 3,
    executed: 3,
    passed: 1,
    failed: 2,
    skipped: 0,
    failedIds: ['C01', 'C02'],
    pending: [],
    titleWarnings: [],
    failures: [newFailure('C01', FAILED_DIR, 1), newFailure('C02', OTHER_DIR, 2)],
    cases: [newCase('C01', 'failed', 1), newCase('C02', 'failed', 2), newCase('C03', 'passed', 3)],
  },
  coverage: { status: 'unavailable', reason: 'tests_not_run', message: '判定できません' },
  error: { phase: 'TEST', code: 'test_failed', message: '失敗しました' },
  teardown: { ok: true },
  ...overrides,
});

type Run = {
  readonly root: string;
  readonly runDir: string;
  readonly project: string;
};

const writeText = (path: string, content: string | Uint8Array): void => {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, content);
};

const createRun = (overrides: Overrides = {}): Run => {
  const root = createTempDir();
  const project = join(root, 'home', 'work', 'app');
  const runDir = join(root, 'store', RUN_ID);
  mkdirSync(join(project, '.keel', 'qa-runs'), { recursive: true });
  const files: readonly (readonly [string, string | Uint8Array])[] = [
    ['report.json', JSON.stringify(newReportJson(overrides))],
    [
      'started.json',
      JSON.stringify({
        schema: 'keel.qa.start/v1',
        runId: RUN_ID,
        startedAt: '2026-12-31T09:00:09.000Z',
        headSha: HEAD,
        dirty: false,
        qaSha: QA_SHA,
        spec: null,
        grep: null,
        projectPath: '.',
      }),
    ],
    ['api.log', `listening ${project}/src/a.ts\nsession=${SECRET}\n`],
    ['playwright-test.log', `${JSON.stringify({ configFile: `${project}/a.mjs` }, null, 2)}\n\n\n`],
    ['tests.json', '{}'],
    ['qa-report.md', 'old report'],
    ['playwright.qa.config.mjs', `export default '${project}'`],
    ['test-results/.last-run.json', '{}'],
    [`test-results/${FAILED_DIR}/trace.zip`, newTrace('{"type":"before"}')],
    [`test-results/${FAILED_DIR}/test-failed-1.png`, PNG],
    [`test-results/${FAILED_DIR}/error-context.md`, `- text: ${SECRET}\n`],
    [`test-results/${OTHER_DIR}/trace.zip`, newTrace('{"type":"after"}')],
    [`test-results/${OTHER_DIR}/test-failed-1.png`, PNG],
  ];
  files.forEach(([path, content]) => {
    writeText(join(runDir, path), content);
  });
  mkdirSync(join(runDir, 'test-results', 'qa-invoices-03-passed-chromium'));
  symlinkSync(runDir, join(project, '.keel', 'qa-runs', RUN_ID));
  return { root, runDir, project };
};

const readHistory = ({ project }: Run): QaReportAttemptHistory =>
  QaReportAttemptHistorySchema.parse(
    readQaReportAttempts(DirectoryPathSchema.parse(join(project, '.keel', 'qa-runs', RUN_ID))),
  );

const VALID_HISTORY = QaReportAttemptHistorySchema.parse({
  status: 'evaluated',
  mark: { attempts: 1, flaky: 0, firstFailRunId: RUN_ID },
  attempts: [
    {
      runId: RUN_ID,
      startedAt: '2026-12-31T09:00:09.000Z',
      outcome: 'failed',
      failedTestIds: ['C01', 'C02'],
    },
  ],
  flakyTestIds: [],
  unfinished: 0,
  outOfScope: { otherProject: 0, partial: 0, withoutQaSha: 0, dirty: 0, stoppedBeforeTest: 0 },
  laterRuns: { counted: 0, failed: 0 },
  brokenRuns: [],
});

const buildWith = (
  run: Run,
  kind: QaEvidenceKind,
  limits: Partial<Record<keyof QaEvidenceLimits, number>> = {},
  runDir = join(run.project, '.keel', 'qa-runs', RUN_ID),
  secret = SECRET,
) =>
  buildQaEvidence({
    runDir: DirectoryPathSchema.parse(runDir),
    kind,
    history: VALID_HISTORY,
    redaction: {
      secrets: [QaSecretValueSchema.parse(secret)],
      localPaths: readQaLocalPaths(run.project, {
        homeDir: join(run.root, 'home'),
      })._unsafeUnwrap(),
    },
    limits: QaEvidenceLimitsSchema.parse({ ...QA_EVIDENCE_LIMITS, ...limits }),
  });

const build = (
  run: Run,
  kind: QaEvidenceKind = 'full',
  limits: Partial<Record<keyof QaEvidenceLimits, number>> = {},
): QaEvidenceArchive => buildWith(run, kind, limits)._unsafeUnwrap();

const listPaths = ({ manifest }: QaEvidenceArchive): readonly string[] =>
  manifest.files.map(({ path }) => path);

const listDrops = ({ manifest }: QaEvidenceArchive): readonly string[] =>
  manifest.dropped.map(({ path, reason }) => `${path}: ${reason}`);

const readFile = ({ content }: QaEvidenceArchive, target: string): string =>
  Buffer.from(
    parseQaTar(content)
      ._unsafeUnwrap()
      .find(({ path }) => path === target)?.content ?? [],
  ).toString('utf8');

const artifact = (run: Run, ...names: readonly string[]): string =>
  join(run.runDir, 'test-results', ...names);

const ALL_PATHS = [
  'attempts.json',
  'failures/001/error-context.md',
  'failures/001/test-failed-1.png',
  'failures/001/trace.zip',
  'failures/002/test-failed-1.png',
  'failures/002/trace.zip',
  'logs/api.log',
  'logs/playwright-test.log',
  'qa.json',
];

describe('buildQaEvidence の中身', () => {
  it('文章だけのまとめには、報告・履歴・ログだけを入れる', () => {
    const archive = build(createRun(), 'text');

    expect(archive.manifest.kind).toBe('text');
    expect(listPaths(archive)).toEqual([
      'attempts.json',
      'logs/api.log',
      'logs/playwright-test.log',
      'qa.json',
    ]);
    expect(archive.manifest.dropped).toEqual([]);
  });

  it('全部のまとめには、失敗したケースの trace・画面・説明も入れ、どのケースかを書く', () => {
    const archive = build(createRun());

    expect(listPaths(archive)).toEqual(ALL_PATHS);
    expect(archive.manifest.dropped).toEqual([]);
    expect(
      archive.manifest.files.flatMap(({ path, testId }) =>
        path.endsWith('trace.zip') ? [[path, testId]] : [],
      ),
    ).toEqual([
      ['failures/001/trace.zip', 'C01'],
      ['failures/002/trace.zip', 'C02'],
    ]);
  });

  it('作ったまとめは、同じ実行の印と一致する', () => {
    const run = createRun();
    const archive = build(run);
    const { facts } = readQaEvidence(archive.content)._unsafeUnwrap();
    const mark = parseQaMarkValue({
      ...readHistory(run).mark,
      runId: RUN_ID,
      testedSha: HEAD,
      qaSha: QA_SHA,
      pr: 1,
      prHeadSha: HEAD,
      unverifiedDelta: 'none',
      verdict: 'failed',
      evidence: archive.sha256,
      dropped: archive.manifest.dropped.length,
    })._unsafeUnwrap();

    expect(facts.verdict).toBe('failed');
    expect(checkQaEvidence({ mark, archive: archive.content })._unsafeUnwrap().facts).toEqual(
      facts,
    );
  });

  it('同じ実行から 2 回作っても、時刻と権限の違う写しから作っても、同じバイト列になる', () => {
    const run = createRun();
    const first = build(run);
    const copy: Run = { ...run, runDir: join(run.root, 'copy', RUN_ID) };
    cpSync(run.runDir, copy.runDir, { recursive: true });
    readdirSync(copy.runDir).forEach((name) => {
      utimesSync(join(copy.runDir, name), 1, 1);
    });
    chmodSync(join(copy.runDir, 'api.log'), 0o600);

    expect(build(run).sha256).toBe(first.sha256);
    expect(buildWith(run, 'full', {}, copy.runDir)._unsafeUnwrap().sha256).toBe(first.sha256);
  });

  it('報告・ログ・説明の秘密とローカルのパスを伏せ、まとめのどこにも残さない', () => {
    const run = createRun();
    const archive = build(run);
    const text = Buffer.from(archive.content).toString('latin1');

    expect(readFile(archive, 'logs/api.log')).toBe('listening ./src/a.ts\nsession=<redacted>\n');
    expect(readFile(archive, 'logs/playwright-test.log')).toContain('"configFile": "./a.mjs"');
    expect(readFile(archive, 'failures/001/error-context.md')).toBe('- text: <redacted>\n');
    expect(readFile(archive, 'qa.json')).toContain('{\\"password\\":\\"<redacted>\\"} <redacted>');
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain(run.root);
  });
});

describe('buildQaEvidence が落とすもの', () => {
  it('既知の秘密がある trace だけを、まるごと落とす', () => {
    const run = createRun();
    writeFileSync(artifact(run, FAILED_DIR, 'trace.zip'), newTrace(`{"value":"${SECRET}"}`));
    const archive = build(run);

    expect(archive.manifest.dropped).toEqual([
      { path: 'failures/001/trace.zip', testId: 'C01', reason: 'secret_found' },
    ]);
    expect(listPaths(archive)).toEqual(
      ALL_PATHS.filter((path) => path !== 'failures/001/trace.zip'),
    );
    expect(readQaEvidence(archive.content)._unsafeUnwrap().facts.dropped).toBe(1);
  });

  it('読めない trace、画像でない画面、既知の秘密がある画像を落とす', () => {
    const run = createRun();
    writeFileSync(artifact(run, FAILED_DIR, 'trace.zip'), 'broken');
    writeFileSync(artifact(run, FAILED_DIR, 'test-failed-1.png'), 'text');
    writeFileSync(
      artifact(run, OTHER_DIR, 'test-failed-1.png'),
      Buffer.concat([PNG, Buffer.from(SECRET)]),
    );

    expect(listDrops(build(run)).toSorted()).toEqual([
      'failures/001/test-failed-1.png: not_an_image',
      'failures/001/trace.zip: trace_unreadable',
      'failures/002/test-failed-1.png: secret_found',
    ]);
  });

  it('リンクはたどらず、外のファイルを入れない', () => {
    const run = createRun();
    const outside = join(run.root, 'outside');
    writeText(join(outside, 'trace.zip'), newTrace(OUTSIDE));
    writeText(join(outside, 'secret.txt'), OUTSIDE);
    symlinkSync(join(outside, 'secret.txt'), join(run.runDir, 'web.log'));
    linkSync(join(outside, 'secret.txt'), join(run.runDir, 'hard.log'));
    symlinkSync(join(outside, 'missing'), join(run.runDir, 'dangling.log'));
    rmSync(artifact(run, FAILED_DIR, 'trace.zip'));
    symlinkSync(join(outside, 'trace.zip'), artifact(run, FAILED_DIR, 'trace.zip'));
    symlinkSync(outside, artifact(run, 'zz-link'));
    const archive = build(run);

    expect(listDrops(archive).toSorted()).toEqual([
      'failures/001/trace.zip: symbolic_link',
      'failures/003: symbolic_link',
      'logs/dangling.log: symbolic_link',
      'logs/hard.log: hard_link',
      'logs/web.log: symbolic_link',
    ]);
    expect(Buffer.from(archive.content).includes(OUTSIDE)).toBe(false);
  });

  it('test-results がリンクなら、中を読まない', () => {
    const run = createRun();
    const outside = join(run.root, 'outside');
    cpSync(join(run.runDir, 'test-results'), outside, { recursive: true });
    rmSync(join(run.runDir, 'test-results'), { recursive: true });
    symlinkSync(outside, join(run.runDir, 'test-results'));

    expect(listDrops(build(run))).toEqual(['failures: symbolic_link']);
    expect(listDrops(build(run, 'text'))).toEqual([]);
  });

  it('ファイルでないものは、読もうとして止まらずに落とす', () => {
    const run = createRun();
    execFileSync('mkfifo', [join(run.runDir, 'pipe.log')]);
    mkdirSync(join(run.runDir, 'dir.log'));

    expect(listDrops(build(run)).toSorted()).toEqual([
      'logs/dir.log: not_regular_file',
      'logs/pipe.log: not_regular_file',
    ]);
  });

  it('まとめのパスに使えない名前は、安全な文字に置き換えて理由を書く', () => {
    const run = createRun();
    writeFileSync(join(run.runDir, '..log'), 'x');
    writeFileSync(join(run.runDir, `秘密 ${SECRET}.log`), 'x');
    writeFileSync(join(run.runDir, `${SECRET}.log`), 'x');
    writeFileSync(join(run.runDir, `${'a'.repeat(200)}.log`), 'x');
    const archive = build(run);

    expect(archive.manifest.dropped.map(({ reason }) => reason)).toEqual([
      'name_unsupported',
      'name_unsupported',
      'name_unsupported',
      'name_unsupported',
    ]);
    expect(Buffer.from(archive.content).includes(SECRET)).toBe(false);
  });

  it('大きすぎるファイルを、種類ごとの上限で落とす', () => {
    const run = createRun();
    writeFileSync(join(run.runDir, 'web.log'), 'x'.repeat(5_000));

    expect(listDrops(build(run, 'full', { textBytes: 4_999 }))).toEqual([
      'logs/web.log: too_large',
    ]);
    expect(listDrops(build(run, 'full', { textBytes: 5_000 }))).toEqual([]);
    expect(listDrops(build(run, 'full', { imageBytes: 9 }))).toEqual([
      'failures/001/test-failed-1.png: too_large',
      'failures/002/test-failed-1.png: too_large',
    ]);
    expect(listDrops(build(run, 'full', { traceBytes: 9 }))).toEqual([
      'failures/001/trace.zip: too_large',
      'failures/002/trace.zip: too_large',
    ]);
  });

  it('全体の上限を超えたら、後ろのケースの trace から落とし、報告とログは残す', () => {
    const run = createRun();
    const all = build(run).manifest.files.reduce((total, { bytes }) => total + bytes, 0);

    expect(listDrops(build(run, 'full', { bundleBytes: all }))).toEqual([]);
    expect(listDrops(build(run, 'full', { bundleBytes: all - 1 }))).toEqual([
      'failures/002/trace.zip: bundle_too_large',
    ]);
    expect(listPaths(build(run, 'full', { bundleBytes: 0 }))).toEqual(['attempts.json', 'qa.json']);
  });

  it('ファイルの数の上限を超えたら、後ろから落とす', () => {
    expect(listDrops(build(createRun(), 'full', { files: 6 }))).toEqual([
      'failures/002/trace.zip: too_many_files',
    ]);
  });
});

describe('buildQaEvidence が作らないとき', () => {
  const issueOf = (run: Run) => buildWith(run, 'full')._unsafeUnwrapErr();

  it('報告が無い、リンクである、大きすぎる、形が違うなら作らない', () => {
    const missing = createRun();
    rmSync(join(missing.runDir, 'report.json'));
    const linked = createRun();
    cpSync(join(linked.runDir, 'report.json'), join(linked.root, 'report.json'));
    rmSync(join(linked.runDir, 'report.json'));
    symlinkSync(join(linked.root, 'report.json'), join(linked.runDir, 'report.json'));
    const broken = createRun();
    writeFileSync(join(broken.runDir, 'report.json'), '{');

    expect(issueOf(missing)).toEqual({ code: 'report_unreadable', reason: 'unreadable' });
    expect(issueOf(linked)).toEqual({ code: 'report_unreadable', reason: 'symbolic_link' });
    expect(buildWith(createRun(), 'full', { textBytes: 10 })._unsafeUnwrapErr()).toEqual({
      code: 'report_unreadable',
      reason: 'too_large',
    });
    expect(issueOf(broken)).toEqual({ code: 'report_schema_invalid' });
    expect(issueOf(createRun({ schema: 'other' }))).toEqual({ code: 'report_schema_invalid' });
  });

  it('コミットか QA のコミットを特定できない実行、ディレクトリ名と違う実行からは作らない', () => {
    [
      { git: { sha: null, dirty: false } },
      { guard: { ...newReportJson().guard, qaSha: null } },
      { runId: 'qr_20261231_090009_0000000a' },
    ].forEach((overrides) => {
      expect(issueOf(createRun(overrides))).toEqual({ code: 'run_not_identified' });
    });
  });

  it('実行のディレクトリが無ければ作らない', () => {
    const run = createRun();

    expect(buildWith(run, 'full', {}, join(run.root, 'none'))._unsafeUnwrapErr()).toEqual({
      code: 'run_dir_unreadable',
    });
  });

  it('伏せたことで報告の形が変わるなら、まとめを返さない', () => {
    const run = createRun();

    expect(buildWith(run, 'full', {}, run.runDir, 'check_failed')._unsafeUnwrapErr()).toEqual({
      code: 'evidence_rejected',
      issue: { code: 'report_invalid' },
    });
  });

  it('検証を通らないまとめ（未コミットの変更がある実行など）は返さない', () => {
    expect(issueOf(createRun({ git: { sha: HEAD, dirty: true } }))).toEqual({
      code: 'evidence_rejected',
      issue: { code: 'contents_inconsistent', reason: 'uncommitted_changes' },
    });
  });
});

describe('saveQaEvidence', () => {
  it('決まった名前で、持ち主だけが読めるファイルに書き、次のまとめの中身を変えない', () => {
    const run = createRun();
    const archive = build(run);
    const directory = DirectoryPathSchema.parse(run.runDir);
    const path = saveQaEvidence({ directory, archive })._unsafeUnwrap();

    expect(path).toBe(join(run.runDir, newQaEvidenceAssetName(QaRunIdSchema.parse(RUN_ID))));
    expect(readFileSync(path).equals(archive.content)).toBe(true);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(build(run).sha256).toBe(archive.sha256);
    expect(saveQaEvidence({ directory, archive })._unsafeUnwrap()).toBe(path);
  });

  it('同じ名前で中身の違うファイルやリンクがあれば、書き換えない', () => {
    const run = createRun();
    const archive = build(run);
    const directory = DirectoryPathSchema.parse(run.runDir);
    const path = join(run.runDir, newQaEvidenceAssetName(QaRunIdSchema.parse(RUN_ID)));
    const target = join(run.root, 'target');
    writeFileSync(path, 'other');

    expect(saveQaEvidence({ directory, archive })._unsafeUnwrapErr()).toEqual({
      code: 'evidence_exists_with_other_content',
    });
    expect(readFileSync(path, 'utf8')).toBe('other');

    rmSync(path);
    symlinkSync(target, path);
    expect(saveQaEvidence({ directory, archive })._unsafeUnwrapErr()).toEqual({
      code: 'evidence_exists_with_other_content',
    });
    expect(readdirSync(run.root)).not.toContain('target');
  });

  it('書けないディレクトリなら、失敗を返す', () => {
    const run = createRun();

    expect(
      saveQaEvidence({
        directory: DirectoryPathSchema.parse(join(run.root, 'none')),
        archive: build(run),
      })._unsafeUnwrapErr(),
    ).toEqual({ code: 'evidence_write_failed' });
  });
});
