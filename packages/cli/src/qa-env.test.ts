import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { newInternalError } from '@keel/runtime';
import { errAsync, ok, okAsync } from 'neverthrow';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ProcessIdSchema,
  type QaDaemonParams,
  type QaHealthProbe,
  type QaKillRequest,
  QaLockFileSchema,
  type QaRunDeps,
  type QaRunId,
  QaRunIdSchema,
  type QaUrl,
} from './qa.type.ts';
import { createQaEnvSession, resolveQaDeps } from './qa-env.ts';
import type { QaEnvMode, QaGitState, QaOpenRunDir } from './qa-env.type.ts';
import { newQaFailure } from './qa-guard.ts';
import { QaLocalPathsSchema } from './qa-redact.type.ts';
import {
  type CheckResult,
  CheckResultSchema,
  type DirectoryPath,
  DirectoryPathSchema,
  DurationMsSchema,
  type ExecParams,
  type ExitCode,
  ExitCodeSchema,
} from './runner.type.ts';

const RUN_ID = QaRunIdSchema.parse('qr_20261231_090000_abcd1234');
const GIT_SHA = '1111111111111111111111111111111111111111';
const RUN_ID_2 = QaRunIdSchema.parse('qr_20261231_090100_ef567890');

const tempDirs: string[] = [];

afterEach(() => {
  tempDirs.splice(0).forEach((dir) => {
    rmSync(dir, { recursive: true, force: true });
  });
});

const createTempProject = (config?: unknown): DirectoryPath => {
  const dir = mkdtempSync(join(tmpdir(), 'keel-qa-env-'));
  tempDirs.push(dir);
  if (config !== undefined) {
    writeFileSync(join(dir, 'keel.config.json'), JSON.stringify(config));
  }
  return DirectoryPathSchema.parse(dir);
};

const newCheckResult = (name: string, stdout = ''): CheckResult =>
  CheckResultSchema.parse({
    status: 'passed',
    ok: true,
    name,
    durationMs: 2,
    exitCode: 0,
    stdout,
    stderr: '',
  });

const newFailedCheckResult = (name: string, stdout: string): CheckResult =>
  CheckResultSchema.parse({
    status: 'failed',
    ok: false,
    name,
    durationMs: 2,
    exitCode: 128,
    stdout,
    stderr: 'fatal',
  });

const readLockPgids = (cwd: DirectoryPath): readonly number[] =>
  QaLockFileSchema.parse(JSON.parse(readFileSync(join(cwd, '.keel', 'qa.lock'), 'utf8'))).pgids;

