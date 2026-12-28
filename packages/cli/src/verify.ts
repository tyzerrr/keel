import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import {
  type InternalError,
  type InvalidArgumentError,
  newInternalError,
  newInvalidArgumentError,
  newNotFoundError,
  validateZodSchema,
} from '@keel/runtime';
import { err, ok, okAsync, Result, type ResultAsync } from 'neverthrow';
import { FeatureMapSchema } from './featuremap.type.ts';
import { runLint } from './lint.ts';
import { parseExecParams, resolveBin, runExec } from './runner.ts';
import {
  CheckNameSchema,
  type CheckResult,
  CommandNameSchema,
  type DirectoryPath,
  type ExecRunner,
  type ProcessOutput,
  ProcessOutputSchema,
} from './runner.type.ts';
import {
  FlakeLockSchema,
  OpenApiCheckOutputSchema,
  type OpenApiEndpoint,
  type PackageJsonDependencies,
  PackageJsonDependenciesSchema,
  PackageJsonPeerDependenciesSchema,
  PackageJsonScriptsSchema,
  PackageJsonVersionSchema,
  type PackageName,
  PackageNameSchema,
  type PackageScriptsError,
  type PackageVersion,
  type ScriptCommand,
  type SkipReason,
  SkipReasonSchema,
  type VerifyCheckApplicability,
  type VerifyCheckResult,
  VerifyCheckResultSchema,
  type VerifyDeps,
  type VerifyError,
  VerifyOptionsSchema,
  type VerifyReport,
  VerifyReportSchema,
} from './verify.type.ts';

const ROOT_PACKAGE_JSON = 'package.json';
const API_DIR = 'apps/api';
const WEB_DIR = 'apps/web';
const API_PACKAGE_JSON = `${API_DIR}/package.json`;
const SETUP_FAILURE_EXIT_CODE = 2;
const FEATURE_MAP_FILE = 'featuremap.json';
const FEATURE_MAP_CHECK = 'featuremap';
const FEATURE_MAP_GENERATE_COMMAND = 'keel featuremap --out featuremap.json';
const KEEL_BIN = CommandNameSchema.parse('keel');
const CONTINUATION_BYTE_MASK = 0xc0;
const CONTINUATION_BYTE_TAG = 0x80;
const FLAKE_LOCK_CHECK = 'flake-lock';
const FLAKE_NIX_FILE = 'flake.nix';
const FLAKE_LOCK_FILE = 'flake.lock';
const ENVRC_FILE = '.envrc';
const GIT_ENTRY = '.git';
const USE_FLAKE_PATTERN = /^\s*use\s+flake\b/m;
const PEER_VERSIONS_CHECK = 'peer-versions';
const OPENAPI_CHECK = 'openapi';
const RUNTIME_PACKAGE = '@keel/runtime';
const PACKAGE_JSON = 'package.json';
const NODE_MODULES = 'node_modules';
const OPENAPI_DRIFT_EXIT_CODE = 1;
const OPENAPI_IGNORED_PATH_PREFIX = '/__qa/';
const OPENAPI_IGNORED_PATHS: ReadonlySet<string> = new Set(['/doc']);

export const MAX_VERIFY_OUTPUT_BYTES = 4096;

const newTruncationMarker = (omittedBytes: number): string =>
  `...[truncated ${omittedBytes} bytes]\n`;

const findCodepointStart = (bytes: Buffer, index: number): number =>
  index < bytes.length && ((bytes[index] ?? 0) & CONTINUATION_BYTE_MASK) === CONTINUATION_BYTE_TAG
    ? findCodepointStart(bytes, index + 1)
    : index;

const findTailStart = (bytes: Buffer, markerOmittedBytes: number): number =>
  findCodepointStart(
    bytes,
    bytes.length -
      (MAX_VERIFY_OUTPUT_BYTES -
        Buffer.byteLength(newTruncationMarker(markerOmittedBytes), 'utf8')),
  );

