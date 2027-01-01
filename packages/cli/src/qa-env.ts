import { spawn } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { constants } from 'node:os';
import { join, relative } from 'node:path';
import { type InternalError, newInternalError, validateZodSchema } from '@keel/runtime';
import { QA_RUN_ID_HEADER } from '@keel/runtime/qa-protocol';
import { err, errAsync, ok, okAsync, Result, ResultAsync } from 'neverthrow';
import { z } from 'zod';
import { extractFeatureMap } from './featuremap.ts';
import { KeelProjectConfigSchema, type Port, PortSchema } from './featuremap.type.ts';
import {
  ErrnoLikeSchema,
  type ProcessId,
  ProcessIdSchema,
  type QaDaemonHandle,
  type QaDaemonParams,
  type QaFailure,
  type QaFilePath,
  QaFilePathSchema,
  type QaHealthProbe,
  type QaKillRequest,
  type QaLaneLock,
  type QaOtherErrorCode,
  type QaPhaseName,
  type QaPhaseResult,
  type QaRunDeps,
  type QaRunId,
  type QaServiceName,
  type QaUrl,
  QaUrlSchema,
} from './qa.type.ts';
import { POSTGRES_PORT, verifyQaDatabasePort } from './qa-database-port.ts';
import {
  type QaDatabaseService,
  QaDatabaseServiceSchema,
  type QaPublishedAddresses,
  QaPublishedAddressesSchema,
  type QaPublishedPort,
} from './qa-database-port.type.ts';
import {
  type QaDatabaseConfig,
  type QaDatabaseUrl,
  QaDatabaseUrlSchema,
  type QaDatabaseUser,
  QaDatabaseUserSchema,
  type QaEnvMap,
  type QaEnvPhaseEntry,
  type QaEnvPreflightOptions,
  type QaEnvSession,
  type QaEnvSessionParams,
  type QaEnvState,
  type QaEnvStepOutcome,
  type QaEnvStepParams,
  type QaGitSha,
  QaGitShaSchema,
  type QaPortConfig,
  type QaRedactStepOutput,
  type QaStepName,
  QaStepNameSchema,
  type ResolvedQaDeps,
} from './qa-env.type.ts';
import { acquireQaLaneLock, newQaFailure, pickHigherPriorityQaFailure } from './qa-guard.ts';
import {
  acquireQaMachineLocks,
  parseQaMachineLockKeys,
  requireFreeQaMachineLocks,
  resolveQaLocksDir,
} from './qa-machine-lock.ts';
import type {
  QaMachineLockReclaim,
  QaMachineLockRequest,
  QaMachineLocks,
} from './qa-machine-lock.type.ts';
import { redactLocalPaths } from './qa-redact.ts';
import type { QaLocalPaths } from './qa-redact.type.ts';
import { runExec } from './runner.ts';
import {
  type CheckResult,
  type CommandArg,
  CommandArgSchema,
  type CommandName,
  CommandNameSchema,
  type DirectoryPath,
  DirectoryPathSchema,
  type DurationMs,
  DurationMsSchema,
  ExecParamsSchema,
  type ExitCode,
  ExitCodeSchema,
} from './runner.type.ts';

export const DEFAULT_API_PORT = 3101;
export const DEFAULT_WEB_PORT = 4173;
export const QA_HOST = '127.0.0.1';
export const QA_DATABASE_NAME = 'keel_qa';
export const DEFAULT_DATABASE_URL: QaDatabaseUrl = QaDatabaseUrlSchema.parse(
  'postgresql://keel:keel@127.0.0.1:5439/keel',
);

const DEFAULT_READINESS_TIMEOUT_MS = DurationMsSchema.parse(60_000);
const DEFAULT_READINESS_INTERVAL_MS = DurationMsSchema.parse(250);
const DEFAULT_TEARDOWN_GRACE_MS = DurationMsSchema.parse(5_000);
const DEFAULT_LOCK_WAIT_MS = DurationMsSchema.parse(0);
const PORT_NOT_PUBLISHED = `no port ${POSTGRES_PORT}/tcp`;
const LOCK_POLL_MS = 500;
const LOCK_RETRY_ADVICE = '。完了を待って再実行してください';
const TEARDOWN_POLL_MS = 100;
const HEALTH_PROBE_TIMEOUT_MS = 2_000;
const STEP_TIMEOUT_MS = DurationMsSchema.parse(600_000);
const SPAWN_FAILURE_EXIT_CODE = 127;
const SIGNAL_EXIT_CODE_BASE = 128;
const OUTPUT_EXCERPT_LENGTH = 1_000;

const HealthBodySchema = z.object({ runId: z.string() });

const newExitCode = (code: number): ExitCode => ExitCodeSchema.parse(Math.max(0, Math.trunc(code)));

const newProcessId = (pid: number): ProcessId => ProcessIdSchema.parse(pid);

const newDatabaseUrl = (url: string): QaDatabaseUrl => QaDatabaseUrlSchema.parse(url);

const newDatabaseUser = (user: string): QaDatabaseUser => QaDatabaseUserSchema.parse(user);

const newDatabaseService = (service: string): QaDatabaseService =>
  QaDatabaseServiceSchema.parse(service);

const newPublishedAddresses = (output: string): QaPublishedAddresses =>
  QaPublishedAddressesSchema.parse(output);

const newQaUrl = (url: string): QaUrl => QaUrlSchema.parse(url);

const newQaFilePath = (path: string): QaFilePath => QaFilePathSchema.parse(path);

const newDirectoryPath = (path: string): DirectoryPath => DirectoryPathSchema.parse(path);

export const newQaStepName = (name: string): QaStepName => QaStepNameSchema.parse(name);

export const newCommandName = (name: string): CommandName => CommandNameSchema.parse(name);

export const newCommandArg = (arg: string): CommandArg => CommandArgSchema.parse(arg);

