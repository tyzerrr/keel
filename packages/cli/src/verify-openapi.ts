import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type InvalidArgumentError,
  newInternalError,
  newInvalidArgumentError,
  newNotFoundError,
  validateZodSchema,
} from '@keel/runtime';
import { err, ok, okAsync, Result, type ResultAsync } from 'neverthrow';
import { type FeatureApiEndpoint, FeatureMapSchema } from './featuremap.type.ts';
import { parseExecParams } from './runner.ts';
import type { CheckResult, DirectoryPath, ExecRunner } from './runner.type.ts';
import {
  type OpenApiDocument,
  OpenApiDocumentSchema,
  type OpenApiEndpoint,
  type OpenApiFailureKind,
  type OpenApiPathItem,
  PackageJsonScriptsSchema,
  type PackageScriptsError,
  type ScriptCommand,
  type SkippedApplicability,
  SkipReasonSchema,
  type VerifyCheckApplicability,
  type VerifyCheckResult,
  VerifyCheckResultSchema,
  type VerifyError,
} from './verify.type.ts';
import { describeOpenApiAccessDrift } from './verify-openapi-access.ts';

const OPENAPI_CHECK = 'openapi';
const API_DIR = 'apps/api';
const API_PACKAGE_JSON = `${API_DIR}/package.json`;
const OPENAPI_SCRIPT_NAME = 'openapi:print';
const OPENAPI_FILE = 'openapi.json';
const OPENAPI_GENERATE_COMMAND = 'pnpm --silent --dir apps/api run openapi:print > openapi.json';
const FEATURE_MAP_FILE = 'featuremap.json';
const FEATURE_MAP_GENERATE_COMMAND = 'keel featuremap --out featuremap.json';
const DRIFT_EXIT_CODE = 1;
const SETUP_FAILURE_EXIT_CODE = 2;
const OPENAPI_IGNORED_PATH_PREFIX = '/__qa/';
const OPENAPI_IGNORED_PATHS: ReadonlySet<string> = new Set(['/doc']);

const OPENAPI_OPERATION_KEYS = [
  'get',
  'post',
  'put',
  'patch',
  'delete',
  'options',
  'head',
  'trace',
] satisfies readonly (keyof OpenApiPathItem)[];

const APPLICABLE: VerifyCheckApplicability = { kind: 'applicable' };

const compareStrings = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

const newSortedUnique = (values: readonly string[]): readonly string[] =>
  [...new Set(values)].toSorted(compareStrings);

const describeCause = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

const readTextFile = Result.fromThrowable(
  (filePath: string): string => readFileSync(filePath, 'utf8'),
  (cause) => newInternalError(cause),
);

const parseJsonText = Result.fromThrowable(
  (text: string): unknown => JSON.parse(text),
  (cause) => newInternalError(cause),
);

const readJsonFile = (filePath: string) => readTextFile(filePath).andThen(parseJsonText);

const readApiScripts = (
  cwd: DirectoryPath,
): Result<Readonly<Record<string, ScriptCommand>>, PackageScriptsError> => {
  const pkgPath = join(cwd, API_PACKAGE_JSON);
  return existsSync(pkgPath)
    ? readJsonFile(pkgPath)
        .andThen((raw) => validateZodSchema(PackageJsonScriptsSchema, raw))
        .map((parsed) => parsed.scripts ?? {})
    : err(newNotFoundError(`${API_PACKAGE_JSON} が見つかりません`));
};

const requireOpenApiPrintScript = (
  cwd: DirectoryPath,
): Result<ScriptCommand, PackageScriptsError> =>
  readApiScripts(cwd).andThen((scripts) => {
    const script = scripts[OPENAPI_SCRIPT_NAME];
    return script === undefined
      ? err(
          newNotFoundError(
            `${API_PACKAGE_JSON} に ${OPENAPI_SCRIPT_NAME} スクリプトが定義されていません`,
          ),
        )
      : ok(script);
  });

const describeScriptsError = (error: PackageScriptsError): string =>
  error.kind === 'Internal'
    ? `${API_PACKAGE_JSON} を読み込めません: ${describeCause(error.cause)}`
    : `${API_PACKAGE_JSON}: ${error.message}`;

const newSkippedApplicability = (
  reason: string,
): Result<SkippedApplicability, InvalidArgumentError> =>
  validateZodSchema(SkipReasonSchema, reason).map((parsed) => ({
    kind: 'skipped',
    reason: parsed,
  }));

const evaluateOpenApiApplicability = (
  cwd: DirectoryPath,
): Result<VerifyCheckApplicability, InvalidArgumentError> =>
  existsSync(join(cwd, API_DIR))
    ? ok(APPLICABLE)
    : newSkippedApplicability(`${API_DIR} ディレクトリが存在しないため対象外です`);