const newProcessOutput = (text: string): ProcessOutput => ProcessOutputSchema.parse(text);

const newTailOutput = (output: ProcessOutput): ProcessOutput => {
  const bytes = Buffer.from(output, 'utf8');
  if (bytes.length <= MAX_VERIFY_OUTPUT_BYTES) {
    return output;
  }
  const start = findTailStart(bytes, findTailStart(bytes, bytes.length));
  return newProcessOutput(`${newTruncationMarker(start)}${bytes.subarray(start).toString('utf8')}`);
};

const newTruncatedCheck = (check: VerifyCheckResult): VerifyCheckResult => {
  const stdout = newTailOutput(check.stdout);
  const stderr = newTailOutput(check.stderr);
  switch (check.status) {
    case 'passed':
      return { ...check, stdout, stderr };
    case 'skipped':
      return { ...check, stdout, stderr };
    case 'failed':
      return { ...check, stdout, stderr };
  }
};

const parseVerifyCheckResult = (
  check: CheckResult,
): Result<VerifyCheckResult, InvalidArgumentError> =>
  validateZodSchema(VerifyCheckResultSchema, check);

const readJsonFile = Result.fromThrowable(
  (filePath: string): unknown => JSON.parse(readFileSync(filePath, 'utf8')),
  (cause) => newInternalError(cause),
);

const readTextFile = Result.fromThrowable(
  (filePath: string): string => readFileSync(filePath, 'utf8'),
  (cause) => newInternalError(cause),
);

const describeCause = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

const readPackageScripts = (
  cwd: DirectoryPath,
  relativePath: string,
): Result<Readonly<Record<string, ScriptCommand>>, PackageScriptsError> => {
  const pkgPath = join(cwd, relativePath);
  return existsSync(pkgPath)
    ? readJsonFile(pkgPath)
        .andThen((raw) => validateZodSchema(PackageJsonScriptsSchema, raw))
        .map((parsed) => parsed.scripts ?? {})
    : err(newNotFoundError(`${relativePath} が見つかりません`));
};

const requireScript = (
  scripts: Result<Readonly<Record<string, ScriptCommand>>, PackageScriptsError>,
  relativePath: string,
  scriptName: string,
): Result<ScriptCommand, PackageScriptsError> =>
  scripts.andThen((record) => {
    const script = record[scriptName];
    return script === undefined
      ? err(newNotFoundError(`${relativePath} に ${scriptName} スクリプトが定義されていません`))
      : ok(script);
  });

const describeError = (relativePath: string, error: PackageScriptsError): string =>
  error.kind === 'Internal'
    ? `${relativePath} を読み込めません: ${describeCause(error.cause)}`
    : `${relativePath}: ${error.message}`;

const newSetupFailedCheck = (
  name: string,
  message: string,
): Result<VerifyCheckResult, InvalidArgumentError> =>
  validateZodSchema(VerifyCheckResultSchema, {
    status: 'failed',
    name,
    ok: false,
    durationMs: 0,
    exitCode: SETUP_FAILURE_EXIT_CODE,
    stdout: '',
    stderr: message,
  });

const newPassedCheck = (name: string): Result<VerifyCheckResult, InvalidArgumentError> =>
  validateZodSchema(VerifyCheckResultSchema, {
    status: 'passed',
    name,
    ok: true,
    durationMs: 0,
    exitCode: 0,
    stdout: '',
    stderr: '',
  });

const newSkippedCheck = (
  name: string,
  reason: SkipReason,
): Result<VerifyCheckResult, InvalidArgumentError> =>
  validateZodSchema(VerifyCheckResultSchema, {
    status: 'skipped',
    name,
    ok: true,
    skipped: true,
    reason,
    durationMs: 0,
    exitCode: 0,
    stdout: '',
    stderr: '',
  });

const APPLICABLE: VerifyCheckApplicability = { kind: 'applicable' };

