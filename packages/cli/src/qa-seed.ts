import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { type InternalError, newInternalError, validateZodSchema } from '@keel/runtime';
import { QA_RESET_PATH } from '@keel/runtime/qa-protocol';
import { errAsync, ok, okAsync, Result, ResultAsync } from 'neverthrow';
import { z } from 'zod';
import type { SeedScenario } from './featuremap.type.ts';
import {
  ProcessIdSchema,
  type QaFailure,
  QaHttpStatusSchema,
  type QaPhaseName,
  type QaUrl,
  QaUrlSchema,
} from './qa.type.ts';
import {
  createQaEnvSession,
  describeCause,
  interruptedFailure,
  readOutputHead,
  resolveQaDeps,
} from './qa-env.ts';
import type { QaEnvPhaseEntry, ResolvedQaDeps } from './qa-env.type.ts';
import { newQaFailure } from './qa-guard.ts';
import { readQaLocalPaths, redactLocalPaths } from './qa-redact.ts';
import type { QaLocalPaths } from './qa-redact.type.ts';
import {
  QA_SEED_SCHEMA_VERSION,
  type QaSeedHttpFetch,
  type QaSeedHttpRequest,
  type QaSeedHttpResponse,
  type QaSeedManifest,
  type QaSeedOptionsInput,
  QaSeedOptionsSchema,
  type QaSeedPassObservation,
  type QaSeedPassResult,
  type QaSeedPlan,
  type QaSeedReconciled,
  type QaSeedReport,
  QaSeedReportSchema,
  QaSeedRequestBodyTextSchema,
  QaSeedResponseBodyTextSchema,
  type QaSeedRunDeps,
  type QaSeedStep,
} from './qa-seed.type.ts';
import {
  newQaSeedPlan,
  newQaSeedSessionHeaders,
  parseQaSeedManifest,
  parseQaSeedPassObservation,
  reconcileQaSeedPasses,
  redactQaSeedSecrets,
} from './qa-seed-plan.ts';
import type { DirectoryPath } from './runner.type.ts';

const HTTP_REQUEST_TIMEOUT_MS = 30_000;

const QA_SEED_OUTPUT_FILE = 'qa-seed.json';

const LockPidSchema = z.object({ pid: ProcessIdSchema });

const newRequestBody = (text: string) => QaSeedRequestBodyTextSchema.parse(text);

const newResponseBody = (text: string) => QaSeedResponseBodyTextSchema.parse(text);

const isExistingDirectory = Result.fromThrowable(
  (path: string): boolean => statSync(path).isDirectory(),
  (cause) => cause,
);

