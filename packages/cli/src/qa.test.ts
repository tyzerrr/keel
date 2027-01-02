import { execFileSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { newInternalError, newInvalidArgumentError } from '@keel/runtime';
import { err, errAsync, ok, okAsync } from 'neverthrow';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { runCli } from './cli.ts';
import type { CliIo } from './cli.type.ts';
import { extractFeatureMap } from './featuremap.ts';
import { FeatureMapCheckReportSchema, FeatureMapSchema } from './featuremap.type.ts';
import { runQa } from './qa.ts';
import {
  ProcessIdSchema,
  type QaDaemonParams,
  type QaEnv,
  type QaExitCode,
  type QaExtractFeatureMap,
  type QaHealthProbe,
  type QaKillRequest,
  QaLockFileSchema,
  type QaRunDeps,
  type QaRunId,
  QaRunIdSchema,
  type QaRunReport,
  QaRunReportSchema,
  type QaServiceName,
} from './qa.type.ts';
import { runQaReport } from './qa-report-command.ts';
import { QaRunStartSchema } from './qa-run-store.type.ts';
import { runExec } from './runner.ts';
import {
  type CheckResult,
  CheckResultSchema,
  type DirectoryPath,
  DirectoryPathSchema,
  type ExecParams,
  type ExitCode,
  ExitCodeSchema,
  ProcessOutputSchema,
} from './runner.type.ts';
import { VerifyReportSchema } from './verify.type.ts';

const RUN_ID = QaRunIdSchema.parse('qr_20261220_090000_c0ffee');
const RUN_DIR = `.keel/qa-runs/${RUN_ID}`;
const ALL_PHASES = [
  'PREFLIGHT',
  'DB_PREPARE',
  'SCHEMA_PUSH',
  'WEB_BUILD',
  'APP_BOOT',
  'READINESS',
  'LIST',
  'TEST',
  'GUARD',
  'COLLECT',
  'TEARDOWN',
];
const QA_SHA = 'abcdef0123456789abcdef0123456789abcdef01';
const T1 = '[QA-invoice.create-H01][SPEC:"請求書を作成できる"] 請求書を作成できる';
const T2 = '[QA-invoice.create-B02][B2B:tax-floor] 税額を切り捨てる @pending:A3';

const tempDirs: string[] = [];

afterEach(() => {
  tempDirs.splice(0).forEach((dir) => {
    rmSync(dir, { recursive: true, force: true });
  });
});

const createProject = (config?: unknown): string => {
  const dir = mkdtempSync(join(tmpdir(), 'keel-qa-run-'));
  tempDirs.push(dir);
  if (config !== undefined) {
    writeFileSync(join(dir, 'keel.config.json'), JSON.stringify(config));
  }
  return dir;
};

const writeKeelE2ePackage = (
  root: string,
  manifest: unknown = {
    name: '@keel/e2e',
    type: 'module',
    exports: { '.': { types: './dist/index.d.ts', import: './dist/index.js' } },
  },
): string => {
  const packageDir = join(root, 'node_modules', '@keel', 'e2e');
  mkdirSync(join(packageDir, 'dist'), { recursive: true });
  writeFileSync(join(packageDir, 'package.json'), JSON.stringify(manifest));
  writeFileSync(
    join(packageDir, 'dist', 'index.js'),
    'export const newKeelQaPlaywrightConfig = (options) => options;\n',
  );
  return pathToFileURL(realpathSync(join(packageDir, 'dist', 'index.js'))).href;
};

type FakeTest = {
  readonly title: string;
  readonly expectedStatus?: string;
  readonly status?: string;
  readonly annotations?: readonly { readonly type: string }[];
  readonly results?: readonly unknown[];
};

const newPlaywrightJson = (cwd: string, tests: readonly FakeTest[]): string =>
  JSON.stringify({
    config: { rootDir: join(cwd, 'e2e') },
    suites: [
      {
        title: 'qa/invoice.qa.spec.ts',
        specs: tests.map((test, index) => ({
          title: test.title,
          file: 'qa/invoice.qa.spec.ts',
          line: 10 + index,
          tags: [],
          tests: [
            {
              expectedStatus: test.expectedStatus ?? 'passed',
              ...(test.status === undefined ? {} : { status: test.status }),
              annotations: test.annotations ?? [],
              results: test.results ?? [],
            },
          ],
        })),
        suites: [],
      },
    ],
    errors: [],
  });

const passed = { status: 'passed', errors: [], attachments: [] };
const failed = { status: 'failed', errors: [{ message: 'expect(received).toBe(expected)' }] };

type StepOverride = {
  readonly exitCode?: number;
  readonly stdout?: string;
  readonly stderr?: string;
};

type WorldOptions = {
  readonly config?: unknown;
  readonly env?: QaEnv;
  readonly steps?: Readonly<Record<string, StepOverride>>;
  readonly listTests?: readonly FakeTest[];
  readonly runTests?: readonly FakeTest[];
  readonly busyPorts?: readonly number[];
  readonly health?: (url: string) => QaHealthProbe;
  readonly spawnFails?: QaServiceName;
  readonly crash?: QaServiceName;
  readonly stubborn?: boolean;
  readonly alivePids?: readonly number[];
  readonly interruptOn?: string;
  readonly extractFeatureMap?: QaExtractFeatureMap;
  readonly homeDir?: DirectoryPath;
  readonly cwd?: string;
  readonly runId?: QaRunId;
  readonly realGit?: boolean;
};

type FakeDaemon = {
  readonly params: QaDaemonParams;
  readonly pid: number;
  exitCode: ExitCode | null;
};

type World = {
  readonly cwd: string;
  readonly runsDir: string;
  readonly calls: ExecParams[];
  readonly daemons: FakeDaemon[];
  readonly kills: QaKillRequest[];
  readonly portChecks: number[];
  readonly lockSnapshots: unknown[];
  readonly deps: QaRunDeps;
};

const newCheckResult = (name: string, override: StepOverride): CheckResult => {
  const exitCode = override.exitCode ?? 0;
  return CheckResultSchema.parse({
    status: exitCode === 0 ? 'passed' : 'failed',
    ok: exitCode === 0,
    name,
    durationMs: 5,
    exitCode,
    stdout: override.stdout ?? '',
    stderr: override.stderr ?? '',
  });
};

const readGitSubcommand = (args: readonly string[]): string =>
  args.find((arg) => !arg.startsWith('-') && !arg.includes('=')) ?? '';

const stepKey = (params: ExecParams): string => {
  if (params.name !== 'git') {
    return params.name;
  }
  return params.args.some((arg) => arg.startsWith('--is-inside-work-tree'))
    ? 'git:is-inside-work-tree'
    : `git:${readGitSubcommand(params.args)}`;
};

const createWorld = (options: WorldOptions = {}): World => {
  const cwd = options.cwd ?? createProject(options.config);
  const runsDir = join(createProject(), 'qa-runs');
  const runId = options.runId ?? RUN_ID;
  writeKeelE2ePackage(cwd);
  const calls: ExecParams[] = [];
  const daemons: FakeDaemon[] = [];
  const kills: QaKillRequest[] = [];
  const portChecks: number[] = [];
  const lockSnapshots: unknown[] = [];
  const alive = new Set(options.alivePids ?? []);
  let clock = 0;
  let interrupted = false;
  const lockPath = join(cwd, '.keel', 'qa.lock');

  const outputs: Readonly<Record<string, StepOverride>> = {
    'git-rev-parse': { stdout: '9c31a2f0000000000000000000000000000000ab' },
    'git-common-dir': { stdout: cwd },
    'playwright-list': {
      stdout: newPlaywrightJson(cwd, options.listTests ?? [{ title: T1 }, { title: T2 }]),
    },
    'playwright-test': {
      stdout: newPlaywrightJson(
        cwd,
        options.runTests ?? [
          { title: T1, status: 'expected', results: [passed] },
          { title: T2, status: 'expected', results: [passed] },
        ],
      ),
    },
    'docker-compose-ps': { stdout: 'postgres\n' },
    'docker-compose-port': { stdout: '0.0.0.0:5439\n' },
    'git:is-inside-work-tree': { stdout: 'true' },
    ...options.steps,
  };

  const deps: QaRunDeps = {
    now: () => clock,
    newRunId: () => runId,
    env: { KEEL_QA_RUNS_DIR: runsDir, ...options.env },
    exec: (params) => {
      calls.push(params);
      clock += 5;
      if (options.interruptOn === params.name) {
        interrupted = true;
      }
      if (options.realGit === true && params.command === 'git') {
        return runExec(params);
      }
      return okAsync(newCheckResult(params.name, outputs[stepKey(params)] ?? {}));
    },
    checkPortAvailable: (port) => {
      portChecks.push(port);
      return okAsync(!(options.busyPorts ?? []).includes(port));
    },
    spawnDaemon: (params) => {
      if (options.spawnFails === params.name) {
        return err(newInternalError(new Error(`spawn ${params.name} ENOENT`)));
      }
      const daemon: FakeDaemon = {
        params,
        pid: params.name === 'api' ? 9101 : 9102,
        exitCode: options.crash === params.name ? ExitCodeSchema.parse(1) : null,
      };
      daemons.push(daemon);
      return ok({
        name: params.name,
        pid: ProcessIdSchema.parse(daemon.pid),
        logPath: params.logPath,
        exitCode: () => daemon.exitCode,
      });
    },
    probeHealth: (url) => {
      if (existsSync(lockPath)) {
        lockSnapshots.push(JSON.parse(readFileSync(lockPath, 'utf8')));
      }
      if (options.interruptOn === 'READINESS') {
        interrupted = true;
      }
      return okAsync(options.health?.(url) ?? { status: 200, runId });
    },
    currentPid: () => ProcessIdSchema.parse(4242),
    isProcessAlive: (pid) => alive.has(pid),
    killProcessGroup: (request) => {
      kills.push(request);
      const daemon = daemons.find((candidate) => candidate.pid === request.pgid);
      if (daemon !== undefined && (request.signal === 'SIGKILL' || options.stubborn !== true)) {
        daemon.exitCode = ExitCodeSchema.parse(request.signal === 'SIGKILL' ? 137 : 143);
      }
    },
    sleep: (durationMs) => {
      clock += durationMs;
      return okAsync(undefined);
    },
    isInterrupted: () => interrupted,
    ...(options.extractFeatureMap === undefined
      ? {}
      : { extractFeatureMap: options.extractFeatureMap }),
    homeDir: options.homeDir ?? DirectoryPathSchema.parse(createProject()),
  };
  return { cwd, runsDir, calls, daemons, kills, portChecks, lockSnapshots, deps };
};

const run = async (
  world: World,
  options: { readonly qaSha?: string; readonly spec?: string; readonly grep?: string } = {},
): Promise<QaRunReport> =>
  QaRunReportSchema.parse(
    (await runQa({ cwd: world.cwd, ...options }, world.deps))._unsafeUnwrap(),
  );

const phaseNames = (report: QaRunReport): readonly string[] =>
  report.phases.map((phase) => phase.name);

const failedPhases = (report: QaRunReport): readonly string[] =>
  report.phases.filter((phase) => !phase.ok).map((phase) => phase.name);

const envOf = (args: readonly string[]): Readonly<Record<string, string>> =>
  Object.fromEntries(
    args
      .filter((arg) => /^[A-Z_]+=/.test(arg))
      .map((arg) => [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)]),
  );

