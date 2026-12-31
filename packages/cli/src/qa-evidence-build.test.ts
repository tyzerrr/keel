import { execFile, execFileSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { QaRunIdSchema } from './qa.type.ts';
import { readQaReportAttempts } from './qa-attempts-report.ts';
import {
  type QaReportAttemptHistory,
  QaReportAttemptHistorySchema,
} from './qa-attempts-report.type.ts';
import {
  checkQaEvidence,
  newQaEvidenceAssetName,
  QA_EVIDENCE_ATTEMPTS_PATH,
  QA_EVIDENCE_REPORT_PATH,
  readQaEvidence,
  renderQaEvidenceJson,
} from './qa-evidence.ts';
import {
  QA_EVIDENCE_MAX_ARCHIVE_BYTES,
  QA_EVIDENCE_MAX_FILES,
  type QaEvidenceArchive,
  type QaEvidenceKind,
} from './qa-evidence.type.ts';
import { buildQaEvidence, QA_EVIDENCE_LIMITS, saveQaEvidence } from './qa-evidence-build.ts';
import { type QaEvidenceLimits, QaEvidenceLimitsSchema } from './qa-evidence-build.type.ts';
import { QaSecretValueSchema } from './qa-evidence-secret.type.ts';
import { parseQaTar } from './qa-evidence-tar.ts';
import { parseQaMarkValue } from './qa-mark.ts';
import { readQaLocalPaths } from './qa-redact.ts';
import { DirectoryPathSchema } from './runner.type.ts';
import { newQaZip } from './testing/qa-zip.ts';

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

const newTrace = (content: string): Buffer => newQaZip([{ name: 'test.trace', content }]);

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

const runFile = promisify(execFile);

const BUILD_MODULE = pathToFileURL(join(import.meta.dirname, 'qa-evidence-build.ts')).href;

const WRITER = `
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { saveQaEvidence } from ${JSON.stringify(BUILD_MODULE)};
const [root, source, writer, writers, rounds] = process.argv.slice(1);
const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
const archive = { manifest, content: readFileSync(source), sha256: '' };
const deadline = performance.now() + 30_000;
const results = Array.from({ length: Number(rounds) }, (_, round) => {
  const gate = join(root, 'gate-' + round);
  const directory = join(root, 'output-' + round);
  mkdirSync(gate, { recursive: true });
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(gate, writer), '');
  while (readdirSync(gate).length < Number(writers)) {
    if (performance.now() > deadline) {
      process.stderr.write('同時に書く相手のプロセスが、30 秒待ってもそろいませんでした');
      process.exit(1);
    }
  }
  return saveQaEvidence({ directory, archive }).match(() => 'saved', ({ code }) => code);
});
process.stdout.write(JSON.stringify(results));
`;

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

const newRequest = (
  run: Run,
  kind: QaEvidenceKind,
  limits: Partial<Record<keyof QaEvidenceLimits, number>> = {},
  runDir = join(run.project, '.keel', 'qa-runs', RUN_ID),
  secret = SECRET,
) => ({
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

const buildWith = (...request: Parameters<typeof newRequest>) =>
  buildQaEvidence(newRequest(...request));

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

  it.each([
    ['ディレクトリの名前', 'NFC', 'NFD'],
    ['報告の中のパス', 'NFD', 'NFC'],
  ])('%sの濁点が分かれていても、どのケースかを書く', (_name, reported, stored) => {
    const { tests } = newReportJson();
    const [, other] = tests.failures;
    const run = createRun({
      tests: { ...tests, failures: [newFailure('C01', FAILED_DIR.normalize(reported), 1), other] },
    });
    renameSync(artifact(run, FAILED_DIR), join(run.root, 'moved'));
    renameSync(join(run.root, 'moved'), artifact(run, FAILED_DIR.normalize(stored)));

    expect(FAILED_DIR.normalize('NFD')).not.toBe(FAILED_DIR.normalize('NFC'));
    expect(
      build(run).manifest.files.flatMap(({ path, testId }) =>
        path.endsWith('trace.zip') ? [testId] : [],
      ),
    ).toEqual(['C01', 'C02']);
  });

  it('飛ばしたケースのある実行からも、飛ばした数を残したまとめを作る', () => {
    const { guard, tests } = newReportJson();
    const run = createRun({
      exitCode: 3,
      category: 'guard_violation',
      guard: { ...guard, ok: false, executedEqualsListed: false, skipped: 1 },
      tests: {
        ...tests,
        executed: 1,
        failed: 0,
        skipped: 2,
        failedIds: [],
        failures: [],
        cases: tests.cases.map((item) =>
          item.status === 'failed' ? { ...item, status: 'skipped' } : item,
        ),
      },
      error: { phase: 'TEST', code: 'post_run_guard_failed', message: 'skipped_tests' },
    });
    const history = readHistory(run);
    const archive = buildQaEvidence({ ...newRequest(run, 'full'), history })._unsafeUnwrap();
    const { facts, report } = readQaEvidence(archive.content)._unsafeUnwrap();

    expect(facts.verdict).toBe('guard_violation');
    expect(report.tests).toMatchObject({ skipped: 2, passed: 1 });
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

describe('buildQaEvidence が書く JSON', () => {
  it('秘密・パス・入れ子の JSON・添付を伏せた後も、決まった書き方のままにする', () => {
    const secret = 'fake "値"\n-----\\0001';
    const attached = Buffer.from(`{"token":"fake-token","note":${JSON.stringify(secret)}}`);
    const message = [
      `{\n  "password": "fake"\n}`,
      `値 ${secret} と ${JSON.stringify(secret)}`,
      `"body": "${attached.toString('base64')}"`,
      'x-api-key: fake',
      '{"password":12345678}',
    ].join('\n');
    const { tests } = newReportJson();
    const run = createRun({
      tests: { ...tests, failures: tests.failures.map((failure) => ({ ...failure, message })) },
    });
    const archive = buildWith(run, 'full', {}, run.runDir, secret)._unsafeUnwrap();
    const text = readFile(archive, 'qa.json');

    expect(text).toContain('<redacted>');
    expect(text).not.toContain('fake');
    expect(text).toBe(Buffer.from(renderQaEvidenceJson(JSON.parse(text))).toString('utf8'));
  });

  it('後から別の実行をして履歴が変わっても、同じ実行のまとめは変わらない', () => {
    const run = createRun();
    const later = QaReportAttemptHistorySchema.parse({
      ...VALID_HISTORY,
      laterRuns: { counted: 2, failed: 1 },
      brokenRuns: [{ runId: 'qr_20261231_090010_00000010', reason: 'report_unreadable' }],
    });

    expect(
      buildQaEvidence({ ...newRequest(run, 'full'), history: later })._unsafeUnwrap().sha256,
    ).toBe(build(run).sha256);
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

  it('使えない名前を置き換えた結果が、ほかのファイルと重ならない', () => {
    const run = createRun();
    ['a b.log', 'a?b.log', 'unsupported-001-a_b.log'].forEach((name) => {
      writeFileSync(join(run.runDir, name), 'x');
    });
    const archive = build(run, 'text');

    expect(listDrops(archive)).toEqual([
      'logs/unsupported-001-a_b.log: name_unsupported',
      'logs/unsupported-002-a_b.log: name_unsupported',
      'logs/unsupported-005-unsupported-001-a_b.log: name_unsupported',
    ]);
    expect(listPaths(archive)).toEqual([
      'attempts.json',
      'logs/api.log',
      'logs/playwright-test.log',
      'qa.json',
    ]);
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

  it('全体の上限を超えたら、trace より先に、後ろのケースの画面を入れる', () => {
    const run = createRun();
    const { files } = build(run).manifest;
    const total = files.reduce((sum, { bytes }) => sum + bytes, 0);
    const laterCase = files
      .filter(({ path }) => path.startsWith('failures/002/'))
      .reduce((sum, { bytes }) => sum + bytes, 0);

    expect(listPaths(build(run, 'full', { bundleBytes: total - laterCase }))).toContain(
      'failures/002/test-failed-1.png',
    );
  });

  it('上限いっぱいのまとめも、読む側の上限に収まる', () => {
    const required = [QA_EVIDENCE_REPORT_PATH, QA_EVIDENCE_ATTEMPTS_PATH];
    const headerBytes = QA_EVIDENCE_MAX_FILES * 1024;

    expect(QA_EVIDENCE_LIMITS.files + required.length).toBe(QA_EVIDENCE_MAX_FILES);
    expect(QA_EVIDENCE_LIMITS.bundleBytes + headerBytes).toBeLessThan(
      QA_EVIDENCE_MAX_ARCHIVE_BYTES,
    );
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

  it.each([
    ['今回通ったケースの ID', 'passed-case'],
    ['前の試行で落ちたケースの ID', 'removed-case'],
    ['落ちたケースの ID の一覧', 'listed-only'],
    ['失敗の説明の ID', 'described-only'],
  ])('伏せる値が%sと重なり、結果が変わるなら、まとめを返さない', (_name, secret) => {
    const { tests } = newReportJson();
    const [first, second] = tests.cases;
    const run = createRun({
      tests: {
        ...tests,
        failedIds: [...tests.failedIds, 'listed-only-C04'],
        failures: [...tests.failures, newFailure('described-only-C05', FAILED_DIR, 5)],
        cases: [first, second, newCase('passed-case-C03', 'passed', 3)],
      },
    });
    const priorRunId = 'qr_20261231_090008_00000008';
    const [current] = VALID_HISTORY.attempts;
    const history = QaReportAttemptHistorySchema.parse({
      ...VALID_HISTORY,
      mark: { attempts: 2, flaky: 0, firstFailRunId: priorRunId },
      attempts: [
        {
          runId: priorRunId,
          startedAt: '2026-12-31T09:00:08.000Z',
          outcome: 'failed',
          failedTestIds: ['removed-case-C09'],
        },
        current,
      ],
    });
    const buildHiding = (value: string) =>
      buildQaEvidence({ ...newRequest(run, 'full', {}, run.runDir, value), history });

    expect(buildHiding(SECRET)._unsafeUnwrap().manifest.dropped).toEqual([]);
    expect(buildHiding(secret)._unsafeUnwrapErr()).toEqual({ code: 'redaction_changed_results' });
  });

  it('検証を通らないまとめ（未コミットの変更がある実行など）は返さない', () => {
    expect(issueOf(createRun({ git: { sha: HEAD, dirty: true } }))).toEqual({
      code: 'evidence_rejected',
      issue: { code: 'contents_inconsistent', reason: 'uncommitted_changes' },
    });
  });
});

describe('saveQaEvidence', () => {
  const createOutput = (run: Run) => {
    const directory = DirectoryPathSchema.parse(join(run.root, 'output'));
    mkdirSync(directory);
    return {
      directory,
      path: join(directory, newQaEvidenceAssetName(QaRunIdSchema.parse(RUN_ID))),
    };
  };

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
    expect(readdirSync(run.runDir).filter((name) => name.includes('.partial'))).toEqual([]);

    rmSync(path);
    symlinkSync(target, path);
    expect(saveQaEvidence({ directory, archive })._unsafeUnwrapErr()).toEqual({
      code: 'evidence_exists_with_other_content',
    });
    expect(readdirSync(run.root)).not.toContain('target');
  });

  it('ほかの書き出しの途中のファイルに触れずに書き終え、自分の途中のファイルは残さない', () => {
    const run = createRun();
    const archive = build(run);
    const { directory, path } = createOutput(run);
    const target = join(run.root, 'target');
    const others = [`${path}.partial`, `${path}.partial-link`, `${path}.partial-other`];
    const [file = '', link = '', other = ''] = others;
    writeFileSync(target, 'target');
    writeFileSync(file, 'file');
    symlinkSync(target, link);
    writeText(join(other, 'content'), 'other');

    expect(saveQaEvidence({ directory, archive })._unsafeUnwrap()).toBe(path);
    expect(readFileSync(path).equals(archive.content)).toBe(true);
    expect(readdirSync(directory)).toEqual([path, ...others].map((name) => basename(name)));
    expect([file, link, join(other, 'content')].map((name) => readFileSync(name, 'utf8'))).toEqual([
      'file',
      'target',
      'other',
    ]);
  });

  it('途中のファイルの名前のディレクトリがあっても書ける', () => {
    const run = createRun();
    const { directory, path } = createOutput(run);
    mkdirSync(`${path}.partial`);

    expect(saveQaEvidence({ directory, archive: build(run) })._unsafeUnwrap()).toBe(path);
  });

  it('名前を付けた直後に止まり、名前が 2 つあっても、次に同じまとめを書ける', () => {
    const run = createRun();
    const archive = build(run);
    const { directory, path } = createOutput(run);
    saveQaEvidence({ directory, archive })._unsafeUnwrap();
    linkSync(path, join(run.root, 'other-name'));

    expect(saveQaEvidence({ directory, archive })._unsafeUnwrap()).toBe(path);
    expect(readFileSync(path).equals(archive.content)).toBe(true);
  });

  const saveTogether = async (sources: readonly Uint8Array[], rounds: number) => {
    const run = createRun();
    const { manifest } = build(run);
    writeFileSync(join(run.root, 'manifest.json'), JSON.stringify(manifest));
    const written = await Promise.all(
      sources.map(async (content, index) => {
        const source = join(run.root, `source-${index}`);
        writeFileSync(source, content);
        const { stdout } = await runFile(process.execPath, [
          '--input-type=module',
          '--eval',
          WRITER,
          run.root,
          source,
          `writer-${index}`,
          String(sources.length),
          String(rounds),
        ]);
        return z.array(z.string()).parse(JSON.parse(stdout));
      }),
    );
    return Array.from({ length: rounds }, (_, round) => {
      const directory = join(run.root, `output-${round}`);
      const names = readdirSync(directory);
      return {
        results: written.map((results) => results[round] ?? 'none'),
        names,
        content: readFileSync(join(directory, names[0] ?? 'none')),
      };
    });
  };

  it('書いている途中で失敗したら、決まった名前にも途中のファイルにも、何も残さない', async () => {
    const run = createRun();
    const source = join(run.root, 'source');
    writeFileSync(join(run.root, 'manifest.json'), JSON.stringify(build(run).manifest));
    writeFileSync(source, Buffer.alloc(4 * 1024 * 1024, 'x'));
    const { stdout } = await runFile('sh', [
      '-c',
      'ulimit -f 100 && exec "$@"',
      'sh',
      process.execPath,
      '--input-type=module',
      '--eval',
      WRITER,
      run.root,
      source,
      'writer',
      '1',
      '1',
    ]);

    expect(JSON.parse(stdout)).toEqual(['evidence_write_failed']);
    expect(readdirSync(join(run.root, 'output-0'))).toEqual([]);
  });

  it('4 つのプロセスから同時に同じまとめを書いても、すべて成功し、1 つのファイルだけが残る', async () => {
    const content = Buffer.alloc(4 * 1024 * 1024, 'x');
    const rounds = await saveTogether([content, content, content, content], 20);

    expect(rounds.map(({ results }) => results)).toEqual(
      rounds.map(() => ['saved', 'saved', 'saved', 'saved']),
    );
    expect(rounds.map(({ names }) => names)).toEqual(
      rounds.map(() => [newQaEvidenceAssetName(QaRunIdSchema.parse(RUN_ID))]),
    );
    expect(rounds.every((round) => round.content.equals(content))).toBe(true);
  }, 60_000);

  it('2 つのプロセスから同時に違う中身を書くと、片方だけが成功し、その中身が残る', async () => {
    const contents = ['x', 'y'].map((text) => Buffer.alloc(4 * 1024 * 1024, text));
    const rounds = await saveTogether(contents, 20);

    expect(rounds.map(({ results }) => results.toSorted())).toEqual(
      rounds.map(() => ['evidence_exists_with_other_content', 'saved']),
    );
    expect(
      rounds.every(({ results, content }) => contents[results.indexOf('saved')]?.equals(content)),
    ).toBe(true);
  }, 60_000);

  it('同じ中身のファイルでも、ほかの人が読める権限なら使わない', () => {
    const run = createRun();
    const archive = build(run);
    const { directory, path } = createOutput(run);
    writeFileSync(path, archive.content);

    [0o644, 0o640, 0o604].forEach((mode) => {
      chmodSync(path, mode);
      expect(saveQaEvidence({ directory, archive })._unsafeUnwrapErr()).toEqual({
        code: 'evidence_exists_unprotected',
      });
      expect(statSync(path).mode & 0o777).toBe(mode);
    });
    chmodSync(path, 0o600);
    expect(saveQaEvidence({ directory, archive })._unsafeUnwrap()).toBe(path);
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