const newSkippedApplicability = (
  reason: string,
): Result<VerifyCheckApplicability, InvalidArgumentError> =>
  validateZodSchema(SkipReasonSchema, reason).map((parsed) => ({
    kind: 'skipped',
    reason: parsed,
  }));

const liftCheck = (
  check: Result<VerifyCheckResult, VerifyError>,
): ResultAsync<readonly VerifyCheckResult[], VerifyError> =>
  check.asyncAndThen((value) => okAsync([value]));

const runScriptCheck = (params: {
  readonly exec: ExecRunner;
  readonly cwd: DirectoryPath;
  readonly name: string;
  readonly args: readonly string[];
  readonly relativePath: string;
  readonly script: Result<ScriptCommand, PackageScriptsError>;
}): ResultAsync<VerifyCheckResult, VerifyError> =>
  params.script.match(
    () =>
      parseExecParams({
        name: params.name,
        command: 'pnpm',
        args: params.args,
        cwd: params.cwd,
      })
        .asyncAndThen(params.exec)
        .andThen(parseVerifyCheckResult),
    (error) =>
      newSetupFailedCheck(params.name, describeError(params.relativePath, error)).asyncAndThen(
        (check) => okAsync(check),
      ),
  );

const prefixLintCheck = (check: CheckResult): Result<VerifyCheckResult, InvalidArgumentError> =>
  validateZodSchema(CheckNameSchema, `lint:${check.name}`).andThen((name) =>
    parseVerifyCheckResult({ ...check, name }),
  );

const compareStrings = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

const newSortedUnique = (values: readonly string[]): readonly string[] =>
  [...new Set(values)].toSorted(compareStrings);

const newFailedCheck = (params: {
  readonly name: string;
  readonly exitCode: number;
  readonly durationMs: number;
  readonly stdout: string;
  readonly stderr: string;
}): Result<VerifyCheckResult, InvalidArgumentError> =>
  validateZodSchema(VerifyCheckResultSchema, { status: 'failed', ok: false, ...params });

const parseJsonText = Result.fromThrowable(
  (text: string): unknown => JSON.parse(text),
  (cause) => newInternalError(cause),
);

const OPENAPI_OUTPUT_HINT =
  'openapi:check は標準出力に JSON { "ok": true, "count": <件数>, "endpoints": [{ "method": "GET", "path": "/api/..." }] } を出力してください。';

const parseOpenApiCheckOutput = (
  stdout: string,
): Result<readonly OpenApiEndpoint[], InvalidArgumentError> => {
  const lines = stdout.split('\n');
  const jsonSuffixes = lines
    .map((_, index) => lines.slice(index).join('\n').trim())
    .filter((text) => text.startsWith('{'))
    .toReversed();
  const jsonLines = lines
    .map((line) => line.trim())
    .filter((line) => line.startsWith('{'))
    .toReversed();
  const candidates = [stdout.trim(), ...jsonSuffixes, ...jsonLines].map((text) =>
    parseJsonText(text).andThen((raw) => validateZodSchema(OpenApiCheckOutputSchema, raw)),
  );
  const [endpoints] = candidates.flatMap((candidate) =>
    candidate.match(
      (output) => [output.endpoints],
      () => [],
    ),
  );
  return endpoints === undefined
    ? err(
        newInvalidArgumentError(
          `openapi:check の出力からエンドポイント一覧の JSON を読み取れません。${OPENAPI_OUTPUT_HINT}`,
        ),
      )
    : ok(endpoints);
};

const isComparedOpenApiPath = (path: string): boolean =>
  !path.startsWith(OPENAPI_IGNORED_PATH_PREFIX) && !OPENAPI_IGNORED_PATHS.has(path);

const newEndpointKey = (endpoint: OpenApiEndpoint): string =>
  `${endpoint.method.toUpperCase()} ${endpoint.path}`;