const callNamed = (world: World, name: string): ExecParams | undefined =>
  world.calls.find((call) => call.name === name);

const expectCollectAndTeardown = (world: World, report: QaRunReport): void => {
  expect(phaseNames(report).slice(-2)).toEqual(['COLLECT', 'TEARDOWN']);
  expect(report.phases.slice(-2).map((phase) => phase.ok)).toEqual([true, true]);
  expect(report.teardown).toEqual({ ok: true });
  expect(world.daemons.filter((daemon) => daemon.exitCode === null)).toEqual([]);
  expect(existsSync(join(world.cwd, '.keel', 'qa.lock'))).toBe(false);
};

describe('runQa の正常系ライフサイクル', () => {
  it('11 フェーズを順に実行し keel.qa.run/v1 を返して TEARDOWN でサービス停止とロック解放を行う', async () => {
    const world = createWorld({
      env: { DATABASE_URL: 'postgresql://keel:s3cret@127.0.0.1:5439/poc_invoice' },
    });
    const report = await run(world);

    expect(report).toMatchObject({
      schema: 'keel.qa.run/v1',
      command: 'keel qa run',
      ok: true,
      exitCode: 0,
      category: 'ok',
      runId: RUN_ID,
      git: { sha: '9c31a2f0000000000000000000000000000000ab', dirty: false },
      env: {
        webUrl: 'http://127.0.0.1:4173',
        apiUrl: 'http://127.0.0.1:3101',
        databaseUrl: 'postgresql://***@127.0.0.1:5439/keel_qa',
      },
      guard: {
        ok: true,
        qaSha: null,
        protectedDiff: [],
        executedEqualsListed: true,
        allExpectedPassed: true,
        skipped: 0,
      },
      tests: { listed: 2, executed: 2, passed: 2, failed: 0, skipped: 0, pending: ['A3'] },
      error: null,
      teardown: { ok: true },
    });
    expect(phaseNames(report)).toEqual(ALL_PHASES);
    expect(failedPhases(report)).toEqual([]);
    expect(world.calls.map((call) => call.name)).toEqual([
      'git-rev-parse',
      'git-status',
      'git-status-keel',
      'git-common-dir',
      'git-remote',
      'docker-compose-up',
      'docker-compose-ps',
      'docker-compose-port',
      'db-recreate',
      'db-recreate',
      'schema-push',
      'web-build',
      'playwright-list',
      'playwright-test',
    ]);
    expectCollectAndTeardown(world, report);
    expect(world.kills).toEqual([
      { pgid: 9101, signal: 'SIGTERM' },
      { pgid: 9102, signal: 'SIGTERM' },
    ]);
    expect(world.lockSnapshots[0]).toEqual(
      QaLockFileSchema.parse({
        pid: 4242,
        pgids: [9101, 9102],
        runId: RUN_ID,
        acquiredAt: '1970-01-01T00:00:00.000Z',
      }),
    );
    expect(existsSync(join(world.cwd, RUN_DIR, 'report.json'))).toBe(true);
  });

  it('keel_qa 専用 DB を再作成し、QA 用の環境変数でスキーマ反映・ビルド・起動する', async () => {
    const world = createWorld({
      env: { DATABASE_URL: 'postgresql://keel:s3cret@127.0.0.1:5439/poc_invoice', PATH: '/bin' },
    });
    await run(world);

    expect(callNamed(world, 'docker-compose-up')?.args).toEqual(['compose', 'up', '-d', '--wait']);
    expect(
      world.calls.filter((call) => call.name === 'db-recreate').map((call) => call.args.at(-1)),
    ).toEqual(['DROP DATABASE IF EXISTS keel_qa WITH (FORCE)', 'CREATE DATABASE keel_qa']);
    expect(callNamed(world, 'db-recreate')?.args.slice(0, 8)).toEqual([
      'compose',
      'exec',
      '-T',
      'postgres',
      'psql',
      '-U',
      'keel',
      '-d',
    ]);
    const schemaPush = callNamed(world, 'schema-push');
    expect(schemaPush?.command).toBe('env');
    expect(envOf(schemaPush?.args ?? [])).toMatchObject({
      DATABASE_URL: 'postgresql://keel:s3cret@127.0.0.1:5439/keel_qa',
      KEEL_ENV: 'qa',
      KEEL_QA_RUN_ID: RUN_ID,
    });
    expect(schemaPush?.args.slice(-5)).toEqual(['pnpm', '--dir', 'apps/api', 'run', 'db:push']);
    expect(callNamed(world, 'web-build')?.args.slice(-5)).toEqual([
      'pnpm',
      '--dir',
      'apps/web',
      'run',
      'build',
    ]);

    const [api, web] = world.daemons;
    expect(api?.params).toMatchObject({
      name: 'api',
      command: 'pnpm',
      args: ['--dir', 'apps/api', 'run', 'qa:start'],
      env: {
        PATH: '/bin',
        KEEL_ENV: 'qa',
        TZ: 'UTC',
        DATABASE_URL: 'postgresql://keel:s3cret@127.0.0.1:5439/keel_qa',
        KEEL_QA_RUN_ID: RUN_ID,
        HOST: '127.0.0.1',
        PORT: '3101',
      },
    });
    expect(api?.params.logPath).toBe(join(world.cwd, RUN_DIR, 'api.log'));
    expect(web?.params).toMatchObject({
      name: 'web',
      args: [
        '--dir',
        'apps/web',
        'exec',
        'vite',
        'preview',
        '--host',
        '127.0.0.1',
        '--port',
        '4173',
        '--strictPort',
      ],
      env: { KEEL_ENV: 'qa', KEEL_API_URL: 'http://127.0.0.1:3101', KEEL_QA_RUN_ID: RUN_ID },
    });
  });

  it('keel 固有 Playwright 設定を生成し LIST と TEST を JSON レポーターで実行する', async () => {
    const world = createWorld();
    await run(world, { spec: 'e2e/qa/invoice.qa.spec.ts:10', grep: 'QA-invoice' });

    const configPath = join(world.cwd, RUN_DIR, 'playwright.qa.config.mjs');
    const config = readFileSync(configPath, 'utf8');
    expect(config).toContain(
      `import { newKeelQaPlaywrightConfig } from ${JSON.stringify(
        pathToFileURL(realpathSync(join(world.cwd, 'node_modules/@keel/e2e/dist/index.js'))).href,
      )};`,
    );
    expect(config).toContain('baseUrl: "http://127.0.0.1:4173"');
    expect(config).toContain(`testDir: ${JSON.stringify(join(world.cwd, 'e2e'))}`);
    const listCall = callNamed(world, 'playwright-list');
    const testCall = callNamed(world, 'playwright-test');
    expect(envOf(listCall?.args ?? [])).toMatchObject({
      KEEL_ENV: 'qa',
      KEEL_WEB_URL: 'http://127.0.0.1:4173',
      KEEL_QA_RUN_ID: RUN_ID,
    });
    expect(listCall?.args.slice(-10)).toEqual([
      'exec',
      'playwright',
      'test',
      '--config',
      configPath,
      '--list',
      '--reporter=json',
      'e2e/qa/invoice.qa.spec.ts:10',
      '--grep',
      'QA-invoice',
    ]);
    expect(testCall?.args.some((arg) => arg === '--list')).toBe(false);
    expect(testCall?.args.slice(-4)).toEqual([
      '--reporter=json',
      'e2e/qa/invoice.qa.spec.ts:10',
      '--grep',
      'QA-invoice',
    ]);
  });

  it('@keel/e2e は <cwd>/node_modules から file URL で解決し .keel/ 配下の偽物や bare specifier を使わない', async () => {
    const world = createWorld();
    const expectedUrl = pathToFileURL(
      realpathSync(join(world.cwd, 'node_modules', '@keel', 'e2e', 'dist', 'index.js')),
    ).href;
    writeKeelE2ePackage(join(world.cwd, '.keel'));
    const report = await run(world);

    const config = readFileSync(join(world.cwd, RUN_DIR, 'playwright.qa.config.mjs'), 'utf8');
    expect(report.ok).toBe(true);
    expect(config).toContain(`from ${JSON.stringify(expectedUrl)};`);
    expect(config).not.toContain("'@keel/e2e'");
    expect(config).not.toContain('"@keel/e2e"');
    expect(config).not.toContain('.keel/node_modules');
  });

  it.each([
    [{ name: '@keel/e2e', exports: { '.': './dist/index.js' } }],
    [{ name: '@keel/e2e', exports: './dist/index.js' }],
    [{ name: '@keel/e2e', main: './dist/index.js' }],
  ])('@keel/e2e の ESM エントリを exports / main から解決する: %o', async (manifest) => {
    const world = createWorld();
    const expectedUrl = writeKeelE2ePackage(world.cwd, manifest);
    await run(world);

    expect(readFileSync(join(world.cwd, RUN_DIR, 'playwright.qa.config.mjs'), 'utf8')).toContain(
      `from ${JSON.stringify(expectedUrl)};`,
    );
  });

  it.each([
    ['パッケージが無い', (cwd: string) => rmSync(join(cwd, 'node_modules'), { recursive: true })],
    [
      'エントリファイルが無い',
      (cwd: string) => rmSync(join(cwd, 'node_modules', '@keel', 'e2e', 'dist', 'index.js')),
    ],
    [
      'ESM エントリが宣言されていない',
      (cwd: string) =>
        writeFileSync(
          join(cwd, 'node_modules', '@keel', 'e2e', 'package.json'),
          JSON.stringify({ name: '@keel/e2e' }),
        ),
    ],
  ])(
    '<cwd>/node_modules/@keel/e2e の%sなら LIST で exit 3 に倒す',
    async (_label, breakPackage) => {
      const world = createWorld();
      breakPackage(world.cwd);
      writeKeelE2ePackage(join(world.cwd, '.keel'));
      const report = await run(world);

      expect(report).toMatchObject({
        ok: false,
        exitCode: 3,
        category: 'infra_error',
        error: { phase: 'LIST', code: 'playwright_list_failed' },
      });
      expect(failedPhases(report)).toEqual(['LIST']);
      expect(callNamed(world, 'playwright-list')).toBeUndefined();
      expect(callNamed(world, 'playwright-test')).toBeUndefined();
      expectCollectAndTeardown(world, report);
    },
  );

  it('keel.config.json の qa.apiPort / qa.webPort を使う', async () => {
    const world = createWorld({ config: { qa: { apiPort: 3201, webPort: 4273 } } });
    const report = await run(world);

    expect(report.env).toMatchObject({
      webUrl: 'http://127.0.0.1:4273',
      apiUrl: 'http://127.0.0.1:3201',
    });
    expect(world.portChecks).toEqual([3201, 4273]);
    expect(world.daemons[0]?.params.env.PORT).toBe('3201');
    expect(world.daemons[1]?.params.args.slice(-2)).toEqual(['4273', '--strictPort']);
    expect(world.daemons[1]?.params.env.KEEL_API_URL).toBe('http://127.0.0.1:3201');
  });
});