const newSkippedCheck = (
  applicability: SkippedApplicability,
): Result<VerifyCheckResult, InvalidArgumentError> =>
  validateZodSchema(VerifyCheckResultSchema, {
    status: 'skipped',
    name: OPENAPI_CHECK,
    ok: true,
    skipped: true,
    reason: applicability.reason,
    durationMs: 0,
    exitCode: 0,
    stdout: '',
    stderr: '',
  });

const newFailedCheck = (params: {
  readonly failureKind: OpenApiFailureKind;
  readonly exitCode: number;
  readonly durationMs: number;
  readonly stdout: string;
  readonly stderr: string;
}): Result<VerifyCheckResult, InvalidArgumentError> =>
  validateZodSchema(VerifyCheckResultSchema, {
    status: 'failed',
    name: OPENAPI_CHECK,
    ok: false,
    ...params,
  });

const parseVerifyCheckResult = (
  check: CheckResult,
): Result<VerifyCheckResult, InvalidArgumentError> =>
  validateZodSchema(VerifyCheckResultSchema, check);

const liftCheck = (
  check: Result<VerifyCheckResult, VerifyError>,
): ResultAsync<VerifyCheckResult, VerifyError> => check.asyncAndThen((value) => okAsync(value));

const isComparedOpenApiPath = (path: string): boolean =>
  !path.startsWith(OPENAPI_IGNORED_PATH_PREFIX) && !OPENAPI_IGNORED_PATHS.has(path);

const newEndpointKey = (endpoint: OpenApiEndpoint): string =>
  `${endpoint.method.toUpperCase()} ${endpoint.path}`;

const extractDocumentEndpoints = (doc: OpenApiDocument): readonly string[] =>
  newSortedUnique(
    Object.entries(doc.paths)
      .filter(([path]) => isComparedOpenApiPath(path))
      .flatMap(([path, pathItem]) =>
        OPENAPI_OPERATION_KEYS.filter((method) => pathItem[method] !== undefined).map(
          (method) => `${method.toUpperCase()} ${path}`,
        ),
      ),
  );

const readFeatureMapApis = (
  cwd: DirectoryPath,
): Result<readonly FeatureApiEndpoint[], InvalidArgumentError> =>
  readJsonFile(join(cwd, FEATURE_MAP_FILE))
    .mapErr((error) =>
      newInvalidArgumentError(
        `${FEATURE_MAP_FILE} を JSON として読み込めません (${describeCause(error.cause)})。${FEATURE_MAP_GENERATE_COMMAND} を実行して再生成してください。`,
      ),
    )
    .andThen((raw) =>
      validateZodSchema(FeatureMapSchema, raw).mapErr((error) =>
        newInvalidArgumentError(
          `${FEATURE_MAP_FILE} の形式が不正です (${error.message})。${FEATURE_MAP_GENERATE_COMMAND} を実行して再生成してください。`,
        ),
      ),
    )
    .map((featureMap) => featureMap.allApis);

const describeEndpointDrift = (
  featureMapEndpoints: readonly string[],
  openApiEndpoints: readonly string[],
): readonly string[] => {
  const featureMapSet: ReadonlySet<string> = new Set(featureMapEndpoints);
  const openApiSet: ReadonlySet<string> = new Set(openApiEndpoints);
  const missingInOpenApi = featureMapEndpoints.filter((endpoint) => !openApiSet.has(endpoint));
  const extraInOpenApi = openApiEndpoints.filter((endpoint) => !featureMapSet.has(endpoint));
  return [
    ...missingInOpenApi.map((endpoint) => `- OpenAPI に未登録: ${endpoint}`),
    ...extraInOpenApi.map((endpoint) => `- ${FEATURE_MAP_FILE} に未登録: ${endpoint}`),
  ];
};

const verifyCommittedOpenApiFile = (
  cwd: DirectoryPath,
  check: VerifyCheckResult,
): Result<VerifyCheckResult, VerifyError> => {
  const openApiPath = join(cwd, OPENAPI_FILE);
  if (!existsSync(openApiPath)) {
    return newFailedCheck({
      failureKind: 'openapi_file_missing',
      exitCode: SETUP_FAILURE_EXIT_CODE,
      durationMs: check.durationMs,
      stdout: check.stdout,
      stderr: `${OPENAPI_FILE} が見つかりません。${OPENAPI_GENERATE_COMMAND} を実行して生成し、コミットしてください。`,
    });
  }
  return readTextFile(openApiPath).match(
    (storedContent) =>
      storedContent === `${check.stdout}\n`
        ? ok(check)
        : newFailedCheck({
            failureKind: 'openapi_file_drifted',
            exitCode: DRIFT_EXIT_CODE,
            durationMs: check.durationMs,
            stdout: check.stdout,
            stderr: `${OPENAPI_FILE} が最新の OpenAPI 文書と一致しません。${OPENAPI_GENERATE_COMMAND} を実行して更新してください。`,
          }),
    (error) =>
      newFailedCheck({
        failureKind: 'openapi_file_unreadable',
        exitCode: SETUP_FAILURE_EXIT_CODE,
        durationMs: check.durationMs,
        stdout: check.stdout,
        stderr: `${OPENAPI_FILE} を読み込めません (${describeCause(error.cause)})。${OPENAPI_GENERATE_COMMAND} を実行して再生成してください。`,
      }),
  );
};

