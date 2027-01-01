import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { okAsync } from 'neverthrow';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type QaEnv,
  QaRunIdSchema,
  QaRunReportSchema,
  QaShaSchema,
  QaUrlSchema,
} from './qa.type.ts';
import { QaReportAttemptHistorySchema } from './qa-attempts-report.type.ts';
import { QaGitShaSchema } from './qa-env.type.ts';
import {
  newQaEvidenceArchive,
  newQaEvidenceHistory,
  readQaEvidence,
  renderQaEvidenceJson,
} from './qa-evidence.ts';
import {
  QA_EVIDENCE_MAX_ARCHIVE_BYTES,
  type QaEvidenceKind,
  QaEvidencePathSchema,
} from './qa-evidence.type.ts';
import { QaSecretValueSchema } from './qa-evidence-secret.type.ts';
import { QaLocalPathsSchema } from './qa-redact.type.ts';
import { classifyQaReportVerdict } from './qa-report.ts';
import { QaRepositoryNameSchema } from './qa-report-command.type.ts';
import {
  attachQaReportEvidence,
  describeQaReportEvidenceIssue,
  publishQaReportEvidence,
} from './qa-report-evidence.ts';
import { QaGitHubHostSchema, type QaReportEvidenceIssue } from './qa-report-evidence.type.ts';
import { openQaRunDir } from './qa-run-store.ts';
import { CheckResultSchema, DirectoryPathSchema, type ExecRunner } from './runner.type.ts';
import { createFakeGitHub } from './testing/qa-gh-fake.ts';
import type { FakeGitHub } from './testing/qa-gh-fake.type.ts';
import { newQaZip } from './testing/qa-zip.ts';

const HEAD = 'a1'.repeat(20);
const QA_SHA = 'c3'.repeat(20);
const RUN_ID = 'qr_20261231_120000_00000001';
const PRIOR_RUN_ID = 'qr_20261231_110000_00000000';
const LATER_RUN_ID = 'qr_20261231_130000_00000002';
const TEST_ID = 'QA-clients.list-R01';
const ASSET = `keel-qa-evidence_${RUN_ID}.tar`;
const TAG = 'qa-evidence-2026-12';
const SECRET = 'fake-secret-value';
const PUBLIC_TEXT = '{"qa":{"publicEvidence":"text"}}';

type RunParams = {
  readonly runId?: string;
  readonly sha?: string;
  readonly qaSha?: string;
  readonly covered?: boolean;
  readonly dirtyRuns?: number;
  readonly retried?: boolean;
  readonly files?: Readonly<Record<string, string | Uint8Array>>;
};

const newReport = ({
  runId = RUN_ID,
  sha = HEAD,
  qaSha = QA_SHA,
  covered = false,
}: RunParams = {}) =>
  QaRunReportSchema.parse({
    schema: 'keel.qa.run/v1',
    command: 'keel qa run',
    ok: true,
    exitCode: 0,
    category: 'ok',
    runId,
    git: { sha, dirty: false },
    env: { webUrl: 'http://web', apiUrl: 'http://api', databaseUrl: 'postgresql://db' },
    phases: [],
    guard: {
      ok: true,
      qaSha,
      protectedDiff: [],
      executedEqualsListed: true,
      allExpectedPassed: true,
      skipped: 0,
    },
    tests: {
      listed: 1,
      executed: 1,
      passed: 1,
      failed: 0,
      skipped: 0,
      failedIds: [],
      pending: [],
      titleWarnings: [],
      failures: [],
      cases: [
        {
          testId: 'QA-clients.list-R01',
          title: '一覧を見られる',
          featureId: null,
          category: null,
          oracle: null,
          oracleKind: null,
          expectation: null,
          pending: [],
          file: 'e2e/qa/clients.list.qa.spec.ts',
          line: 1,
          status: 'passed',
          durationMs: 1,
        },
      ],
    },
    coverage: {
      status: 'evaluated',
      total: covered ? 1 : 0,
      covered: covered
        ? [{ id: 'role_allow:GET /api/clients:viewer', testIds: ['QA-clients.list-R01'] }]
        : [],
      mismatched: [],
      untested: [],
      unreadable: [],
    },
    error: null,
    teardown: { ok: true },
  });

const newHistory = (params: RunParams = {}) =>
  QaReportAttemptHistorySchema.parse({
    status: 'evaluated',
    mark: params.retried
      ? { attempts: 2, flaky: 1, firstFailRunId: PRIOR_RUN_ID }
      : { attempts: 1, flaky: 0, firstFailRunId: null },
    attempts: [
      ...(params.retried
        ? [
            {
              runId: PRIOR_RUN_ID,
              startedAt: '2026-12-31T11:00:00.000Z',
              outcome: 'failed',
              failedTestIds: [TEST_ID],
            },
          ]
        : []),
      {
        runId: params.runId ?? RUN_ID,
        startedAt: '2026-12-31T12:00:00.000Z',
        outcome: classifyQaReportVerdict(newReport(params)),
        failedTestIds: [],
      },
    ],
    flakyTestIds: params.retried ? [TEST_ID] : [],
    unfinished: 0,
    outOfScope: {
      otherProject: 0,
      partial: 0,
      withoutQaSha: 0,
      dirty: params.dirtyRuns ?? 0,
      stoppedBeforeTest: 0,
    },
    laterRuns: { counted: 0, failed: 0 },
    brokenRuns: [],
  });

const newTrace = (content: string): Buffer => newQaZip([{ name: 'test.trace', content }]);

