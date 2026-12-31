import { readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  type InternalError,
  type InvalidArgumentError,
  newInternalError,
  validateZodSchema,
} from '@keel/runtime';
import { err, errAsync, ok, okAsync, Result, type ResultAsync } from 'neverthrow';
import {
  type KeelE2ePackageManifest,
  KeelE2ePackageManifestSchema,
  type QaCoverageUnavailableMessage,
  QaCoverageUnavailableMessageSchema,
  type QaExtractFeatureMap,
  type QaFailure,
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
  type QaTestsReport,
} from './qa.type.ts';
import {
  createQaEnvSession,
  DEFAULT_API_PORT,
  DEFAULT_DATABASE_URL,
  DEFAULT_WEB_PORT,
  describeCause,
  internalStepFailure,
  interruptedFailure,
  newCommandArgs,
  QA_HOST,
  readOutputHead,
  readOutputTail,
  resolveQaDeps,
} from './qa-env.ts';
import { type QaEnvPhaseEntry, QaStepNameSchema } from './qa-env.type.ts';
import {
  extractQaSuiteMetadata,
  newQaFailure,
  parsePlaywrightJsonReport,
  redactDatabaseUrl,
  validateQaRunArgs,
  verifyPostRunGuard,
  verifyQaShaGuards,
} from './qa-guard.ts';
import { evaluateQaCoverage, extractQaObservedCalls, newQaObligations } from './qa-plan.ts';
import { readQaLocalPaths, redactLocalPaths } from './qa-redact.ts';
import type { QaLocalPaths } from './qa-redact.type.ts';
import { openQaRunDir } from './qa-run-store.ts';
import { QA_E2E_ROOT } from './qa-suite-path.ts';
import { CommandNameSchema, type DirectoryPath, DurationMsSchema } from './runner.type.ts';

const TEST_TIMEOUT_MS = DurationMsSchema.parse(3_600_000);
const STEP_PLAYWRIGHT_LIST = QaStepNameSchema.parse('playwright-list');
const STEP_PLAYWRIGHT_TEST = QaStepNameSchema.parse('playwright-test');
const CMD_PNPM = CommandNameSchema.parse('pnpm');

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

const parseJsonText = Result.fromThrowable(
  (text: string): unknown => JSON.parse(text),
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

const resolveRealPath = Result.fromThrowable(
  (path: string): string => realpathSync(path),
  (cause) => cause,
);

const isExistingFile = Result.fromThrowable(
  (path: string): boolean => statSync(path).isFile(),
  (cause) => cause,
);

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

const shouldRunQaPhase = (name: QaPhaseName, currentFailure: QaFailure | null): boolean =>
  currentFailure === null || (name === 'GUARD' && currentFailure.code === 'test_failed');

const runQaPhases = (
  rawOptions: QaRunOptionsInput,
  rawDeps: QaRunDeps,
  localPaths: QaLocalPaths,
): ResultAsync<QaRunReport, InternalError> => {
  const deps = resolveQaDeps(rawDeps);
  const runId: QaRunId = deps.newRunId();
  const validatedArgs = validateQaRunArgs(rawOptions);
  const session = createQaEnvSession({
    mode: 'full',
    runId,
    runDirSubdir: 'qa-runs',
    openRunDir: (git) =>
      validatedArgs.asyncAndThen((validated) =>
        openQaRunDir({ args: validated, runId, git }, { ...deps, homeDir: rawDeps.homeDir }),
      ),
    deps,
    localPaths,
  });
  let args: QaRunArgs | null = null;
  let listReport: QaPlaywrightReport | null = null;
  let testReport: QaPlaywrightReport | null = null;
  let guardSummary: QaPostRunGuardSummary | null = null;

  const preflight = (): ResultAsync<void, QaFailure> =>
    validatedArgs.asyncAndThen((validated) =>
      session.preparePreflight({
        cwd: validated.cwd,
        onConfigured: () => {
          args = validated;
        },
        afterLock: () =>
          validated.qaSha === null
            ? okAsync(undefined)
            : verifyQaShaGuards(
                { cwd: validated.cwd, qaSha: validated.qaSha },
                { exec: deps.exec },
              ).map(() => undefined),
      }),
    );

  const playwrightArgs = (mode: 'list' | 'test'): Result<readonly string[], QaFailure> => {
    const { cwd, runDir, webUrl } = session.state();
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
            baseUrl: webUrl,
            testDir: join(cwd, QA_E2E_ROOT),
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

  const playwrightEnv = () => {
    const { webUrl, apiUrl } = session.state();
    return {
      KEEL_ENV: 'qa',
      KEEL_WEB_URL: webUrl,
      KEEL_API_URL: apiUrl,
      KEEL_QA_RUN_ID: runId,
      TZ: 'UTC',
    };
  };

  const listTests = (): ResultAsync<void, QaFailure> =>
    playwrightArgs('list')
      .asyncAndThen((commandArgs) =>
        session
          .runStep({
            name: STEP_PLAYWRIGHT_LIST,
            command: CMD_PNPM,
            args: newCommandArgs(commandArgs),
            env: playwrightEnv(),
          })
          .mapErr(internalStepFailure('LIST', 'playwright_list_failed')),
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
        session
          .runStep({
            name: STEP_PLAYWRIGHT_TEST,
            command: CMD_PNPM,
            args: newCommandArgs(commandArgs),
            env: playwrightEnv(),
            timeoutMs: TEST_TIMEOUT_MS,
          })
          .mapErr(internalStepFailure('TEST', 'playwright_report_invalid')),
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
            const { cwd } = session.state();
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
    const { cwd } = session.state();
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

  const mainPhases: readonly QaEnvPhaseEntry[] = [
    ['PREFLIGHT', preflight],
    ['DB_PREPARE', session.dbPrepare],
    ['SCHEMA_PUSH', session.schemaPush],
    ['WEB_BUILD', session.webBuild],
    ['APP_BOOT', session.appBoot],
    ['READINESS', session.readiness],
    ['LIST', listTests],
    ['TEST', runTests],
    ['GUARD', runGuard],
  ];

  const collect = (): ResultAsync<void, QaFailure> => {
    const { cwd, runDir } = session.state();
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

  const buildReport = (): Result<QaRunReport, InternalError> => {
    const envState = session.state();
    const { cwd } = envState;
    const tests =
      cwd === null
        ? EMPTY_TESTS
        : extractQaSuiteMetadata({ list: listReport, test: testReport, cwd, localPaths });
    const finalFailure = envState.failure;
    const guardViolation = finalFailure?.category === 'guard_violation';
    const report = {
      schema: 'keel.qa.run/v1',
      command: 'keel qa run',
      ok: finalFailure === null,
      exitCode: finalFailure?.exitCode ?? 0,
      category: finalFailure?.category ?? 'ok',
      runId,
      git: envState.git,
      env: {
        webUrl: envState.webUrl,
        apiUrl: envState.apiUrl,
        databaseUrl: redactDatabaseUrl(envState.databaseUrl),
      },
      phases: envState.phases,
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
      teardown: { ok: envState.teardownOk },
    };
    return validateZodSchema(QaRunReportSchema, report).mapErr(newInternalError);
  };

  return session
    .runPhases(mainPhases, shouldRunQaPhase)
    .andThen(() => session.timed('COLLECT', collect))
    .andThen(() => session.timed('TEARDOWN', session.teardown))
    .andThen(() => {
      if (deps.isInterrupted()) {
        session.recordFailure(interruptedFailure('TEARDOWN'));
      }
      return buildReport().asyncAndThen((report) => {
        const { runDir } = session.state();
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