const readFeatureMapEndpoints = (
  cwd: DirectoryPath,
): Result<readonly string[], InvalidArgumentError> =>
  readJsonFile(join(cwd, FEATURE_MAP_FILE))
    .mapErr((error) =>
      newInvalidArgumentError(
        `${FEATURE_MAP_FILE} を JSON として読み込めません: ${describeCause(error.cause)}`,
      ),
    )
    .andThen((raw) =>
      validateZodSchema(FeatureMapSchema, raw).mapErr((error) =>
        newInvalidArgumentError(`${FEATURE_MAP_FILE} の形式が不正です: ${error.message}`),
      ),
    )
    .map((featureMap) => newSortedUnique(featureMap.allApis.map(newEndpointKey)));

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

const syncFeatureMapWithOpenApi = (
  cwd: DirectoryPath,
  check: VerifyCheckResult,
): Result<VerifyCheckResult, VerifyError> => {
  if (!check.ok) {
    return ok(check);
  }
  const failWith = (exitCode: number, message: string): Result<VerifyCheckResult, VerifyError> =>
    newFailedCheck({
      name: OPENAPI_CHECK,
      exitCode,
      durationMs: check.durationMs,
      stdout: check.stdout,
      stderr: message,
    });
  if (!existsSync(join(cwd, FEATURE_MAP_FILE))) {
    return failWith(
      SETUP_FAILURE_EXIT_CODE,
      `${FEATURE_MAP_FILE} が見つからないため OpenAPI と突合できません。${FEATURE_MAP_GENERATE_COMMAND} を実行して生成してください。`,
    );
  }
  return readFeatureMapEndpoints(cwd)
    .andThen((featureMapEndpoints) =>
      parseOpenApiCheckOutput(check.stdout).map((endpoints) => ({
        featureMapEndpoints,
        openApiEndpoints: newSortedUnique(
          endpoints.filter((endpoint) => isComparedOpenApiPath(endpoint.path)).map(newEndpointKey),
        ),
      })),
    )
    .match(
      ({ featureMapEndpoints, openApiEndpoints }) => {
        const drift = describeEndpointDrift(featureMapEndpoints, openApiEndpoints);
        return drift.length === 0
          ? ok(check)
          : failWith(
              OPENAPI_DRIFT_EXIT_CODE,
              [
                `${FEATURE_MAP_FILE} と OpenAPI のエンドポイントが一致しません。${FEATURE_MAP_GENERATE_COMMAND} を再実行するか、OpenAPI へのルート登録を見直してください。`,
                ...drift,
              ].join('\n'),
            );
      },
      (error) => failWith(SETUP_FAILURE_EXIT_CODE, error.message),
    );
};

const evaluateOpenApiApplicability = (
  cwd: DirectoryPath,
): Result<VerifyCheckApplicability, InvalidArgumentError> =>
  existsSync(join(cwd, API_DIR))
    ? ok(APPLICABLE)
    : newSkippedApplicability(`${API_DIR} ディレクトリが存在しないため対象外です`);

const runOpenApiCheck = (
  exec: ExecRunner,
  cwd: DirectoryPath,
): ResultAsync<readonly VerifyCheckResult[], VerifyError> =>
  evaluateOpenApiApplicability(cwd).asyncAndThen((applicability) =>
    applicability.kind === 'skipped'
      ? liftCheck(newSkippedCheck(OPENAPI_CHECK, applicability.reason))
      : runScriptCheck({
          exec,
          cwd,
          name: OPENAPI_CHECK,
          args: ['--dir', API_DIR, 'run', 'openapi:check'],
          relativePath: API_PACKAGE_JSON,
          script: requireScript(
            readPackageScripts(cwd, API_PACKAGE_JSON),
            API_PACKAGE_JSON,
            'openapi:check',
          ),
        })
          .andThen((check) => syncFeatureMapWithOpenApi(cwd, check))
          .map((check) => [check]),
  );