const newArchive = (kind: QaEvidenceKind, params: RunParams = {}) => {
  const runId = QaRunIdSchema.parse(params.runId ?? RUN_ID);
  return newQaEvidenceArchive({
    kind,
    runId,
    headSha: QaShaSchema.parse(params.sha ?? HEAD),
    qaSha: QaShaSchema.parse(params.qaSha ?? QA_SHA),
    items: Object.entries({
      'qa.json': renderQaEvidenceJson(newReport(params)),
      'attempts.json': renderQaEvidenceJson(newQaEvidenceHistory(newHistory(params), runId)),
      ...params.files,
    }).map(([path, content]) => ({
      path: QaEvidencePathSchema.parse(path),
      testId: null,
      content: Buffer.from(content),
    })),
    dropped: [],
  }).content;
};

const ORIGINAL_UMASK = process.umask();

const tempDirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  process.umask(ORIGINAL_UMASK);
  tempDirs.splice(0).forEach((dir) => {
    rmSync(dir, { recursive: true, force: true });
  });
});

const createRunDir = (): string => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'keel-qa-report-evidence-')));
  tempDirs.push(root);
  const runDir = join(root, RUN_ID);
  mkdirSync(runDir, { mode: 0o700 });
  writeFileSync(join(runDir, 'report.json'), JSON.stringify(newReport()));
  writeFileSync(join(runDir, 'api.log'), `token ${SECRET}`);
  return runDir;
};

const bundlePathOf = (runDir: string, kind: QaEvidenceKind): string =>
  join(runDir, 'evidence', kind, ASSET);

const writeBundle = (runDir: string, kind: QaEvidenceKind, content: string | Uint8Array): void => {
  mkdirSync(join(runDir, 'evidence', kind), { recursive: true, mode: 0o700 });
  writeFileSync(bundlePathOf(runDir, kind), content, { mode: 0o600 });
};

const newSha256 = (content: Uint8Array): string =>
  createHash('sha256').update(content).digest('hex');

const createPublicGitHub = (setting?: string): FakeGitHub =>
  createFakeGitHub({ visibility: 'PUBLIC', ...(setting === undefined ? {} : { setting }) });

const publish = async (github: FakeGitHub, runDir: string, history = newHistory()) =>
  publishQaReportEvidence(
    {
      cwd: DirectoryPathSchema.parse('/project'),
      repository: QaRepositoryNameSchema.parse('example/app'),
      host: QaGitHubHostSchema.parse('github.com'),
      runDir: DirectoryPathSchema.parse(runDir),
      report: newReport(),
      history,
      redaction: {
        secrets: [QaSecretValueSchema.parse(SECRET)],
        localPaths: QaLocalPathsSchema.parse({ projects: [], homes: [] }),
      },
    },
    { exec: github.exec },
  );

const splitCalls = ({ calls }: FakeGitHub) =>
  calls.map(({ args }) => {
    const at = args.findIndex((arg) => arg === 'gh');
    return { env: args.slice(0, at), command: args.slice(at + 1) };
  });

const listUploads = ({ listCommands }: FakeGitHub): ReturnType<FakeGitHub['listCommands']> =>
  listCommands().filter((command) => command === 'release upload');

describe('publishQaReportEvidence の流れ', () => {
  it('公開の設定、公開範囲、まとめ、アップロードの順に進み、控えとまとめの中身を返す', async () => {
    const github = createFakeGitHub();
    const runDir = createRunDir();

    const result = (await publish(github, runDir))._unsafeUnwrap();

    const content = readFileSync(bundlePathOf(runDir, 'full'));
    expect(result).toEqual({
      decision: 'published',
      receipt: expect.objectContaining({
        method: 'uploaded',
        tag: TAG,
        kind: 'full',
        assetName: ASSET,
        sha256: newSha256(content),
      }),
      evidence: readQaEvidence(content)._unsafeUnwrap(),
    });
    expect(github.uploads.get(ASSET)).toEqual(content);
    expect(
      splitCalls(github).map(({ command }) =>
        command.slice(0, command[0] === 'api' ? 2 : 3).join(' '),
      ),
    ).toEqual([
      'api repos/example/app/contents/keel.config.json',
      'repo view example/app',
      'repo view example/app',
      `release view ${TAG}`,
      'api repos/example/app/immutable-releases',
      `release create ${TAG}`,
      `release view ${TAG}`,
      `release upload ${TAG}`,
      `release view ${TAG}`,
    ]);
  });

  it('まとめは、実行のディレクトリの中の、持ち主だけが読める所に、秘密を伏せて置く', async () => {
    const runDir = createRunDir();

    await publish(createFakeGitHub(), runDir);

    expect(statSync(join(runDir, 'evidence', 'full')).mode & 0o777).toBe(0o700);
    expect(statSync(bundlePathOf(runDir, 'full')).mode & 0o777).toBe(0o600);
    expect(readFileSync(bundlePathOf(runDir, 'full'), 'utf8')).not.toContain(SECRET);
  });

  it('リンク経由の実行のディレクトリでも、リンクの先に置く', async () => {
    const runDir = createRunDir();
    const link = join(runDir, '..', 'link');
    symlinkSync(runDir, link, 'dir');

    const result = (await publish(createFakeGitHub(), link))._unsafeUnwrap();

    expect(result).toMatchObject({
      receipt: { sha256: newSha256(readFileSync(bundlePathOf(runDir, 'full'))) },
    });
  });
});

