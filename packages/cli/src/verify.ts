import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type InvalidArgumentError,
  newInternalError,
  newNotFoundError,
  validate,
} from '@keel/runtime';
import { err, ok, okAsync, Result, type ResultAsync } from 'neverthrow';
import { runLint } from './lint.js';
import { runExec } from './runner.js';
import {
  CheckNameSchema,
  CheckResultSchema,
  ExecParamsSchema,
  type CheckResult,
  type DirectoryPath,
  type ExecRunner,
} from './runner.type.js';
import {
  PackageJsonScriptsSchema,
  VerifyOptionsSchema,
  VerifyReportSchema,
  type PackageScriptsError,
  type ScriptCommand,
  type VerifyDeps,
  type VerifyReport,
} from './verify.type.js';

const ROOT_PACKAGE_JSON = 'package.json';
const API_DIR = 'apps/api';
const API_PACKAGE_JSON = `${API_DIR}/package.json`;
const SETUP_FAILURE_EXIT_CODE = 2;

const readJsonFile = Result.fromThrowable(
  (filePath: string): unknown => JSON.parse(readFileSync(filePath, 'utf8')),
  (cause) => newInternalError(cause),
);

const readPackageScripts = (
  cwd: DirectoryPath,
  relativePath: string,
): Result<Readonly<Record<string, ScriptCommand>>, PackageScriptsError> => {
  const pkgPath = join(cwd, relativePath);
  return existsSync(pkgPath)
    ? readJsonFile(pkgPath)
        .andThen((raw) => validate(PackageJsonScriptsSchema, raw))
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
    ? `${relativePath} を読み込めません: ${error.cause instanceof Error ? error.cause.message : String(error.cause)}`
    : `${relativePath}: ${error.message}`;

const newSetupFailedCheck = (
  name: string,
  message: string,
): Result<CheckResult, InvalidArgumentError> =>
  validate(CheckResultSchema, {
    name,
    ok: false,
    durationMs: 0,
    exitCode: SETUP_FAILURE_EXIT_CODE,
    stdout: '',
    stderr: message,
  });

const runScriptCheck = (params: {
  readonly exec: ExecRunner;
  readonly cwd: DirectoryPath;
  readonly name: string;
  readonly args: readonly string[];
  readonly relativePath: string;
  readonly script: Result<ScriptCommand, PackageScriptsError>;
}): ResultAsync<CheckResult, InvalidArgumentError> =>
  params.script.match(
    () =>
      validate(ExecParamsSchema, {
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
  validate(CheckNameSchema, `lint:${check.name}`).map((name) => ({ ...check, name }));

const runOpenApiCheck = (
  exec: ExecRunner,
  cwd: DirectoryPath,
): ResultAsync<readonly CheckResult[], InvalidArgumentError> =>
  existsSync(join(cwd, API_PACKAGE_JSON))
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

export const runVerify = (
  rawOptions: { readonly cwd: string },
  deps: VerifyDeps = {},
): ResultAsync<VerifyReport, InvalidArgumentError> =>
  validate(VerifyOptionsSchema, rawOptions).asyncAndThen(({ cwd }) => {
    const exec = deps.exec ?? runExec;
    const rootScripts = readPackageScripts(cwd, ROOT_PACKAGE_JSON);
    const runRootScript = (name: string): ResultAsync<CheckResult, InvalidArgumentError> =>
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
      .andThen((checks) =>
        validate(VerifyReportSchema, {
          command: 'verify',
          ok: checks.every((check) => check.ok),
          cwd,
          checks,
        }),
      );
  });
