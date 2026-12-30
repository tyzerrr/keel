import { spawn } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { constants } from 'node:os';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  type InternalError,
  type InvalidArgumentError,
  newInternalError,
  validateZodSchema,
} from '@keel/runtime';
import { err, errAsync, ok, okAsync, Result, ResultAsync } from 'neverthrow';
import { z } from 'zod';
import { extractFeatureMap } from './featuremap.ts';
import { KeelProjectConfigSchema, type Port, PortSchema } from './featuremap.type.ts';
import {
  ErrnoLikeSchema,
  type KeelE2ePackageManifest,
  KeelE2ePackageManifestSchema,
  type ProcessId,
  ProcessIdSchema,
  type QaCoverageUnavailableMessage,
  QaCoverageUnavailableMessageSchema,
  type QaDaemonHandle,
  type QaDaemonParams,
  type QaExtractFeatureMap,
  type QaFailure,
  QaFilePathSchema,
  type QaHealthProbe,
  type QaKillRequest,
  type QaLaneLock,
  type QaPhaseName,
  type QaPlaywrightReport,
  type QaPostRunGuardSummary,
  type QaRunArgs,
  type QaRunCoverage,
  type QaRunDeps,
  type QaRunId,
  type QaRunOptionsInput,
  type QaRunReport,
  QaRunReportSchema,
  type QaServiceName,
  type QaTestsReport,
  type QaUrl,
  QaUrlSchema,
} from './qa.type.ts';
import {
  acquireQaLaneLock,
  extractQaSuiteMetadata,
  newQaFailure,
  parsePlaywrightJsonReport,
  pickHigherPriorityQaFailure,
  redactDatabaseUrl,
  validateQaRunArgs,
  verifyPostRunGuard,
  verifyQaShaGuards,
} from './qa-guard.ts';
import { evaluateQaCoverage, extractQaObservedCalls, newQaObligations } from './qa-plan.ts';
import { readQaLocalPaths, redactLocalPaths } from './qa-redact.ts';
import type { QaLocalPaths } from './qa-redact.type.ts';
import { runExec } from './runner.ts';
import {
  type CheckResult,
  type DirectoryPath,
  type DurationMs,
  DurationMsSchema,
  ExecParamsSchema,
  type ExitCode,
  ExitCodeSchema,
} from './runner.type.ts';

const DEFAULT_API_PORT = 3101;
const DEFAULT_WEB_PORT = 4173;
const QA_HOST = '127.0.0.1';
const QA_DATABASE_NAME = 'keel_qa';
const DEFAULT_DATABASE_URL = 'postgresql://keel:keel@127.0.0.1:5439/keel';
const DEFAULT_READINESS_TIMEOUT_MS = 60_000;
const DEFAULT_READINESS_INTERVAL_MS = 250;
const DEFAULT_TEARDOWN_GRACE_MS = 5_000;
const TEARDOWN_POLL_MS = 100;
const HEALTH_PROBE_TIMEOUT_MS = 2_000;
const STEP_TIMEOUT_MS = 600_000;
const TEST_TIMEOUT_MS = 3_600_000;
const SPAWN_FAILURE_EXIT_CODE = 127;
const SIGNAL_EXIT_CODE_BASE = 128;
const RUN_ID_HEADER = 'x-keel-qa-run-id';

const OUTPUT_EXCERPT_LENGTH = 1_000;

const HealthBodySchema = z.object({ runId: z.string() });

const EMPTY_TESTS: QaTestsReport = {
  listed: 0,
  executed: 0,
  passed: 0,
  failed: 0,
  skipped: 0,
  failedIds: [],
  pending: [],
  titleWarnings: [],
  failures: [],
  cases: [],
};

const TESTS_NOT_RUN_COVERAGE: QaRunCoverage = {
  status: 'unavailable',
  reason: 'tests_not_run',
  message: QaCoverageUnavailableMessageSchema.parse(
    'TEST の Playwright レポートが無いため権限マトリクスの網羅を評価できませんでした',
  ),
};

const newExitCode = (code: number): ExitCode => ExitCodeSchema.parse(Math.max(0, Math.trunc(code)));

const newProcessId = (pid: number): ProcessId => ProcessIdSchema.parse(pid);

const newDurationMs = (durationMs: number): DurationMs =>
  DurationMsSchema.parse(Math.max(0, Math.trunc(durationMs)));