describe('publishQaReportEvidence の置き場所', () => {
  const git: ExecRunner = ({ name, args }) =>
    okAsync(
      CheckResultSchema.parse({
        status: 'passed',
        ok: true,
        name,
        durationMs: 1,
        exitCode: 0,
        stdout: args.some((arg) => arg === 'remote')
          ? 'origin\tgit@github.com:example/app.git (fetch)\n'
          : '.git\n\n',
        stderr: '',
      }),
    );

  it.each(
    [0o022, 0o002].flatMap((umask) =>
      [0o755, 0o750, 0o700].map((home) => ({
        umask,
        home,
        label: `umask ${umask.toString(8)}、ホーム ${home.toString(8)}`,
      })),
    ),
  )(
    'keel qa run が利用者のホームの下に作った保存先なら、そのまま上げる（$label）',
    async ({ umask, home }) => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), 'keel-qa-report-evidence-')));
      tempDirs.push(root);
      const homeDir = join(root, 'home');
      const project = join(root, 'project');
      process.umask(umask);
      mkdirSync(homeDir);
      chmodSync(homeDir, home);
      mkdirSync(join(project, '.git'), { recursive: true });
      const opened = await openQaRunDir(
        {
          args: {
            cwd: DirectoryPathSchema.parse(project),
            qaSha: QaShaSchema.parse(QA_SHA),
            spec: null,
            grep: null,
          },
          runId: QaRunIdSchema.parse(RUN_ID),
          git: { sha: QaGitShaSchema.parse(HEAD), dirty: false },
        },
        { exec: git, env: {}, homeDir: DirectoryPathSchema.parse(homeDir), now: () => 0 },
      );
      const github = createFakeGitHub();
      const runDir = opened._unsafeUnwrap();
      writeFileSync(join(runDir, 'report.json'), JSON.stringify(newReport()));

      const first = await publish(github, runDir);
      const second = await publish(github, runDir);

      expect(first._unsafeUnwrap()).toMatchObject({ receipt: { method: 'uploaded' } });
      expect(second._unsafeUnwrap()).toMatchObject({ receipt: { method: 'reused' } });
    },
  );

  it('誰でも書けるが他人の物は動かせない場所（1777）の下でも、自分の保存先なら上げる', async () => {
    const github = createFakeGitHub();
    const runDir = createRunDir();
    chmodSync(join(runDir, '..'), 0o1777);

    const result = await publish(github, runDir);

    expect(result._unsafeUnwrap()).toMatchObject({ receipt: { method: 'uploaded' } });
  });
});

describe('publishQaReportEvidence の公開範囲', () => {
  it('公開のリポジトリで設定が無ければ、まとめを作らず Release にも触らない', async () => {
    const github = createPublicGitHub();
    const runDir = createRunDir();

    const result = (await publish(github, runDir))._unsafeUnwrap();

    expect(result).toEqual({
      decision: 'withheld',
      repository: 'example/app',
      visibility: 'PUBLIC',
    });
    expect(existsSync(join(runDir, 'evidence'))).toBe(false);
    expect(github.calls).toHaveLength(2);
  });

  it('公開のリポジトリで設定があれば、文章だけのまとめを作って上げる', async () => {
    const github = createPublicGitHub(PUBLIC_TEXT);
    const runDir = createRunDir();

    const result = (await publish(github, runDir))._unsafeUnwrap();

    expect(result).toMatchObject({
      decision: 'published',
      receipt: { audience: { kind: 'text', visibility: 'PUBLIC' } },
      evidence: { manifest: { kind: 'text' } },
    });
    expect(readdirSync(join(runDir, 'evidence'))).toEqual(['text']);
  });

  it('まとめを作る間に公開になれば、画面を含むまとめは上げない', async () => {
    const github = createFakeGitHub();
    github.setVisibilities('PRIVATE', 'PUBLIC');

    const result = (await publish(github, createRunDir()))._unsafeUnwrap();

    expect(result).toMatchObject({ decision: 'withheld' });
    expect(listUploads(github)).toEqual([]);
  });

  it('設定を読めなければ、公開範囲も調べずに失敗', async () => {
    const github = createFakeGitHub({ setting: '{"qa":{"publicEvidence":"full"}}' });

    const issue = (await publish(github, createRunDir()))._unsafeUnwrapErr();

    expect(issue).toEqual({ stage: 'setting', issue: { code: 'evidence_setting_invalid' } });
    expect(github.calls).toHaveLength(1);
  });
});

describe('publishQaReportEvidence のやり直し', () => {
  it('記録が増えて履歴が変わっても、前のまとめを使い、上げ直さずに同じハッシュを返す', async () => {
    const github = createFakeGitHub();
    const runDir = createRunDir();
    const first = (await publish(github, runDir))._unsafeUnwrap();

    const second = (await publish(github, runDir, newHistory({ dirtyRuns: 1 })))._unsafeUnwrap();

    expect(first).toMatchObject({ receipt: { method: 'uploaded' } });
    expect(second).toMatchObject({
      receipt: { method: 'reused', sha256: newSha256(readFileSync(bundlePathOf(runDir, 'full'))) },
      evidence: { history: { outOfScope: { dirty: 0 } } },
    });
    expect(listUploads(github)).toHaveLength(1);
  });

  it('アップロードに失敗した後のやり直しは、同じまとめを上げる', async () => {
    const runDir = createRunDir();
    const failing = createFakeGitHub({
      outputs: { 'release upload': { exitCode: 1, stderr: 'HTTP 500' } },
    });
    const issue = (await publish(failing, runDir))._unsafeUnwrapErr();
    const saved = readFileSync(bundlePathOf(runDir, 'full'));
    const github = createFakeGitHub();

    await publish(github, runDir, newHistory({ dirtyRuns: 1 }));

    expect(issue).toMatchObject({
      stage: 'publish',
      issue: { code: 'gh_failed', command: 'release upload' },
    });
    expect(github.uploads.get(ASSET)).toEqual(saved);
  });

  it('画面を含むまとめを上げた後に公開にすると、文章だけのまとめと衝突して止まる', async () => {
    const github = createFakeGitHub({ setting: PUBLIC_TEXT });
    const runDir = createRunDir();
    await publish(github, runDir);
    const uploaded = github.uploads.get(ASSET);
    github.setVisibilities('PUBLIC');

    const issue = (await publish(github, runDir))._unsafeUnwrapErr();

    expect(issue).toMatchObject({ stage: 'publish', issue: { code: 'asset_conflict' } });
    expect(github.uploads.get(ASSET)).toEqual(uploaded);
    expect(readdirSync(join(runDir, 'evidence')).toSorted()).toEqual(['full', 'text']);
  });
});