const evaluateFeatureMapApplicability = (
  cwd: DirectoryPath,
): Result<VerifyCheckApplicability, InvalidArgumentError> =>
  existsSync(join(cwd, WEB_DIR)) ||
  existsSync(join(cwd, API_DIR)) ||
  existsSync(join(cwd, FEATURE_MAP_FILE))
    ? ok(APPLICABLE)
    : newSkippedApplicability(
        `${WEB_DIR}・${API_DIR}・${FEATURE_MAP_FILE} がいずれも存在しないため対象外です`,
      );

const runFeatureMapCheck = (
  exec: ExecRunner,
  cwd: DirectoryPath,
): ResultAsync<readonly VerifyCheckResult[], VerifyError> =>
  evaluateFeatureMapApplicability(cwd).asyncAndThen((applicability) => {
    if (applicability.kind === 'skipped') {
      return liftCheck(newSkippedCheck(FEATURE_MAP_CHECK, applicability.reason));
    }
    if (!existsSync(join(cwd, FEATURE_MAP_FILE))) {
      return liftCheck(
        newSetupFailedCheck(
          FEATURE_MAP_CHECK,
          `${FEATURE_MAP_FILE} が見つかりません。${FEATURE_MAP_GENERATE_COMMAND} を実行して生成し、コミットしてください。`,
        ),
      );
    }
    return parseExecParams({
      name: FEATURE_MAP_CHECK,
      command: resolveBin(cwd, KEEL_BIN),
      args: ['featuremap', '--check', '--json'],
      cwd,
    })
      .asyncAndThen(exec)
      .andThen(parseVerifyCheckResult)
      .map((check) => [check]);
  });

const detectFlakeUsage = (cwd: DirectoryPath): Result<boolean, InternalError> => {
  if (existsSync(join(cwd, FLAKE_NIX_FILE))) {
    return ok(true);
  }
  const envrcPath = join(cwd, ENVRC_FILE);
  if (!existsSync(envrcPath)) {
    return ok(false);
  }
  return readTextFile(envrcPath).map((content) => USE_FLAKE_PATTERN.test(content));
};

const evaluateFlakeLockApplicability = (
  cwd: DirectoryPath,
): Result<VerifyCheckApplicability, VerifyError> =>
  detectFlakeUsage(cwd).andThen((enabled) =>
    enabled
      ? ok(APPLICABLE)
      : newSkippedApplicability(
          `${FLAKE_NIX_FILE} および use flake を含む ${ENVRC_FILE} が存在しないため対象外です`,
        ),
  );

const hasGitDirectory = (dir: string): boolean => {
  if (existsSync(join(dir, GIT_ENTRY))) {
    return true;
  }
  const parent = dirname(dir);
  return parent !== dir && hasGitDirectory(parent);
};

const describeFlakeLockError = (error: VerifyError): string =>
  error.kind === 'Internal'
    ? `${FLAKE_LOCK_FILE} を JSON として読み込めません: ${describeCause(error.cause)}`
    : `${FLAKE_LOCK_FILE} の形式が不正です: ${error.message}`;

const FLAKE_LOCK_REGENERATE_HINT = `nix flake lock を実行して ${FLAKE_LOCK_FILE} を再生成し、git add ${FLAKE_LOCK_FILE} でコミット対象に含めてください。`;

const newUntrackedFlakeLockCheck = (check: VerifyCheckResult): VerifyCheckResult =>
  check.ok
    ? check
    : {
        ...check,
        stderr: newProcessOutput(
          `${FLAKE_LOCK_FILE} が git で追跡されていません。Nix flake は git 管理外のファイルを評価しないため、git add ${FLAKE_LOCK_FILE} を実行してください。\n${check.stderr}`,
        ),
      };

const runFlakeLockGitCheck = (
  exec: ExecRunner,
  cwd: DirectoryPath,
): ResultAsync<readonly VerifyCheckResult[], VerifyError> =>
  hasGitDirectory(resolve(cwd))
    ? parseExecParams({
        name: FLAKE_LOCK_CHECK,
        command: 'git',
        args: ['ls-files', '--error-unmatch', FLAKE_LOCK_FILE],
        cwd,
      })
        .asyncAndThen(exec)
        .andThen(parseVerifyCheckResult)
        .map((check) => [newUntrackedFlakeLockCheck(check)])
    : liftCheck(newPassedCheck(FLAKE_LOCK_CHECK));