describe('runQa の PREFLIGHT 失敗', () => {
  it('--qa-sha と --spec の併用は exit 2 でロックも作らずに COLLECT / TEARDOWN を経由する', async () => {
    const world = createWorld();
    const report = await run(world, { qaSha: QA_SHA, spec: 'e2e/qa/a.spec.ts' });

    expect(report).toMatchObject({
      ok: false,
      exitCode: 2,
      category: 'usage_error',
      error: { phase: 'PREFLIGHT', code: 'qa_sha_subset_forbidden' },
    });
    expect(phaseNames(report)).toEqual(['PREFLIGHT', 'COLLECT', 'TEARDOWN']);
    expect(existsSync(join(world.cwd, '.keel'))).toBe(false);
    expect(world.calls).toEqual([]);
    expectCollectAndTeardown(world, report);
  });

  it('存在しない --cwd は exit 2 (cwd_invalid)', async () => {
    const world = createWorld();
    const report = QaRunReportSchema.parse(
      (await runQa({ cwd: join(world.cwd, 'missing') }, world.deps))._unsafeUnwrap(),
    );
    expect(report).toMatchObject({ exitCode: 2, error: { code: 'cwd_invalid' } });
  });

  it('不正な keel.config.json は exit 2 (config_invalid)', async () => {
    const world = createWorld({ config: { qa: { apiPort: 'x' } } });
    expect(await run(world)).toMatchObject({
      exitCode: 2,
      category: 'usage_error',
      error: { code: 'config_invalid' },
    });
  });

  it('DATABASE_URL のユーザー名に不正なパーセントエンコードがある場合は例外を投げず exit 2 (config_invalid)', async () => {
    const world = createWorld({
      env: { DATABASE_URL: 'postgresql://keel%ZZ:s3cret@127.0.0.1:5439/poc_invoice' },
    });
    const report = await run(world);

    expect(report).toMatchObject({
      ok: false,
      exitCode: 2,
      category: 'usage_error',
      error: { phase: 'PREFLIGHT', code: 'config_invalid' },
    });
    expect(phaseNames(report)).toEqual(['PREFLIGHT', 'COLLECT', 'TEARDOWN']);
    expectCollectAndTeardown(world, report);
  });

  it('DATABASE_URL のパーセントエンコード済みユーザー名をデコードして psql に渡す', async () => {
    const world = createWorld({
      env: { DATABASE_URL: 'postgresql://keel%2Bqa:s3cret@127.0.0.1:5439/poc_invoice' },
    });
    const report = await run(world);

    expect(report.ok).toBe(true);
    expect(callNamed(world, 'db-recreate')?.args.slice(0, 8)).toEqual([
      'compose',
      'exec',
      '-T',
      'postgres',
      'psql',
      '-U',
      'keel+qa',
      '-d',
    ]);
  });

  it('生存中の PID が持つロックは exit 5 で既存ロックに触れない', async () => {
    const world = createWorld({ alivePids: [777] });
    const content = JSON.stringify({
      pid: 777,
      pgids: [],
      runId: 'qr_20261220_080000_aaaa',
      acquiredAt: '2026-12-20T08:00:00.000Z',
    });
    mkdirSync(join(world.cwd, '.keel'));
    writeFileSync(join(world.cwd, '.keel', 'qa.lock'), content);
    const report = await run(world);

    expect(report).toMatchObject({
      exitCode: 5,
      category: 'lock_unavailable',
      error: { phase: 'PREFLIGHT', code: 'lane_busy' },
      teardown: { ok: true },
    });
    expect(phaseNames(report)).toEqual(['PREFLIGHT', 'COLLECT', 'TEARDOWN']);
    expect(readFileSync(join(world.cwd, '.keel', 'qa.lock'), 'utf8')).toBe(content);
  });

  it('--qa-sha が HEAD の祖先でなければ exit 6 でロックを解放する', async () => {
    const world = createWorld({ steps: { 'git:merge-base': { exitCode: 1 } } });
    const report = await run(world, { qaSha: QA_SHA });

    expect(report).toMatchObject({
      exitCode: 6,
      category: 'guard_violation',
      error: { phase: 'PREFLIGHT', code: 'qa_sha_not_ancestor' },
      guard: { ok: false, qaSha: QA_SHA },
    });
    expectCollectAndTeardown(world, report);
  });

  it('保護パスの改ざんは protectedDiff 付きで exit 6', async () => {
    const world = createWorld({
      steps: { 'git:diff': { stdout: 'e2e/qa/invoice.qa.spec.ts\0' } },
    });
    const report = await run(world, { qaSha: QA_SHA });
    expect(report).toMatchObject({
      exitCode: 6,
      error: { code: 'protected_e2e_modified' },
      guard: { ok: false, protectedDiff: ['e2e/qa/invoice.qa.spec.ts'] },
    });
  });

  it('QA ポート使用中は exit 3 (port_in_use) でロックを解放する', async () => {
    const world = createWorld({ busyPorts: [4173] });
    const report = await run(world);

    expect(report).toMatchObject({
      exitCode: 3,
      category: 'infra_error',
      error: { phase: 'PREFLIGHT', code: 'port_in_use' },
    });
    expectCollectAndTeardown(world, report);
  });

  it('qa.backend: nix は暗黙フォールバックせず exit 3', async () => {
    const world = createWorld({ config: { qa: { backend: 'nix' } } });
    expect(await run(world)).toMatchObject({
      exitCode: 3,
      category: 'infra_error',
      error: { code: 'backend_unsupported' },
    });
    expect(world.calls).toEqual([]);
  });
});