describe('publishQaReportEvidence が、置いてあるまとめを断る場合', () => {
  it.each([
    {
      label: '途中で切れている',
      content: newArchive('full').subarray(0, 700),
      code: 'bundle_invalid',
    },
    {
      label: '別の実行のもの',
      content: newArchive('full', { runId: LATER_RUN_ID }),
      code: 'bundle_mismatched',
    },
    {
      label: '別のコミットのもの',
      content: newArchive('full', { sha: 'b2'.repeat(20) }),
      code: 'bundle_mismatched',
    },
    {
      label: '--qa-sha が違う',
      content: newArchive('full', { qaSha: 'b2'.repeat(20) }),
      code: 'bundle_mismatched',
    },
    {
      label: '判定が違う',
      content: newArchive('full', { covered: true }),
      code: 'bundle_mismatched',
    },
    { label: '種類が違う', content: newArchive('text'), code: 'bundle_mismatched' },
    {
      label: '試行の数が違う',
      content: newArchive('full', { retried: true }),
      code: 'bundle_mismatched',
    },
    {
      label: '今の環境で伏せる値をログに含む',
      content: newArchive('full', { files: { 'logs/api.log': `token ${SECRET}` } }),
      code: 'bundle_has_secret',
    },
    {
      label: '今の環境で伏せる値を trace に含む',
      content: newArchive('full', { files: { 'failures/001/trace.zip': newTrace(SECRET) } }),
      code: 'bundle_has_secret',
    },
    {
      label: '中を読めない trace のある',
      content: newArchive('full', { files: { 'failures/001/trace.zip': 'broken' } }),
      code: 'bundle_has_secret',
    },
  ])('$label まとめは、消さず、作り直さず、上げない', async ({ content, code }) => {
    const github = createFakeGitHub();
    const runDir = createRunDir();
    writeBundle(runDir, 'full', content);

    const issue = (await publish(github, runDir))._unsafeUnwrapErr();

    expect(issue).toMatchObject({ stage: 'bundle', issue: { code } });
    expect(readFileSync(bundlePathOf(runDir, 'full'))).toEqual(Buffer.from(content));
    expect(listUploads(github)).toEqual([]);
  });

  it('秘密を含まない trace とログのあるまとめは、そのまま使う', async () => {
    const github = createFakeGitHub();
    const runDir = createRunDir();
    const files = { 'logs/api.log': 'ready', 'failures/001/trace.zip': newTrace('ready') };
    const content = newArchive('full', { files });
    writeBundle(runDir, 'full', content);

    await publish(github, runDir);

    expect(github.uploads.get(ASSET)).toEqual(Buffer.from(content));
  });

  it('公開のリポジトリでも、今の環境で伏せる値を含むまとめは上げない', async () => {
    const github = createPublicGitHub(PUBLIC_TEXT);
    const runDir = createRunDir();
    writeBundle(runDir, 'text', newArchive('text', { files: { 'logs/api.log': SECRET } }));

    const issue = (await publish(github, runDir))._unsafeUnwrapErr();

    expect(issue).toEqual({ stage: 'bundle', issue: { code: 'bundle_has_secret' } });
    expect(listUploads(github)).toEqual([]);
  });

  it('上げた後に前の試行の記録が変わったら、前のまとめの試行の数を使わずに失敗', async () => {
    const github = createFakeGitHub();
    const runDir = createRunDir();
    await publish(github, runDir);

    const issue = (await publish(github, runDir, newHistory({ retried: true })))._unsafeUnwrapErr();

    expect(issue).toEqual({ stage: 'bundle', issue: { code: 'bundle_mismatched' } });
    expect(listUploads(github)).toHaveLength(1);
  });

  it.each([
    { label: 'ファイルが 0644', file: 0o644, directory: 0o700 },
    { label: 'ファイルが 0620', file: 0o620, directory: 0o700 },
    { label: 'ファイルが 0602', file: 0o602, directory: 0o700 },
    { label: 'ディレクトリが 0720', file: 0o600, directory: 0o720 },
    { label: 'ディレクトリが 0702', file: 0o600, directory: 0o702 },
    { label: 'ファイルが 0666、ディレクトリが 0777', file: 0o666, directory: 0o777 },
  ])(
    'ほかの利用者が触れる権限のまとめは、読めても上げない（$label）',
    async ({ file, directory }) => {
      const github = createFakeGitHub();
      const runDir = createRunDir();
      writeBundle(runDir, 'full', newArchive('full'));
      chmodSync(bundlePathOf(runDir, 'full'), file);
      chmodSync(join(runDir, 'evidence', 'full'), directory);

      const issue = (await publish(github, runDir))._unsafeUnwrapErr();

      expect(issue).toEqual({ stage: 'bundle', issue: { code: 'evidence_exists_unprotected' } });
      expect(listUploads(github)).toEqual([]);
    },
  );

  it.each(['ある', '無い'])(
    'まとめの場所がシンボリックリンクなら、先のファイルが%sときも上げない',
    async (presence) => {
      const github = createFakeGitHub();
      const runDir = createRunDir();
      const outside = join(runDir, '..', 'outside.tar');
      if (presence === 'ある') {
        writeFileSync(outside, newArchive('full'), { mode: 0o600 });
      }
      mkdirSync(join(runDir, 'evidence', 'full'), { recursive: true, mode: 0o700 });
      symlinkSync(outside, bundlePathOf(runDir, 'full'));

      const issue = (await publish(github, runDir))._unsafeUnwrapErr();

      expect(issue).toEqual({ stage: 'bundle', issue: { code: 'bundle_unreadable' } });
      expect(listUploads(github)).toEqual([]);
    },
  );

  const openDirectory = (path: string, mode: number): void => {
    mkdirSync(path, { recursive: true, mode: 0o700 });
    chmodSync(path, mode);
  };

  const PRESENCES = ['ある', '無い'] as const;

  it.each(
    PRESENCES.flatMap((presence) =>
      [
        { directory: 'evidence/full', mode: 0o777 },
        { directory: 'evidence/full', mode: 0o1777 },
        { directory: 'evidence', mode: 0o777 },
        { directory: 'evidence', mode: 0o720 },
        { directory: 'evidence', mode: 0o702 },
        { directory: 'evidence', mode: 0o1777 },
      ].map((params) => ({ ...params, presence, label: params.mode.toString(8) })),
    ),
  )(
    '$directory が先に $label なら、前のまとめが$presenceときも、1 回目から上げず、書かない',
    async ({ directory, mode, presence }) => {
      const github = createFakeGitHub();
      const runDir = createRunDir();
      const bundles = presence === 'ある' ? [newArchive('full')] : [];
      bundles.forEach((content) => {
        writeBundle(runDir, 'full', content);
      });
      openDirectory(join(runDir, directory), mode);

      const issue = (await publish(github, runDir))._unsafeUnwrapErr();

      expect(issue).toEqual({ stage: 'bundle', issue: { code: 'evidence_exists_unprotected' } });
      expect(listUploads(github)).toEqual([]);
      expect(existsSync(bundlePathOf(runDir, 'full'))).toBe(presence === 'ある');
    },
  );

  it.each(
    PRESENCES.flatMap((presence) =>
      ['evidence/full', 'evidence'].map((directory) => ({ directory, presence })),
    ),
  )(
    '$directory がディレクトリへのリンクなら、前のまとめが$presenceときも上げず、リンクの先に書かない',
    async ({ directory, presence }) => {
      const github = createFakeGitHub();
      const runDir = createRunDir();
      const outside = join(runDir, '..', 'outside');
      const names = presence === 'ある' ? [ASSET] : [];
      const target = directory === 'evidence' ? join(outside, 'full') : outside;
      mkdirSync(presence === 'ある' ? target : outside, { recursive: true, mode: 0o700 });
      names.forEach((name) => {
        writeFileSync(join(target, name), newArchive('full'), { mode: 0o600 });
      });
      const before = readdirSync(outside, { recursive: true });
      mkdirSync(join(runDir, directory, '..'), { recursive: true, mode: 0o700 });
      symlinkSync(outside, join(runDir, directory), 'dir');

      const issue = (await publish(github, runDir))._unsafeUnwrapErr();

      expect(issue).toEqual({ stage: 'bundle', issue: { code: 'bundle_unreadable' } });
      expect(listUploads(github)).toEqual([]);
      expect(readdirSync(outside, { recursive: true })).toEqual(before);
    },
  );

  it.each(
    PRESENCES.flatMap((presence) =>
      [
        { directory: '.', mode: 0o777 },
        { directory: '.', mode: 0o1777 },
        { directory: '.', mode: 0o1770 },
        { directory: '..', mode: 0o777 },
        { directory: '..', mode: 0o720 },
        { directory: '..', mode: 0o702 },
      ].map((params) => ({ ...params, presence, label: params.mode.toString(8) })),
    ),
  )(
    '実行のディレクトリから見て $directory が $label なら、前のまとめが$presenceときも上げず、書かない',
    async ({ directory, mode, presence }) => {
      const github = createFakeGitHub();
      const runDir = createRunDir();
      if (presence === 'ある') {
        writeBundle(runDir, 'full', newArchive('full'));
      }
      chmodSync(join(runDir, directory), mode);

      const issue = (await publish(github, runDir))._unsafeUnwrapErr();

      expect(issue).toEqual({ stage: 'bundle', issue: { code: 'run_dir_unprotected' } });
      expect(listUploads(github)).toEqual([]);
      expect(existsSync(join(runDir, 'evidence'))).toBe(presence === 'ある');
    },
  );

  it.each(
    [2, 3, 12].flatMap((depth) =>
      [0o777, 0o770].map((mode) => ({ depth, mode, label: mode.toString(8) })),
    ),
  )(
    '実行のディレクトリから $depth 段上だけが $label でも上げず、書かない',
    async ({ depth, mode }) => {
      const github = createFakeGitHub();
      const top = join(createRunDir(), 'store');
      const runDir = join(top, ...Array.from({ length: depth - 1 }, () => 'nested'), RUN_ID);
      mkdirSync(runDir, { recursive: true, mode: 0o700 });
      writeFileSync(join(runDir, 'report.json'), JSON.stringify(newReport()));
      const protectedResult = await publish(github, runDir);
      const uploads = listUploads(github).length;
      rmSync(join(runDir, 'evidence'), { recursive: true });
      chmodSync(top, mode);

      const issue = (await publish(github, runDir))._unsafeUnwrapErr();

      expect(protectedResult._unsafeUnwrap()).toMatchObject({ decision: 'published' });
      expect(issue).toEqual({ stage: 'bundle', issue: { code: 'run_dir_unprotected' } });
      expect(listUploads(github)).toHaveLength(uploads);
      expect(existsSync(join(runDir, 'evidence'))).toBe(false);
    },
  );

  const setUserId = (read: () => number): void => {
    const posix: Required<Pick<NodeJS.Process, 'getuid'>> = Object.assign(process);
    vi.spyOn(posix, 'getuid').mockImplementation(read);
  };

  it('保存先の持ち主が、自分でも管理者でもなければ上げない', async () => {
    const github = createFakeGitHub();
    const runDir = createRunDir();
    const { uid } = statSync(runDir);
    setUserId(() => uid + 1);

    const issue = (await publish(github, runDir))._unsafeUnwrapErr();

    expect(issue).toEqual({ stage: 'bundle', issue: { code: 'run_dir_unprotected' } });
    expect(listUploads(github)).toEqual([]);
  });

  it('evidence/ の持ち主だけが違うときも上げない', async () => {
    const github = createFakeGitHub();
    const runDir = createRunDir();
    const { uid } = statSync(runDir);
    setUserId(() => (existsSync(join(runDir, 'evidence')) ? uid + 1 : uid));

    const issue = (await publish(github, runDir))._unsafeUnwrapErr();

    expect(issue).toEqual({ stage: 'bundle', issue: { code: 'evidence_exists_unprotected' } });
    expect(listUploads(github)).toEqual([]);
  });

  it('リンク経由の実行のディレクトリは、リンクの先の段を確かめる', async () => {
    const github = createFakeGitHub();
    const runDir = createRunDir();
    const shared = createRunDir();
    const link = join(shared, 'link');
    chmodSync(join(runDir, '..'), 0o777);
    symlinkSync(runDir, link, 'dir');

    const issue = (await publish(github, link))._unsafeUnwrapErr();

    expect(issue).toEqual({ stage: 'bundle', issue: { code: 'run_dir_unprotected' } });
    expect(listUploads(github)).toEqual([]);
  });

  it('確かめた後に実行のディレクトリのリンクが差し替わっても、確かめた場所のまとめを上げる', async () => {
    const runDir = createRunDir();
    const other = createRunDir();
    const link = join(createRunDir(), 'link');
    writeBundle(runDir, 'full', newArchive('full'));
    writeBundle(other, 'full', newArchive('full', { dirtyRuns: 1 }));
    symlinkSync(runDir, link, 'dir');
    const github = createFakeGitHub({
      beforeAnswer: ({ command, count }) => {
        if (command === 'repo view' && count === 2) {
          rmSync(link);
          symlinkSync(other, link, 'dir');
        }
      },
    });

    await publish(github, link);

    expect(github.uploads.get(ASSET)).toEqual(Buffer.from(newArchive('full')));
  });

  it('大きさの上限を超えるまとめは、中を読まずに断る', async () => {
    const runDir = createRunDir();
    writeBundle(runDir, 'full', '');
    truncateSync(bundlePathOf(runDir, 'full'), QA_EVIDENCE_MAX_ARCHIVE_BYTES + 1);

    const issue = (await publish(createFakeGitHub(), runDir))._unsafeUnwrapErr();

    expect(issue).toEqual({ stage: 'bundle', issue: { code: 'bundle_unreadable' } });
  });

  it('まとめの場所がディレクトリなら bundle_unreadable', async () => {
    const runDir = createRunDir();
    mkdirSync(bundlePathOf(runDir, 'full'), { recursive: true, mode: 0o700 });

    const issue = (await publish(createFakeGitHub(), runDir))._unsafeUnwrapErr();

    expect(issue).toEqual({ stage: 'bundle', issue: { code: 'bundle_unreadable' } });
  });

  it('まとめがあるかを確かめられなければ、作り直さずに bundle_unreadable', async () => {
    const runDir = createRunDir();
    writeFileSync(join(runDir, 'evidence'), '');

    const issue = (await publish(createFakeGitHub(), runDir))._unsafeUnwrapErr();

    expect(issue).toEqual({ stage: 'bundle', issue: { code: 'bundle_unreadable' } });
  });

  it('まとめを置く所を作れなければ evidence_write_failed', async () => {
    const runDir = createRunDir();
    chmodSync(runDir, 0o500);

    const result = await publish(createFakeGitHub(), runDir);
    chmodSync(runDir, 0o700);

    expect(result._unsafeUnwrapErr()).toEqual({
      stage: 'bundle',
      issue: { code: 'evidence_write_failed' },
    });
  });

  it('報告を読めなければ、まとめを作れないとする', async () => {
    const runDir = createRunDir();
    writeFileSync(join(runDir, 'report.json'), '{');

    const issue = (await publish(createFakeGitHub(), runDir))._unsafeUnwrapErr();

    expect(issue).toEqual({ stage: 'bundle', issue: { code: 'report_schema_invalid' } });
  });

  it('読んだ後にまとめが差し替わったら、上がったものと中身が違うので失敗', async () => {
    const runDir = createRunDir();
    writeBundle(runDir, 'full', newArchive('full'));
    const github = createFakeGitHub({
      beforeAnswer: ({ command, count }) => {
        if (command === 'repo view' && count === 2) {
          writeBundle(runDir, 'full', newArchive('full', { dirtyRuns: 1 }));
        }
      },
    });

    const issue = (await publish(github, runDir))._unsafeUnwrapErr();

    expect(issue).toEqual({ stage: 'bundle', issue: { code: 'bundle_changed' } });
  });
});