const runFlakeLockFileCheck = (
  exec: ExecRunner,
  cwd: DirectoryPath,
): ResultAsync<readonly VerifyCheckResult[], VerifyError> => {
  const lockPath = join(cwd, FLAKE_LOCK_FILE);
  if (!existsSync(lockPath)) {
    return liftCheck(
      newSetupFailedCheck(
        FLAKE_LOCK_CHECK,
        `${FLAKE_LOCK_FILE} が見つかりません。${FLAKE_LOCK_REGENERATE_HINT}`,
      ),
    );
  }
  return readJsonFile(lockPath)
    .andThen((raw) => validateZodSchema(FlakeLockSchema, raw))
    .match(
      () => runFlakeLockGitCheck(exec, cwd),
      (error) =>
        liftCheck(
          newSetupFailedCheck(
            FLAKE_LOCK_CHECK,
            `${describeFlakeLockError(error)}\n${FLAKE_LOCK_REGENERATE_HINT}`,
          ),
        ),
    );
};

const runFlakeLockCheck = (
  exec: ExecRunner,
  cwd: DirectoryPath,
): ResultAsync<readonly VerifyCheckResult[], VerifyError> =>
  evaluateFlakeLockApplicability(cwd).match(
    (applicability) =>
      applicability.kind === 'skipped'
        ? liftCheck(newSkippedCheck(FLAKE_LOCK_CHECK, applicability.reason))
        : runFlakeLockFileCheck(exec, cwd),
    (error) =>
      liftCheck(
        newSetupFailedCheck(
          FLAKE_LOCK_CHECK,
          `${ENVRC_FILE} を読み込めません: ${error.kind === 'Internal' ? describeCause(error.cause) : error.message}`,
        ),
      ),
  );

const readRealPath = Result.fromThrowable(
  (targetPath: string): string => realpathSync(targetPath),
  (cause) => newInternalError(cause),
);

const listModuleLookupPaths = Result.fromThrowable(
  (fromFile: string, name: PackageName): readonly string[] =>
    createRequire(fromFile).resolve.paths(name) ?? [],
  (cause) => newInternalError(cause),
);

const findRuntimeDir = (cwd: DirectoryPath): string | undefined =>
  [
    resolve(cwd, API_DIR, NODE_MODULES, RUNTIME_PACKAGE),
    resolve(cwd, NODE_MODULES, RUNTIME_PACKAGE),
  ].find((dir) => existsSync(join(dir, PACKAGE_JSON)));

const hasDeclaredDependency = (deps: PackageJsonDependencies, name: string): boolean =>
  Object.hasOwn(deps.dependencies ?? {}, name) ||
  Object.hasOwn(deps.devDependencies ?? {}, name) ||
  Object.hasOwn(deps.peerDependencies ?? {}, name);

const findInstalledPackageJson = (
  fromFile: string,
  name: PackageName,
): Result<string | undefined, VerifyError> =>
  listModuleLookupPaths(fromFile, name).map((lookupPaths) =>
    lookupPaths
      .map((lookupPath) => join(lookupPath, name, PACKAGE_JSON))
      .find((candidate) => existsSync(candidate)),
  );

const describePeerPackageError = (label: string, error: VerifyError): string =>
  error.kind === 'Internal'
    ? `${label} を読み込めません: ${describeCause(error.cause)}`
    : `${label} の形式が不正です: ${error.message}`;

const readPeerVersion = (
  resolvedBy: string,
  name: PackageName,
  packageJsonPath: string,
): Result<PackageVersion, VerifyError> =>
  readJsonFile(packageJsonPath)
    .andThen((raw) => validateZodSchema(PackageJsonVersionSchema, raw))
    .map((parsed) => parsed.version)
    .mapErr((error) =>
      newInvalidArgumentError(
        describePeerPackageError(
          `${resolvedBy} が解決する peer 依存 ${name} の ${NODE_MODULES}/${name}/${PACKAGE_JSON}`,
          error,
        ),
      ),
    );