describe('runQa の実行記録の保存先', () => {
  const git = (cwd: string, ...args: readonly string[]): string =>
    execFileSync('git', [...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      env: {
        PATH: process.env.PATH,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_SYSTEM: '/dev/null',
      },
    }).trim();

  const createRepo = (remote?: string): string => {
    const repo = join(realpathSync(createProject()), 'invoice');
    mkdirSync(repo);
    git(repo, 'init', '-q');
    git(repo, 'config', 'user.name', 't');
    git(repo, 'config', 'user.email', 't@example.com');
    git(repo, 'config', 'commit.gpgsign', 'false');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
    if (remote !== undefined) {
      git(repo, 'remote', 'add', 'origin', remote);
    }
    return repo;
  };

  const addWorktree = (repo: string, name: string): string => {
    const worktree = join(repo, '..', name);
    git(repo, 'worktree', 'add', '-q', worktree);
    return worktree;
  };

  const listFiles = (dir: string): readonly string[] =>
    existsSync(dir)
      ? readdirSync(dir, { recursive: true, encoding: 'utf8' })
          .map((name) => join(dir, name))
          .toSorted()
      : [];

  it('worktree を消しても、実行記録は保存先に残る', async () => {
    const repo = createRepo('git@github.com:acme/invoice.git');
    const worktree = addWorktree(repo, 'feature');
    const world = createWorld({ cwd: worktree, realGit: true });

    const report = await run(world, { grep: 'QA-invoice' });
    git(repo, 'worktree', 'remove', '--force', worktree);

    const store = join(world.runsDir, 'github.com/acme/invoice', RUN_ID);
    expect(existsSync(worktree)).toBe(false);
    expect(report.ok).toBe(true);
    expect(JSON.parse(readFileSync(join(store, 'report.json'), 'utf8'))).toEqual(report);
    expect(
      QaRunStartSchema.parse(JSON.parse(readFileSync(join(store, 'started.json'), 'utf8'))),
    ).toMatchObject({
      runId: RUN_ID,
      headSha: git(repo, 'rev-parse', 'HEAD'),
      qaSha: null,
      spec: null,
      grep: 'QA-invoice',
      projectPath: '.',
    });
    expect(readdirSync(store)).toEqual(
      expect.arrayContaining(['playwright-test.log', 'playwright.qa.config.mjs', 'tests.json']),
    );
  });

  it('keel.qa.run/v1 の成果物とログのパスは、worktree からの相対パスのまま変わらない', async () => {
    const world = createWorld({
      runTests: [
        {
          title: T1,
          status: 'unexpected',
          results: [
            {
              ...failed,
              attachments: [
                { name: 'trace', path: '__RUN_DIR__/test-results/a/trace.zip' },
                {
                  name: 'screenshot',
                  contentType: 'image/png',
                  path: '__RUN_DIR__/test-results/a/test-failed-1.png',
                },
              ],
            },
          ],
        },
        { title: T2, status: 'expected', results: [passed] },
      ],
    });
    const report = QaRunReportSchema.parse(
      (
        await runQa(
          { cwd: world.cwd },
          {
            ...world.deps,
            exec: (params) =>
              (world.deps.exec ?? runExec)(params).map((result) => ({
                ...result,
                stdout: ProcessOutputSchema.parse(
                  result.stdout.replaceAll('__RUN_DIR__', join(world.cwd, RUN_DIR)),
                ),
              })),
          },
        )
      )._unsafeUnwrap(),
    );

    expect(lstatSync(join(world.cwd, RUN_DIR)).isSymbolicLink()).toBe(true);
    expect(report.tests.failures[0]?.artifacts).toEqual({
      trace: `${RUN_DIR}/test-results/a/trace.zip`,
      screenshots: [`${RUN_DIR}/test-results/a/test-failed-1.png`],
    });
    expect(report.error).toMatchObject({
      code: 'test_failed',
      logPath: `${RUN_DIR}/playwright-test.log`,
    });
    expect(JSON.stringify(report)).not.toContain(world.runsDir);
  });

  it('keel qa report は、同じ保存先にある別の worktree の新しい実行を拾わない', async () => {
    const repo = createRepo('git@github.com:acme/invoice.git');
    const newerRunId = QaRunIdSchema.parse('qr_20261220_100000_c0ffee');
    const older = createWorld({ cwd: repo, realGit: true });
    const env = { KEEL_QA_RUNS_DIR: older.runsDir };
    const newer = createWorld({
      cwd: addWorktree(repo, 'feature'),
      realGit: true,
      runId: newerRunId,
      env,
    });
    await run(older);
    await run(newer);

    const reportOf = async (cwd: string) =>
      (
        await runQaReport(
          { cwd },
          { exec: runExec, env: {}, homeDir: DirectoryPathSchema.parse('/home/tester') },
        )
      )._unsafeUnwrap();

    expect(readdirSync(join(older.runsDir, 'github.com/acme/invoice')).toSorted()).toEqual([
      RUN_ID,
      newerRunId,
    ]);
    expect((await reportOf(older.cwd)).markdownPath).toBe(`${RUN_DIR}/qa-report.md`);
    expect((await reportOf(newer.cwd)).markdownPath).toBe(
      `.keel/qa-runs/${newerRunId}/qa-report.md`,
    );
    expect(await reportOf(addWorktree(repo, 'unused'))).toMatchObject({
      ok: false,
      error: { code: 'run_not_found' },
    });
  });

  it('保存先を作れなければ PREFLIGHT で止め、worktree の中へ戻さない', async () => {
    const blocked = join(createProject(), 'blocked');
    writeFileSync(blocked, '');
    const world = createWorld({ env: { KEEL_QA_RUNS_DIR: blocked } });

    const report = await run(world);

    expect(report).toMatchObject({
      ok: false,
      exitCode: 3,
      category: 'infra_error',
      error: { phase: 'PREFLIGHT', code: 'evidence_dir_unavailable' },
    });
    expect(phaseNames(report)).toEqual(['PREFLIGHT', 'COLLECT', 'TEARDOWN']);
    expect(callNamed(world, 'docker-compose-up')).toBeUndefined();
    expect(existsSync(join(world.cwd, RUN_DIR))).toBe(false);
    expectCollectAndTeardown(world, report);
  });

  it('KEEL_QA_RUNS_DIR が相対パスなら PREFLIGHT で止める', async () => {
    const world = createWorld({ env: { KEEL_QA_RUNS_DIR: 'qa-runs' } });

    const report = await run(world);

    expect(report).toMatchObject({
      exitCode: 2,
      category: 'usage_error',
      error: { phase: 'PREFLIGHT', code: 'config_invalid' },
    });
    expect(report.error?.message).toContain('KEEL_QA_RUNS_DIR');
    expect(listFiles(world.cwd).filter((path) => path.includes('qa-runs'))).toEqual([]);
    expectCollectAndTeardown(world, report);
  });

  it('KEEL_QA_RUNS_DIR が無ければホームの下に置く', async () => {
    const home = createProject();
    const world = createWorld({
      homeDir: DirectoryPathSchema.parse(home),
      env: { KEEL_QA_RUNS_DIR: undefined },
    });

    expect((await run(world)).ok).toBe(true);
    expect(
      listFiles(join(home, '.keel/qa-runs/local')).filter((path) => path.endsWith('report.json')),
    ).toHaveLength(1);
  });

  it('認証情報つきのリモート URL を、パスにもログにも結果にも残さない', async () => {
    const world = createWorld({
      cwd: createRepo('https://user:hunter2@github.com/acme/invoice.git'),
      realGit: true,
    });

    const report = await run(world);

    const files = [...listFiles(world.runsDir), ...listFiles(join(world.cwd, '.keel'))];
    const contents = files
      .filter((path) => lstatSync(path).isFile())
      .map((path) => readFileSync(path, 'utf8'));
    expect(files).toContain(join(world.runsDir, 'github.com/acme/invoice', RUN_ID, 'report.json'));
    expect([JSON.stringify(report), ...files, ...contents].join('\n')).not.toContain('hunter2');
  });

  it('リモートの無いリポジトリでも動く', async () => {
    const world = createWorld({ cwd: createRepo(), realGit: true });

    expect((await run(world)).ok).toBe(true);
    expect(readdirSync(join(world.runsDir, 'local'))).toEqual([
      expect.stringMatching(/^invoice-[0-9a-f]{8}$/),
    ]);
  });

  it('.keel/ を無視していないリポジトリで 2 回流しても、git.dirty は false のまま', async () => {
    const repo = createRepo();
    writeFileSync(join(repo, '.gitignore'), 'node_modules/\n');
    git(repo, 'add', '.gitignore');
    git(repo, 'commit', '-q', '-m', 'ignore');
    const second = QaRunIdSchema.parse('qr_20261220_100000_c0ffee');

    const reports = [
      await run(createWorld({ cwd: repo, realGit: true })),
      await run(createWorld({ cwd: repo, realGit: true, runId: second })),
    ];

    expect(reports.map((report) => report.git.dirty)).toEqual([false, false]);
  });

  it('.keel/ の下でも、Git が追跡しているファイルの変更は git.dirty に数える', async () => {
    const repo = createRepo();
    mkdirSync(join(repo, '.keel'));
    writeFileSync(join(repo, '.gitignore'), 'node_modules/\n');
    writeFileSync(join(repo, '.keel', 'tracked.txt'), 'committed\n');
    git(repo, 'add', '.gitignore', '.keel/tracked.txt');
    git(repo, 'commit', '-q', '-m', 'track');
    const second = QaRunIdSchema.parse('qr_20261220_100000_c0ffee');

    const clean = await run(createWorld({ cwd: repo, realGit: true }));
    writeFileSync(join(repo, '.keel', 'tracked.txt'), 'edited\n');
    const edited = await run(createWorld({ cwd: repo, realGit: true, runId: second }));

    expect([clean.git.dirty, edited.git.dirty]).toEqual([false, true]);
  });

  it('.keel/ の外の変更は、未追跡のファイルでも追跡しているファイルでも git.dirty に数える', async () => {
    const repo = createRepo();
    writeFileSync(join(repo, '.gitignore'), 'node_modules/\n');
    git(repo, 'add', '.gitignore');
    git(repo, 'commit', '-q', '-m', 'ignore');
    const second = QaRunIdSchema.parse('qr_20261220_100000_c0ffee');
    const third = QaRunIdSchema.parse('qr_20261220_110000_c0ffee');

    const clean = await run(createWorld({ cwd: repo, realGit: true }));
    writeFileSync(join(repo, 'untracked.txt'), 'new\n');
    const untracked = await run(createWorld({ cwd: repo, realGit: true, runId: second }));
    rmSync(join(repo, 'untracked.txt'));
    writeFileSync(join(repo, '.gitignore'), 'node_modules/\ndist/\n');
    const edited = await run(createWorld({ cwd: repo, realGit: true, runId: third }));

    expect([clean.git.dirty, untracked.git.dirty, edited.git.dirty]).toEqual([false, true, true]);
  });

  it('Git のルートに無い案件は、--qa-sha が無ければ今までどおり動き、あれば置き場所を理由に止まる', async () => {
    const repo = createRepo('git@github.com:acme/invoice.git');
    const project = join(repo, 'projects', 'billing');
    mkdirSync(project, { recursive: true });
    const world = createWorld({ cwd: project, realGit: true });

    expect(await run(world)).toMatchObject({
      ok: true,
      exitCode: 0,
      guard: { ok: true, qaSha: null, protectedDiff: [] },
    });
    const started = join(world.runsDir, 'github.com/acme/invoice', RUN_ID, 'started.json');
    expect(QaRunStartSchema.parse(JSON.parse(readFileSync(started, 'utf8'))).projectPath).toBe(
      'projects/billing',
    );

    const qaSha = git(repo, 'rev-parse', 'HEAD');
    const guarded = createWorld({
      cwd: project,
      realGit: true,
      runId: QaRunIdSchema.parse('qr_20261220_100000_c0ffee'),
    });
    const report = await run(guarded, { qaSha });
    expect(report).toMatchObject({
      ok: false,
      exitCode: 6,
      error: { phase: 'PREFLIGHT', code: 'project_not_at_git_root' },
      guard: { ok: false, qaSha, protectedDiff: [] },
    });
    expectCollectAndTeardown(guarded, report);
  });

  it('ロックを取れなかった実行は、保存先に跡を残さない', async () => {
    const world = createWorld({ alivePids: [777] });
    mkdirSync(join(world.cwd, '.keel'));
    writeFileSync(
      join(world.cwd, '.keel', 'qa.lock'),
      JSON.stringify({
        pid: 777,
        pgids: [],
        runId: 'qr_20261220_080000_aaaa',
        acquiredAt: '2026-12-20T08:00:00.000Z',
      }),
    );

    expect((await run(world)).error?.code).toBe('lane_busy');
    expect(existsSync(world.runsDir)).toBe(false);
  });
});