const describeCause = (cause: unknown): string =>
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
      runId: response.headers.get(RUN_ID_HEADER) ?? readRunIdFromBody(text),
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

const resolveQaDeps = (deps: QaRunDeps) => ({
  now: deps.now,
  newRunId: deps.newRunId,
  env: deps.env,
  exec: deps.exec ?? runExec,
  checkPortAvailable: deps.checkPortAvailable ?? defaultCheckPortAvailable,
  spawnDaemon: deps.spawnDaemon ?? defaultSpawnDaemon,
  probeHealth: deps.probeHealth ?? defaultProbeHealth,
  currentPid: deps.currentPid ?? defaultCurrentPid,
  isProcessAlive: deps.isProcessAlive ?? defaultIsProcessAlive,
  killProcessGroup: deps.killProcessGroup ?? defaultKillProcessGroup,
  sleep: deps.sleep ?? defaultSleep,
  isInterrupted: deps.isInterrupted ?? defaultIsInterrupted,
  readinessTimeoutMs: deps.readinessTimeoutMs ?? DEFAULT_READINESS_TIMEOUT_MS,
  readinessIntervalMs: deps.readinessIntervalMs ?? DEFAULT_READINESS_INTERVAL_MS,
  teardownGraceMs: deps.teardownGraceMs ?? DEFAULT_TEARDOWN_GRACE_MS,
  extractFeatureMap: deps.extractFeatureMap ?? extractFeatureMap,
});

const newCoverageUnavailableMessage = (params: {
  readonly error: InvalidArgumentError | InternalError;
  readonly localPaths: QaLocalPaths;
}): QaCoverageUnavailableMessage => {
  const { error, localPaths } = params;
  const detail = redactLocalPaths(
    error.kind === 'Internal' ? describeCause(error.cause) : error.message,
    localPaths,
  );
  return QaCoverageUnavailableMessageSchema.parse(
    detail.length > 0 ? detail : 'Feature Map の抽出に失敗しました',
  );
};

const evaluateRunCoverage = (params: {
  readonly cwd: DirectoryPath | null;
  readonly testReport: QaPlaywrightReport | null;
  readonly extractFeatureMap: QaExtractFeatureMap;
  readonly localPaths: QaLocalPaths;
}): QaRunCoverage => {
  if (params.cwd === null || params.testReport === null) {
    return TESTS_NOT_RUN_COVERAGE;
  }
  const cwd = params.cwd;
  const report = params.testReport;
  return params.extractFeatureMap(cwd).match(
    (featureMap): QaRunCoverage => {
      const { calls, unreadable } = extractQaObservedCalls({ report, cwd });
      return {
        status: 'evaluated',
        ...evaluateQaCoverage({
          endpoints: featureMap.allApis,
          obligations: newQaObligations(featureMap),
          observations: calls,
        }),
        unreadable,
      };
    },
    (error): QaRunCoverage => ({
      status: 'unavailable',
      reason: 'featuremap_unavailable',
      message: newCoverageUnavailableMessage({ error, localPaths: params.localPaths }),
    }),
  );
};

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
  code: QaFailure['code'],
  message: string,
): QaFailure => newQaFailure({ category, code, phase: 'PREFLIGHT', message });

const requireDirectory = (cwd: DirectoryPath): Result<DirectoryPath, QaFailure> =>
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

const interruptedFailure = (phase: QaPhaseName): QaFailure =>
  newQaFailure({
    category: 'interrupted',
    code: 'interrupted',
    phase,
    message: 'SIGINT / SIGTERM により中断しました（TEARDOWN 完了後に終了します）',
  });

const readOutputHead = (output: string, localPaths: QaLocalPaths): string =>
  redactLocalPaths(output, localPaths).slice(0, OUTPUT_EXCERPT_LENGTH);

const readOutputTail = (output: string, localPaths: QaLocalPaths): string =>
  redactLocalPaths(output, localPaths).slice(-OUTPUT_EXCERPT_LENGTH);

const newStepFailure =
  (localPaths: QaLocalPaths) =>
  (
    phase: QaPhaseName,
    category: 'infra_error' | 'app_setup_error' | 'check_failed',
    code: QaFailure['code'],
    message: string,
  ) =>
  ({ result, logPath }: { readonly result: CheckResult; readonly logPath: string | null }) =>
    result.ok
      ? okAsync(result)
      : errAsync(
          newQaFailure({
            category,
            code,
            phase,
            message: `${message} (exit ${result.exitCode})${result.stderr.length > 0 ? `: ${readOutputTail(result.stderr, localPaths)}` : ''}`,
            ...(logPath === null ? {} : { logPath }),
          }),
        );