const createWorld = (options: {
  readonly mode: QaEnvMode;
  readonly busyPorts?: readonly number[];
  readonly health?: (url: QaUrl) => QaHealthProbe;
  readonly config?: unknown;
  readonly onExec?: (params: ExecParams, cwd: DirectoryPath) => void;
  readonly gitResult?: (name: string) => CheckResult | undefined;
  readonly onSpawn?: (cwd: DirectoryPath) => void;
  readonly openRunDir?: QaOpenRunDir;
  readonly homeDir?: DirectoryPath;
  readonly databaseUrl?: string;
  readonly runId?: QaRunId;
  readonly alivePids?: readonly number[];
  readonly lockWaitMs?: number;
  readonly composePort?: CheckResult;
  readonly composeServices?: string;
  readonly brokenCommand?: string;
  readonly onSleep?: (now: number) => void;
  readonly onAliveCheck?: (pid: number) => void;
  readonly readHead?: () => string;
  readonly isInterrupted?: () => boolean;
  readonly onKill?: (homeDir: DirectoryPath) => void;
  readonly unkillable?: boolean;
}) => {
  const cwd = createTempProject(options.config);
  const homeDir = options.homeDir ?? createTempProject();
  const runId = options.runId ?? RUN_ID;
  const runDir = DirectoryPathSchema.parse(join(cwd, 'opened-run-dir'));
  const openRunDir: QaOpenRunDir = () => {
    mkdirSync(runDir);
    return okAsync(runDir);
  };
  const calls: ExecParams[] = [];
  const daemons: {
    readonly params: QaDaemonParams;
    readonly pid: number;
    exitCode: ExitCode | null;
  }[] = [];
  const kills: QaKillRequest[] = [];
  const portChecks: number[] = [];
  const sleeps: number[] = [];
  const notices: string[] = [];
  const probedUrls: string[] = [];
  let nextApiPid = 9101;
  let clock = 0;

  const rawDeps: QaRunDeps = {
    now: () => clock,
    newRunId: () => runId,
    env: {
      DATABASE_URL: options.databaseUrl ?? 'postgresql://keel:secret@127.0.0.1:5439/app',
    },
    homeDir,
    exec: (params) => {
      calls.push(params);
      options.onExec?.(params, cwd);
      clock += 5;
      const gitResult = options.gitResult?.(params.name);
      if (gitResult !== undefined) {
        return okAsync(gitResult);
      }
      if (params.name === 'git-rev-parse') {
        return okAsync(newCheckResult(params.name, options.readHead?.() ?? GIT_SHA));
      }
      if (params.name === options.brokenCommand) {
        return errAsync(newInternalError(new Error('spawn docker ENOENT')));
      }
      if (params.name === 'docker-compose-ps') {
        return okAsync(newCheckResult(params.name, options.composeServices ?? 'postgres\n'));
      }
      if (params.name === 'docker-compose-port') {
        return okAsync(options.composePort ?? newCheckResult(params.name, '0.0.0.0:5439\n'));
      }
      return okAsync(newCheckResult(params.name));
    },
    checkPortAvailable: (port) => {
      portChecks.push(port);
      return okAsync(!(options.busyPorts ?? []).includes(port));
    },
    spawnDaemon: (params) => {
      options.onSpawn?.(cwd);
      const pid = params.name === 'api' ? nextApiPid++ : 9201;
      const daemon: {
        readonly params: QaDaemonParams;
        readonly pid: number;
        exitCode: ExitCode | null;
      } = {
        params,
        pid,
        exitCode: null,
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
      probedUrls.push(url);
      const activeApiRunId =
        [...daemons].reverse().find((daemon) => daemon.params.name === 'api')?.params.env
          .KEEL_QA_RUN_ID ?? RUN_ID;
      return okAsync(options.health?.(url) ?? { status: 200, runId: activeApiRunId });
    },
    currentPid: () => ProcessIdSchema.parse(4242),
    isProcessAlive: (pid) => {
      options.onAliveCheck?.(pid);
      return (options.alivePids ?? []).includes(pid);
    },
    killProcessGroup: (request) => {
      options.onKill?.(homeDir);
      kills.push(request);
      const daemon = daemons.find((candidate) => candidate.pid === request.pgid);
      if (daemon !== undefined && options.unkillable !== true) {
        daemon.exitCode = ExitCodeSchema.parse(143);
      }
    },
    sleep: (durationMs) => {
      sleeps.push(durationMs);
      clock += durationMs;
      options.onSleep?.(clock);
      return okAsync(undefined);
    },
    isInterrupted: () => options.isInterrupted?.() ?? false,
    onNotice: (message) => {
      notices.push(message);
    },
    ...(options.lockWaitMs === undefined
      ? {}
      : { lockWaitMs: DurationMsSchema.parse(options.lockWaitMs) }),
  };

  const session = createQaEnvSession({
    mode: options.mode,
    runId,
    ...(options.mode === 'api'
      ? { runDirSubdir: 'qa-seed-runs' }
      : { runDirSubdir: 'qa-runs', openRunDir: options.openRunDir ?? openRunDir }),
    deps: resolveQaDeps(rawDeps),
    localPaths: QaLocalPathsSchema.parse({ projects: [cwd], homes: [resolve(homeDir)] }),
  });

  return {
    cwd,
    homeDir,
    runDir,
    sleeps,
    notices,
    calls,
    daemons,
    kills,
    portChecks,
    probedUrls,
    session,
  };
};

describe('createQaEnvSession', () => {
  it('api モードは API ポート・API デーモン・API ヘルスチェックだけを実行し、TEARDOWN で停止とロック解放を行う', async () => {
    const world = createWorld({ mode: 'api', busyPorts: [4173] });

    await world.session.runPhases(
      [
        ['PREFLIGHT', () => world.session.preparePreflight({ cwd: world.cwd })],
        ['DB_PREPARE', world.session.dbPrepare],
        ['SCHEMA_PUSH', world.session.schemaPush],
        ['APP_BOOT', world.session.appBoot],
        ['READINESS', world.session.readiness],
      ],
      (_name, currentFailure) => currentFailure === null,
    );
    await world.session.timed('TEARDOWN', world.session.teardown);

    const state = world.session.state();
    expect(state.failure).toBeNull();
    expect(state.teardownOk).toBe(true);
    expect(state.lockAcquired).toBe(true);
    expect(state.git).toEqual({
      sha: '1111111111111111111111111111111111111111',
      dirty: false,
    });
    expect(world.portChecks).toEqual([3101]);
    expect(world.daemons.map((daemon) => daemon.params.name)).toEqual(['api']);
    expect(world.probedUrls).toEqual(['http://127.0.0.1:3101/api/health']);
    expect(world.calls.map((call) => call.name)).toEqual([
      'git-rev-parse',
      'git-status',
      'git-status-keel',
      'docker-compose-up',
      'docker-compose-ps',
      'docker-compose-port',
      'db-recreate',
      'db-recreate',
      'schema-push',
    ]);
    expect(world.kills).toEqual([{ pgid: 9101, signal: 'SIGTERM' }]);
    expect(existsSync(join(world.cwd, '.keel', 'qa.lock'))).toBe(false);
  });

  it('full モードは API と Web の両方を起動・監視し、TEARDOWN で両方停止する', async () => {
    const world = createWorld({ mode: 'full' });

    await world.session.runPhases(
      [
        ['PREFLIGHT', () => world.session.preparePreflight({ cwd: world.cwd })],
        ['DB_PREPARE', world.session.dbPrepare],
        ['SCHEMA_PUSH', world.session.schemaPush],
        ['WEB_BUILD', world.session.webBuild],
        ['APP_BOOT', world.session.appBoot],
        ['READINESS', world.session.readiness],
      ],
      (_name, currentFailure) => currentFailure === null,
    );
    await world.session.timed('TEARDOWN', world.session.teardown);

    expect(world.session.state().failure).toBeNull();
    expect(world.portChecks).toEqual([3101, 4173]);
    expect(world.daemons.map((daemon) => daemon.params.name)).toEqual(['api', 'web']);
    expect(world.probedUrls).toEqual([
      'http://127.0.0.1:3101/api/health',
      'http://127.0.0.1:4173/api/health',
    ]);
    expect(world.kills).toEqual([
      { pgid: 9101, signal: 'SIGTERM' },
      { pgid: 9201, signal: 'SIGTERM' },
    ]);
  });

  it('api モードで READINESS がタイムアウトしても TEARDOWN でデーモン停止とロック解放を行う', async () => {
    const world = createWorld({
      mode: 'api',
      health: () => ({ status: 503, runId: null }),
    });

    await world.session.runPhases(
      [
        ['PREFLIGHT', () => world.session.preparePreflight({ cwd: world.cwd })],
        ['APP_BOOT', world.session.appBoot],
        ['READINESS', world.session.readiness],
      ],
      (_name, currentFailure) => currentFailure === null,
    );
    await world.session.timed('TEARDOWN', world.session.teardown);

    const state = world.session.state();
    expect(state.failure).toMatchObject({
      exitCode: 4,
      category: 'app_setup_error',
      code: 'readiness_timeout',
      phase: 'READINESS',
    });
    expect(state.failure?.message).toContain('API (HTTP 503)');
    expect(state.failure?.message).not.toContain('Web');
    expect(world.kills).toEqual([{ pgid: 9101, signal: 'SIGTERM' }]);
    expect(existsSync(join(world.cwd, '.keel', 'qa.lock'))).toBe(false);
  });

  it('restartApi は旧 API を停止し新しい runId で API を再起動して準備完了まで待ち、TEARDOWN で新 API を停止する', async () => {
    const world = createWorld({ mode: 'api' });

    await world.session.runPhases(
      [
        ['PREFLIGHT', () => world.session.preparePreflight({ cwd: world.cwd })],
        ['APP_BOOT', world.session.appBoot],
        ['READINESS', world.session.readiness],
      ],
      (_name, currentFailure) => currentFailure === null,
    );

    const restartResult = await world.session.restartApi(RUN_ID_2);
    await world.session.timed('TEARDOWN', world.session.teardown);

    expect(restartResult._unsafeUnwrap()).toBeUndefined();
    expect(world.daemons.map((daemon) => daemon.pid)).toEqual([9101, 9102]);
    expect(world.daemons.map((daemon) => daemon.params.env.KEEL_QA_RUN_ID)).toEqual([
      RUN_ID,
      RUN_ID_2,
    ]);
    expect(world.kills).toEqual([
      { pgid: 9101, signal: 'SIGTERM' },
      { pgid: 9102, signal: 'SIGTERM' },
    ]);
    expect(existsSync(join(world.cwd, '.keel', 'qa.lock'))).toBe(false);
  });

  it('F4: restartApi は止め終えた API の PGID をロックから外し、新しい API の PGID に置き換える', async () => {
    const pgidsAtSpawn: (readonly number[])[] = [];
    const world = createWorld({
      mode: 'full',
      onSpawn: (cwd) => {
        pgidsAtSpawn.push(readLockPgids(cwd));
      },
    });

    await world.session.runPhases(
      [
        ['PREFLIGHT', () => world.session.preparePreflight({ cwd: world.cwd })],
        ['APP_BOOT', world.session.appBoot],
        ['READINESS', world.session.readiness],
      ],
      (_name, currentFailure) => currentFailure === null,
    );
    expect(readLockPgids(world.cwd)).toEqual([9101, 9201]);

    const restartResult = await world.session.restartApi(RUN_ID_2);
    const pgidsAfterRestart = readLockPgids(world.cwd);
    await world.session.timed('TEARDOWN', world.session.teardown);

    expect(restartResult._unsafeUnwrap()).toBeUndefined();
    expect(pgidsAtSpawn).toEqual([[], [], [9201]]);
    expect(pgidsAfterRestart).toEqual([9201, 9102]);
    expect(existsSync(join(world.cwd, '.keel', 'qa.lock'))).toBe(false);
  });

  it('restartApi の再起動先が /api/health で別 runId を返したら起動失敗と同じ app_boot_failed を返す', async () => {
    let probeCount = 0;
    const world = createWorld({
      mode: 'api',
      health: () => {
        probeCount += 1;
        return { status: 200, runId: RUN_ID };
      },
    });

    await world.session.runPhases(
      [
        ['PREFLIGHT', () => world.session.preparePreflight({ cwd: world.cwd })],
        ['APP_BOOT', world.session.appBoot],
        ['READINESS', world.session.readiness],
      ],
      (_name, currentFailure) => currentFailure === null,
    );

    const restartResult = await world.session.restartApi(RUN_ID_2);
    await world.session.timed('TEARDOWN', world.session.teardown);

    expect(probeCount).toBe(2);
    expect(restartResult._unsafeUnwrapErr()).toMatchObject({
      exitCode: 4,
      category: 'app_setup_error',
      code: 'app_boot_failed',
      phase: 'READINESS',
    });
    expect(world.kills).toEqual([
      { pgid: 9101, signal: 'SIGTERM' },
      { pgid: 9102, signal: 'SIGTERM' },
    ]);
  });

  it('full モードの実行ディレクトリは、ロックを取った後に openRunDir が返した場所をそのまま使う', async () => {
    const opened: { readonly git: QaGitState; readonly locked: boolean }[] = [];
    const world = createWorld({
      mode: 'full',
      openRunDir: (git) => {
        opened.push({ git, locked: existsSync(join(world.cwd, '.keel', 'qa.lock')) });
        mkdirSync(world.runDir);
        return okAsync(world.runDir);
      },
    });

    const result = await world.session.preparePreflight({ cwd: world.cwd });
    await world.session.teardown();

    expect(result._unsafeUnwrap()).toBeUndefined();
    expect(opened).toEqual([
      { git: { sha: '1111111111111111111111111111111111111111', dirty: false }, locked: true },
    ]);
    expect(world.session.state().runDir).toBe(world.runDir);
    expect(existsSync(join(world.cwd, '.keel', 'qa-runs'))).toBe(false);
  });

  it('openRunDir が失敗したら、その失敗を返し、代わりの実行ディレクトリを使わない', async () => {
    const failure = newQaFailure({
      category: 'infra_error',
      code: 'evidence_dir_unavailable',
      phase: 'PREFLIGHT',
      message: '保存先を用意できません',
    });
    const world = createWorld({ mode: 'full', openRunDir: () => errAsync(failure) });

    const result = await world.session.preparePreflight({ cwd: world.cwd });
    await world.session.teardown();

    expect(result._unsafeUnwrapErr()).toEqual(failure);
    expect(world.session.state().runDir).toBeNull();
    expect(world.portChecks).toEqual([]);
    expect(existsSync(join(world.cwd, '.keel', 'qa-runs'))).toBe(false);
    expect(existsSync(join(world.cwd, '.keel', 'qa.lock'))).toBe(false);
  });

  it('api モードの実行ディレクトリは、今までどおり worktree の .keel/qa-seed-runs の下に作る', async () => {
    const world = createWorld({ mode: 'api' });

    await world.session.preparePreflight({ cwd: world.cwd });
    await world.session.teardown();

    expect(world.session.state().runDir).toBe(join(world.cwd, '.keel', 'qa-seed-runs', RUN_ID));
    expect(lstatSync(join(world.cwd, '.keel', 'qa-seed-runs', RUN_ID)).isDirectory()).toBe(true);
  });

  it.each(['full', 'api'] as const)(
    '%s モードの git の状態は、ロックを取った後に、.keel を除いて読む',
    async (mode) => {
      const lockedAtGit: (readonly [string, boolean])[] = [];
      const world = createWorld({
        mode,
        onExec: ({ name }, cwd) => {
          lockedAtGit.push([name, existsSync(join(cwd, '.keel', 'qa.lock'))]);
        },
      });

      await world.session.preparePreflight({ cwd: world.cwd });
      await world.session.teardown();

      expect(lockedAtGit).toEqual([
        ['git-rev-parse', true],
        ['git-status', true],
        ['git-status-keel', true],
      ]);
      expect(world.calls.find((call) => call.name === 'git-status')?.args).toEqual([
        '--no-pager',
        'status',
        '--porcelain',
        '--',
        ':(top)',
        ':(exclude).keel',
      ]);
    },
  );

  it.each([
    { name: 'git-status', stdout: '?? new.txt\n', ok: true, sha: GIT_SHA, dirty: true },
    { name: 'git-status-keel', stdout: ' M .keel/a.txt\n', ok: true, sha: GIT_SHA, dirty: true },
    { name: 'git-status', stdout: '?? new.txt\n', ok: false, sha: GIT_SHA, dirty: false },
    { name: 'git-status-keel', stdout: ' M .keel/a\n', ok: false, sha: GIT_SHA, dirty: false },
    { name: 'git-rev-parse', stdout: GIT_SHA, ok: false, sha: null, dirty: false },
    { name: 'git-rev-parse', stdout: '', ok: true, sha: null, dirty: false },
  ])(
    '$name が ok=$ok で $stdout を出したときの git の状態は、sha=$sha・dirty=$dirty',
    async ({ name, stdout, ok: succeeded, sha, dirty }) => {
      const result = (succeeded ? newCheckResult : newFailedCheckResult)(name, stdout);
      const world = createWorld({
        mode: 'api',
        gitResult: (step) => (step === name ? result : undefined),
      });

      await world.session.preparePreflight({ cwd: world.cwd });
      await world.session.teardown();

      expect(world.session.state().git).toEqual({ sha, dirty });
    },
  );
});

describe('機械全体のロック', () => {
  const listMachineLocks = (homeDir: DirectoryPath): readonly string[] =>
    readdirSync(join(homeDir, '.keel', 'locks')).toSorted();

  it.each([
    {
      mode: 'full',
      expected: ['db-localhost-5439.lock', 'port-3101.lock', 'port-4173.lock'],
    },
    { mode: 'api', expected: ['db-localhost-5439.lock', 'port-3101.lock'] },
  ] as const)(
    '$mode モードは、使う DB とポートのロックを PREFLIGHT で取り、TEARDOWN で返す',
    async ({ mode, expected }) => {
      const world = createWorld({ mode });

      const result = await world.session.preparePreflight({ cwd: world.cwd });
      const held = listMachineLocks(world.homeDir);
      const owner: unknown = JSON.parse(
        readFileSync(join(world.homeDir, '.keel', 'locks', 'port-3101.lock'), 'utf8'),
      );
      await world.session.teardown();

      expect(result._unsafeUnwrap()).toBeUndefined();
      expect(held).toEqual(expected);
      expect(owner).toMatchObject({ pid: 4242, runId: RUN_ID });
      expect(listMachineLocks(world.homeDir)).toEqual([]);
    },
  );

  it('起動したプロセスを止め終わるまで、機械全体のロックを返さない', async () => {
    const heldAtKill: (readonly string[])[] = [];
    const world = createWorld({
      mode: 'full',
      onKill: (homeDir) => {
        heldAtKill.push(listMachineLocks(homeDir));
      },
    });

    await world.session.runPhases(
      [
        ['PREFLIGHT', () => world.session.preparePreflight({ cwd: world.cwd })],
        ['DB_PREPARE', world.session.dbPrepare],
        ['SCHEMA_PUSH', world.session.schemaPush],
        ['APP_BOOT', world.session.appBoot],
        ['READINESS', world.session.readiness],
      ],
      (_name, currentFailure) => currentFailure === null,
    );
    await world.session.teardown();

    const allLocks = ['db-localhost-5439.lock', 'port-3101.lock', 'port-4173.lock'];
    expect(heldAtKill).toEqual([allLocks, allLocks]);
    expect(listMachineLocks(world.homeDir)).toEqual([]);
  });

  it('起動したプロセスを止められなくても、機械全体のロックは返す', async () => {
    const world = createWorld({ mode: 'api', unkillable: true });

    await world.session.preparePreflight({ cwd: world.cwd });
    await world.session.appBoot();
    const held = listMachineLocks(world.homeDir);
    const result = await world.session.teardown();

    expect(held).toEqual(['db-localhost-5439.lock', 'port-3101.lock']);
    expect(result._unsafeUnwrapErr()).toMatchObject({ code: 'internal_error', phase: 'TEARDOWN' });
    expect(listMachineLocks(world.homeDir)).toEqual([]);
  });

  it('別の作業ディレクトリの実行が同じポートを使っていれば、何も始めずに lane_busy で止まる', async () => {
    const running = createWorld({ mode: 'api' });
    await running.session.preparePreflight({ cwd: running.cwd });
    const world = createWorld({
      mode: 'full',
      homeDir: running.homeDir,
      runId: RUN_ID_2,
      alivePids: [4242],
    });

    const result = await world.session.preparePreflight({ cwd: world.cwd });
    await world.session.teardown();

    expect(result._unsafeUnwrapErr()).toMatchObject({
      exitCode: 5,
      category: 'lock_unavailable',
      code: 'lane_busy',
      phase: 'PREFLIGHT',
    });
    expect(world.session.state()).toMatchObject({ lockAcquired: false, runDir: null });
    expect(world.calls).toEqual([]);
    expect(world.portChecks).toEqual([]);
    expect(existsSync(join(world.cwd, '.keel', 'qa.lock'))).toBe(false);
    expect(listMachineLocks(running.homeDir)).toEqual(['db-localhost-5439.lock', 'port-3101.lock']);

    await running.session.teardown();
    const retried = await world.session.preparePreflight({ cwd: world.cwd });
    await world.session.teardown();
    expect(retried._unsafeUnwrap()).toBeUndefined();
  });

  it('DB もポートも違う実行どうしは、同時に動ける', async () => {
    const running = createWorld({ mode: 'full' });
    await running.session.preparePreflight({ cwd: running.cwd });
    const world = createWorld({
      mode: 'full',
      homeDir: running.homeDir,
      runId: RUN_ID_2,
      alivePids: [4242],
      config: { qa: { apiPort: 3201, webPort: 4273 } },
      databaseUrl: 'postgresql://keel:secret@127.0.0.1:5432/app',
    });

    const result = await world.session.preparePreflight({ cwd: world.cwd });
    await world.session.teardown();
    await running.session.teardown();

    expect(result._unsafeUnwrap()).toBeUndefined();
  });

  it('死んだ実行のロックは奪い、理由を実行ディレクトリに残し、残ったプロセスは止めない', async () => {
    const world = createWorld({ mode: 'full' });
    const locksDir = join(world.homeDir, '.keel', 'locks');
    mkdirSync(locksDir, { recursive: true });
    writeFileSync(
      join(locksDir, 'port-3101.lock'),
      JSON.stringify({ pid: 777, runId: RUN_ID_2, acquiredAt: '2026-12-31T00:00:00.000Z' }),
    );

    const result = await world.session.preparePreflight({ cwd: world.cwd });
    await world.session.teardown();

    expect(result._unsafeUnwrap()).toBeUndefined();
    const log = readFileSync(join(world.runDir, 'machine-lock.log'), 'utf8');
    expect(log).toContain('~/.keel/locks/port-3101.lock');
    expect(log).toContain('pid=777');
    expect(log).toContain(RUN_ID_2);
    expect(log).toContain('acquiredAt=2026-12-31T00:00:00.000Z');
    expect(log).toContain('その実行が残したプロセスは止めていません');
    expect(world.kills).toEqual([]);
  });

  it('死んだ実行のロックを 2 つ奪ったら、machine-lock.log に 1 行ずつ残す', async () => {
    const world = createWorld({ mode: 'full' });
    const locksDir = join(world.homeDir, '.keel', 'locks');
    mkdirSync(locksDir, { recursive: true });
    ['port-3101.lock', 'port-4173.lock'].forEach((name) => {
      writeFileSync(
        join(locksDir, name),
        JSON.stringify({ pid: 777, runId: RUN_ID_2, acquiredAt: '2026-12-31T00:00:00.000Z' }),
      );
    });

    await world.session.preparePreflight({ cwd: world.cwd });
    await world.session.teardown();

    expect(readFileSync(join(world.runDir, 'machine-lock.log'), 'utf8').split('\n')).toEqual([
      expect.stringContaining('~/.keel/locks/port-3101.lock'),
      expect.stringContaining('~/.keel/locks/port-4173.lock'),
      '',
    ]);
  });

  it('作業ディレクトリのロックを取れなければ、機械全体のロックには触れない', async () => {
    const world = createWorld({ mode: 'full', alivePids: [777] });
    mkdirSync(join(world.cwd, '.keel'), { recursive: true });
    writeFileSync(
      join(world.cwd, '.keel', 'qa.lock'),
      JSON.stringify({
        pid: 777,
        pgids: [],
        runId: RUN_ID_2,
        acquiredAt: '2026-12-31T00:00:00.000Z',
      }),
    );

    const result = await world.session.preparePreflight({ cwd: world.cwd });
    await world.session.teardown();

    expect(result._unsafeUnwrapErr().code).toBe('lane_busy');
    expect(existsSync(join(world.homeDir, '.keel'))).toBe(false);
  });

  it('奪っていない実行は、machine-lock.log を作らない', async () => {
    const world = createWorld({ mode: 'full' });

    await world.session.preparePreflight({ cwd: world.cwd });
    await world.session.teardown();

    expect(existsSync(join(world.runDir, 'machine-lock.log'))).toBe(false);
  });
});

describe('ロックが空くのを待つ', () => {
  const BUSY_PID = 777;
  const BUSY_OWNER = JSON.stringify({
    pid: BUSY_PID,
    pgids: [],
    runId: RUN_ID_2,
    acquiredAt: '2026-12-31T00:00:00.000Z',
  });
  const lockFiles = {
    machine: ({ homeDir }: { readonly homeDir: DirectoryPath }) =>
      join(homeDir, '.keel', 'locks', 'port-3101.lock'),
    worktree: ({ cwd }: { readonly cwd: DirectoryPath }) => join(cwd, '.keel', 'qa.lock'),
  };

  const createBusyWorld = (
    lock: keyof typeof lockFiles,
    options: Omit<Parameters<typeof createWorld>[0], 'mode' | 'alivePids'> & {
      readonly content?: string;
      readonly releaseAt?: number;
    },
  ) => {
    const world = createWorld({
      mode: 'full',
      ...options,
      alivePids: [BUSY_PID],
      onSleep: (now) => {
        if (options.releaseAt !== undefined && now >= options.releaseAt) {
          rmSync(lockFiles[lock](world), { force: true });
        }
        options.onSleep?.(now);
      },
    });
    const path = lockFiles[lock](world);
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, options.content ?? BUSY_OWNER);
    return world;
  };

  const waitedMs = (sleeps: readonly number[]): number =>
    sleeps.reduce((total, duration) => total + duration, 0);

  it.each(['machine', 'worktree'] as const)(
    '%s のロックが待つ間に空けば、待っていることを 1 度だけ知らせてから取る',
    async (lock) => {
      const world = createBusyWorld(lock, { lockWaitMs: 10_000, releaseAt: 1_200 });

      const result = await world.session.preparePreflight({ cwd: world.cwd });
      await world.session.teardown();

      expect(result._unsafeUnwrap()).toBeUndefined();
      expect(waitedMs(world.sleeps)).toBeGreaterThanOrEqual(1_200);
      expect(waitedMs(world.sleeps)).toBeLessThan(2_500);
      expect(world.notices).toHaveLength(1);
      expect(world.notices[0]).toContain('最大 10 秒');
      expect(world.notices[0]).toContain(`pid=${BUSY_PID}`);
    },
  );

  it.each(['machine', 'worktree'] as const)(
    '%s のロックが時間内に空かなければ、待ち時間ちょうどで lane_busy になる',
    async (lock) => {
      const world = createBusyWorld(lock, { lockWaitMs: 1_700 });

      const result = await world.session.preparePreflight({ cwd: world.cwd });
      await world.session.teardown();

      expect(result._unsafeUnwrapErr()).toMatchObject({ exitCode: 5, code: 'lane_busy' });
      expect(waitedMs(world.sleeps)).toBe(1_700);
      expect(readFileSync(lockFiles[lock](world), 'utf8')).toBe(BUSY_OWNER);
    },
  );

  it('待ち時間を渡さなければ、今までどおりすぐ失敗する', async () => {
    const world = createBusyWorld('machine', {});

    const result = await world.session.preparePreflight({ cwd: world.cwd });
    await world.session.teardown();

    expect(result._unsafeUnwrapErr().code).toBe('lane_busy');
    expect(world.sleeps).toEqual([]);
    expect(world.notices).toEqual([]);
  });

  it.each([
    {
      label: 'ホームが相対パス',
      options: { homeDir: DirectoryPathSchema.parse('relative-home') },
    },
    {
      label: 'DATABASE_URL のポートを読み取れない',
      options: { databaseUrl: 'postgresql://keel:secret@127.0.0.1/app?port=abc' },
    },
  ])('$labelときは、ロックが空くのを待たずに config_invalid で止まる', async ({ options }) => {
    const world = createBusyWorld('worktree', {
      lockWaitMs: 10_000,
      releaseAt: 1_200,
      ...options,
    });

    const result = await world.session.preparePreflight({ cwd: world.cwd });
    await world.session.teardown();

    expect(result._unsafeUnwrapErr()).toMatchObject({
      exitCode: 2,
      code: 'config_invalid',
      phase: 'PREFLIGHT',
    });
    expect(world.sleeps).toEqual([]);
    expect(world.notices).toEqual([]);
    expect(world.calls).toEqual([]);
    expect(readFileSync(lockFiles.worktree(world), 'utf8')).toBe(BUSY_OWNER);
  });

  it('待つ間に HEAD が動いたら、待ち終わった時点のコミットを記録する', async () => {
    let head = '1'.repeat(40);
    const world = createBusyWorld('machine', {
      lockWaitMs: 10_000,
      releaseAt: 1_000,
      onSleep: () => {
        head = '2'.repeat(40);
      },
      readHead: () => head,
    });

    await world.session.preparePreflight({ cwd: world.cwd });
    await world.session.teardown();

    expect(world.session.state().git.sha).toBe('2'.repeat(40));
  });

  it('待つ間は、空いている資源のロックを持ち続けない', async () => {
    const heldWhileWaiting: (readonly string[])[] = [];
    const world = createBusyWorld('machine', {
      lockWaitMs: 1_000,
      onSleep: () => {
        heldWhileWaiting.push(readdirSync(join(world.homeDir, '.keel', 'locks')));
      },
    });

    await world.session.preparePreflight({ cwd: world.cwd });
    await world.session.teardown();

    expect(heldWhileWaiting).toEqual([['port-3101.lock'], ['port-3101.lock']]);
  });

  it('待つ間に中断されたら、待ち続けずに interrupted で止まる', async () => {
    let interrupted = false;
    const world = createBusyWorld('machine', {
      lockWaitMs: 60_000,
      onSleep: () => {
        interrupted = true;
      },
      isInterrupted: () => interrupted,
    });

    const result = await world.session.preparePreflight({ cwd: world.cwd });
    await world.session.teardown();

    expect(result._unsafeUnwrapErr()).toMatchObject({
      exitCode: 130,
      code: 'interrupted',
      phase: 'PREFLIGHT',
    });
    expect(world.sleeps).toHaveLength(1);
    expect(existsSync(join(world.cwd, '.keel', 'qa.lock'))).toBe(false);
  });

  it('作業ディレクトリのロックを待った後に機械全体のロックも使用中なら、合わせて待ち時間ちょうどで止まる', async () => {
    const world = createBusyWorld('worktree', { lockWaitMs: 2_000, releaseAt: 1_000 });
    const machinePath = lockFiles.machine(world);
    mkdirSync(join(machinePath, '..'), { recursive: true });
    writeFileSync(machinePath, BUSY_OWNER);

    const result = await world.session.preparePreflight({ cwd: world.cwd });
    await world.session.teardown();

    expect(result._unsafeUnwrapErr()).toMatchObject({ exitCode: 5, code: 'lane_busy' });
    expect(result._unsafeUnwrapErr().message).toContain(machinePath);
    expect(waitedMs(world.sleeps)).toBe(2_000);
    expect(world.notices).toHaveLength(1);
  });

  it('機械全体のロックの知らせは、ホームのパスを ~ にし、やり直しや削除を求めずに持ち主を示す', async () => {
    const world = createBusyWorld('machine', { lockWaitMs: 1_000 });

    await world.session.preparePreflight({ cwd: world.cwd });
    await world.session.teardown();

    expect(world.notices).toEqual([
      `ロックが空くのを最大 1 秒待ちます。空けば自動で続けます: 同じポートか同じ DB を使う QA が、この機械で実行中です (pid=${BUSY_PID}, runId=${RUN_ID_2}, ロック=~/.keel/locks/port-3101.lock)`,
    ]);
  });

  it('作業ディレクトリのロックの知らせも、やり直しを求めずに持ち主を示す', async () => {
    const world = createBusyWorld('worktree', { lockWaitMs: 1_000 });

    await world.session.preparePreflight({ cwd: world.cwd });
    await world.session.teardown();

    expect(world.notices).toEqual([
      `ロックが空くのを最大 1 秒待ちます。空けば自動で続けます: QA レーンは実行中です (pid=${BUSY_PID}, runId=${RUN_ID_2})`,
    ]);
  });

  it('待つ間に試すときも、ほかの空いている資源のロックを一瞬も作らない', async () => {
    const seenAtCheck: (readonly string[])[] = [];
    const world = createBusyWorld('machine', {
      lockWaitMs: 1_000,
      onAliveCheck: (pid) => {
        if (pid === BUSY_PID) {
          seenAtCheck.push(readdirSync(join(world.homeDir, '.keel', 'locks')));
        }
      },
    });

    await world.session.preparePreflight({ cwd: world.cwd });
    await world.session.teardown();

    expect(seenAtCheck).toEqual([['port-3101.lock'], ['port-3101.lock'], ['port-3101.lock']]);
  });

  it('待つ間は、死んだ実行のロックも、全部の資源が空くまで奪わない', async () => {
    const world = createBusyWorld('machine', { lockWaitMs: 1_000 });
    const deadPath = join(world.homeDir, '.keel', 'locks', 'db-localhost-5439.lock');
    const deadOwner = BUSY_OWNER.replace(String(BUSY_PID), '888');
    writeFileSync(deadPath, deadOwner);

    await world.session.preparePreflight({ cwd: world.cwd });
    await world.session.teardown();

    expect(readFileSync(deadPath, 'utf8')).toBe(deadOwner);
    expect(world.notices).toEqual([expect.stringContaining('待ちます')]);
  });

  it('待つ実行でも、死んだ実行のロックだけが残っていれば、待たずに奪って進む', async () => {
    const world = createWorld({ mode: 'full', lockWaitMs: 60_000 });
    const machinePath = lockFiles.machine(world);
    mkdirSync(join(machinePath, '..'), { recursive: true });
    writeFileSync(machinePath, BUSY_OWNER);

    const result = await world.session.preparePreflight({ cwd: world.cwd });
    await world.session.teardown();

    expect(result._unsafeUnwrap()).toBeUndefined();
    expect(world.sleeps).toEqual([]);
    expect(world.notices).toEqual([
      expect.stringContaining(`を奪いました (pid=${BUSY_PID}, runId=${RUN_ID_2}`),
    ]);
  });

  it('待ち時間を渡さない実行は、後の鍵が使用中でも、先の鍵の死んだロックを奪ってから、取った分を返す', async () => {
    const world = createBusyWorld('machine', {});
    const deadPath = join(world.homeDir, '.keel', 'locks', 'db-localhost-5439.lock');
    writeFileSync(deadPath, BUSY_OWNER.replace(String(BUSY_PID), '888'));

    const result = await world.session.preparePreflight({ cwd: world.cwd });
    await world.session.teardown();

    expect(result._unsafeUnwrapErr()).toMatchObject({ exitCode: 5, code: 'lane_busy' });
    expect(existsSync(deadPath)).toBe(false);
    expect(readFileSync(lockFiles.machine(world), 'utf8')).toBe(BUSY_OWNER);
    expect(world.notices).toEqual([
      expect.stringContaining(`を奪いました (pid=888, runId=${RUN_ID_2}`),
    ]);
  });

  it.each([
    { label: '読み取れないファイル', plant: (path: string) => writeFileSync(path, '{broken') },
    { label: '行き先の無いリンク', plant: (path: string) => symlinkSync('nowhere', path) },
  ])('最後の鍵が $label なら、先に取った鍵を残さず lock_io_failed で止まる', async ({ plant }) => {
    const world = createWorld({ mode: 'full', lockWaitMs: 60_000 });
    const locksDir = join(world.homeDir, '.keel', 'locks');
    mkdirSync(locksDir, { recursive: true });
    plant(join(locksDir, 'port-4173.lock'));

    const result = await world.session.preparePreflight({ cwd: world.cwd });
    await world.session.teardown();

    expect(result._unsafeUnwrapErr().code).toBe('lock_io_failed');
    expect(world.sleeps).toEqual([]);
    expect(readdirSync(locksDir)).toEqual(['port-4173.lock']);
  });

  it('先の鍵の持ち主を読み取れなければ、後の鍵が使用中でも、待たずに lock_io_failed で止まる', async () => {
    const world = createBusyWorld('machine', { lockWaitMs: 60_000 });
    writeFileSync(join(world.homeDir, '.keel', 'locks', 'db-localhost-5439.lock'), '{broken');

    const result = await world.session.preparePreflight({ cwd: world.cwd });
    await world.session.teardown();

    expect(result._unsafeUnwrapErr().code).toBe('lock_io_failed');
    expect(world.sleeps).toEqual([]);
  });

  it('待ち時間が尽きたときに中断されていれば、lane_busy でなく interrupted で止まる', async () => {
    let interrupted = false;
    const world = createBusyWorld('machine', {
      lockWaitMs: 1_000,
      onSleep: (now) => {
        interrupted = now >= 1_000;
      },
      isInterrupted: () => interrupted,
    });

    const result = await world.session.preparePreflight({ cwd: world.cwd });
    await world.session.teardown();

    expect(waitedMs(world.sleeps)).toBe(1_000);
    expect(result._unsafeUnwrapErr()).toMatchObject({ exitCode: 130, code: 'interrupted' });
  });

  it('持ち主を読み取れないロックは、待っても空かないので、待たずに止まる', async () => {
    const world = createBusyWorld('machine', { lockWaitMs: 60_000, content: '{broken' });

    const result = await world.session.preparePreflight({ cwd: world.cwd });
    await world.session.teardown();

    expect(result._unsafeUnwrapErr().code).toBe('lock_io_failed');
    expect(world.sleeps).toEqual([]);
  });
});