describe('runQa の後続フェーズ失敗でも COLLECT / TEARDOWN を必ず実行する', () => {
  it('DB_PREPARE の docker compose 失敗は exit 3', async () => {
    const world = createWorld({
      steps: { 'docker-compose-up': { exitCode: 1, stderr: 'no daemon' } },
    });
    const report = await run(world);

    expect(report).toMatchObject({
      exitCode: 3,
      category: 'infra_error',
      error: { phase: 'DB_PREPARE', code: 'docker_unavailable' },
    });
    expect(failedPhases(report)).toEqual(['DB_PREPARE']);
    expect(phaseNames(report)).toEqual(['PREFLIGHT', 'DB_PREPARE', 'COLLECT', 'TEARDOWN']);
    expectCollectAndTeardown(world, report);
  });

  it('keel_qa の再作成失敗は exit 3 (db_recreate_failed)', async () => {
    const world = createWorld({ steps: { 'db-recreate': { exitCode: 3 } } });
    expect(await run(world)).toMatchObject({
      exitCode: 3,
      error: { phase: 'DB_PREPARE', code: 'db_recreate_failed' },
    });
  });

  it('SCHEMA_PUSH 失敗は exit 4 でログパスを返す', async () => {
    const world = createWorld({
      steps: { 'schema-push': { exitCode: 1, stderr: 'drizzle error' } },
    });
    const report = await run(world);

    expect(report).toMatchObject({
      exitCode: 4,
      category: 'app_setup_error',
      error: {
        phase: 'SCHEMA_PUSH',
        code: 'schema_push_failed',
        logPath: `${RUN_DIR}/schema-push.log`,
      },
    });
    expect(readFileSync(join(world.cwd, RUN_DIR, 'schema-push.log'), 'utf8')).toContain(
      'drizzle error',
    );
    expectCollectAndTeardown(world, report);
  });

  it('WEB_BUILD 失敗は exit 4', async () => {
    const world = createWorld({ steps: { 'web-build': { exitCode: 2 } } });
    const report = await run(world);
    expect(report).toMatchObject({
      exitCode: 4,
      error: { phase: 'WEB_BUILD', code: 'web_build_failed' },
    });
    expectCollectAndTeardown(world, report);
  });

  it('APP_BOOT の起動失敗は exit 4 で起動済みの API を停止する', async () => {
    const world = createWorld({ spawnFails: 'web' });
    const report = await run(world);

    expect(report).toMatchObject({
      exitCode: 4,
      error: { phase: 'APP_BOOT', code: 'app_boot_failed' },
    });
    expect(world.kills).toEqual([{ pgid: 9101, signal: 'SIGTERM' }]);
    expectCollectAndTeardown(world, report);
  });

  it('READINESS が別の runId をエコーしたら exit 4', async () => {
    const world = createWorld({
      health: (url) => ({
        status: 200,
        runId: url.includes('4173') ? 'qr_20200101_000000_dead' : RUN_ID,
      }),
    });
    const report = await run(world);

    expect(report).toMatchObject({
      exitCode: 4,
      category: 'app_setup_error',
      error: { phase: 'READINESS', code: 'app_boot_failed' },
    });
    expect(report.error?.message).toContain('qr_20200101_000000_dead');
    expect(world.kills.map((kill) => kill.signal)).toEqual(['SIGTERM', 'SIGTERM']);
    expectCollectAndTeardown(world, report);
  });

  it('READINESS のタイムアウトは exit 4 (readiness_timeout)', async () => {
    const world = createWorld({ health: () => ({ status: 503, runId: null }) });
    const report = await run(world);

    expect(report).toMatchObject({
      exitCode: 4,
      error: { phase: 'READINESS', code: 'readiness_timeout', logPath: `${RUN_DIR}/api.log` },
    });
    expect(
      report.phases.find((phase) => phase.name === 'READINESS')?.durationMs,
    ).toBeGreaterThanOrEqual(60_000);
    expectCollectAndTeardown(world, report);
  });

  it('daemon の早期クラッシュは exit 4 (daemon_crashed)', async () => {
    const world = createWorld({ crash: 'api' });
    expect(await run(world)).toMatchObject({
      exitCode: 4,
      error: { phase: 'READINESS', code: 'daemon_crashed', logPath: `${RUN_DIR}/api.log` },
    });
  });

  it('TEST 失敗は exit 1 で GUARD まで実行し構造化 failures を返す', async () => {
    const world = createWorld({
      runTests: [
        { title: T1, status: 'expected', results: [passed] },
        { title: T2, status: 'unexpected', results: [failed] },
      ],
    });
    const report = await run(world);

    expect(report).toMatchObject({
      exitCode: 1,
      category: 'check_failed',
      error: { phase: 'TEST', code: 'test_failed', logPath: `${RUN_DIR}/playwright-test.log` },
      guard: { ok: true, executedEqualsListed: true, allExpectedPassed: true },
      tests: {
        failed: 1,
        failedIds: ['QA-invoice.create-B02'],
        failures: [
          {
            testId: 'QA-invoice.create-B02',
            oracle: 'B2B:tax-floor',
            file: 'e2e/qa/invoice.qa.spec.ts',
            line: 11,
            kind: 'assertion_failed',
            reproduce: 'keel qa run --spec e2e/qa/invoice.qa.spec.ts:11',
          },
        ],
        cases: [
          { testId: 'QA-invoice.create-H01', status: 'passed' },
          { testId: 'QA-invoice.create-B02', status: 'failed' },
        ],
      },
    });
    expect(JSON.parse(readFileSync(join(world.cwd, RUN_DIR, 'tests.json'), 'utf8'))).toEqual(
      report.tests,
    );
    expect(failedPhases(report)).toEqual(['TEST']);
    expect(phaseNames(report)).toEqual(ALL_PHASES);
    expectCollectAndTeardown(world, report);
  });

  it('TEST 失敗と GUARD 違反が重なると exit 6 が優先する', async () => {
    const world = createWorld({
      runTests: [
        { title: T1, status: 'unexpected', results: [failed] },
        {
          title: T2,
          status: 'skipped',
          annotations: [{ type: 'skip' }],
          results: [{ status: 'skipped' }],
        },
      ],
    });
    const report = await run(world);

    expect(report).toMatchObject({
      exitCode: 6,
      category: 'guard_violation',
      error: { phase: 'GUARD', code: 'post_run_guard_failed' },
      guard: { ok: false, executedEqualsListed: false, skipped: 1 },
      tests: { failed: 1, skipped: 1 },
    });
    expect(failedPhases(report)).toEqual(['TEST', 'GUARD']);
    expectCollectAndTeardown(world, report);
  });

  it('expectedStatus: failed (test.fail) は全件 passed でも exit 6', async () => {
    const world = createWorld({
      runTests: [
        { title: T1, status: 'expected', results: [passed] },
        {
          title: T2,
          expectedStatus: 'failed',
          status: 'expected',
          annotations: [{ type: 'fail' }],
          results: [failed],
        },
      ],
    });
    expect(await run(world)).toMatchObject({
      exitCode: 6,
      error: { code: 'post_run_guard_failed' },
      guard: { allExpectedPassed: false },
    });
  });

  it('タイトル規約違反があっても TEST を実行した上で GUARD 違反 (exit 6) にする', async () => {
    const badTitle = 'タイトル規約違反のテスト';
    const world = createWorld({
      listTests: [{ title: T1 }, { title: badTitle }],
      runTests: [
        { title: T1, status: 'expected', results: [passed] },
        { title: badTitle, status: 'expected', results: [passed] },
      ],
    });
    const report = await run(world);

    expect(report).toMatchObject({
      ok: false,
      exitCode: 6,
      category: 'guard_violation',
      error: { phase: 'GUARD', code: 'post_run_guard_failed' },
      guard: { ok: false, executedEqualsListed: true, allExpectedPassed: true },
      tests: {
        listed: 2,
        executed: 2,
        passed: 2,
        failed: 0,
        titleWarnings: [
          {
            file: 'e2e/qa/invoice.qa.spec.ts',
            line: 11,
            title: badTitle,
            reason: 'malformed_title',
          },
        ],
      },
    });
    expect(report.error?.message).toContain('titleWarnings=1');
    expect(phaseNames(report)).toEqual(ALL_PHASES);
    expect(failedPhases(report)).toEqual(['GUARD']);
    expect(callNamed(world, 'playwright-test')).toBeDefined();
    expectCollectAndTeardown(world, report);
  });

  it('testId 重複と TEST 失敗が重なると両方記録しつつ exit 6 が優先する', async () => {
    const dupA = '[QA-invoice.create-H01][SPEC:"請求書を作成できる"] ケース A';
    const dupB = '[QA-invoice.create-H01][SPEC:"請求書を作成できる"] ケース B';
    const world = createWorld({
      listTests: [{ title: dupA }, { title: dupB }],
      runTests: [
        { title: dupA, status: 'expected', results: [passed] },
        { title: dupB, status: 'unexpected', results: [failed] },
      ],
    });
    const report = await run(world);

    expect(report).toMatchObject({
      ok: false,
      exitCode: 6,
      category: 'guard_violation',
      error: { phase: 'GUARD', code: 'post_run_guard_failed' },
      guard: { ok: false },
      tests: {
        failed: 1,
        titleWarnings: [
          { file: 'e2e/qa/invoice.qa.spec.ts', line: 10, title: dupA, reason: 'duplicate_test_id' },
          { file: 'e2e/qa/invoice.qa.spec.ts', line: 11, title: dupB, reason: 'duplicate_test_id' },
        ],
      },
    });
    expect(report.error?.message).toContain('titleWarnings=2');
    expect(failedPhases(report)).toEqual(['TEST', 'GUARD']);
    expectCollectAndTeardown(world, report);
  });

  it('READINESS 中の中断は exit 130 で以降をスキップし TEARDOWN 後に返す', async () => {
    const world = createWorld({ interruptOn: 'READINESS' });
    const report = await run(world);

    expect(report).toMatchObject({
      exitCode: 130,
      category: 'interrupted',
      error: { code: 'interrupted' },
    });
    expect(phaseNames(report)).toEqual([
      'PREFLIGHT',
      'DB_PREPARE',
      'SCHEMA_PUSH',
      'WEB_BUILD',
      'APP_BOOT',
      'READINESS',
      'COLLECT',
      'TEARDOWN',
    ]);
    expect(world.calls.some((call) => call.name === 'playwright-list')).toBe(false);
    expectCollectAndTeardown(world, report);
  });

  it('TEST 失敗中の中断は exit 130 が exit 1 より優先する', async () => {
    const world = createWorld({
      interruptOn: 'playwright-test',
      runTests: [
        { title: T1, status: 'unexpected', results: [failed] },
        { title: T2, status: 'expected', results: [passed] },
      ],
    });
    expect(await run(world)).toMatchObject({ exitCode: 130, category: 'interrupted' });
  });

  it('SIGTERM に応答しない daemon は猶予後に SIGKILL する', async () => {
    const world = createWorld({ stubborn: true });
    const report = await run(world);

    expect(report).toMatchObject({ exitCode: 0, teardown: { ok: true } });
    expect(world.kills).toEqual([
      { pgid: 9101, signal: 'SIGTERM' },
      { pgid: 9102, signal: 'SIGTERM' },
      { pgid: 9101, signal: 'SIGKILL' },
      { pgid: 9102, signal: 'SIGKILL' },
    ]);
    expect(report.phases.find((phase) => phase.name === 'TEARDOWN')?.durationMs).toBe(5_000);
  });
});

