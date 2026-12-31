import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type InternalError, newInternalError, validateZodSchema } from '@keel/runtime';
import { QA_RESET_PATH } from '@keel/runtime/qa-protocol';
import { errAsync, ok, okAsync, Result, ResultAsync } from 'neverthrow';
import type { SeedScenario } from './featuremap.type.ts';
import {
  type QaFailure,
  QaHttpStatusSchema,
  type QaPhaseName,
  type QaUrl,
  QaUrlSchema,
} from './qa.type.ts';
import { createQaEnvSession, describeCause, interruptedFailure, resolveQaDeps } from './qa-env.ts';
import type { QaEnvPhaseEntry } from './qa-env.type.ts';
import { newQaFailure } from './qa-guard.ts';
import { readQaLocalPaths, redactLocalPaths } from './qa-redact.ts';
import type { QaLocalPaths } from './qa-redact.type.ts';
import {
  QA_SEED_SCHEMA_VERSION,
  type QaSeedHttpFetch,
  type QaSeedHttpRequest,
  type QaSeedHttpResponse,
  type QaSeedManifest,
  type QaSeedObservation,
  type QaSeedOptionsInput,
  QaSeedOptionsSchema,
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
  reconcileQaSeedPasses,
  summarizeQaSeedResponse,
} from './qa-seed-plan.ts';
import type { DirectoryPath } from './runner.type.ts';

const HTTP_REQUEST_TIMEOUT_MS = 30_000;

const QA_SEED_OUTPUT_FILE = 'qa-seed.json';

const newRequestBody = (text: string) => QaSeedRequestBodyTextSchema.parse(text);

const newResponseBody = (text: string) => QaSeedResponseBodyTextSchema.parse(text);

const ensureDirectory = Result.fromThrowable(
  (path: string): void => {
    mkdirSync(path, { recursive: true });
  },
  (cause) => cause,
);

const writeText = Result.fromThrowable(
  (path: string, content: string): void => {
    writeFileSync(path, content, 'utf8');
  },
  (cause) => cause,
);

const parseJsonText = Result.fromThrowable(
  (text: string): unknown => JSON.parse(text),
  (cause) => describeCause(cause),
);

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
        .map((status): QaSeedHttpResponse => ({ status, bodyText: newResponseBody(bodyText) })),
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
    deps,
    localPaths,
  });

  let plan: QaSeedPlan | null = null;
  let reconciled: QaSeedReconciled | null = null;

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
        session.preparePreflight({ cwd: validated.cwd }).andThen(() =>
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
              message: `シナリオ ${scenario} の ${QA_RESET_PATH} が HTTP ${response.status} で失敗しました: ${redactLocalPaths(response.bodyText.slice(0, 500), localPaths)}`,
            }),
          );
        }
        return parseJsonText(response.bodyText)
          .mapErr((detail) =>
            newQaFailure({
              category: 'app_setup_error',
              code: 'seed_reset_failed',
              phase: 'OBSERVE',
              message: `シナリオ ${scenario} の ${QA_RESET_PATH} 応答を JSON として解釈できません: ${detail}`,
            }),
          )
          .andThen((raw) => parseQaSeedManifest({ raw, expectedScenario: scenario, localPaths }))
          .asyncAndThen((manifest) => okAsync(manifest));
      });

  const observeStep = (
    step: QaSeedStep,
  ): ResultAsync<
    { readonly manifest: QaSeedManifest; readonly observation: QaSeedObservation },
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
          summarizeQaSeedResponse({
            step,
            status: response.status,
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
    const observations: QaSeedObservation[] = [];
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
      .andThen((first) => runSinglePass(currentPlan).map((second) => ({ first, second })))
      .andThen(({ first, second }) =>
        reconcileQaSeedPasses({ first, second, runId }).asyncAndThen((merged) => {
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
                    message: finalFailure.message,
                    ...(finalFailure.logPath === undefined
                      ? {}
                      : { logPath: finalFailure.logPath }),
                  },
          };
    return validateZodSchema(QaSeedReportSchema, rawReport).mapErr(newInternalError);
  };

  const writeSeedFile = (report: QaSeedReport): Result<void, QaFailure> => {
    const envState = session.state();
    if (!envState.lockAcquired || envState.cwd === null) {
      return ok(undefined);
    }
    const keelDir = join(envState.cwd, '.keel');
    const outputPath = join(keelDir, QA_SEED_OUTPUT_FILE);
    return ensureDirectory(keelDir)
      .andThen(() => writeText(outputPath, `${JSON.stringify(report, null, 2)}\n`))
      .mapErr((cause) =>
        newQaFailure({
          category: 'infra_error',
          code: 'seed_output_write_failed',
          phase: 'COLLECT',
          message: `.keel/${QA_SEED_OUTPUT_FILE} を書き込めません: ${describeCause(cause)}`,
        }),
      );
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
      return buildReport().asyncAndThen((report) => {
        const envState = session.state();
        if (envState.lockAcquired && envState.cwd !== null && !report.ok) {
          const outputPath = join(envState.cwd, '.keel', QA_SEED_OUTPUT_FILE);
          writeText(outputPath, `${JSON.stringify(report, null, 2)}\n`);
        }
        return okAsync(report);
      });
    });
};

export const runQaSeed = (
  rawOptions: QaSeedOptionsInput,
  rawDeps: QaSeedRunDeps,
): ResultAsync<QaSeedReport, InternalError> =>
  readQaLocalPaths(rawOptions.cwd, { homeDir: rawDeps.homeDir }).asyncAndThen((localPaths) =>
    runQaSeedPhases(rawOptions, rawDeps, localPaths),
  );