export const newCommandArgs = (values: readonly string[]): readonly CommandArg[] =>
  values.map(newCommandArg);

const DEFAULT_DATABASE_USER: QaDatabaseUser = QaDatabaseUserSchema.parse('postgres');

const STEP_GIT_REV_PARSE = QaStepNameSchema.parse('git-rev-parse');
const STEP_GIT_STATUS = QaStepNameSchema.parse('git-status');
const STEP_GIT_STATUS_KEEL = QaStepNameSchema.parse('git-status-keel');
const STEP_DB_RECREATE = QaStepNameSchema.parse('db-recreate');
const STEP_DOCKER_COMPOSE_PS = QaStepNameSchema.parse('docker-compose-ps');
const STEP_DOCKER_COMPOSE_PORT = QaStepNameSchema.parse('docker-compose-port');
const STEP_DOCKER_COMPOSE_UP = QaStepNameSchema.parse('docker-compose-up');
const STEP_SCHEMA_PUSH = QaStepNameSchema.parse('schema-push');
const STEP_WEB_BUILD = QaStepNameSchema.parse('web-build');

const CMD_GIT = CommandNameSchema.parse('git');
const CMD_DOCKER = CommandNameSchema.parse('docker');
const CMD_PNPM = CommandNameSchema.parse('pnpm');

export const newDurationMs = (durationMs: number): DurationMs =>
  DurationMsSchema.parse(Math.max(0, Math.trunc(durationMs)));

export const describeCause = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

const readErrnoCode = (cause: unknown): string | null => {
  const parsed = ErrnoLikeSchema.safeParse(cause);
  return parsed.success ? parsed.data.code : null;
};

const killGroup = Result.fromThrowable(
  (request: QaKillRequest): void => {
    process.kill(-request.pgid, request.signal);
  },
  (cause) => cause,
);

const probeProcess = Result.fromThrowable(
  (pid: ProcessId): boolean => process.kill(pid, 0),
  (cause) => cause,
);

const defaultIsProcessAlive = (pid: ProcessId): boolean =>
  probeProcess(pid).match(
    () => true,
    (cause) => readErrnoCode(cause) === 'EPERM',
  );

const defaultKillProcessGroup = (request: QaKillRequest): void => {
  killGroup(request);
};

const defaultCurrentPid = (): ProcessId => newProcessId(process.pid);

const defaultSleep = (durationMs: DurationMs): ResultAsync<void, never> =>
  ResultAsync.fromSafePromise(
    new Promise<void>((resolvePromise) => {
      setTimeout(resolvePromise, durationMs);
    }),
  );

const defaultIsInterrupted = (): boolean => false;

const defaultOnNotice = (): void => undefined;

const defaultCheckPortAvailable = (port: Port): ResultAsync<boolean, InternalError> =>
  ResultAsync.fromSafePromise(
    new Promise<Result<boolean, InternalError>>((resolvePromise) => {
      const server = createServer();
      server.once('error', (cause) => {
        resolvePromise(
          readErrnoCode(cause) === 'EADDRINUSE' ? ok(false) : err(newInternalError(cause)),
        );
      });
      server.once('listening', () => {
        server.close(() => {
          resolvePromise(ok(true));
        });
      });
      server.listen(port, QA_HOST);
    }),
  ).andThen((result) => result);

const parseJsonText = Result.fromThrowable(
  (text: string): unknown => JSON.parse(text),
  (cause) => cause,
);

const readRunIdFromBody = (text: string): string | null =>
  parseJsonText(text)
    .andThen((raw) => validateZodSchema(HealthBodySchema, raw))
    .match(
      (body) => body.runId,
      () => null,
    );

const defaultProbeHealth = (url: QaUrl): ResultAsync<QaHealthProbe, InternalError> =>
  ResultAsync.fromPromise(
    fetch(url, { signal: AbortSignal.timeout(HEALTH_PROBE_TIMEOUT_MS) }),
    newInternalError,
  ).andThen((response) =>
    ResultAsync.fromPromise(response.text(), newInternalError).map((text) => ({
      status: response.status,
      runId: response.headers.get(QA_RUN_ID_HEADER) ?? readRunIdFromBody(text),
    })),
  );

const openLogFile = Result.fromThrowable(
  (path: string): number => openSync(path, 'a'),
  newInternalError,
);

const closeFd = Result.fromThrowable((fd: number): void => {
  closeSync(fd);
}, newInternalError);

const spawnDetached = Result.fromThrowable(
  (params: QaDaemonParams, fd: number) =>
    spawn(params.command, [...params.args], {
      cwd: params.cwd,
      env: { ...params.env },
      detached: true,
      stdio: ['ignore', fd, fd],
    }),
  newInternalError,
);

const defaultSpawnDaemon = (params: QaDaemonParams): Result<QaDaemonHandle, InternalError> =>
  openLogFile(params.logPath).andThen((fd) => {
    const spawned = spawnDetached(params, fd);
    closeFd(fd);
    return spawned.andThen((child) => {
      let exitCode: ExitCode | null = null;
      child.on('exit', (code, signal) => {
        exitCode = newExitCode(
          code ?? (signal === null ? 1 : SIGNAL_EXIT_CODE_BASE + constants.signals[signal]),
        );
      });
      child.on('error', () => {
        exitCode = newExitCode(SPAWN_FAILURE_EXIT_CODE);
      });
      child.unref();
      return validateZodSchema(ProcessIdSchema, child.pid)
        .mapErr(newInternalError)
        .map(
          (pid): QaDaemonHandle => ({
            name: params.name,
            pid,
            logPath: params.logPath,
            exitCode: () => exitCode,
          }),
        );
    });
  });