describe('attachQaReportEvidence', () => {
  type AttachParams = {
    readonly url?: string;
    readonly env?: QaEnv;
    readonly history?: ReturnType<typeof newHistory>;
  };

  const attach = async (github: FakeGitHub, runDir: string, params: AttachParams = {}) =>
    attachQaReportEvidence(
      {
        cwd: DirectoryPathSchema.parse('/project'),
        pullRequestUrl: QaUrlSchema.parse(params.url ?? 'https://github.com/example/app/pull/53'),
        runDir: DirectoryPathSchema.parse(runDir),
        report: newReport(),
        history: params.history ?? newHistory(),
        env: params.env ?? { API_TOKEN: SECRET },
        localPaths: QaLocalPathsSchema.parse({ projects: ['/project'], homes: [] }),
      },
      { exec: github.exec },
    );

  const newBrokenRun = (runId: string) => ({ runId, reason: 'start_missing' });

  it('PR の URL のリポジトリに上げ、控えと落とした物を返す', async () => {
    const github = createFakeGitHub();
    const runDir = createRunDir();
    writeFileSync(join(runDir, 'web.log'), '');
    truncateSync(join(runDir, 'web.log'), 20_000_000);

    const { receipt, dropped } = (await attach(github, runDir))._unsafeUnwrap();

    const content = readFileSync(bundlePathOf(runDir, 'full'));
    expect(receipt).toEqual({
      decision: 'published',
      method: 'uploaded',
      audience: {
        decision: 'allowed',
        repository: 'example/app',
        visibility: 'PRIVATE',
        kind: 'full',
      },
      kind: 'full',
      tag: TAG,
      assetName: ASSET,
      url: `https://github.com/example/app/releases/download/${TAG}/${ASSET}`,
      bytes: content.length,
      sha256: newSha256(content),
    });
    expect(dropped).toEqual([
      { path: expect.stringMatching(/^logs\/.*web/), testId: null, reason: 'too_large' },
    ]);
    expect(github.calls.map(({ cwd }) => cwd)).toContain('/project');
  });

  it('まとめを読み直した事実を、上げた証跡の指紋と一緒に返す', async () => {
    const { facts, receipt, dropped } = (
      await attach(createFakeGitHub(), createRunDir())
    )._unsafeUnwrap();

    expect(facts).toEqual({
      runId: RUN_ID,
      testedSha: HEAD,
      qaSha: QA_SHA,
      verdict: 'passed_with_pending',
      evidence: receipt.sha256,
      dropped: dropped.length,
      attemptMark: { attempts: 1, flaky: 0, firstFailRunId: null },
    });
  });

  it('環境変数の秘密と、保存先とプロジェクトの絶対パスを、まとめに残さない', async () => {
    const runDir = createRunDir();
    writeFileSync(join(runDir, 'api.log'), `${SECRET} ${runDir}/trace.zip /project/src/a.ts`);

    await attach(createFakeGitHub(), runDir);

    const bundle = readFileSync(bundlePathOf(runDir, 'full'), 'utf8');
    expect(bundle).toContain('/trace.zip');
    expect(bundle).toContain('/src/a.ts');
    [SECRET, runDir, '/project/src'].forEach((text) => {
      expect(bundle).not.toContain(text);
    });
  });

  it('既定の接続先のホスト名は、秘密の名前の環境変数にあっても伏せない', async () => {
    const runDir = createRunDir();
    writeFileSync(join(runDir, 'api.log'), 'listen 127.0.0.1');

    await attach(createFakeGitHub(), runDir, { env: { API_TOKEN: '127.0.0.1' } });

    expect(readFileSync(bundlePathOf(runDir, 'full'), 'utf8')).toContain('listen 127.0.0.1');
  });

  it('本文に使う報告は、秘密を伏せたまとめの中のものを返す', async () => {
    const runDir = createRunDir();
    const env = { ...newReport().env, webUrl: `http://web/${SECRET}/top` };
    writeFileSync(join(runDir, 'report.json'), JSON.stringify({ ...newReport(), env }));

    const { report } = (await attach(createFakeGitHub(), runDir))._unsafeUnwrap();

    expect(report.runId).toBe(RUN_ID);
    expect(report.env.webUrl).toMatch(/^http:\/\/web\/.+\/top$/);
    expect(report.env.webUrl).not.toContain(SECRET);
  });

  it('使い回したときの履歴は、試行はまとめの中から、この実行より後のことは今の記録から取る', async () => {
    const github = createFakeGitHub();
    const runDir = createRunDir();
    const current = QaReportAttemptHistorySchema.parse({
      ...newHistory({ dirtyRuns: 1 }),
      laterRuns: { counted: 1, failed: 1 },
      brokenRuns: [newBrokenRun(LATER_RUN_ID)],
    });
    await attach(github, runDir);

    const { receipt, history } = (
      await attach(github, runDir, { history: current })
    )._unsafeUnwrap();

    expect(receipt).toMatchObject({ method: 'reused' });
    expect(history).toEqual({
      ...newHistory(),
      laterRuns: { counted: 1, failed: 1 },
      brokenRuns: [newBrokenRun(LATER_RUN_ID)],
    });
  });

  it('前からある壊れた記録を、後の実行のものとして 2 回数えない', async () => {
    const brokenRuns = [newBrokenRun('qr_20261230_000000_00000000'), newBrokenRun(LATER_RUN_ID)];
    const history = QaReportAttemptHistorySchema.parse({ ...newHistory(), brokenRuns });

    const attached = await attach(createFakeGitHub(), createRunDir(), { history });

    expect(attached._unsafeUnwrap().history.brokenRuns).toEqual(brokenRuns);
  });

  it('公開のリポジトリで設定が無ければ evidence_withheld とし、設定の場所を案内する', async () => {
    const issue = (await attach(createPublicGitHub(), createRunDir()))._unsafeUnwrapErr();

    expect(issue.code).toBe('evidence_withheld');
    expect(issue.message).toContain('example/app');
    expect(issue.message).toContain('PUBLIC');
    expect(issue.message).toContain('"publicEvidence": "text"');
    expect(issue.message).toContain('既定のブランチ');
    expect(issue.message).toContain('--no-evidence');
  });

  it('まとめを作れなければ evidence_invalid、設定やアップロードの失敗は evidence_failed とする', async () => {
    const broken = createRunDir();
    writeFileSync(join(broken, 'report.json'), '{');
    const outputs = { 'release upload': { exitCode: 1, stderr: 'HTTP 500' } };

    const issues = await Promise.all([
      attach(createFakeGitHub(), broken),
      attach(createFakeGitHub({ setting: '{' }), createRunDir()),
      attach(createFakeGitHub({ outputs }), createRunDir()),
    ]);

    expect(issues.map((issue) => issue._unsafeUnwrapErr())).toEqual([
      {
        code: 'evidence_invalid',
        message: describeQaReportEvidenceIssue({
          stage: 'bundle',
          issue: { code: 'report_schema_invalid' },
        }),
      },
      {
        code: 'evidence_failed',
        message: describeQaReportEvidenceIssue({
          stage: 'setting',
          issue: { code: 'evidence_setting_invalid' },
        }),
      },
      { code: 'evidence_failed', message: expect.stringContaining('gh release upload') },
    ]);
  });

  it.each([
    {
      label: 'GH_HOST と違うホスト',
      url: 'https://github.com/example/app/pull/53',
      env: { GH_HOST: 'git.example.com' },
    },
    { label: 'https でない URL', url: 'http://github.com/example/app/pull/53', env: {} },
    { label: 'PR でない URL', url: 'https://github.com/example/app/issues/53', env: {} },
    { label: '名前の足りない URL', url: 'https://github.com/app/pull/53', env: {} },
    {
      label: 'PR の下のページの URL',
      url: 'https://github.com/example/app/pull/53/files',
      env: {},
    },
    { label: '段の多い URL', url: 'https://github.com/x/example/app/pull/53', env: {} },
    { label: '番号が 0 の URL', url: 'https://github.com/example/app/pull/0', env: {} },
    { label: 'ホスト名の形でない URL', url: 'https://[::1]/example/app/pull/53', env: {} },
  ])('$label なら、gh を呼ばずに evidence_failed とする', async ({ url, env }) => {
    const github = createFakeGitHub();

    const issue = (await attach(github, createRunDir(), { url, env }))._unsafeUnwrapErr();

    expect(issue.code).toBe('evidence_failed');
    expect(issue.message).toContain('GH_HOST');
    expect(github.calls).toHaveLength(0);
  });

  it.each([
    { host: 'github.com', env: {} },
    { host: 'git.example.com', env: {} },
    { host: 'git.example.com:8443', env: {} },
    { host: 'git.example.com', env: { GH_HOST: 'GIT.example.com' } },
  ])(
    '証跡のための gh の呼び出しすべてに、PR の URL のホスト（$host、$env）を渡す',
    async ({ host, env }) => {
      const github = createFakeGitHub();
      const url = `https://${host}/example/app/pull/53`;

      await attach(github, createRunDir(), { url, env });

      const calls = splitCalls(github);
      expect(calls.map(({ command }) => command[1])).toEqual([
        'repos/example/app/contents/keel.config.json',
        'view',
        'view',
        'view',
        'repos/example/app/immutable-releases',
        'create',
        'view',
        'upload',
        'view',
      ]);
      calls.forEach((call) => {
        expect(call.env).toEqual([`GH_HOST=${host}`, 'GH_PAGER=cat']);
      });
    },
  );

  it.each([
    { host: 'git.example.com', url: 'https://git.example.com/example/app/pull/53' },
    { host: 'GIT.example.com', url: 'https://git.example.com/example/app/pull/53' },
    { host: '', url: 'https://github.com/example/app/pull/53' },
  ])('GH_HOST=$host と $url なら、同じホストとして続ける', async ({ host, url }) => {
    const attached = await attach(createFakeGitHub(), createRunDir(), {
      url,
      env: { GH_HOST: host },
    });

    expect(attached._unsafeUnwrap().receipt).toMatchObject({ method: 'uploaded' });
  });
});