const findPeerVersionMismatch = (
  appPackageJson: string,
  runtimePackageJson: string,
  name: PackageName,
): Result<readonly string[], VerifyError> =>
  Result.combine([
    findInstalledPackageJson(appPackageJson, name),
    findInstalledPackageJson(runtimePackageJson, name),
  ]).andThen(([appPeerPath, runtimePeerPath]) =>
    appPeerPath === undefined || runtimePeerPath === undefined
      ? ok([])
      : Result.combine([
          readPeerVersion(API_DIR, name, appPeerPath),
          readPeerVersion(RUNTIME_PACKAGE, name, runtimePeerPath),
        ]).map(([appVersion, runtimeVersion]) =>
          appVersion === runtimeVersion
            ? []
            : [`- ${name}: ${API_DIR}=${appVersion} / ${RUNTIME_PACKAGE}=${runtimeVersion}`],
        ),
  );

const describePeerVersionError = (error: VerifyError): string =>
  error.kind === 'Internal'
    ? `${RUNTIME_PACKAGE} の peer 依存を読み込めません: ${describeCause(error.cause)}`
    : error.message;

const newPeerVersionCheck = (
  mismatches: readonly string[],
): Result<VerifyCheckResult, InvalidArgumentError> =>
  mismatches.length === 0
    ? newPassedCheck(PEER_VERSIONS_CHECK)
    : newFailedCheck({
        name: PEER_VERSIONS_CHECK,
        exitCode: 1,
        durationMs: 0,
        stdout: '',
        stderr: [
          `${API_DIR} と ${RUNTIME_PACKAGE} が解決する peer 依存のバージョンが一致しません。複数バージョンが混在すると型やランタイムの不整合が起きるため、${API_DIR}/package.json の依存バージョンを ${RUNTIME_PACKAGE} の peerDependencies に揃えて pnpm install を実行してください。`,
          ...mismatches,
        ].join('\n'),
      });

const evaluatePeerVersionsApplicability = (
  cwd: DirectoryPath,
  appPackageJson: string,
  runtimeDir: string | undefined,
): Result<VerifyCheckApplicability, VerifyError> => {
  if (!existsSync(join(cwd, API_DIR))) {
    return newSkippedApplicability(`${API_DIR} ディレクトリが存在しないため対象外です`);
  }
  if (!existsSync(appPackageJson)) {
    return err(newInvalidArgumentError(`${API_PACKAGE_JSON} が見つかりません`));
  }
  return readJsonFile(appPackageJson)
    .andThen((raw) => validateZodSchema(PackageJsonDependenciesSchema, raw))
    .mapErr((error) => newInvalidArgumentError(describePeerPackageError(API_PACKAGE_JSON, error)))
    .andThen((deps) => {
      if (runtimeDir !== undefined) {
        return ok(APPLICABLE);
      }
      return hasDeclaredDependency(deps, RUNTIME_PACKAGE)
        ? err(
            newInvalidArgumentError(
              `${API_PACKAGE_JSON} は ${RUNTIME_PACKAGE} に依存していますが ${NODE_MODULES}/${RUNTIME_PACKAGE} が見つかりません。pnpm install を実行してください。`,
            ),
          )
        : newSkippedApplicability(
            `${API_PACKAGE_JSON} に ${RUNTIME_PACKAGE} 依存が定義されていないため対象外です`,
          );
    });
};