describe('runQa が結果に残す文字列のローカルパスの秘匿', () => {
  const HOME = DirectoryPathSchema.parse(mkdtempSync(join(tmpdir(), 'keel-qa-home-')));
  const HOME_FILE = `${HOME}/work/app/a.ts:1:2`;
  const REDACTED_FILE = '~/work/app/a.ts:1:2';
  const OFFSETS = [1, HOME.length - 2, HOME.length - 1];

  afterAll(() => {
    rmSync(HOME, { recursive: true, force: true });
  });

  const createHomeWorld = (options: WorldOptions = {}): World =>
    createWorld({ homeDir: HOME, ...options });

  it('存在しない --cwd を知らせる文は、ホームを伏せたうえで、どのパスかを残す', async () => {
    const world = createHomeWorld();

    const report = QaRunReportSchema.parse(
      (await runQa({ cwd: `${HOME}/work/missing` }, world.deps))._unsafeUnwrap(),
    );

    expect(report.error).toMatchObject({
      code: 'cwd_invalid',
      message: '--cwd が存在しません: ~/work/missing',
    });
  });

  const expectNoHome = (world: World, report: QaRunReport): void => {
    const saved = ['report.json', 'tests.json'].map((name) =>
      readFileSync(join(world.cwd, RUN_DIR, name), 'utf8'),
    );
    [JSON.stringify(report), ...saved].forEach((text) => {
      expect(text).not.toContain(HOME);
    });
  };

  it.each(OFFSETS)(
    'コマンド出力の末尾 1,000 文字の切れ目がホームのパスの %i 文字目に来ても断片を残さない',
    async (offset) => {
      const tail = 'y'.repeat(1_000 - (HOME_FILE.length - offset) - 1);
      const world = createHomeWorld({
        steps: { 'schema-push': { exitCode: 1, stderr: `${HOME_FILE} ${tail}` } },
      });

      const report = await run(world);

      expect(report.error?.message).toBe(
        `keel_qa への db:push に失敗しました (exit 1): ${REDACTED_FILE} ${tail}`,
      );
      expectNoHome(world, report);
      expect(readFileSync(join(world.cwd, RUN_DIR, 'schema-push.log'), 'utf8')).toContain(
        HOME_FILE,
      );
    },
  );

  const runWithPlaywrightError = async (params: {
    readonly step: 'playwright-list' | 'playwright-test';
    readonly message: string;
  }): Promise<{ readonly world: World; readonly report: QaRunReport }> => {
    const results = [
      { title: T1, status: 'expected', results: [passed] },
      { title: T2, status: 'expected', results: [passed] },
    ];
    const stdout = newPlaywrightJson('/repo', results).replace(
      '"errors":[]}',
      () => `"errors":${JSON.stringify([{ message: params.message }])}}`,
    );
    const world = createHomeWorld({ steps: { [params.step]: { exitCode: 1, stdout } } });
    return { world, report: await run(world) };
  };

  it.each(OFFSETS)(
    'LIST の Playwright エラーの末尾 1,000 文字の切れ目がホームのパスの %i 文字目に来ても断片を残さない',
    async (offset) => {
      const tail = 'y'.repeat(1_000 - (HOME_FILE.length - offset) - 2);

      const { world, report } = await runWithPlaywrightError({
        step: 'playwright-list',
        message: `${HOME_FILE} ${tail}`,
      });

      expect(report.error?.message).toBe(
        `playwright test --list に失敗しました (exit 1): ${REDACTED_FILE} ${tail}\n`,
      );
      expectNoHome(world, report);
    },
  );

  it.each(OFFSETS)(
    'TEST の Playwright エラーの先頭 1,000 文字の切れ目がホームのパスの %i 文字目に来ても断片を残さない',
    async (offset) => {
      const head = 'y'.repeat(1_000 - offset - 1);

      const { world, report } = await runWithPlaywrightError({
        step: 'playwright-test',
        message: `${head} ${HOME_FILE}`,
      });

      expect(report.error?.message).toBe(
        `Playwright がエラーで終了しました (exit 1): ${head} ${REDACTED_FILE.slice(0, offset)}`,
      );
      expectNoHome(world, report);
    },
  );

  it('外部コマンドの起動エラーと Feature Map の抽出エラーのパスも伏せる', async () => {
    const boot = createHomeWorld();
    const bootReport = await run({
      ...boot,
      deps: {
        ...boot.deps,
        spawnDaemon: () => err(newInternalError(new Error(`spawn ${HOME}/bin/pnpm ENOENT`))),
      },
    });
    const map = createHomeWorld({
      extractFeatureMap: () =>
        err(newInternalError(new Error(`ENOENT: ${HOME}/work/app/router.tsx`))),
    });

    expect(bootReport.error?.message).toContain('spawn ~/bin/pnpm ENOENT');
    expect((await run(map)).coverage).toMatchObject({ message: 'ENOENT: ~/work/app/router.tsx' });
  });

  it('プロジェクト配下のパスはプロジェクト相対にする', async () => {
    const world = createHomeWorld();
    rmSync(join(world.cwd, 'node_modules'), { recursive: true });

    const report = await run(world);

    expect(report.error?.message.startsWith('./node_modules/@keel/e2e から')).toBe(true);
    expect(JSON.stringify(report)).not.toContain(world.cwd);
  });

  it('壊れた LIST の出力は、抜粋の代わりにログのパスを示す', async () => {
    const world = createHomeWorld({
      steps: { 'playwright-list': { stdout: `{ ${HOME}/work/app` } },
    });

    expect((await run(world)).error).toMatchObject({
      code: 'playwright_report_invalid',
      logPath: `${RUN_DIR}/playwright-list.log`,
    });
  });
});

const encodeObservationAttachment = (entries: readonly Record<string, unknown>[]) => ({
  name: 'keel-api-observations',
  contentType: 'application/json',
  body: Buffer.from(JSON.stringify(entries), 'utf8').toString('base64'),
});