describe('describeQaReportEvidenceIssue', () => {
  const ISSUES: readonly QaReportEvidenceIssue[] = [
    { stage: 'setting', issue: { code: 'evidence_setting_invalid' } },
    { stage: 'publish', issue: { code: 'release_full' } },
    { stage: 'publish', issue: { code: 'asset_conflict', reason: 'digest' } },
    { stage: 'bundle', issue: { code: 'run_dir_unreadable' } },
    { stage: 'bundle', issue: { code: 'run_dir_unprotected' } },
    { stage: 'bundle', issue: { code: 'report_unreadable', reason: 'too_large' } },
    { stage: 'bundle', issue: { code: 'report_schema_invalid' } },
    { stage: 'bundle', issue: { code: 'run_not_identified' } },
    { stage: 'bundle', issue: { code: 'evidence_rejected', issue: { code: 'report_invalid' } } },
    { stage: 'bundle', issue: { code: 'redaction_changed_results' } },
    { stage: 'bundle', issue: { code: 'evidence_exists_with_other_content' } },
    { stage: 'bundle', issue: { code: 'evidence_exists_unprotected' } },
    { stage: 'bundle', issue: { code: 'evidence_write_failed' } },
    { stage: 'bundle', issue: { code: 'bundle_unreadable' } },
    { stage: 'bundle', issue: { code: 'bundle_has_secret' } },
    { stage: 'bundle', issue: { code: 'bundle_invalid', reason: 'archive_malformed' } },
    { stage: 'bundle', issue: { code: 'bundle_mismatched' } },
    { stage: 'bundle', issue: { code: 'bundle_changed' } },
  ];

  it('種類ごとに、空でない違う文面を返す', () => {
    const texts = ISSUES.map(describeQaReportEvidenceIssue);

    expect(new Set(texts).size).toBe(ISSUES.length);
    expect(texts).not.toContain('');
  });

  it('QA の流し直しを案内する文面には、投稿に要る --qa-sha を必ず入れる', () => {
    const advised = ISSUES.map(describeQaReportEvidenceIssue).filter((text) =>
      text.includes('keel qa run を'),
    );

    expect(advised).toHaveLength(4);
    advised.forEach((text) => {
      expect(text).toContain('--qa-sha を付けて keel qa run を');
    });
  });

  it('証跡の衝突では、流し直しても前に上げた証跡は隠せないと書く', () => {
    const text = describeQaReportEvidenceIssue({
      stage: 'publish',
      issue: { code: 'asset_conflict', reason: 'digest' },
    });

    expect(text).toContain('同じ名前で中身の違う証跡が既にあります');
    expect(text).toContain('流し直しても、前に上げた画面や trace を含む証跡（full）は隠せません');
  });

  it.each(['incomplete', 'digest_missing'] as const)(
    '中身が違うと分かっていない衝突（%s）では、流し直しを勧めない',
    (reason) => {
      const text = describeQaReportEvidenceIssue({
        stage: 'publish',
        issue: { code: 'asset_conflict', reason },
      });

      expect(text).not.toContain('流し直し');
    },
  );
});