const internalStepFailure =
  (phase: QaPhaseName, code: QaFailure['code']) =>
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

const readinessFailure = (code: QaFailure['code'], message: string, logPath?: string): QaFailure =>
  newQaFailure({
    category: 'app_setup_error',
    code,
    phase: 'READINESS',
    message,
    ...(logPath === undefined ? {} : { logPath }),
  });

const readQaConfig = (
  cwd: DirectoryPath,
): Result<{ readonly apiPort: Port; readonly webPort: Port }, QaFailure> => {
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

const newQaDatabaseUrl = (
  baseUrl: string,
): Result<{ readonly url: string; readonly user: string }, QaFailure> => {
  const parsed = URL.parse(baseUrl);
  if (parsed === null) {
    return err(
      preflightFailure('usage_error', 'config_invalid', 'DATABASE_URL を URL として解釈できません'),
    );
  }
  parsed.pathname = `/${QA_DATABASE_NAME}`;
  const url = parsed.toString();
  if (parsed.username.length === 0) {
    return ok({ url, user: 'postgres' });
  }
  return decodeDatabaseUsername(parsed.username).map((user) => ({ url, user }));
};

const newEnvArgs = (env: Readonly<Record<string, string>>): readonly string[] =>
  Object.entries(env).map(([key, value]) => `${key}=${value}`);

const definedEnv = (env: Readonly<Record<string, string | undefined>>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(env).flatMap(([key, value]) => (value === undefined ? [] : [[key, value]])),
  );

const resolveRealPath = Result.fromThrowable(
  (path: string): string => realpathSync(path),
  (cause) => cause,
);

const isExistingFile = Result.fromThrowable(
  (path: string): boolean => statSync(path).isFile(),
  (cause) => cause,
);

const pickE2eEntry = (manifest: KeelE2ePackageManifest): string | null => {
  const exported = manifest.exports;
  if (typeof exported === 'string') {
    return exported;
  }
  const root = exported?.['.'];
  if (typeof root === 'string') {
    return root;
  }
  return (
    root?.import ?? root?.default ?? exported?.import ?? exported?.default ?? manifest.main ?? null
  );
};

const resolveE2eEntryUrl = (cwd: DirectoryPath, phase: QaPhaseName): Result<string, QaFailure> => {
  const packagePath = join(cwd, 'node_modules', '@keel', 'e2e');
  const unresolved = (detail: string): QaFailure =>
    newQaFailure({
      category: 'infra_error',
      code: 'playwright_list_failed',
      phase,
      message: `${packagePath} から @keel/e2e を解決できません（親ディレクトリや .keel/ 配下の @keel/e2e は使いません）: ${detail}`,
    });
  return resolveRealPath(packagePath)
    .mapErr((cause) => unresolved(describeCause(cause)))
    .andThen((packageDir) =>
      readText(join(packageDir, 'package.json'))
        .andThen(parseJsonText)
        .mapErr((cause) => unresolved(`package.json を読めません: ${describeCause(cause)}`))
        .andThen((raw) =>
          validateZodSchema(KeelE2ePackageManifestSchema, raw).mapErr((error) =>
            unresolved(`package.json が不正です: ${error.message}`),
          ),
        )
        .andThen((manifest) => {
          const entry = pickE2eEntry(manifest);
          return entry === null
            ? err(
                unresolved(
                  'package.json に ESM エントリ (exports["."].import / main) がありません',
                ),
              )
            : resolveRealPath(join(packageDir, entry)).mapErr((cause) =>
                unresolved(`エントリ ${entry} が存在しません: ${describeCause(cause)}`),
              );
        }),
    )
    .andThen((entryPath) =>
      isExistingFile(entryPath).match(
        (file) =>
          file ? ok(entryPath) : err(unresolved(`エントリ ${entryPath} がファイルではありません`)),
        (cause) => err(unresolved(describeCause(cause))),
      ),
    )
    .map((entryPath) => pathToFileURL(entryPath).href);
};

const newPlaywrightConfigSource = (params: {
  readonly e2eEntryUrl: string;
  readonly baseUrl: string;
  readonly testDir: string;
  readonly outputDir: string;
}): string =>
  [
    `import { newKeelQaPlaywrightConfig } from ${JSON.stringify(params.e2eEntryUrl)};`,
    '',
    'export default newKeelQaPlaywrightConfig({',
    `  baseUrl: ${JSON.stringify(params.baseUrl)},`,
    `  testDir: ${JSON.stringify(params.testDir)},`,
    `  outputDir: ${JSON.stringify(params.outputDir)},`,
    '});',
    '',
  ].join('\n');

const pickDatabaseService = (services: readonly string[]): string | null =>
  services.find((service) => /postgres|pg|db/i.test(service)) ??
  (services.length === 1 ? (services[0] ?? null) : null);

export const parseQaUsageErrorReport = (params: {
  readonly runId: QaRunId;
  readonly message: string;
}): Result<QaRunReport, InternalError> =>
  validateZodSchema(QaRunReportSchema, {
    schema: 'keel.qa.run/v1',
    command: 'keel qa run',
    ok: false,
    exitCode: 2,
    category: 'usage_error',
    runId: params.runId,
    git: { sha: null, dirty: false },
    env: {
      webUrl: `http://${QA_HOST}:${DEFAULT_WEB_PORT}`,
      apiUrl: `http://${QA_HOST}:${DEFAULT_API_PORT}`,
      databaseUrl: redactDatabaseUrl(DEFAULT_DATABASE_URL),
    },
    phases: [],
    guard: {
      ok: true,
      qaSha: null,
      protectedDiff: [],
      executedEqualsListed: false,
      allExpectedPassed: false,
      skipped: 0,
    },
    tests: EMPTY_TESTS,
    coverage: TESTS_NOT_RUN_COVERAGE,
    error: { phase: 'PREFLIGHT', code: 'invalid_options', message: params.message },
    teardown: { ok: true },
  }).mapErr(newInternalError);

const runQaPhases = (
  rawOptions: QaRunOptionsInput,
  rawDeps: QaRunDeps,
  localPaths: QaLocalPaths,
): ResultAsync<QaRunReport, InternalError> => {
  const deps = resolveQaDeps(rawDeps);
  const stepFailure = newStepFailure(localPaths);
  const runId: QaRunId = deps.newRunId();
  const phases: {
    readonly name: QaPhaseName;
    readonly ok: boolean;
    readonly durationMs: DurationMs;
  }[] = [];
  const daemons: QaDaemonHandle[] = [];
  let failure: QaFailure | null = null;
  let args: QaRunArgs | null = null;
  let lock: QaLaneLock | null = null;
  let runDir: string | null = null;
  let apiPort: Port | null = null;
  let webPort: Port | null = null;
  let databaseUrl = DEFAULT_DATABASE_URL;
  let databaseUser = 'postgres';
  let gitSha: string | null = null;
  let gitDirty = false;
  let listReport: QaPlaywrightReport | null = null;
  let testReport: QaPlaywrightReport | null = null;
  let guardSummary: QaPostRunGuardSummary | null = null;
  let teardownOk = true;

  const cwdOf = (): DirectoryPath | null => args?.cwd ?? null;

  const apiUrl = (): string => `http://${QA_HOST}:${apiPort ?? DEFAULT_API_PORT}`;
  const webUrl = (): string => `http://${QA_HOST}:${webPort ?? DEFAULT_WEB_PORT}`;

  const relativeToCwd = (path: string): string => {
    const cwd = cwdOf();
    return cwd === null ? path : relative(cwd, path).split('\\').join('/');
  };

  const logPathFor = (name: string): string | null =>
    runDir === null ? null : join(runDir, `${name}.log`);

  const recordFailure = (next: QaFailure): void => {
    failure = pickHigherPriorityQaFailure(failure, {
      ...next,
      message: redactLocalPaths(next.message, localPaths),
    });
  };

  const runStep = (params: {
    readonly name: string;
    readonly command: string;
    readonly args: readonly string[];
    readonly env?: Readonly<Record<string, string>>;
    readonly timeoutMs?: number;
  }): ResultAsync<
    { readonly result: CheckResult; readonly logPath: string | null },
    InternalError
  > => {
    const cwd = cwdOf();
    const envArgs = newEnvArgs(params.env ?? {});
    const invocation =
      envArgs.length === 0
        ? { command: params.command, args: params.args }
        : { command: 'env', args: [...envArgs, params.command, ...params.args] };
    return validateZodSchema(ExecParamsSchema, {
      name: params.name,
      command: invocation.command,
      args: invocation.args,
      cwd,
      timeoutMs: params.timeoutMs ?? STEP_TIMEOUT_MS,
    })
      .mapErr(newInternalError)
      .asyncAndThen(deps.exec)
      .map((result) => {
        const logPath = logPathFor(params.name);
        if (logPath !== null) {
          writeText(logPath, `${result.stdout}\n${result.stderr}\n`);
        }
        return { result, logPath: logPath === null ? null : relativeToCwd(logPath) };
      });
  };

  const runOptionalGit = (
    name: string,
    gitArgs: readonly string[],
  ): ResultAsync<CheckResult | null, never> =>
    ResultAsync.fromSafePromise(
      runStep({ name, command: 'git', args: ['--no-pager', ...gitArgs] }).match(
        (outcome): CheckResult | null => outcome.result,
        () => null,
      ),
    );

  const collectGitState = (): ResultAsync<void, never> =>
    runOptionalGit('git-rev-parse', ['rev-parse', 'HEAD']).andThen((head) =>
      runOptionalGit('git-status', ['status', '--porcelain']).map((status) => {
        gitSha = head?.ok === true && head.stdout.length > 0 ? head.stdout : null;
        gitDirty = status?.ok === true && status.stdout.length > 0;
      }),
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

  const preflight = (): ResultAsync<void, QaFailure> =>
    validateQaRunArgs(rawOptions)
      .andThen((validated) => requireDirectory(validated.cwd).map(() => validated))
      .andThen((validated) =>
        readQaConfig(validated.cwd).andThen((config) =>
          newQaDatabaseUrl(deps.env.DATABASE_URL ?? DEFAULT_DATABASE_URL).map((database) => {
            args = validated;
            apiPort = config.apiPort;
            webPort = config.webPort;
            databaseUrl = database.url;
            databaseUser = database.user;
            return validated;
          }),
        ),
      )
      .asyncAndThen((validated) =>
        collectGitState()
          .andThen(() =>
            acquireQaLaneLock(
              { cwd: validated.cwd, runId },
              {
                now: deps.now,
                currentPid: deps.currentPid,
                isProcessAlive: deps.isProcessAlive,
                killProcessGroup: deps.killProcessGroup,
              },
            ),
          )
          .map((acquired) => {
            lock = acquired;
            const directory = join(validated.cwd, '.keel', 'qa-runs', runId);
            runDir = ensureDirectory(directory).match(
              () => directory,
              () => null,
            );
            return validated;
          }),
      )
      .andThen((validated) =>
        validated.qaSha === null
          ? okAsync(undefined)
          : verifyQaShaGuards(
              { cwd: validated.cwd, qaSha: validated.qaSha },
              { exec: deps.exec },
            ).map(() => undefined),
      )
      .andThen(() =>
        apiPort === null || webPort === null
          ? okAsync(undefined)
          : checkPort(apiPort).andThen(() =>
              webPort === null ? okAsync(undefined) : checkPort(webPort),
            ),
      );

  const psql = (service: string, sql: string) =>
    runStep({
      name: 'db-recreate',
      command: 'docker',
      args: [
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
      ],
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
      name: 'docker-compose-ps',
      command: 'docker',
      args: ['compose', 'ps', '--services'],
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

  const dbPrepare = (): ResultAsync<void, QaFailure> =>
    runStep({
      name: 'docker-compose-up',
      command: 'docker',
      args: ['compose', 'up', '-d', '--wait'],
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
        psql(service, `DROP DATABASE IF EXISTS ${QA_DATABASE_NAME} WITH (FORCE)`).andThen(() =>
          psql(service, `CREATE DATABASE ${QA_DATABASE_NAME}`),
        ),
      )
      .map(() => undefined);

  const qaAppEnv = (): Readonly<Record<string, string>> => ({
    KEEL_ENV: 'qa',
    TZ: 'UTC',
    DATABASE_URL: databaseUrl,
    KEEL_QA_RUN_ID: runId,
  });

  const schemaPush = (): ResultAsync<void, QaFailure> =>
    runStep({
      name: 'schema-push',
      command: 'pnpm',
      args: ['--dir', 'apps/api', 'run', 'db:push'],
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
      name: 'web-build',
      command: 'pnpm',
      args: ['--dir', 'apps/web', 'run', 'build'],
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
    env: Readonly<Record<string, string>>,
  ): Result<QaDaemonParams, QaFailure> => {
    const logPath = logPathFor(name);
    return validateZodSchema(QaFilePathSchema, logPath)
      .andThen((path) =>
        validateZodSchema(ExecParamsSchema, { name, command, args: commandArgs, cwd: cwdOf() }).map(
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

  const bootDaemon = (params: QaDaemonParams): Result<QaDaemonHandle, QaFailure> =>
    deps
      .spawnDaemon(params)
      .mapErr((error) =>
        bootFailure(
          `${params.name} を起動できません: ${describeCause(error.cause)}`,
          relativeToCwd(params.logPath),
        ),
      )
      .map((handle) => {
        daemons.push(handle);
        return handle;
      });

  const appBoot = (): ResultAsync<void, QaFailure> => {
    const ports = apiPort === null || webPort === null ? null : { api: apiPort, web: webPort };
    if (ports === null) {
      return errAsync(bootFailure('QA ポートが未確定です'));
    }
    return daemonParams('api', 'pnpm', ['--dir', 'apps/api', 'run', 'qa:start'], {
      ...qaAppEnv(),
      HOST: QA_HOST,
      PORT: String(ports.api),
    })
      .andThen(bootDaemon)
      .andThen(() =>
        daemonParams(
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
            String(ports.web),
            '--strictPort',
          ],
          { KEEL_ENV: 'qa', KEEL_API_URL: apiUrl(), KEEL_QA_RUN_ID: runId },
        ),
      )
      .andThen(bootDaemon)
      .andThen(() =>
        lock === null
          ? ok(undefined)
          : lock
              .updatePgids(daemons.map((daemon) => daemon.pid))
              .mapErr((lockError): QaFailure => ({ ...lockError, phase: 'APP_BOOT' })),
      )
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
        ready: health.status === 200 && health.runId === runId,
        mismatch:
          health.status === 200 && health.runId !== runId ? (health.runId ?? '(なし)') : null,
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
    return ResultAsync.combine([
      probe(`${apiUrl()}/api/health`),
      probe(`${webUrl()}/api/health`),
    ]).andThen(([api, web]) => {
      if (api.ready && web.ready) {
        return okAsync(undefined);
      }
      const mismatched = [
        ...(api.mismatch === null ? [] : [`api=${api.mismatch}`]),
        ...(web.mismatch === null ? [] : [`web=${web.mismatch}`]),
      ];
      if (mismatched.length > 0) {
        return errAsync(
          readinessFailure(
            'app_boot_failed',
            `/api/health が別の KEEL_QA_RUN_ID を返しました（期待値 ${runId}、実際 ${mismatched.join(', ')}）。古いサーバが残っていないか確認してください`,
          ),
        );
      }
      if (deps.now() >= deadline) {
        return errAsync(
          readinessFailure(
            'readiness_timeout',
            `${deps.readinessTimeoutMs}ms 以内に API (${api.detail}) と Web (${web.detail}) の /api/health が runId をエコーしませんでした`,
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

  const playwrightArgs = (mode: 'list' | 'test'): Result<readonly string[], QaFailure> => {
    const cwd = cwdOf();
    if (cwd === null || runDir === null) {
      return err(
        newQaFailure({
          category: 'infra_error',
          code: 'playwright_list_failed',
          phase: mode === 'list' ? 'LIST' : 'TEST',
          message: 'QA 実行ディレクトリを作成できませんでした',
        }),
      );
    }
    const configPath = join(runDir, 'playwright.qa.config.mjs');
    const outputDir = join(runDir, 'test-results');
    const phase: QaPhaseName = mode === 'list' ? 'LIST' : 'TEST';
    const filters = [
      ...(args?.spec === null || args?.spec === undefined ? [] : [args.spec]),
      ...(args?.grep === null || args?.grep === undefined ? [] : ['--grep', args.grep]),
    ];
    return resolveE2eEntryUrl(cwd, phase)
      .andThen((e2eEntryUrl) =>
        writeText(
          configPath,
          newPlaywrightConfigSource({
            e2eEntryUrl,
            baseUrl: webUrl(),
            testDir: join(cwd, 'e2e'),
            outputDir,
          }),
        ).mapErr((cause) =>
          newQaFailure({
            category: 'infra_error',
            code: 'playwright_list_failed',
            phase,
            message: `Playwright 設定を書き込めません: ${describeCause(cause)}`,
          }),
        ),
      )
      .map(() => [
        'exec',
        'playwright',
        'test',
        '--config',
        configPath,
        ...(mode === 'list' ? ['--list'] : []),
        '--reporter=json',
        ...filters,
      ]);
  };

  const playwrightEnv = (): Readonly<Record<string, string>> => ({
    KEEL_ENV: 'qa',
    KEEL_WEB_URL: webUrl(),
    KEEL_API_URL: apiUrl(),
    KEEL_QA_RUN_ID: runId,
    TZ: 'UTC',
  });

  const listTests = (): ResultAsync<void, QaFailure> =>
    playwrightArgs('list')
      .asyncAndThen((commandArgs) =>
        runStep({
          name: 'playwright-list',
          command: 'pnpm',
          args: commandArgs,
          env: playwrightEnv(),
        }).mapErr(internalStepFailure('LIST', 'playwright_list_failed')),
      )
      .andThen(({ result, logPath }) =>
        parsePlaywrightJsonReport(result.stdout, 'LIST')
          .mapErr(
            (parseFailure): QaFailure => ({
              ...parseFailure,
              ...(logPath === null ? {} : { logPath }),
            }),
          )
          .andThen((parsed) =>
            result.ok && parsed.errors.length === 0
              ? ok(parsed)
              : err(
                  newQaFailure({
                    category: 'infra_error',
                    code: 'playwright_list_failed',
                    phase: 'LIST',
                    message: `playwright test --list に失敗しました (exit ${result.exitCode}): ${readOutputTail([...parsed.errors, result.stderr].join('\n'), localPaths)}`,
                    ...(logPath === null ? {} : { logPath }),
                  }),
                ),
          )
          .map((parsed) => {
            listReport = parsed;
          }),
      );

  const runTests = (): ResultAsync<void, QaFailure> =>
    playwrightArgs('test')
      .asyncAndThen((commandArgs) =>
        runStep({
          name: 'playwright-test',
          command: 'pnpm',
          args: commandArgs,
          env: playwrightEnv(),
          timeoutMs: TEST_TIMEOUT_MS,
        }).mapErr(internalStepFailure('TEST', 'playwright_report_invalid')),
      )
      .andThen(({ result, logPath }) =>
        parsePlaywrightJsonReport(result.stdout, 'TEST')
          .mapErr(
            (parseFailure): QaFailure => ({
              ...parseFailure,
              ...(logPath === null ? {} : { logPath }),
            }),
          )
          .andThen((parsed) => {
            testReport = parsed;
            const cwd = cwdOf();
            const summary =
              cwd === null
                ? null
                : extractQaSuiteMetadata({ list: listReport, test: parsed, cwd, localPaths });
            const failedCount = summary?.failed ?? 0;
            if (failedCount === 0 && parsed.errors.length === 0 && result.ok) {
              return ok(undefined);
            }
            return err(
              newQaFailure({
                category: 'check_failed',
                code: 'test_failed',
                phase: 'TEST',
                message:
                  failedCount > 0
                    ? `${failedCount} 件のテストが失敗しました`
                    : `Playwright がエラーで終了しました (exit ${result.exitCode}): ${readOutputHead(parsed.errors.join('\n'), localPaths)}`,
                ...(logPath === null ? {} : { logPath }),
              }),
            );
          }),
      );

  const runGuard = (): ResultAsync<void, QaFailure> => {
    const cwd = cwdOf();
    if (listReport === null || testReport === null || cwd === null) {
      return okAsync(undefined);
    }
    const outcome = verifyPostRunGuard({
      list: listReport,
      test: testReport,
      qaSha: args?.qaSha ?? null,
      cwd,
    });
    guardSummary = outcome.summary;
    return outcome.failure === null ? okAsync(undefined) : errAsync(outcome.failure);
  };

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

  const mainPhases: readonly (readonly [QaPhaseName, () => ResultAsync<void, QaFailure>])[] = [
    ['PREFLIGHT', preflight],
    ['DB_PREPARE', dbPrepare],
    ['SCHEMA_PUSH', schemaPush],
    ['WEB_BUILD', webBuild],
    ['APP_BOOT', appBoot],
    ['READINESS', readiness],
    ['LIST', listTests],
    ['TEST', runTests],
    ['GUARD', runGuard],
  ];

  const shouldRun = (name: QaPhaseName): boolean =>
    failure === null || (name === 'GUARD' && failure.code === 'test_failed');

  const runMainPhases = (index: number): ResultAsync<void, never> => {
    const entry = mainPhases[index];
    if (entry === undefined) {
      return okAsync(undefined);
    }
    const [name, run] = entry;
    if (!shouldRun(name)) {
      return runMainPhases(index + 1);
    }
    if (deps.isInterrupted()) {
      recordFailure(interruptedFailure(name));
      return runMainPhases(index + 1);
    }
    return timed(name, run).andThen(() => runMainPhases(index + 1));
  };

  const collect = (): ResultAsync<void, QaFailure> => {
    const cwd = cwdOf();
    if (runDir !== null && cwd !== null) {
      const summary = extractQaSuiteMetadata({
        list: listReport,
        test: testReport,
        cwd,
        localPaths,
      });
      writeText(join(runDir, 'tests.json'), `${JSON.stringify(summary, null, 2)}\n`);
    }
    return okAsync(undefined);
  };

  const aliveDaemons = (): readonly QaDaemonHandle[] =>
    daemons.filter((daemon) => daemon.exitCode() === null);

  const waitForExit = (deadline: number): ResultAsync<void, never> =>
    aliveDaemons().length === 0 || deps.now() >= deadline
      ? okAsync(undefined)
      : deps.sleep(newDurationMs(TEARDOWN_POLL_MS)).andThen(() => waitForExit(deadline));

  const signalAlive = (signal: 'SIGTERM' | 'SIGKILL'): void => {
    aliveDaemons().forEach((daemon) => {
      deps.killProcessGroup({ pgid: daemon.pid, signal });
    });
  };

  const teardown = (): ResultAsync<void, QaFailure> => {
    signalAlive('SIGTERM');
    return waitForExit(deps.now() + deps.teardownGraceMs)
      .andThen(() => {
        if (aliveDaemons().length === 0) {
          return okAsync(undefined);
        }
        signalAlive('SIGKILL');
        return waitForExit(deps.now() + TEARDOWN_POLL_MS * 10);
      })
      .andThen(() => {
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
  };

  const buildReport = (): Result<QaRunReport, InternalError> => {
    const cwd = cwdOf();
    const tests =
      cwd === null
        ? EMPTY_TESTS
        : extractQaSuiteMetadata({ list: listReport, test: testReport, cwd, localPaths });
    const finalFailure: QaFailure | null = failure;
    const guardViolation = finalFailure?.category === 'guard_violation';
    const report = {
      schema: 'keel.qa.run/v1',
      command: 'keel qa run',
      ok: finalFailure === null,
      exitCode: finalFailure?.exitCode ?? 0,
      category: finalFailure?.category ?? 'ok',
      runId,
      git: { sha: gitSha, dirty: gitDirty },
      env: { webUrl: webUrl(), apiUrl: apiUrl(), databaseUrl: redactDatabaseUrl(databaseUrl) },
      phases,
      guard: {
        ok: !guardViolation,
        qaSha: args?.qaSha ?? null,
        protectedDiff: finalFailure?.protectedDiff ?? [],
        executedEqualsListed: guardSummary?.executedEqualsListed ?? false,
        allExpectedPassed: guardSummary?.allExpectedPassed ?? false,
        skipped: guardSummary?.skipped ?? tests.skipped,
      },
      tests,
      coverage: evaluateRunCoverage({
        cwd,
        testReport,
        extractFeatureMap: deps.extractFeatureMap,
        localPaths,
      }),
      error:
        finalFailure === null
          ? null
          : {
              phase: finalFailure.phase,
              code: finalFailure.code,
              message: finalFailure.message,
              ...(finalFailure.logPath === undefined ? {} : { logPath: finalFailure.logPath }),
            },
      teardown: { ok: teardownOk },
    };
    return validateZodSchema(QaRunReportSchema, report).mapErr(newInternalError);
  };

  return runMainPhases(0)
    .andThen(() => timed('COLLECT', collect))
    .andThen(() => timed('TEARDOWN', teardown))
    .andThen(() => {
      if (deps.isInterrupted()) {
        recordFailure(interruptedFailure('TEARDOWN'));
      }
      return buildReport().asyncAndThen((report) => {
        if (runDir !== null) {
          writeText(join(runDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
        }
        return okAsync(report);
      });
    });
};

export const runQa = (
  rawOptions: QaRunOptionsInput,
  rawDeps: QaRunDeps,
): ResultAsync<QaRunReport, InternalError> =>
  readQaLocalPaths(rawOptions.cwd, { homeDir: rawDeps.homeDir }).asyncAndThen((localPaths) =>
    runQaPhases(rawOptions, rawDeps, localPaths),
  );