export const resolveQaDeps = (deps: QaRunDeps): ResolvedQaDeps => ({
  now: deps.now,
  newRunId: deps.newRunId,
  env: deps.env,
  homeDir: deps.homeDir,
  exec: deps.exec ?? runExec,
  checkPortAvailable: deps.checkPortAvailable ?? defaultCheckPortAvailable,
  spawnDaemon: deps.spawnDaemon ?? defaultSpawnDaemon,
  probeHealth: deps.probeHealth ?? defaultProbeHealth,
  currentPid: deps.currentPid ?? defaultCurrentPid,
  isProcessAlive: deps.isProcessAlive ?? defaultIsProcessAlive,
  killProcessGroup: deps.killProcessGroup ?? defaultKillProcessGroup,
  sleep: deps.sleep ?? defaultSleep,
  isInterrupted: deps.isInterrupted ?? defaultIsInterrupted,
  onNotice: deps.onNotice ?? defaultOnNotice,
  lockWaitMs: deps.lockWaitMs ?? DEFAULT_LOCK_WAIT_MS,
  readinessTimeoutMs: deps.readinessTimeoutMs ?? DEFAULT_READINESS_TIMEOUT_MS,
  readinessIntervalMs: deps.readinessIntervalMs ?? DEFAULT_READINESS_INTERVAL_MS,
  teardownGraceMs: deps.teardownGraceMs ?? DEFAULT_TEARDOWN_GRACE_MS,
  extractFeatureMap: deps.extractFeatureMap ?? extractFeatureMap,
});

const isExistingDirectory = Result.fromThrowable(
  (path: string): boolean => statSync(path).isDirectory(),
  (cause) => cause,
);

const readText = Result.fromThrowable(
  (path: string): string => readFileSync(path, 'utf8'),
  (cause) => cause,
);

const writeText = Result.fromThrowable(
  (path: string, content: string): void => {
    writeFileSync(path, content, 'utf8');
  },
  (cause) => cause,
);

const ensureDirectory = Result.fromThrowable(
  (path: string): void => {
    mkdirSync(path, { recursive: true });
  },
  (cause) => cause,
);

const preflightFailure = (
  category: 'usage_error' | 'infra_error',
  code: QaOtherErrorCode,
  message: string,
): QaFailure => newQaFailure({ category, code, phase: 'PREFLIGHT', message });

export const requireDirectory = (cwd: DirectoryPath): Result<DirectoryPath, QaFailure> =>
  isExistingDirectory(cwd).match(
    (directory) =>
      directory
        ? ok(cwd)
        : err(
            preflightFailure(
              'usage_error',
              'cwd_invalid',
              `--cwd がディレクトリではありません: ${cwd}`,
            ),
          ),
    () => err(preflightFailure('usage_error', 'cwd_invalid', `--cwd が存在しません: ${cwd}`)),
  );

const configFailure = (message: string): QaFailure =>
  preflightFailure('usage_error', 'config_invalid', `keel.config.json が不正です: ${message}`);

export const interruptedFailure = (phase: QaPhaseName): QaFailure =>
  newQaFailure({
    category: 'interrupted',
    code: 'interrupted',
    phase,
    message: 'SIGINT / SIGTERM により中断しました（TEARDOWN 完了後に終了します）',
  });

export const readOutputHead = (output: string, localPaths: QaLocalPaths): string =>
  redactLocalPaths(output, localPaths).slice(0, OUTPUT_EXCERPT_LENGTH);

export const readOutputTail = (output: string, localPaths: QaLocalPaths): string =>
  redactLocalPaths(output, localPaths).slice(-OUTPUT_EXCERPT_LENGTH);

const keepStepOutput: QaRedactStepOutput = (output) => output;

const newStepFailure =
  (localPaths: QaLocalPaths, redactStepOutput: QaRedactStepOutput) =>
  (
    phase: QaPhaseName,
    category: 'infra_error' | 'app_setup_error' | 'check_failed',
    code: QaOtherErrorCode,
    message: string,
  ) =>
  ({ result, logPath }: QaEnvStepOutcome) =>
    result.ok
      ? okAsync(result)
      : errAsync(
          newQaFailure({
            category,
            code,
            phase,
            message: `${message} (exit ${result.exitCode})${result.stderr.length > 0 ? `: ${readOutputTail(redactStepOutput(result.stderr), localPaths)}` : ''}`,
            ...(logPath === null ? {} : { logPath }),
          }),
        );

export const internalStepFailure =
  (phase: QaPhaseName, code: QaOtherErrorCode) =>
  (error: InternalError): QaFailure =>
    newQaFailure({
      category: 'infra_error',
      code,
      phase,
      message: `コマンドを実行できません: ${describeCause(error.cause)}`,
    });

const bootFailure = (message: string, logPath?: string): QaFailure =>
  newQaFailure({
    category: 'app_setup_error',
    code: 'app_boot_failed',
    phase: 'APP_BOOT',
    message,
    ...(logPath === undefined ? {} : { logPath }),
  });

const readinessFailure = (code: QaOtherErrorCode, message: string, logPath?: string): QaFailure =>
  newQaFailure({
    category: 'app_setup_error',
    code,
    phase: 'READINESS',
    message,
    ...(logPath === undefined ? {} : { logPath }),
  });

export const readQaConfig = (cwd: DirectoryPath): Result<QaPortConfig, QaFailure> => {
  const configPath = join(cwd, 'keel.config.json');
  const raw = existsSync(configPath)
    ? readText(configPath)
        .mapErr(describeCause)
        .andThen((text) => parseJsonText(text).mapErr(describeCause))
    : ok({});
  return raw
    .andThen((value) =>
      validateZodSchema(KeelProjectConfigSchema, value).mapErr((error) => error.message),
    )
    .mapErr(configFailure)
    .andThen((config) =>
      (config.qa?.backend ?? 'docker') === 'nix'
        ? err(
            preflightFailure(
              'infra_error',
              'backend_unsupported',
              'qa.backend "nix" は Stage 1-B では未対応です。keel.config.json の qa.backend を "docker" にしてください（暗黙のフォールバックはしません）',
            ),
          )
        : Result.combine([
            validateZodSchema(PortSchema, config.qa?.apiPort ?? DEFAULT_API_PORT),
            validateZodSchema(PortSchema, config.qa?.webPort ?? DEFAULT_WEB_PORT),
          ])
            .mapErr((error) => configFailure(error.message))
            .andThen(([apiPort, webPort]) =>
              apiPort === webPort
                ? err(configFailure('qa.apiPort と qa.webPort は別のポートにしてください'))
                : ok({ apiPort, webPort }),
            ),
    );
};