describe('runQa の coverage（権限マトリクス網羅）', () => {
  const sampleFeatureMap = FeatureMapSchema.parse({
    schemaVersion: 1,
    roles: ['admin', 'viewer'],
    shell: null,
    features: [
      {
        id: 'clients.detail',
        title: '取引先詳細',
        route: '/clients/$id',
        allowedRoles: ['admin', 'viewer'],
        deniedRoles: [],
        seedScenario: 'clients.default',
        sourceFile: 'apps/web/src/routes/clients.$id.tsx',
        ui: [],
        apis: [
          {
            method: 'PATCH',
            path: '/api/clients/{id}',
            roles: ['admin'],
            feature: 'clients',
          },
        ],
      },
    ],
    allApis: [
      {
        method: 'PATCH',
        path: '/api/clients/{id}',
        roles: ['admin'],
        feature: 'clients',
      },
    ],
    diagnostics: {
      authMissing: [],
      missingSeedScenarios: [],
      unmapped: [],
    },
  });

  it('TEST 結果の観測と Feature Map から coverage を評価し report.json と stdout に載せつつ tests.json は変えない', async () => {
    const tAllow = '[QA-clients.detail-R01][SPEC:"管理者は更新できる"] 管理者は更新できる';
    const tDeny = '[QA-clients.detail-R02][B2B:error-order-401-403-400-404] 閲覧者は更新できない';
    const world = createWorld({
      extractFeatureMap: () => ok(sampleFeatureMap),
      listTests: [{ title: tAllow }, { title: tDeny }],
      runTests: [
        {
          title: tAllow,
          status: 'expected',
          results: [
            {
              status: 'passed',
              errors: [],
              attachments: [
                encodeObservationAttachment([
                  {
                    method: 'PATCH',
                    path: '/api/clients/c-1',
                    status: 200,
                    via: 'apiRequest',
                    actor: { tenant: 'tenant-a', role: 'admin' },
                    declared: false,
                  },
                ]),
              ],
            },
          ],
        },
        {
          title: tDeny,
          status: 'expected',
          results: [
            {
              status: 'passed',
              errors: [],
              attachments: [
                encodeObservationAttachment([
                  {
                    method: 'PATCH',
                    path: '/api/clients/c-1',
                    status: 200,
                    via: 'apiRequest',
                    actor: { tenant: 'tenant-a', role: 'viewer' },
                    declared: false,
                  },
                ]),
              ],
            },
          ],
        },
      ],
    });

    const captured = await runQaCli(world);
    const report = QaRunReportSchema.parse(JSON.parse(captured.stdout()));
    const savedReport = JSON.parse(readFileSync(join(world.cwd, RUN_DIR, 'report.json'), 'utf8'));
    const savedTests = JSON.parse(readFileSync(join(world.cwd, RUN_DIR, 'tests.json'), 'utf8'));

    expect(report.ok).toBe(true);
    expect(report.exitCode).toBe(0);
    expect(report.category).toBe('ok');
    expect(captured.exitCodes).toEqual([0]);
    expect(report.coverage).toEqual({
      status: 'evaluated',
      total: 4,
      covered: [
        {
          id: 'role_allow:PATCH /api/clients/{id}:admin',
          testIds: ['QA-clients.detail-R01'],
        },
      ],
      mismatched: [
        {
          obligation: {
            id: 'role_deny:PATCH /api/clients/{id}:viewer',
            kind: 'role_deny',
            category: 'R',
            featureIds: ['clients.detail'],
            apiFeature: 'clients',
            method: 'PATCH',
            route: '/api/clients/{id}',
            role: 'viewer',
            expect: { status: 403, code: 'PERMISSION_DENIED' },
          },
          observed: [{ status: 200, testId: 'QA-clients.detail-R02' }],
        },
      ],
      untested: [
        {
          id: 'unauthenticated:PATCH /api/clients/{id}',
          kind: 'unauthenticated',
          category: 'R',
          featureIds: ['clients.detail'],
          apiFeature: 'clients',
          method: 'PATCH',
          route: '/api/clients/{id}',
          role: null,
          expect: { status: 401, code: 'UNAUTHENTICATED' },
        },
        {
          id: 'cross_tenant:PATCH /api/clients/{id}',
          kind: 'cross_tenant',
          category: 'T',
          featureIds: ['clients.detail'],
          apiFeature: 'clients',
          method: 'PATCH',
          route: '/api/clients/{id}',
          role: null,
          expect: { status: 404, code: 'NOT_FOUND' },
        },
      ],
      unreadable: [],
    });
    expect(savedReport.coverage).toEqual(report.coverage);
    expect('coverage' in savedTests).toBe(false);
  });

  it('--spec / --grep で絞った実行でも同じように coverage を評価する', async () => {
    const tAllow = '[QA-clients.detail-R01][SPEC:"管理者は更新できる"] 管理者は更新できる';
    const world = createWorld({
      extractFeatureMap: () => ok(sampleFeatureMap),
      listTests: [{ title: tAllow }],
      runTests: [
        {
          title: tAllow,
          status: 'expected',
          results: [
            {
              status: 'passed',
              errors: [],
              attachments: [
                encodeObservationAttachment([
                  {
                    method: 'PATCH',
                    path: '/api/clients/c-1',
                    status: 204,
                    via: 'apiRequest',
                    actor: { tenant: 'tenant-a', role: 'admin' },
                    declared: false,
                  },
                ]),
              ],
            },
          ],
        },
      ],
    });

    const report = await run(world, { spec: 'e2e/qa/invoice.qa.spec.ts:10', grep: 'R01' });

    expect(report.ok).toBe(true);
    expect(report.coverage).toMatchObject({
      status: 'evaluated',
      total: 4,
      covered: [
        {
          id: 'role_allow:PATCH /api/clients/{id}:admin',
          testIds: ['QA-clients.detail-R01'],
        },
      ],
      mismatched: [],
    });
    expect(report.coverage.status === 'evaluated' ? report.coverage.untested : []).toHaveLength(3);
  });

  it('TEST が失敗した実行でも coverage を評価し、終了コードは TEST の失敗のままにする', async () => {
    const tDeny = '[QA-clients.detail-R02][B2B:error-order-401-403-400-404] 閲覧者は更新できない';
    const world = createWorld({
      extractFeatureMap: () => ok(sampleFeatureMap),
      listTests: [{ title: tDeny }],
      runTests: [
        {
          title: tDeny,
          status: 'unexpected',
          results: [
            {
              ...failed,
              attachments: [
                encodeObservationAttachment([
                  {
                    method: 'PATCH',
                    path: '/api/clients/c-1',
                    status: 200,
                    via: 'apiRequest',
                    actor: { tenant: 'tenant-a', role: 'viewer' },
                    declared: false,
                  },
                ]),
              ],
            },
          ],
        },
      ],
    });

    const report = await run(world);

    expect(report).toMatchObject({ ok: false, exitCode: 1, category: 'check_failed' });
    expect(report.coverage).toMatchObject({
      status: 'evaluated',
      total: 4,
      covered: [],
      mismatched: [
        {
          obligation: { id: 'role_deny:PATCH /api/clients/{id}:viewer' },
          observed: [{ status: 200, testId: 'QA-clients.detail-R02' }],
        },
      ],
      unreadable: [],
    });
  });

  it('読めない観測添付は coverage.unreadable に理由付きで記録し、公開 API は保護対象に誤照合しない', async () => {
    const tBroken = '[QA-clients.detail-R01][SPEC:"管理者は更新できる"] 管理者は更新できる';
    const tPublic = '[QA-clients.detail-H01][SPEC:"公開サマリが見られる"] 公開サマリが見られる';
    const featureMapWithPublic = FeatureMapSchema.parse({
      ...sampleFeatureMap,
      allApis: [
        ...sampleFeatureMap.allApis,
        {
          method: 'PATCH',
          path: '/api/clients/summary',
          roles: [],
          feature: 'clients',
        },
      ],
    });
    const world = createWorld({
      extractFeatureMap: () => ok(featureMapWithPublic),
      listTests: [{ title: tBroken }, { title: tPublic }],
      runTests: [
        {
          title: tBroken,
          status: 'expected',
          results: [
            {
              status: 'passed',
              errors: [],
              attachments: [
                {
                  name: 'keel-api-observations',
                  contentType: 'application/json',
                  body: Buffer.from('{broken-json', 'utf8').toString('base64'),
                },
              ],
            },
          ],
        },
        {
          title: tPublic,
          status: 'expected',
          results: [
            {
              status: 'passed',
              errors: [],
              attachments: [
                encodeObservationAttachment([
                  {
                    method: 'PATCH',
                    path: '/api/clients/summary',
                    status: 200,
                    via: 'apiRequest',
                    actor: { tenant: 'tenant-a', role: 'admin' },
                    declared: false,
                  },
                ]),
              ],
            },
          ],
        },
      ],
    });

    const report = await run(world);

    expect(report).toMatchObject({ ok: true, exitCode: 0, category: 'ok' });
    expect(report.coverage).toMatchObject({
      status: 'evaluated',
      total: 4,
      covered: [],
      mismatched: [],
      unreadable: [
        {
          caseKey: `e2e/qa/invoice.qa.spec.ts:10:${tBroken}`,
          testId: 'QA-clients.detail-R01',
          reason: 'invalid_json',
        },
      ],
    });
  });

  it('TEST まで進まなかった実行は coverage を unavailable (tests_not_run) にする', async () => {
    const world = createWorld({
      extractFeatureMap: () => ok(sampleFeatureMap),
      steps: { 'web-build': { exitCode: 1 } },
    });

    const report = await run(world);

    expect(report.exitCode).toBe(4);
    expect(report.coverage).toEqual({
      status: 'unavailable',
      reason: 'tests_not_run',
      message: 'TEST の Playwright レポートが無いため権限マトリクスの網羅を評価できませんでした',
    });
  });

  it('TEST の Playwright JSON が読めなかった場合も実態に合う unavailable message を返す', async () => {
    const world = createWorld({
      extractFeatureMap: () => ok(sampleFeatureMap),
      steps: { 'playwright-test': { exitCode: 1, stdout: '{not-json' } },
    });

    const report = await run(world);

    expect(report).toMatchObject({
      ok: false,
      exitCode: 3,
      error: { phase: 'TEST', code: 'playwright_report_invalid' },
    });
    expect(report.coverage).toEqual({
      status: 'unavailable',
      reason: 'tests_not_run',
      message: 'TEST の Playwright レポートが無いため権限マトリクスの網羅を評価できませんでした',
    });
  });

  it('extractFeatureMap が失敗したら coverage を unavailable (featuremap_unavailable) にし exitCode には影響しない', async () => {
    const world = createWorld({
      extractFeatureMap: () => err(newInvalidArgumentError('未定義のロールが使われています')),
    });

    const report = await run(world);

    expect(report.ok).toBe(true);
    expect(report.exitCode).toBe(0);
    expect(report.category).toBe('ok');
    expect(report.coverage).toEqual({
      status: 'unavailable',
      reason: 'featuremap_unavailable',
      message: '未定義のロールが使われています',
    });
  });

  it('extractFeatureMap を差し替えなくても実ファイルから Feature Map を抽出して coverage を評価する', async () => {
    const tList = '[QA-clients.list-R01][SPEC:"管理者は一覧取得できる"] 管理者は一覧取得できる';
    const world = createWorld({
      listTests: [{ title: tList }],
      runTests: [
        {
          title: tList,
          status: 'expected',
          results: [
            {
              status: 'passed',
              errors: [],
              attachments: [
                encodeObservationAttachment([
                  {
                    method: 'GET',
                    path: '/api/clients',
                    status: 200,
                    via: 'apiRequest',
                    actor: { tenant: 'tenant-a', role: 'admin' },
                    declared: false,
                  },
                ]),
              ],
            },
          ],
        },
      ],
    });
    writeProjectFile(
      world.cwd,
      'apps/api/src/features/clients/routes.ts',
      "const listRoute = createRoute({ method: 'get', path: '/api/clients', middleware: [requireRole(['admin'])] });\napp.openapi(listRoute, () => {});\n",
    );

    const report = await run(world);

    expect(report.ok).toBe(true);
    expect(report.coverage).toMatchObject({
      status: 'evaluated',
      total: 4,
      covered: [
        {
          id: 'role_allow:GET /api/clients:admin',
          testIds: ['QA-clients.list-R01'],
        },
      ],
      mismatched: [],
    });
  });
});

type CapturedIo = {
  readonly io: CliIo;
  readonly stdout: () => string;
  readonly stderr: () => string;
  readonly exitCodes: ExitCode[];
};

const newCapturedIo = (extra: Partial<CliIo> = {}): CapturedIo => {
  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];
  const exitCodes: ExitCode[] = [];
  return {
    io: {
      stdout: (text) => {
        stdoutChunks.push(text);
      },
      stderr: (text) => {
        stderrChunks.push(text);
      },
      setExitCode: (code) => {
        exitCodes.push(code);
      },
      ...extra,
    },
    stdout: () => stdoutChunks.join(''),
    stderr: () => stderrChunks.join(''),
    exitCodes,
  };
};

const runQaCli = async (world: World, extraArgs: readonly string[] = []): Promise<CapturedIo> => {
  const captured = newCapturedIo({ qa: world.deps });
  await runCli(['qa', 'run', '--json', '--cwd', world.cwd, ...extraArgs], captured.io);
  return captured;
};