const verifyFeatureMapAndCommittedFile = (
  cwd: DirectoryPath,
  check: VerifyCheckResult,
  doc: OpenApiDocument,
): Result<VerifyCheckResult, VerifyError> => {
  if (!existsSync(join(cwd, FEATURE_MAP_FILE))) {
    return newFailedCheck({
      failureKind: 'openapi_featuremap_missing',
      exitCode: SETUP_FAILURE_EXIT_CODE,
      durationMs: check.durationMs,
      stdout: check.stdout,
      stderr: `${FEATURE_MAP_FILE} が見つからないため OpenAPI と突合できません。${FEATURE_MAP_GENERATE_COMMAND} を実行して生成してください。`,
    });
  }
  return readFeatureMapApis(cwd).match(
    (apis) => {
      const drift = [
        ...describeEndpointDrift(
          newSortedUnique(apis.map(newEndpointKey)),
          extractDocumentEndpoints(doc),
        ),
        ...describeOpenApiAccessDrift(doc, apis),
      ];
      return drift.length === 0
        ? verifyCommittedOpenApiFile(cwd, check)
        : newFailedCheck({
            failureKind: 'openapi_featuremap_mismatch',
            exitCode: DRIFT_EXIT_CODE,
            durationMs: check.durationMs,
            stdout: check.stdout,
            stderr: [
              `${FEATURE_MAP_FILE} と OpenAPI のエンドポイントまたはロールが一致しません。${FEATURE_MAP_GENERATE_COMMAND} を再実行するか、OpenAPI へのルート登録を見直してください。`,
              ...drift,
            ].join('\n'),
          });
    },
    (error) =>
      newFailedCheck({
        failureKind: 'openapi_featuremap_invalid',
        exitCode: SETUP_FAILURE_EXIT_CODE,
        durationMs: check.durationMs,
        stdout: check.stdout,
        stderr: error.message,
      }),
  );
};

const verifyPrintedOpenApiDocument = (
  cwd: DirectoryPath,
  check: VerifyCheckResult,
): Result<VerifyCheckResult, VerifyError> => {
  if (!check.ok) {
    return newFailedCheck({
      failureKind: 'openapi_command_failed',
      exitCode: check.exitCode,
      durationMs: check.durationMs,
      stdout: check.stdout,
      stderr: check.stderr,
    });
  }
  return parseJsonText(check.stdout).match(
    (raw) =>
      validateZodSchema(OpenApiDocumentSchema, raw).match(
        (doc) => verifyFeatureMapAndCommittedFile(cwd, check, doc),
        (error) =>
          newFailedCheck({
            failureKind: 'openapi_invalid_document',
            exitCode: SETUP_FAILURE_EXIT_CODE,
            durationMs: check.durationMs,
            stdout: check.stdout,
            stderr: `${OPENAPI_SCRIPT_NAME} の出力が paths を持つ OpenAPI 文書オブジェクトではありません (${error.message})。@keel/runtime/http の renderOpenApiDocument を使って OpenAPI 文書を出力してください。`,
          }),
      ),
    (error) =>
      newFailedCheck({
        failureKind: 'openapi_invalid_json',
        exitCode: SETUP_FAILURE_EXIT_CODE,
        durationMs: check.durationMs,
        stdout: check.stdout,
        stderr: `${OPENAPI_SCRIPT_NAME} の標準出力を JSON として解釈できません (${describeCause(error.cause)})。標準出力には OpenAPI 文書の JSON だけを出し、ログは標準エラーへ出力してください。`,
      }),
  );
};

export const runOpenApiCheck = (
  exec: ExecRunner,
  cwd: DirectoryPath,
): ResultAsync<VerifyCheckResult, VerifyError> =>
  evaluateOpenApiApplicability(cwd).asyncAndThen((applicability) => {
    if (applicability.kind === 'skipped') {
      return liftCheck(newSkippedCheck(applicability));
    }
    return requireOpenApiPrintScript(cwd).match(
      () =>
        parseExecParams({
          name: OPENAPI_CHECK,
          command: 'pnpm',
          args: ['--silent', '--dir', API_DIR, 'run', OPENAPI_SCRIPT_NAME],
          cwd,
        })
          .asyncAndThen(exec)
          .andThen(parseVerifyCheckResult)
          .andThen((check) => verifyPrintedOpenApiDocument(cwd, check)),
      (error) =>
        liftCheck(
          newFailedCheck({
            failureKind: 'openapi_script_missing',
            exitCode: SETUP_FAILURE_EXIT_CODE,
            durationMs: 0,
            stdout: '',
            stderr: describeScriptsError(error),
          }),
        ),
    );
  });