const decodeDatabaseUsername = Result.fromThrowable(
  (value: string): string => decodeURIComponent(value),
  () =>
    preflightFailure(
      'usage_error',
      'config_invalid',
      'DATABASE_URL のユーザー名に含まれるパーセントエンコードを解釈できません',
    ),
);

export const parseQaDatabaseUrl = (baseUrl: string): Result<QaDatabaseConfig, QaFailure> => {
  const parsed = URL.parse(baseUrl);
  if (parsed === null) {
    return err(
      preflightFailure('usage_error', 'config_invalid', 'DATABASE_URL を URL として解釈できません'),
    );
  }
  parsed.pathname = `/${QA_DATABASE_NAME}`;
  const url = newDatabaseUrl(parsed.toString());
  if (parsed.username.length === 0) {
    return ok({ url, user: DEFAULT_DATABASE_USER });
  }
  return decodeDatabaseUsername(parsed.username).map((user) => ({
    url,
    user: newDatabaseUser(user),
  }));
};

const newEnvArgs = (env: QaEnvMap): readonly string[] =>
  Object.entries(env).map(([key, value]) => `${key}=${value}`);

const definedEnv = (env: Readonly<Record<string, string | undefined>>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(env).flatMap(([key, value]) => (value === undefined ? [] : [[key, value]])),
  );

const describeReclaim = ({ path, deadOwner }: QaMachineLockReclaim): string =>
  `持ち主のプロセスが死んでいたため、機械全体のロック ${path} を奪いました (pid=${deadOwner.pid}, runId=${deadOwner.runId}, acquiredAt=${deadOwner.acquiredAt})。その実行が残したプロセスは止めていません`;

const pickDatabaseService = (services: readonly string[]): string | null =>
  services.find((service) => /postgres|pg|db/i.test(service)) ??
  (services.length === 1 ? (services[0] ?? null) : null);