const ensureDirectory = Result.fromThrowable(
  (path: string): void => {
    mkdirSync(path, { recursive: true });
  },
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

const renameFile = Result.fromThrowable(
  (from: string, to: string): void => {
    renameSync(from, to);
  },
  (cause) => cause,
);

const removeFile = Result.fromThrowable(
  (path: string): void => {
    rmSync(path, { force: true });
  },
  (cause) => cause,
);

const removeStaleSeedFile = (targetCwd: string): Result<void, QaFailure> =>
  removeFile(join(targetCwd, '.keel', QA_SEED_OUTPUT_FILE)).mapErr((cause) =>
    newQaFailure({
      category: 'infra_error',
      code: 'seed_output_write_failed',
      phase: 'PREFLIGHT',
      message: `前回の .keel/${QA_SEED_OUTPUT_FILE} を削除できません: ${describeCause(cause)}`,
    }),
  );

const treatUnreadableCwdAsMissing = (): null => null;

const resolveExistingDirectory = (path: string): string | null =>
  isExistingDirectory(path).match(
    (directory) => (directory ? path : null),
    treatUnreadableCwdAsMissing,
  );

const parseJsonText = Result.fromThrowable(
  (text: string): unknown => JSON.parse(text),
  (cause) => describeCause(cause),
);

const isLockHeldByOtherProcess = (cwd: string, deps: ResolvedQaDeps): boolean => {
  const lockPath = join(cwd, '.keel', 'qa.lock');
  if (!existsSync(lockPath)) {
    return false;
  }
  return readText(lockPath)
    .andThen((text) => parseJsonText(text))
    .andThen((raw) => validateZodSchema(LockPidSchema, raw).mapErr((error) => error.message))
    .match(
      ({ pid }) => deps.isProcessAlive(pid),
      () => true,
    );
};

const defaultHttpFetch: QaSeedHttpFetch = (
  request: QaSeedHttpRequest,
): ResultAsync<QaSeedHttpResponse, InternalError> =>
  ResultAsync.fromPromise(
    fetch(request.url, {
      method: request.method,
      headers: { ...request.headers },
      redirect: 'manual',
      signal: AbortSignal.timeout(HTTP_REQUEST_TIMEOUT_MS),
      ...(request.body === undefined ? {} : { body: request.body }),
    }),
    newInternalError,
  ).andThen((response) =>
    ResultAsync.fromPromise(response.text(), newInternalError).andThen((bodyText) =>
      validateZodSchema(QaHttpStatusSchema, response.status)
        .mapErr(newInternalError)
        .map(
          (status): QaSeedHttpResponse => ({
            status,
            contentType: response.headers.get('content-type'),
            bodyText: newResponseBody(bodyText),
          }),
        ),
    ),
  );

const shouldContinueOnSuccess = (_name: QaPhaseName, currentFailure: QaFailure | null): boolean =>
  currentFailure === null;

const buildTargetUrl = (params: {
  readonly apiUrl: string;
  readonly path: string;
}): Result<QaUrl, QaFailure> => {
  const base = params.apiUrl.replace(/\/+$/, '');
  const normalizedPath = params.path.startsWith('/') ? params.path : `/${params.path}`;
  return validateZodSchema(QaUrlSchema, `${base}${normalizedPath}`).mapErr((error) =>
    newQaFailure({
      category: 'infra_error',
      code: 'seed_request_failed',
      phase: 'OBSERVE',
      message: `API URL を組み立てられません (${normalizedPath}): ${error.message}`,
    }),
  );
};

export const parseQaSeedUsageErrorReport = (params: {
  readonly message: string;
  readonly cwd: string;
  readonly homeDir: DirectoryPath;
}): Result<QaSeedReport, InternalError> =>
  readQaLocalPaths(params.cwd, { homeDir: params.homeDir }).andThen((localPaths) =>
    validateZodSchema(QaSeedReportSchema, {
      schema: QA_SEED_SCHEMA_VERSION,
      command: 'keel qa seed',
      ok: false,
      exitCode: 2,
      category: 'usage_error',
      git: { sha: null, dirty: false },
      featureMap: null,
      manifests: {},
      observations: [],
      volatiles: [],
      error: {
        phase: 'PREFLIGHT',
        code: 'invalid_options',
        message: redactLocalPaths(params.message, localPaths),
      },
    }).mapErr(newInternalError),
  );

const runQaSeedPhases = (
  rawOptions: QaSeedOptionsInput,
  rawDeps: QaSeedRunDeps,
  localPaths: QaLocalPaths,
): ResultAsync<QaSeedReport, InternalError> => {
  const deps = resolveQaDeps(rawDeps);
  const httpFetch: QaSeedHttpFetch = rawDeps.httpFetch ?? defaultHttpFetch;
  const runId = deps.newRunId();
  const session = createQaEnvSession({
    mode: 'api',
    runId,
    runDirSubdir: 'qa-seed-runs',
    excludeKeelFromGitDirty: true,
    deps,
    localPaths,
    redactStepOutput: redactQaSeedSecrets,
  });

  let plan: QaSeedPlan | null = null;
  let reconciled: QaSeedReconciled | null = null;
  let lastWrittenJson: string | null = null;

  const preflight = (): ResultAsync<void, QaFailure> =>
    validateZodSchema(QaSeedOptionsSchema, rawOptions)
      .mapErr((error) =>
        newQaFailure({
          category: 'usage_error',
          code: 'invalid_options',
          phase: 'PREFLIGHT',
          message: error.message,
        }),
      )
      .asyncAndThen((validated) =>
        session
          .preparePreflight({
            cwd: validated.cwd,
            afterLock: () =>
              removeStaleSeedFile(validated.cwd).asyncAndThen(() => okAsync(undefined)),
          })
          .andThen(() =>
            deps.extractFeatureMap(validated.cwd).match<ResultAsync<void, QaFailure>>(
              (featureMap) => {
                plan = newQaSeedPlan(featureMap);
                return okAsync(undefined);
              },
              (error) =>
                errAsync(
                  newQaFailure({
                    category: 'app_setup_error',
                    code: 'featuremap_extract_failed',
                    phase: 'PREFLIGHT',
                    message: `Feature Map を抽出できません: ${error.kind === 'Internal' ? describeCause(error.cause) : error.message}`,
                  }),
                ),
            ),
          ),
      );

  const resetScenario = (scenario: SeedScenario): ResultAsync<QaSeedManifest, QaFailure> =>
    buildTargetUrl({ apiUrl: session.state().apiUrl, path: QA_RESET_PATH })
      .asyncAndThen((url) =>
        httpFetch({
          method: 'POST',
          url,
          headers: { 'content-type': 'application/json' },
          body: newRequestBody(JSON.stringify({ scenario })),
        }).mapErr((error) =>
          newQaFailure({
            category: 'infra_error',
            code: 'seed_request_failed',
            phase: 'OBSERVE',
            message: `シナリオ ${scenario} の ${QA_RESET_PATH} への接続に失敗しました: ${describeCause(error.cause)}`,
          }),
        ),
      )
      .andThen((response) => {
        if (response.status < 200 || response.status > 299) {
          return errAsync(
            newQaFailure({
              category: 'app_setup_error',
              code: 'seed_reset_failed',
              phase: 'OBSERVE',
              message: `シナリオ ${scenario} の ${QA_RESET_PATH} が HTTP ${response.status} で失敗しました: ${readOutputHead(redactQaSeedSecrets(response.bodyText), localPaths)}`,
            }),
          );
        }
        return parseJsonText(response.bodyText)
          .mapErr(() =>
            newQaFailure({
              category: 'app_setup_error',
              code: 'seed_reset_failed',
              phase: 'OBSERVE',
              message: `シナリオ ${scenario} の ${QA_RESET_PATH} 応答 (${Buffer.byteLength(response.bodyText, 'utf8')} バイト) を JSON として解釈できません`,
            }),
          )
          .andThen((raw) => parseQaSeedManifest({ raw, expectedScenario: scenario, localPaths }))
          .asyncAndThen((manifest) => okAsync(manifest));
      });

  const observeStep = (
    step: QaSeedStep,
  ): ResultAsync<
    { readonly manifest: QaSeedManifest; readonly observation: QaSeedPassObservation },
    QaFailure
  > => {
    if (deps.isInterrupted()) {
      return errAsync(interruptedFailure('OBSERVE'));
    }
    return resetScenario(step.scenario).andThen((manifest) =>
      buildTargetUrl({ apiUrl: session.state().apiUrl, path: step.path })
        .asyncAndThen((url) =>
          httpFetch({
            method: 'GET',
            url,
            headers: newQaSeedSessionHeaders({ manifest, tenant: step.tenant, role: step.role }),
          }).mapErr((error) =>
            newQaFailure({
              category: 'infra_error',
              code: 'seed_request_failed',
              phase: 'OBSERVE',
              message: `${step.scenario}/${step.tenant}/${step.role} ${step.method} ${step.path} への接続に失敗しました: ${describeCause(error.cause)}`,
            }),
          ),
        )
        .andThen((response) =>
          parseQaSeedPassObservation({
            step,
            status: response.status,
            ...(response.contentType === undefined ? {} : { contentType: response.contentType }),
            bodyText: response.bodyText,
            localPaths,
          })
            .map((observation) => ({ manifest, observation }))
            .asyncAndThen((result) => okAsync(result)),
        ),
    );
  };

  const runScenariosOnlyPass = (
    scenarios: readonly SeedScenario[],
  ): ResultAsync<QaSeedPassResult, QaFailure> => {
    const manifestEntries: [SeedScenario, QaSeedManifest][] = [];
    const runAt = (index: number): ResultAsync<QaSeedPassResult, QaFailure> => {
      const scenario = scenarios[index];
      if (scenario === undefined) {
        return okAsync({
          manifests: Object.fromEntries(manifestEntries),
          observations: [],
        });
      }
      if (deps.isInterrupted()) {
        return errAsync(interruptedFailure('OBSERVE'));
      }
      return resetScenario(scenario).andThen((manifest) => {
        manifestEntries.push([scenario, manifest]);
        return runAt(index + 1);
      });
    };
    return runAt(0);
  };

  const runStepsPass = (steps: readonly QaSeedStep[]): ResultAsync<QaSeedPassResult, QaFailure> => {
    const manifestsByScenario = new Map<SeedScenario, QaSeedManifest>();
    const observations: QaSeedPassObservation[] = [];
    const runAt = (index: number): ResultAsync<QaSeedPassResult, QaFailure> => {
      const step = steps[index];
      if (step === undefined) {
        return okAsync({
          manifests: Object.fromEntries(manifestsByScenario.entries()),
          observations,
        });
      }
      return observeStep(step).andThen(({ manifest, observation }) => {
        if (!manifestsByScenario.has(step.scenario)) {
          manifestsByScenario.set(step.scenario, manifest);
        }
        observations.push(observation);
        return runAt(index + 1);
      });
    };
    return runAt(0);
  };

  const runSinglePass = (currentPlan: QaSeedPlan): ResultAsync<QaSeedPassResult, QaFailure> =>
    currentPlan.steps.length === 0
      ? runScenariosOnlyPass(currentPlan.featureMap.scenarios)
      : runStepsPass(currentPlan.steps);

  const observe = (): ResultAsync<void, QaFailure> => {
    const currentPlan = plan;
    if (currentPlan === null) {
      return errAsync(
        newQaFailure({
          category: 'app_setup_error',
          code: 'featuremap_extract_failed',
          phase: 'OBSERVE',
          message: '観測計画が未作成です',
        }),
      );
    }
    return runSinglePass(currentPlan)
      .andThen((first) => {
        const secondRunId = deps.newRunId();
        return session
          .restartApi(secondRunId)
          .andThen(() => runSinglePass(currentPlan))
          .map((second) => ({ first, second, secondRunId }));
      })
      .andThen(({ first, second, secondRunId }) =>
        reconcileQaSeedPasses({ first, second, runId, secondRunId }).asyncAndThen((merged) => {
          reconciled = merged;
          return okAsync(undefined);
        }),
      );
  };

  const buildReport = (): Result<QaSeedReport, InternalError> => {
    const envState = session.state();
    const finalFailure = envState.failure;
    const currentPlan = plan;
    const currentReconciled = reconciled;
    const rawReport =
      finalFailure === null && currentReconciled !== null && currentPlan !== null
        ? {
            schema: QA_SEED_SCHEMA_VERSION,
            command: 'keel qa seed',
            ok: true,
            exitCode: 0,
            category: 'ok',
            git: envState.git,
            featureMap: currentPlan.featureMap,
            manifests: currentReconciled.manifests,
            observations: currentReconciled.observations,
            volatiles: currentReconciled.volatiles,
            error: null,
          }
        : {
            schema: QA_SEED_SCHEMA_VERSION,
            command: 'keel qa seed',
            ok: false,
            exitCode: finalFailure?.exitCode ?? 3,
            category: finalFailure?.category ?? 'infra_error',
            git: envState.git,
            featureMap: currentPlan?.featureMap ?? null,
            manifests: {},
            observations: [],
            volatiles: [],
            error:
              finalFailure === null
                ? {
                    phase: 'OBSERVE',
                    code: 'internal_error',
                    message: '観測結果を生成できませんでした',
                  }
                : {
                    phase: finalFailure.phase,
                    code: finalFailure.code,
                    message: redactQaSeedSecrets(finalFailure.message),
                    ...(finalFailure.logPath === undefined
                      ? {}
                      : { logPath: finalFailure.logPath }),
                  },
          };
    return validateZodSchema(QaSeedReportSchema, rawReport).mapErr(newInternalError);
  };

  const writeAtomicSeedFile = (
    targetCwd: string,
    report: QaSeedReport,
  ): Result<string, QaFailure> => {
    const keelDir = join(targetCwd, '.keel');
    const outputPath = join(keelDir, QA_SEED_OUTPUT_FILE);
    const tempPath = join(keelDir, `.${QA_SEED_OUTPUT_FILE}.${runId}.tmp`);
    const content = `${JSON.stringify(report, null, 2)}\n`;
    return ensureDirectory(keelDir)
      .andThen(() => writeText(tempPath, content))
      .andThen(() => renameFile(tempPath, outputPath))
      .map(() => content)
      .mapErr((cause) => {
        const tempCleanupDetail = removeFile(tempPath).match(
          () => '',
          (cleanupCause) => ` (一時ファイル削除失敗: ${describeCause(cleanupCause)})`,
        );
        return newQaFailure({
          category: 'infra_error',
          code: 'seed_output_write_failed',
          phase: 'COLLECT',
          message: `.keel/${QA_SEED_OUTPUT_FILE} を書き込めません: ${describeCause(cause)}${tempCleanupDetail}`,
        });
      });
  };

  const writeSeedFile = (report: QaSeedReport): Result<void, QaFailure> => {
    const envState = session.state();
    if (!envState.lockAcquired || envState.cwd === null) {
      return ok(undefined);
    }
    return writeAtomicSeedFile(envState.cwd, report).map((written) => {
      lastWrittenJson = written;
    });
  };

  const collect = (): ResultAsync<void, QaFailure> => {
    const envState = session.state();
    if (!envState.lockAcquired || envState.cwd === null) {
      return okAsync(undefined);
    }
    return buildReport()
      .mapErr((error) =>
        newQaFailure({
          category: 'infra_error',
          code: 'internal_error',
          phase: 'COLLECT',
          message: `レポートの構築に失敗しました: ${describeCause(error.cause)}`,
        }),
      )
      .andThen(writeSeedFile)
      .asyncAndThen(() => okAsync(undefined));
  };

  const persistFinalReport = (report: QaSeedReport): Result<QaSeedReport, InternalError> => {
    const envState = session.state();
    const serialized = `${JSON.stringify(report, null, 2)}\n`;
    if (envState.lockAcquired && envState.cwd !== null) {
      if (serialized === lastWrittenJson) {
        return ok(report);
      }
      const targetCwd = envState.cwd;
      return writeAtomicSeedFile(targetCwd, report).match(
        (written) => {
          lastWrittenJson = written;
          return ok(report);
        },
        (writeFailure) => {
          const cleanupDetail = removeFile(join(targetCwd, '.keel', QA_SEED_OUTPUT_FILE)).match(
            () => '',
            (cleanupCause) => ` (旧ファイル削除失敗: ${describeCause(cleanupCause)})`,
          );
          session.recordFailure({
            ...writeFailure,
            message: `${writeFailure.message}${cleanupDetail}`,
          });
          return buildReport();
        },
      );
    }
    if (report.ok || report.error.code === 'lane_busy') {
      return ok(report);
    }
    const candidateCwd = envState.cwd ?? resolveExistingDirectory(rawOptions.cwd);
    if (candidateCwd === null || isLockHeldByOtherProcess(candidateCwd, deps)) {
      return ok(report);
    }
    const outputPath = join(candidateCwd, '.keel', QA_SEED_OUTPUT_FILE);
    if (!existsSync(outputPath)) {
      return ok(report);
    }
    return writeAtomicSeedFile(candidateCwd, report).match(
      (written) => {
        lastWrittenJson = written;
        return ok(report);
      },
      (writeFailure) => {
        const cleanupDetail = removeFile(outputPath).match(
          () => '',
          (cleanupCause) => ` (旧ファイル削除失敗: ${describeCause(cleanupCause)})`,
        );
        session.recordFailure({
          ...writeFailure,
          message: `${writeFailure.message}${cleanupDetail}`,
        });
        return buildReport();
      },
    );
  };

  const mainPhases: readonly QaEnvPhaseEntry[] = [
    ['PREFLIGHT', preflight],
    ['DB_PREPARE', session.dbPrepare],
    ['SCHEMA_PUSH', session.schemaPush],
    ['APP_BOOT', session.appBoot],
    ['READINESS', session.readiness],
    ['OBSERVE', observe],
  ];

  return session
    .runPhases(mainPhases, shouldContinueOnSuccess)
    .andThen(() => session.timed('COLLECT', collect))
    .andThen(() => session.timed('TEARDOWN', session.teardown))
    .andThen(() => {
      if (deps.isInterrupted()) {
        session.recordFailure(interruptedFailure('TEARDOWN'));
      }
      return buildReport()
        .andThen(persistFinalReport)
        .asyncAndThen((report) => okAsync(report));
    });
};

export const runQaSeed = (
  rawOptions: QaSeedOptionsInput,
  rawDeps: QaSeedRunDeps,
): ResultAsync<QaSeedReport, InternalError> =>
  readQaLocalPaths(rawOptions.cwd, { homeDir: rawDeps.homeDir }).asyncAndThen((localPaths) =>
    runQaSeedPhases(rawOptions, rawDeps, localPaths),
  );