const runPeerVersionCheck = (
  cwd: DirectoryPath,
): ResultAsync<readonly VerifyCheckResult[], VerifyError> => {
  const appPackageJson = resolve(cwd, API_PACKAGE_JSON);
  const runtimeDir = findRuntimeDir(cwd);
  return evaluatePeerVersionsApplicability(cwd, appPackageJson, runtimeDir).match(
    (applicability) => {
      if (applicability.kind === 'skipped') {
        return liftCheck(newSkippedCheck(PEER_VERSIONS_CHECK, applicability.reason));
      }
      if (runtimeDir === undefined) {
        return liftCheck(
          newSetupFailedCheck(
            PEER_VERSIONS_CHECK,
            `${NODE_MODULES}/${RUNTIME_PACKAGE} が見つかりません。pnpm install を実行してください。`,
          ),
        );
      }
      return readRealPath(runtimeDir)
        .map((realRuntimeDir) => join(realRuntimeDir, PACKAGE_JSON))
        .andThen((runtimePackageJson) =>
          readJsonFile(runtimePackageJson)
            .andThen((raw) => validateZodSchema(PackageJsonPeerDependenciesSchema, raw))
            .mapErr((error) =>
              newInvalidArgumentError(
                describePeerPackageError(`${RUNTIME_PACKAGE} の ${PACKAGE_JSON}`, error),
              ),
            )
            .andThen((parsed) =>
              Result.combine(
                Object.keys(parsed.peerDependencies ?? {})
                  .toSorted(compareStrings)
                  .map((name) =>
                    validateZodSchema(PackageNameSchema, name).andThen((peerName) =>
                      findPeerVersionMismatch(appPackageJson, runtimePackageJson, peerName),
                    ),
                  ),
              ),
            ),
        )
        .match(
          (mismatches) => liftCheck(newPeerVersionCheck(mismatches.flat())),
          (error) =>
            liftCheck(newSetupFailedCheck(PEER_VERSIONS_CHECK, describePeerVersionError(error))),
        );
    },
    (error) => liftCheck(newSetupFailedCheck(PEER_VERSIONS_CHECK, describePeerVersionError(error))),
  );
};

export const runVerify = (
  rawOptions: { readonly cwd: string },
  deps: VerifyDeps = {},
): ResultAsync<VerifyReport, VerifyError> =>
  validateZodSchema(VerifyOptionsSchema, rawOptions).asyncAndThen(({ cwd }) => {
    const exec = deps.exec ?? runExec;
    const rootScripts = readPackageScripts(cwd, ROOT_PACKAGE_JSON);
    const runRootScript = (name: string): ResultAsync<VerifyCheckResult, VerifyError> =>
      runScriptCheck({
        exec,
        cwd,
        name,
        args: ['run', name],
        relativePath: ROOT_PACKAGE_JSON,
        script: requireScript(rootScripts, ROOT_PACKAGE_JSON, name),
      });

    return runRootScript('typecheck')
      .andThen((typecheckResult) =>
        runLint({ cwd, fix: false }, { exec })
          .andThen((lintReport) => Result.combine(lintReport.checks.map(prefixLintCheck)))
          .map((lintChecks) => [typecheckResult, ...lintChecks]),
      )
      .andThen((priorChecks) =>
        runRootScript('test').map((testResult) => [...priorChecks, testResult]),
      )
      .andThen((priorChecks) =>
        runOpenApiCheck(exec, cwd).map((openApiChecks) => [...priorChecks, ...openApiChecks]),
      )
      .andThen((priorChecks) =>
        runFeatureMapCheck(exec, cwd).map((featureMapChecks) => [
          ...priorChecks,
          ...featureMapChecks,
        ]),
      )
      .andThen((priorChecks) =>
        runFlakeLockCheck(exec, cwd).map((flakeLockChecks) => [...priorChecks, ...flakeLockChecks]),
      )
      .andThen((priorChecks) =>
        runPeerVersionCheck(cwd).map((peerVersionChecks) => [...priorChecks, ...peerVersionChecks]),
      )
      .map((checks) => checks.map(newTruncatedCheck))
      .andThen((checks) =>
        validateZodSchema(VerifyReportSchema, {
          command: 'verify',
          ok: checks.every((check) => check.ok),
          checks,
        }),
      );
  });