describe('docker compose と DATABASE_URL のポートの照合', () => {
  const newFailedPortResult = (stderr: string, stdout = ''): CheckResult =>
    CheckResultSchema.parse({
      status: 'failed',
      ok: false,
      name: 'docker-compose-port',
      durationMs: 2,
      exitCode: 1,
      stdout,
      stderr,
    });

  const prepareDatabase = async (
    composePort: CheckResult,
    options: Pick<Parameters<typeof createWorld>[0], 'composeServices' | 'brokenCommand'> = {},
  ) => {
    const world = createWorld({ mode: 'full', composePort, ...options });
    await world.session.runPhases(
      [
        ['PREFLIGHT', () => world.session.preparePreflight({ cwd: world.cwd })],
        ['DB_PREPARE', world.session.dbPrepare],
        ['SCHEMA_PUSH', world.session.schemaPush],
      ],
      (_name, currentFailure) => currentFailure === null,
    );
    await world.session.teardown();
    return world;
  };

  it('一致すれば、見つけたサービスの 5432 番を問い合わせてから DB を作り直す', async () => {
    const world = await prepareDatabase(newCheckResult('docker-compose-port', '127.0.0.1:5439\n'));

    expect(world.session.state().failure).toBeNull();
    expect(world.calls.find((call) => call.name === 'docker-compose-port')).toMatchObject({
      command: 'docker',
      args: ['compose', 'port', 'postgres', '5432'],
    });
  });

  it.each([
    { label: '違うポートを公開している', composePort: newCheckResult('p', '0.0.0.0:5432\n') },
    {
      label: 'ポートを公開していない',
      composePort: newFailedPortResult('no port 5432/tcp for container'),
    },
    {
      label: 'ポートを公開していないのに、標準出力に同じポートがある',
      composePort: newFailedPortResult('no port 5432/tcp for container', '0.0.0.0:5439\n'),
    },
  ])('$label なら、DB に何も書かずに exit 2 で止まる', async ({ composePort }) => {
    const world = await prepareDatabase(composePort);

    expect(world.session.state().failure).toMatchObject({
      exitCode: 2,
      category: 'usage_error',
      code: 'database_port_mismatch',
      phase: 'DB_PREPARE',
      logPath: 'opened-run-dir/docker-compose-port.log',
    });
    expect(world.calls.map((call) => call.name)).not.toContain('db-recreate');
    expect(world.calls.map((call) => call.name)).not.toContain('schema-push');
  });

  it.each([
    { label: 'デーモンにつながらない', stderr: 'Cannot connect to the Docker daemon' },
    { label: 'サービス名が違う', stderr: 'no such service: postgres' },
    { label: '別のポートの話をしている', stderr: 'no port 15432/tcp for container' },
    { label: '理由を出さない', stderr: '' },
  ])(
    'docker compose port が失敗して $label なら、食い違いと言わず、直し方を示して docker_unavailable で止まる',
    async ({ stderr }) => {
      const world = await prepareDatabase(newFailedPortResult(stderr, '0.0.0.0:5439\n'));

      const { failure } = world.session.state();
      expect(failure).toMatchObject({
        exitCode: 3,
        category: 'infra_error',
        code: 'docker_unavailable',
        phase: 'DB_PREPARE',
        logPath: 'opened-run-dir/docker-compose-port.log',
      });
      expect(failure?.message).toContain('docker compose port postgres 5432 に失敗しました');
      expect(failure?.message).toContain('KEEL_QA_DB_SERVICE');
      expect(failure?.message).toContain(stderr);
      expect(world.calls.map((call) => call.name)).not.toContain('db-recreate');
    },
  );

  it('docker を実行できなければ、DB に何も書かずに docker_unavailable で止まる', async () => {
    const world = await prepareDatabase(newCheckResult('p', '0.0.0.0:5439\n'), {
      brokenCommand: 'docker-compose-port',
    });

    expect(world.session.state().failure).toMatchObject({
      exitCode: 3,
      code: 'docker_unavailable',
      phase: 'DB_PREPARE',
    });
    expect(world.calls.map((call) => call.name)).not.toContain('db-recreate');
  });

  it('見つけたサービスの名前で問い合わせ、食い違いの文にもその名前を出す', async () => {
    const world = await prepareDatabase(newCheckResult('p', '0.0.0.0:5432\n'), {
      composeServices: 'web\nmain-db\n',
    });

    expect(world.calls.find((call) => call.name === 'docker-compose-port')?.args).toEqual([
      'compose',
      'port',
      'main-db',
      '5432',
    ]);
    expect(world.session.state().failure?.message).toContain('サービス main-db が公開している');
  });
});