export const createQaEnvSession = (params: QaEnvSessionParams): QaEnvSession => {
  const { mode, runId, deps, localPaths } = params;
  const stepFailure = newStepFailure(localPaths, params.redactStepOutput ?? keepStepOutput);
  const phases: QaPhaseResult[] = [];
  const daemons: QaDaemonHandle[] = [];
  let activeRunId: QaRunId = runId;
  let failure: QaFailure | null = null;
  let cwd: DirectoryPath | null = null;
  let lock: QaLaneLock | null = null;
  let machineLocks: QaMachineLocks | null = null;
  let lockWaitAnnounced = false;
  const reclaimNotes: string[] = [];
  let runDir: DirectoryPath | null = null;
  let apiPort: Port | null = null;
  let webPort: Port | null = null;
  let databaseUrl: QaDatabaseUrl = DEFAULT_DATABASE_URL;
  let databaseUser: QaDatabaseUser = DEFAULT_DATABASE_USER;
  let gitSha: QaGitSha | null = null;
  let gitDirty = false;
  let teardownOk = true;

  const apiUrl = (): QaUrl => newQaUrl(`http://${QA_HOST}:${apiPort ?? DEFAULT_API_PORT}`);
  const webUrl = (): QaUrl => newQaUrl(`http://${QA_HOST}:${webPort ?? DEFAULT_WEB_PORT}`);

  const relativeToCwd = (path: QaFilePath): QaFilePath =>
    cwd === null ? path : newQaFilePath(relative(cwd, path).split('\\').join('/'));

  const logPathFor = (name: string): QaFilePath | null =>
    runDir === null ? null : newQaFilePath(join(runDir, `${name}.log`));

  const recordFailure = (next: QaFailure): void => {
    failure = pickHigherPriorityQaFailure(failure, {
      ...next,
      message: redactLocalPaths(next.message, localPaths),
    });
  };

  const runStep = (stepParams: QaEnvStepParams): ResultAsync<QaEnvStepOutcome, InternalError> => {
    const envArgs = newEnvArgs(stepParams.env ?? {});
    const invocation =
      envArgs.length === 0
        ? { command: stepParams.command, args: stepParams.args }
        : { command: 'env', args: [...envArgs, stepParams.command, ...stepParams.args] };
    return validateZodSchema(ExecParamsSchema, {
      name: stepParams.name,
      command: invocation.command,
      args: invocation.args,
      cwd,
      timeoutMs: stepParams.timeoutMs ?? STEP_TIMEOUT_MS,
    })
      .mapErr(newInternalError)
      .asyncAndThen(deps.exec)
      .map((result) => {
        const logPath = logPathFor(stepParams.name);
        if (logPath !== null) {
          writeText(logPath, `${result.stdout}\n${result.stderr}\n`);
        }
        return { result, logPath: logPath === null ? null : relativeToCwd(logPath) };
      });
  };

  const runOptionalGit = (
    name: QaStepName,
    gitArgs: readonly string[],
  ): ResultAsync<CheckResult | null, never> =>
    ResultAsync.fromSafePromise(
      runStep({
        name,
        command: CMD_GIT,
        args: newCommandArgs(['--no-pager', ...gitArgs]),
      }).match(
        (outcome): CheckResult | null => outcome.result,
        () => null,
      ),
    );

  const collectGitState = (): ResultAsync<void, never> =>
    runOptionalGit(STEP_GIT_REV_PARSE, ['rev-parse', 'HEAD']).andThen((head) =>
      runOptionalGit(STEP_GIT_STATUS, [
        'status',
        '--porcelain',
        '--',
        ':(top)',
        ':(exclude).keel',
      ]).andThen((status) =>
        runOptionalGit(STEP_GIT_STATUS_KEEL, [
          'status',
          '--porcelain',
          '--untracked-files=no',
          '--',
          '.keel',
        ]).map((trackedInKeel) => {
          const shaParsed =
            head?.ok === true && head.stdout.length > 0
              ? QaGitShaSchema.safeParse(head.stdout)
              : null;
          gitSha = shaParsed?.success === true ? shaParsed.data : null;
          gitDirty = [status, trackedInKeel].some(
            (result) => result?.ok === true && result.stdout.length > 0,
          );
        }),
      ),
    );

  const checkPort = (port: Port): ResultAsync<void, QaFailure> =>
    deps
      .checkPortAvailable(port)
      .mapErr((error) =>
        preflightFailure(
          'infra_error',
          'port_check_failed',
          `ポート ${port} の空き確認に失敗しました: ${describeCause(error.cause)}`,
        ),
      )
      .andThen((available) =>
        available
          ? okAsync(undefined)
          : errAsync(
              preflightFailure(
                'infra_error',
                'port_in_use',
                `ポート ${QA_HOST}:${port} は使用中です（他の QA 実行や開発サーバを停止してください）`,
              ),
            ),
      );

  const openRunDir = (validCwd: DirectoryPath): ResultAsync<DirectoryPath | null, QaFailure> => {
    if (params.runDirSubdir === 'qa-runs') {
      return params.openRunDir({ sha: gitSha, dirty: gitDirty });
    }
    const directory = newDirectoryPath(join(validCwd, '.keel', params.runDirSubdir, runId));
    return okAsync(
      ensureDirectory(directory).match(
        () => directory,
        () => null,
      ),
    );
  };

  const acquireLaneLock = (validCwd: DirectoryPath): Result<void, QaFailure> =>
    acquireQaLaneLock(
      { cwd: validCwd, runId },
      {
        now: deps.now,
        currentPid: deps.currentPid,
        isProcessAlive: deps.isProcessAlive,
        killProcessGroup: deps.killProcessGroup,
      },
    ).map((acquired) => {
      lock = acquired;
    });

  const resolveMachineLockRequest = (): Result<QaMachineLockRequest, QaFailure> =>
    resolveQaLocksDir(deps.homeDir).andThen((locksDir) =>
      parseQaMachineLockKeys({
        databaseUrl,
        ports: [apiPort, mode === 'full' ? webPort : null].filter((port) => port !== null),
      }).map((keys) => ({ locksDir, keys, runId })),
    );

  const acquireMachineLocks = (request: QaMachineLockRequest): Result<void, QaFailure> =>
    (deps.lockWaitMs > 0 ? requireFreeQaMachineLocks(request, deps) : ok(undefined))
      .andThen(() =>
        acquireQaMachineLocks(request, {
          now: deps.now,
          currentPid: deps.currentPid,
          isProcessAlive: deps.isProcessAlive,
          onReclaimed: (reclaim) => {
            const note = redactLocalPaths(describeReclaim(reclaim), localPaths);
            reclaimNotes.push(note);
            deps.onNotice(note);
          },
        }),
      )
      .map((acquired) => {
        machineLocks = acquired;
      });

  const announceLockWait = ({ message }: QaFailure): void => {
    if (!lockWaitAnnounced) {
      lockWaitAnnounced = true;
      deps.onNotice(
        redactLocalPaths(
          `ロックが空くのを最大 ${deps.lockWaitMs / 1_000} 秒待ちます。空けば自動で続けます: ${message.split(LOCK_RETRY_ADVICE)[0]}`,
          localPaths,
        ),
      );
    }
  };

  const retryWhileBusy = (
    acquire: () => Result<void, QaFailure>,
    deadline: number,
  ): ResultAsync<void, QaFailure> =>
    acquire().match<ResultAsync<void, QaFailure>>(
      () => okAsync(undefined),
      (lockError) => {
        if (lockError.code !== 'lane_busy') {
          return errAsync(lockError);
        }
        if (deps.isInterrupted()) {
          return errAsync(interruptedFailure('PREFLIGHT'));
        }
        const remainingMs = deadline - deps.now();
        if (remainingMs <= 0) {
          return errAsync(lockError);
        }
        announceLockWait(lockError);
        return deps
          .sleep(newDurationMs(Math.min(LOCK_POLL_MS, remainingMs)))
          .andThen(() => retryWhileBusy(acquire, deadline));
      },
    );

  const acquireLocks = (validCwd: DirectoryPath): ResultAsync<void, QaFailure> =>
    resolveMachineLockRequest().asyncAndThen((request) => {
      const deadline = deps.now() + deps.lockWaitMs;
      return retryWhileBusy(() => acquireLaneLock(validCwd), deadline).andThen(() =>
        retryWhileBusy(() => acquireMachineLocks(request), deadline),
      );
    });

  const writeReclaimNotes = (): void => {
    const logPath = logPathFor('machine-lock');
    if (logPath !== null && reclaimNotes.length > 0) {
      writeText(logPath, `${reclaimNotes.join('\n')}\n`);
    }
  };

  const preparePreflight = (options: QaEnvPreflightOptions): ResultAsync<void, QaFailure> =>
    requireDirectory(options.cwd)
      .andThen((validCwd) =>
        readQaConfig(validCwd).andThen((config) =>
          parseQaDatabaseUrl(deps.env.DATABASE_URL ?? DEFAULT_DATABASE_URL).map((database) => {
            cwd = validCwd;
            apiPort = config.apiPort;
            webPort = config.webPort;
            databaseUrl = database.url;
            databaseUser = database.user;
            options.onConfigured?.();
            return validCwd;
          }),
        ),
      )
      .asyncAndThen((validCwd) =>
        acquireLocks(validCwd)
          .andThen(collectGitState)
          .andThen(() => openRunDir(validCwd))
          .map((directory) => {
            runDir = directory;
            writeReclaimNotes();
          }),
      )
      .andThen(() => (options.afterLock === undefined ? okAsync(undefined) : options.afterLock()))
      .andThen(() => {
        if (apiPort === null) {
          return okAsync(undefined);
        }
        return checkPort(apiPort).andThen(() =>
          mode === 'full' && webPort !== null ? checkPort(webPort) : okAsync(undefined),
        );
      });

  const psql = (service: string, sql: string) =>
    runStep({
      name: STEP_DB_RECREATE,
      command: CMD_DOCKER,
      args: newCommandArgs([
        'compose',
        'exec',
        '-T',
        service,
        'psql',
        '-U',
        databaseUser,
        '-d',
        'postgres',
        '-v',
        'ON_ERROR_STOP=1',
        '-c',
        sql,
      ]),
    })
      .mapErr(internalStepFailure('DB_PREPARE', 'db_recreate_failed'))
      .andThen(
        stepFailure('DB_PREPARE', 'infra_error', 'db_recreate_failed', `${sql} に失敗しました`),
      );

  const resolveDatabaseService = (): ResultAsync<string, QaFailure> => {
    const configured = deps.env.KEEL_QA_DB_SERVICE;
    if (configured !== undefined && configured.length > 0) {
      return okAsync(configured);
    }
    return runStep({
      name: STEP_DOCKER_COMPOSE_PS,
      command: CMD_DOCKER,
      args: newCommandArgs(['compose', 'ps', '--services']),
    })
      .mapErr(internalStepFailure('DB_PREPARE', 'docker_unavailable'))
      .andThen(
        stepFailure(
          'DB_PREPARE',
          'infra_error',
          'docker_unavailable',
          'docker compose ps に失敗しました',
        ),
      )
      .andThen((result) => {
        const service = pickDatabaseService(
          result.stdout
            .split('\n')
            .map((line) => line.trim())
            .filter((line) => line.length > 0),
        );
        return service === null
          ? errAsync(
              newQaFailure({
                category: 'infra_error',
                code: 'db_recreate_failed',
                phase: 'DB_PREPARE',
                message:
                  'docker compose に PostgreSQL サービスが見つかりません。KEEL_QA_DB_SERVICE で指定してください',
              }),
            )
          : okAsync(service);
      });
  };

  const readPublishedPort = (
    service: string,
    outcome: QaEnvStepOutcome,
  ): ResultAsync<QaPublishedPort, QaFailure> =>
    !outcome.result.ok && outcome.result.stderr.includes(PORT_NOT_PUBLISHED)
      ? okAsync({ kind: 'unpublished' })
      : stepFailure(
          'DB_PREPARE',
          'infra_error',
          'docker_unavailable',
          `docker compose port ${service} ${POSTGRES_PORT} に失敗しました。docker が動いていることと、DB のサービス名（KEEL_QA_DB_SERVICE で指定できます）が正しいことを確かめてください`,
        )(outcome).map(({ stdout }) => ({
          kind: 'published',
          addresses: newPublishedAddresses(stdout),
        }));

  const checkDatabasePort = (service: string): ResultAsync<void, QaFailure> =>
    runStep({
      name: STEP_DOCKER_COMPOSE_PORT,
      command: CMD_DOCKER,
      args: newCommandArgs(['compose', 'port', service, POSTGRES_PORT]),
    })
      .mapErr(internalStepFailure('DB_PREPARE', 'docker_unavailable'))
      .andThen((outcome) =>
        readPublishedPort(service, outcome).andThen((published) =>
          verifyQaDatabasePort({
            databaseUrl,
            service: newDatabaseService(service),
            published,
          }).mapErr(
            (mismatch): QaFailure => ({
              ...mismatch,
              ...(outcome.logPath === null ? {} : { logPath: outcome.logPath }),
            }),
          ),
        ),
      );

  const dbPrepare = (): ResultAsync<void, QaFailure> =>
    runStep({
      name: STEP_DOCKER_COMPOSE_UP,
      command: CMD_DOCKER,
      args: newCommandArgs(['compose', 'up', '-d', '--wait']),
    })
      .mapErr(internalStepFailure('DB_PREPARE', 'docker_unavailable'))
      .andThen(
        stepFailure(
          'DB_PREPARE',
          'infra_error',
          'docker_unavailable',
          'docker compose up -d --wait に失敗しました',
        ),
      )
      .andThen(() => resolveDatabaseService())
      .andThen((service) =>
        checkDatabasePort(service)
          .andThen(() => psql(service, `DROP DATABASE IF EXISTS ${QA_DATABASE_NAME} WITH (FORCE)`))
          .andThen(() => psql(service, `CREATE DATABASE ${QA_DATABASE_NAME}`)),
      )
      .map(() => undefined);

  const qaAppEnv = (): QaEnvMap => ({
    KEEL_ENV: 'qa',
    TZ: 'UTC',
    DATABASE_URL: databaseUrl,
    KEEL_QA_RUN_ID: activeRunId,
  });

  const schemaPush = (): ResultAsync<void, QaFailure> =>
    runStep({
      name: STEP_SCHEMA_PUSH,
      command: CMD_PNPM,
      args: newCommandArgs(['--dir', 'apps/api', 'run', 'db:push']),
      env: qaAppEnv(),
    })
      .mapErr(internalStepFailure('SCHEMA_PUSH', 'schema_push_failed'))
      .andThen(
        stepFailure(
          'SCHEMA_PUSH',
          'app_setup_error',
          'schema_push_failed',
          `keel_qa への db:push に失敗しました`,
        ),
      )
      .map(() => undefined);

  const webBuild = (): ResultAsync<void, QaFailure> =>
    runStep({
      name: STEP_WEB_BUILD,
      command: CMD_PNPM,
      args: newCommandArgs(['--dir', 'apps/web', 'run', 'build']),
      env: { KEEL_ENV: 'qa', KEEL_API_URL: apiUrl(), KEEL_QA_RUN_ID: runId },
    })
      .mapErr(internalStepFailure('WEB_BUILD', 'web_build_failed'))
      .andThen(
        stepFailure(
          'WEB_BUILD',
          'app_setup_error',
          'web_build_failed',
          'apps/web の build に失敗しました',
        ),
      )
      .map(() => undefined);

  const daemonParams = (
    name: QaServiceName,
    command: string,
    commandArgs: readonly string[],
    env: QaEnvMap,
  ): Result<QaDaemonParams, QaFailure> => {
    const logPath = logPathFor(name);
    return validateZodSchema(QaFilePathSchema, logPath)
      .andThen((path) =>
        validateZodSchema(ExecParamsSchema, { name, command, args: commandArgs, cwd }).map(
          (exec) => ({
            name,
            command: exec.command,
            args: exec.args,
            cwd: exec.cwd,
            env: { ...definedEnv(deps.env), ...env },
            logPath: path,
          }),
        ),
      )
      .mapErr((error) => bootFailure(`${name} の起動パラメータが不正です: ${error.message}`));
  };

  const bootDaemon = (daemonConfig: QaDaemonParams): Result<QaDaemonHandle, QaFailure> =>
    deps
      .spawnDaemon(daemonConfig)
      .mapErr((error) =>
        bootFailure(
          `${daemonConfig.name} を起動できません: ${describeCause(error.cause)}`,
          relativeToCwd(daemonConfig.logPath),
        ),
      )
      .map((handle) => {
        daemons.push(handle);
        return handle;
      });

  const recordDaemonPgids = (): Result<void, QaFailure> =>
    lock === null
      ? ok(undefined)
      : lock
          .updatePgids(daemons.map((daemon) => daemon.pid))
          .mapErr((lockError): QaFailure => ({ ...lockError, phase: 'APP_BOOT' }));

  const appBoot = (): ResultAsync<void, QaFailure> => {
    if (apiPort === null || (mode === 'full' && webPort === null)) {
      return errAsync(bootFailure('QA ポートが未確定です'));
    }
    const resolvedWebPort = webPort;
    return daemonParams('api', 'pnpm', ['--dir', 'apps/api', 'run', 'qa:start'], {
      ...qaAppEnv(),
      HOST: QA_HOST,
      PORT: String(apiPort),
    })
      .andThen(bootDaemon)
      .andThen(() =>
        mode === 'full' && resolvedWebPort !== null
          ? daemonParams(
              'web',
              'pnpm',
              [
                '--dir',
                'apps/web',
                'exec',
                'vite',
                'preview',
                '--host',
                QA_HOST,
                '--port',
                String(resolvedWebPort),
                '--strictPort',
              ],
              { KEEL_ENV: 'qa', KEEL_API_URL: apiUrl(), KEEL_QA_RUN_ID: runId },
            ).andThen(bootDaemon)
          : ok(undefined),
      )
      .andThen(recordDaemonPgids)
      .asyncAndThen(() => okAsync(undefined));
  };

  const probe = (
    url: string,
  ): ResultAsync<
    { readonly ready: boolean; readonly mismatch: string | null; readonly detail: string },
    never
  > =>
    validateZodSchema(QaUrlSchema, url)
      .mapErr(newInternalError)
      .asyncAndThen(deps.probeHealth)
      .map((health) => ({
        ready: health.status === 200 && health.runId === activeRunId,
        mismatch:
          health.status === 200 && health.runId !== activeRunId ? (health.runId ?? '(なし)') : null,
        detail: `HTTP ${health.status}`,
      }))
      .orElse((error) =>
        okAsync({ ready: false, mismatch: null, detail: describeCause(error.cause) }),
      );

  const pollReadiness = (deadline: number): ResultAsync<void, QaFailure> => {
    const crashed = daemons.find((daemon) => daemon.exitCode() !== null);
    if (crashed !== undefined) {
      return errAsync(
        readinessFailure(
          'daemon_crashed',
          `${crashed.name} が起動直後に終了しました (exit ${crashed.exitCode()})`,
          relativeToCwd(crashed.logPath),
        ),
      );
    }
    if (deps.isInterrupted()) {
      return errAsync(interruptedFailure('READINESS'));
    }
    const apiProbe = probe(`${apiUrl()}/api/health`);
    const webProbe: ResultAsync<
      { readonly ready: boolean; readonly mismatch: string | null; readonly detail: string } | null,
      never
    > = mode === 'full' ? probe(`${webUrl()}/api/health`) : okAsync(null);
    return ResultAsync.combine([apiProbe, webProbe]).andThen(([api, web]) => {
      if (api.ready && (web === null || web.ready)) {
        return okAsync(undefined);
      }
      const mismatched = [
        ...(api.mismatch === null ? [] : [`api=${api.mismatch}`]),
        ...(web === null || web.mismatch === null ? [] : [`web=${web.mismatch}`]),
      ];
      if (mismatched.length > 0) {
        return errAsync(
          readinessFailure(
            'app_boot_failed',
            `/api/health が別の KEEL_QA_RUN_ID を返しました（期待値 ${activeRunId}、実際 ${mismatched.join(', ')}）。古いサーバが残っていないか確認してください`,
          ),
        );
      }
      if (deps.now() >= deadline) {
        return errAsync(
          readinessFailure(
            'readiness_timeout',
            web === null
              ? `${deps.readinessTimeoutMs}ms 以内に API (${api.detail}) の /api/health が runId をエコーしませんでした`
              : `${deps.readinessTimeoutMs}ms 以内に API (${api.detail}) と Web (${web.detail}) の /api/health が runId をエコーしませんでした`,
            daemons[0] === undefined ? undefined : relativeToCwd(daemons[0].logPath),
          ),
        );
      }
      return deps
        .sleep(newDurationMs(deps.readinessIntervalMs))
        .andThen(() => pollReadiness(deadline));
    });
  };

  const readiness = (): ResultAsync<void, QaFailure> =>
    pollReadiness(deps.now() + deps.readinessTimeoutMs);

  const timed = (
    name: QaPhaseName,
    run: () => ResultAsync<void, QaFailure>,
  ): ResultAsync<void, never> => {
    const startedAt = deps.now();
    return run()
      .map(() => {
        phases.push({ name, ok: true, durationMs: newDurationMs(deps.now() - startedAt) });
      })
      .orElse((phaseFailure) => {
        phases.push({ name, ok: false, durationMs: newDurationMs(deps.now() - startedAt) });
        recordFailure(phaseFailure);
        return okAsync(undefined);
      });
  };

  const runPhases = (
    entries: readonly QaEnvPhaseEntry[],
    shouldRun: (name: QaPhaseName, currentFailure: QaFailure | null) => boolean,
  ): ResultAsync<void, never> => {
    const executeAt = (index: number): ResultAsync<void, never> => {
      const entry = entries[index];
      if (entry === undefined) {
        return okAsync(undefined);
      }
      const [name, run] = entry;
      if (!shouldRun(name, failure)) {
        return executeAt(index + 1);
      }
      if (deps.isInterrupted()) {
        recordFailure(interruptedFailure(name));
        return executeAt(index + 1);
      }
      return timed(name, run).andThen(() => executeAt(index + 1));
    };
    return executeAt(0);
  };

  const aliveDaemons = (): readonly QaDaemonHandle[] =>
    daemons.filter((daemon) => daemon.exitCode() === null);

  const aliveApiDaemons = (): readonly QaDaemonHandle[] =>
    daemons.filter((daemon) => daemon.name === 'api' && daemon.exitCode() === null);

  const stopTargetDaemons = (
    selectAlive: () => readonly QaDaemonHandle[],
  ): ResultAsync<void, never> => {
    const waitForTargets = (deadline: number): ResultAsync<void, never> =>
      selectAlive().length === 0 || deps.now() >= deadline
        ? okAsync(undefined)
        : deps.sleep(newDurationMs(TEARDOWN_POLL_MS)).andThen(() => waitForTargets(deadline));

    const signalTargets = (signal: 'SIGTERM' | 'SIGKILL'): void => {
      selectAlive().forEach((daemon) => {
        deps.killProcessGroup({ pgid: daemon.pid, signal });
      });
    };

    signalTargets('SIGTERM');
    return waitForTargets(deps.now() + deps.teardownGraceMs).andThen(() => {
      if (selectAlive().length === 0) {
        return okAsync(undefined);
      }
      signalTargets('SIGKILL');
      return waitForTargets(deps.now() + TEARDOWN_POLL_MS * 10);
    });
  };

  const restartApi = (nextRunId: QaRunId): ResultAsync<void, QaFailure> => {
    if (deps.isInterrupted()) {
      return errAsync(interruptedFailure('APP_BOOT'));
    }
    if (apiPort === null) {
      return errAsync(bootFailure('QA ポートが未確定です'));
    }
    const resolvedApiPort = apiPort;
    return stopTargetDaemons(aliveApiDaemons).andThen(() => {
      const stillAlive = aliveApiDaemons();
      if (stillAlive.length > 0) {
        return errAsync(
          bootFailure(
            `再起動前に API プロセスグループを停止できませんでした: ${stillAlive
              .map((daemon) => `${daemon.name}(pgid=${daemon.pid})`)
              .join(', ')}`,
          ),
        );
      }
      const remaining = daemons.filter((daemon) => daemon.name !== 'api');
      daemons.splice(0, daemons.length, ...remaining);
      if (deps.isInterrupted()) {
        return errAsync(interruptedFailure('APP_BOOT'));
      }
      activeRunId = nextRunId;
      return recordDaemonPgids()
        .andThen(() =>
          daemonParams('api', 'pnpm', ['--dir', 'apps/api', 'run', 'qa:start'], {
            ...qaAppEnv(),
            HOST: QA_HOST,
            PORT: String(resolvedApiPort),
          }),
        )
        .andThen(bootDaemon)
        .andThen(recordDaemonPgids)
        .asyncAndThen(() => pollReadiness(deps.now() + deps.readinessTimeoutMs));
    });
  };

  const teardown = (): ResultAsync<void, QaFailure> =>
    stopTargetDaemons(aliveDaemons).andThen(() => {
      machineLocks?.release();
      lock?.release();
      teardownOk = aliveDaemons().length === 0;
      return teardownOk
        ? okAsync(undefined)
        : errAsync(
            newQaFailure({
              category: 'infra_error',
              code: 'internal_error',
              phase: 'TEARDOWN',
              message: `プロセスグループを停止できませんでした: ${aliveDaemons()
                .map((daemon) => `${daemon.name}(pgid=${daemon.pid})`)
                .join(', ')}`,
            }),
          );
    });

  const state = (): QaEnvState => ({
    cwd,
    runId,
    runDir,
    lockAcquired: lock !== null && machineLocks !== null,
    apiUrl: apiUrl(),
    webUrl: webUrl(),
    databaseUrl,
    git: { sha: gitSha, dirty: gitDirty },
    phases,
    failure,
    teardownOk,
  });

  return {
    state,
    qaAppEnv,
    relativeToCwd,
    recordFailure,
    runStep,
    preparePreflight,
    dbPrepare,
    schemaPush,
    webBuild,
    appBoot,
    restartApi,
    readiness,
    teardown,
    timed,
    runPhases,
  };
};