describe('runCli qa run --json', () => {
  const scenarios: readonly {
    readonly expected: QaExitCode;
    readonly options: WorldOptions;
    readonly args?: readonly string[];
    readonly setup?: (world: World) => void;
  }[] = [
    { expected: 0, options: {} },
    {
      expected: 1,
      options: {
        runTests: [
          { title: T1, status: 'expected', results: [passed] },
          { title: T2, status: 'unexpected', results: [failed] },
        ],
      },
    },
    { expected: 2, options: {}, args: ['--qa-sha', QA_SHA, '--grep', 'QA-'] },
    { expected: 3, options: { busyPorts: [3101] } },
    { expected: 4, options: { steps: { 'schema-push': { exitCode: 1 } } } },
    {
      expected: 5,
      options: { alivePids: [31337] },
      setup: (world) => {
        mkdirSync(join(world.cwd, '.keel'));
        writeFileSync(
          join(world.cwd, '.keel', 'qa.lock'),
          JSON.stringify({
            pid: 31337,
            pgids: [],
            runId: 'qr_20261220_080000_aaaa',
            acquiredAt: 'x',
          }),
        );
      },
    },
    {
      expected: 6,
      options: { steps: { 'git:merge-base': { exitCode: 1 } } },
      args: ['--qa-sha', QA_SHA],
    },
    { expected: 130, options: { interruptOn: 'web-build' } },
  ];

  it.each(scenarios)(
    '終了コード $expected を純粋な JSON と共に返す',
    async ({ expected, options, args, setup }) => {
      const world = createWorld(options);
      setup?.(world);
      const captured = await runQaCli(world, args);

      const report = QaRunReportSchema.parse(JSON.parse(captured.stdout()));
      expect(report.exitCode).toBe(expected);
      expect(captured.exitCodes).toEqual([expected]);
      expect(captured.stderr()).toBe('');
      expect(captured.stdout().startsWith('{\n')).toBe(true);
      expect(captured.stdout().endsWith('}\n')).toBe(true);
    },
  );

  it('存在しない --cwd でも有効な JSON と exit 2 を返す', async () => {
    const world = createWorld();
    const captured = newCapturedIo({ qa: world.deps });
    await runCli(['qa', 'run', '--json', '--cwd', join(world.cwd, 'nope')], captured.io);

    expect(QaRunReportSchema.parse(JSON.parse(captured.stdout()))).toMatchObject({
      exitCode: 2,
      error: { code: 'cwd_invalid' },
    });
    expect(Object.keys(JSON.parse(captured.stdout()))).toEqual([
      'schema',
      'command',
      'ok',
      'exitCode',
      'category',
      'runId',
      'git',
      'env',
      'phases',
      'guard',
      'tests',
      'coverage',
      'error',
      'teardown',
    ]);
    expect(captured.exitCodes).toEqual([2]);
  });

  it('--json なしでは人間向け要約を出力する', async () => {
    const world = createWorld({ steps: { 'web-build': { exitCode: 1 } } });
    const captured = newCapturedIo({ qa: world.deps });
    await runCli(['qa', 'run', '--cwd', world.cwd], captured.io);

    expect(captured.stdout()).toContain(
      `[keel qa run] FAIL exit=4 category=app_setup_error runId=${RUN_ID}`,
    );
    expect(captured.stdout()).toContain('  - WEB_BUILD: FAIL');
    expect(captured.stderr()).toContain('WEB_BUILD web_build_failed');
    expect(captured.exitCodes).toEqual([4]);
  });

  it.each([[['--jsno']], [['--qa-sha']]])(
    'qa run の引数解析エラー %o は --json なら keel.qa.run/v1 の usage_error と exit 2 を返す',
    async (extra) => {
      const world = createWorld();
      const captured = newCapturedIo({ qa: world.deps });
      await runCli(['qa', 'run', '--json', ...extra], captured.io);

      const report = QaRunReportSchema.parse(JSON.parse(captured.stdout()));
      expect(report).toMatchObject({
        schema: 'keel.qa.run/v1',
        command: 'keel qa run',
        ok: false,
        exitCode: 2,
        category: 'usage_error',
        runId: RUN_ID,
        git: { sha: null, dirty: false },
        env: {
          webUrl: 'http://127.0.0.1:4173',
          apiUrl: 'http://127.0.0.1:3101',
          databaseUrl: 'postgresql://***@127.0.0.1:5439/keel',
        },
        phases: [],
        guard: { ok: true, qaSha: null, protectedDiff: [] },
        error: { phase: 'PREFLIGHT', code: 'invalid_options' },
        teardown: { ok: true },
      });
      expect(captured.exitCodes).toEqual([2]);
      expect(captured.stderr()).toBe('');
      expect(world.calls).toEqual([]);
    },
  );

  it('qa run の引数解析エラーは --json なしでも exit 2 で人間向けに出力する', async () => {
    const world = createWorld();
    const captured = newCapturedIo({ qa: world.deps });
    await runCli(['qa', 'run', '--jsno'], captured.io);

    expect(captured.exitCodes).toEqual([2]);
    expect(captured.stdout()).toBe('');
    expect(captured.stderr().length).toBeGreaterThan(0);
    expect(world.calls).toEqual([]);
  });

  it('keel qa のみでは使い方を表示し、keel 単体では qa seed を含む 4 行の使い方を表示する', async () => {
    const qa = newCapturedIo();
    await runCli(['qa'], qa.io);
    expect(qa.stdout()).toContain('Usage: keel qa run [--json]');

    const root = newCapturedIo();
    await runCli([], root.io);
    expect(root.stdout()).toBe(
      'Usage: keel <lint|verify|featuremap|prove> [options]\n       keel qa run [options]\n       keel qa report [options]\n       keel qa seed [options]\n',
    );
  });
});

const writeProjectFile = (root: string, relativePath: string, content: string): void => {
  const path = join(root, relativePath);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, content);
};

const writeFreshFeatureMap = (root: string): void => {
  writeFileSync(
    join(root, 'featuremap.json'),
    `${JSON.stringify(extractFeatureMap(root)._unsafeUnwrap(), null, 2)}\n`,
  );
};

const runFeatureMapCheck = async (root: string, json = true): Promise<CapturedIo> => {
  const captured = newCapturedIo();
  await runCli(
    ['featuremap', '--check', ...(json ? ['--json'] : ['--no-json']), '--cwd', root],
    captured.io,
  );
  return captured;
};

describe('runCli featuremap --check', () => {
  it('同期済みで診断が空なら exit 0', async () => {
    const root = createProject();
    writeFreshFeatureMap(root);
    const captured = await runFeatureMapCheck(root);

    expect(FeatureMapCheckReportSchema.parse(JSON.parse(captured.stdout()))).toMatchObject({
      ok: true,
      exitCode: 0,
      reasons: [],
    });
    expect(captured.exitCodes).toEqual([0]);
    expect((await runFeatureMapCheck(root, false)).stdout()).toBe(
      '[keel featuremap --check] PASS\n',
    );
  });

  it('ドリフトしていれば exit 1 (featuremap_drifted)', async () => {
    const root = createProject();
    writeFreshFeatureMap(root);
    writeProjectFile(
      root,
      'apps/api/src/features/invoices/routes.ts',
      "const listRoute = createRoute({ method: 'get', path: '/api/invoices', middleware: [requireRole(['admin'])] });\napp.openapi(listRoute, () => {});\n",
    );
    const captured = await runFeatureMapCheck(root);

    expect(FeatureMapCheckReportSchema.parse(JSON.parse(captured.stdout()))).toMatchObject({
      ok: false,
      exitCode: 1,
      drifted: true,
      reasons: ['featuremap_drifted'],
    });
    expect(captured.exitCodes).toEqual([1]);
  });

  it('同期済みでも authMissing が非空なら exit 1', async () => {
    const root = createProject();
    writeProjectFile(
      root,
      'apps/api/src/features/invoices/routes.ts',
      "const listRoute = createRoute({ method: 'get', path: '/api/invoices' });\napp.openapi(listRoute, () => {});\n",
    );
    writeFreshFeatureMap(root);
    const captured = await runFeatureMapCheck(root);

    expect(FeatureMapCheckReportSchema.parse(JSON.parse(captured.stdout()))).toMatchObject({
      ok: false,
      drifted: false,
      reasons: ['auth_missing'],
      diagnostics: { authMissing: [{ method: 'GET', path: '/api/invoices' }] },
    });
    expect(captured.exitCodes).toEqual([1]);
    expect((await runFeatureMapCheck(root, false)).stdout()).toBe(
      '[keel featuremap --check] FAIL\n  - auth_missing\n',
    );
  });

  it('keel verify から呼ばれる featuremap --check --json の結果が verify レポートに反映される', async () => {
    const root = createProject();
    ['biome.json', 'oxlint.json'].forEach((file) => {
      writeFileSync(join(root, file), '{}');
    });
    writeFileSync(join(root, 'eslint.config.mjs'), 'export default [];');
    writeFileSync(join(root, '.dependency-cruiser.cjs'), 'module.exports = {};');
    writeFileSync(join(root, '.ls-lint.yml'), 'ls: {}');
    mkdirSync(join(root, 'packages'));
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({ scripts: { typecheck: 'tsc', test: 'vitest' } }),
    );
    writeProjectFile(
      root,
      'apps/api/src/features/invoices/routes.ts',
      "const listRoute = createRoute({ method: 'get', path: '/api/invoices' });\napp.openapi(listRoute, () => {});\n",
    );
    writeFreshFeatureMap(root);

    const exec = (params: ExecParams) => {
      if (params.name !== 'featuremap') {
        return okAsync(newCheckResult(params.name, {}));
      }
      const inner = newCapturedIo();
      return okAsync(undefined)
        .andThen(() => runCli(params.args, { ...inner.io, cwd: params.cwd }))
        .andThen(() => {
          const code = inner.exitCodes.at(-1);
          return code === undefined
            ? errAsync(newInternalError(new Error('no exit code')))
            : okAsync(newCheckResult(params.name, { exitCode: code, stdout: inner.stdout() }));
        });
    };
    const captured = newCapturedIo({ exec });
    await runCli(['verify', '--json', '--cwd', root], captured.io);

    const report = VerifyReportSchema.parse(JSON.parse(captured.stdout()));
    const featuremap = report.checks.find((check) => check.name === 'featuremap');
    expect(featuremap).toMatchObject({ ok: false, exitCode: 1 });
    expect(FeatureMapCheckReportSchema.parse(JSON.parse(featuremap?.stdout ?? ''))).toMatchObject({
      reasons: ['auth_missing'],
    });
    expect(report.ok).toBe(false);
    expect(captured.exitCodes).toEqual([1]);
  });
});
