import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ok, okAsync } from 'neverthrow';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ProcessIdSchema,
  type QaDaemonParams,
  type QaHealthProbe,
  type QaKillRequest,
  type QaRunDeps,
  QaRunIdSchema,
  type QaUrl,
} from './qa.type.ts';
import { createQaEnvSession, resolveQaDeps } from './qa-env.ts';
import type { QaEnvMode } from './qa-env.type.ts';
import { QaLocalPathsSchema } from './qa-redact.type.ts';
import {
  type CheckResult,
  CheckResultSchema,
  type DirectoryPath,
  DirectoryPathSchema,
  type ExecParams,
  type ExitCode,
  ExitCodeSchema,
} from './runner.type.ts';

const RUN_ID = QaRunIdSchema.parse('qr_20261231_090000_abcd1234');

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

const createWorld = (options: {
  readonly mode: QaEnvMode;
  readonly busyPorts?: readonly number[];
  readonly health?: (url: QaUrl) => QaHealthProbe;
  readonly config?: unknown;
}) => {
  const cwd = createTempProject(options.config);
  const calls: ExecParams[] = [];
  const daemons: {
    readonly params: QaDaemonParams;
    readonly pid: number;
    exitCode: ExitCode | null;
  }[] = [];
  const kills: QaKillRequest[] = [];
  const portChecks: number[] = [];
  const probedUrls: string[] = [];
  let clock = 0;

  const rawDeps: QaRunDeps = {
    now: () => clock,
    newRunId: () => RUN_ID,
    env: { DATABASE_URL: 'postgresql://keel:secret@127.0.0.1:5439/app' },
    homeDir: DirectoryPathSchema.parse('/home/tester'),
    exec: (params) => {
      calls.push(params);
      clock += 5;
      if (params.name === 'git-rev-parse') {
        return okAsync(newCheckResult(params.name, '1111111111111111111111111111111111111111'));
      }
      if (params.name === 'docker-compose-ps') {
        return okAsync(newCheckResult(params.name, 'postgres\n'));
      }
      return okAsync(newCheckResult(params.name));
    },
    checkPortAvailable: (port) => {
      portChecks.push(port);
      return okAsync(!(options.busyPorts ?? []).includes(port));
    },
    spawnDaemon: (params) => {
      const daemon: {
        readonly params: QaDaemonParams;
        readonly pid: number;
        exitCode: ExitCode | null;
      } = {
        params,
        pid: params.name === 'api' ? 9101 : 9102,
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
      return okAsync(options.health?.(url) ?? { status: 200, runId: RUN_ID });
    },
    currentPid: () => ProcessIdSchema.parse(4242),
    isProcessAlive: () => false,
    killProcessGroup: (request) => {
      kills.push(request);
      const daemon = daemons.find((candidate) => candidate.pid === request.pgid);
      if (daemon !== undefined) {
        daemon.exitCode = ExitCodeSchema.parse(143);
      }
    },
    sleep: (durationMs) => {
      clock += durationMs;
      return okAsync(undefined);
    },
    isInterrupted: () => false,
  };

  const session = createQaEnvSession({
    mode: options.mode,
    runId: RUN_ID,
    runDirSubdir: options.mode === 'api' ? 'qa-seed-runs' : 'qa-runs',
    deps: resolveQaDeps(rawDeps),
    localPaths: QaLocalPathsSchema.parse({ projects: [cwd], homes: ['/home/tester'] }),
  });

  return { cwd, calls, daemons, kills, portChecks, probedUrls, session };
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
      'docker-compose-up',
      'docker-compose-ps',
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
      { pgid: 9102, signal: 'SIGTERM' },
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
});
