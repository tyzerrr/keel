import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import {
  type InternalError,
  type InvalidArgumentError,
  newInternalError,
  newNotFoundError,
  validateZodSchema,
} from '@keel/runtime';
import { err, ok, okAsync, Result, type ResultAsync } from 'neverthrow';
import { runLint } from './lint.ts';
import { parseExecParams, resolveBin, runExec } from './runner.ts';
import {
  CheckNameSchema,
  type CheckResult,
  CheckResultSchema,
  CommandNameSchema,
  type DirectoryPath,
  type ExecRunner,
  type ProcessOutput,
  ProcessOutputSchema,
} from './runner.type.ts';
import {
  FlakeLockSchema,
  PackageJsonScriptsSchema,
  type PackageScriptsError,
  type ScriptCommand,
  type VerifyDeps,
  type VerifyError,
  VerifyOptionsSchema,
  type VerifyReport,
  VerifyReportSchema,
} from './verify.type.ts';

const ROOT_PACKAGE_JSON = 'package.json';
const API_DIR = 'apps/api';
const API_PACKAGE_JSON = `${API_DIR}/package.json`;
const SETUP_FAILURE_EXIT_CODE = 2;
const FEATURE_MAP_FILE = 'featuremap.json';
const KEEL_BIN = CommandNameSchema.parse('keel');
const CONTINUATION_BYTE_MASK = 0xc0;
const CONTINUATION_BYTE_TAG = 0x80;
const FLAKE_LOCK_CHECK = 'flake-lock';
const FLAKE_NIX_FILE = 'flake.nix';
const FLAKE_LOCK_FILE = 'flake.lock';
const ENVRC_FILE = '.envrc';
const GIT_ENTRY = '.git';
const USE_FLAKE_PATTERN = /^\s*use\s+flake\b/m;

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

const newTruncatedCheck = (check: CheckResult): CheckResult => ({
  ...check,
  stdout: newTailOutput(check.stdout),
  stderr: newTailOutput(check.stderr),
});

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
): Result<CheckResult, InvalidArgumentError> =>
  validateZodSchema(CheckResultSchema, {
    status: 'failed',
    name,
    ok: false,
    durationMs: 0,
    exitCode: SETUP_FAILURE_EXIT_CODE,
    stdout: '',
    stderr: message,
  });

const newPassedCheck = (name: string): Result<CheckResult, InvalidArgumentError> =>
  validateZodSchema(CheckResultSchema, {
    status: 'passed',
    name,
    ok: true,
    durationMs: 0,
    exitCode: 0,
    stdout: '',
    stderr: '',
  });

const liftCheck = (
  check: Result<CheckResult, VerifyError>,
): ResultAsync<readonly CheckResult[], VerifyError> =>
  check.asyncAndThen((value) => okAsync([value]));

const runScriptCheck = (params: {
  readonly exec: ExecRunner;
  readonly cwd: DirectoryPath;
  readonly name: string;
  readonly args: readonly string[];
  readonly relativePath: string;
  readonly script: Result<ScriptCommand, PackageScriptsError>;
}): ResultAsync<CheckResult, VerifyError> =>
  params.script.match(
    () =>
      parseExecParams({
        name: params.name,
        command: 'pnpm',
        args: params.args,
        cwd: params.cwd,
      }).asyncAndThen(params.exec),
    (error) =>
      newSetupFailedCheck(params.name, describeError(params.relativePath, error)).asyncAndThen(
        (check) => okAsync(check),
      ),
  );

const prefixLintCheck = (check: CheckResult): Result<CheckResult, InvalidArgumentError> =>
  validateZodSchema(CheckNameSchema, `lint:${check.name}`).map((name) => ({ ...check, name }));

const runOpenApiCheck = (
  exec: ExecRunner,
  cwd: DirectoryPath,
): ResultAsync<readonly CheckResult[], VerifyError> =>
  existsSync(join(cwd, API_DIR))
    ? runScriptCheck({
        exec,
        cwd,
        name: 'openapi',
        args: ['--dir', API_DIR, 'run', 'openapi:check'],
        relativePath: API_PACKAGE_JSON,
        script: requireScript(
          readPackageScripts(cwd, API_PACKAGE_JSON),
          API_PACKAGE_JSON,
          'openapi:check',
        ),
      }).map((check) => [check])
    : okAsync([]);

const runFeatureMapCheck = (
  exec: ExecRunner,
  cwd: DirectoryPath,
): ResultAsync<readonly CheckResult[], VerifyError> =>
  existsSync(join(cwd, FEATURE_MAP_FILE))
    ? parseExecParams({
        name: 'featuremap',
        command: resolveBin(cwd, KEEL_BIN),
        args: ['featuremap', '--check', '--json'],
        cwd,
      })
        .asyncAndThen(exec)
        .map((check) => [check])
    : okAsync([]);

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

const newUntrackedFlakeLockCheck = (check: CheckResult): CheckResult =>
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
): ResultAsync<readonly CheckResult[], VerifyError> =>
  hasGitDirectory(resolve(cwd))
    ? parseExecParams({
        name: FLAKE_LOCK_CHECK,
        command: 'git',
        args: ['ls-files', '--error-unmatch', FLAKE_LOCK_FILE],
        cwd,
      })
        .asyncAndThen(exec)
        .map((check) => [newUntrackedFlakeLockCheck(check)])
    : liftCheck(newPassedCheck(FLAKE_LOCK_CHECK));

const runFlakeLockFileCheck = (
  exec: ExecRunner,
  cwd: DirectoryPath,
): ResultAsync<readonly CheckResult[], VerifyError> => {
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
): ResultAsync<readonly CheckResult[], VerifyError> =>
  detectFlakeUsage(cwd).match(
    (enabled) => (enabled ? runFlakeLockFileCheck(exec, cwd) : okAsync([])),
    (error) =>
      liftCheck(
        newSetupFailedCheck(
          FLAKE_LOCK_CHECK,
          `${ENVRC_FILE} を読み込めません: ${describeCause(error.cause)}`,
        ),
      ),
  );

export const runVerify = (
  rawOptions: { readonly cwd: string },
  deps: VerifyDeps = {},
): ResultAsync<VerifyReport, VerifyError> =>
  validateZodSchema(VerifyOptionsSchema, rawOptions).asyncAndThen(({ cwd }) => {
    const exec = deps.exec ?? runExec;
    const rootScripts = readPackageScripts(cwd, ROOT_PACKAGE_JSON);
    const runRootScript = (name: string): ResultAsync<CheckResult, VerifyError> =>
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
      .map((checks) => checks.map(newTruncatedCheck))
      .andThen((checks) =>
        validateZodSchema(VerifyReportSchema, {
          command: 'verify',
          ok: checks.every((check) => check.ok),
          checks,
        }),
      );
  });
