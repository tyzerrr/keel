import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { newInternalError, validate } from '@keel/runtime';
import { okAsync, Result, type ResultAsync } from 'neverthrow';
import { runLint } from './lint.js';
import { newExecParams, runExec } from './runner.js';
import { CheckNameSchema, DirectoryPathSchema, type CheckResult } from './runner.type.js';
import {
  PackageJsonScriptsSchema,
  VerifyReportSchema,
  type ScriptCommand,
  type VerifyDeps,
  type VerifyReport,
} from './verify.type.js';

const readJsonFile = Result.fromThrowable(
  (filePath: string): unknown => JSON.parse(readFileSync(filePath, 'utf8')),
  (cause) => newInternalError(cause),
);

const readPackageScripts = (pkgPath: string): Readonly<Record<string, ScriptCommand>> => {
  if (!existsSync(pkgPath)) {
    return {};
  }
  return readJsonFile(pkgPath)
    .andThen((raw) => validate(PackageJsonScriptsSchema, raw))
    .map((parsed) => parsed.scripts ?? {})
    .unwrapOr({});
};

const prefixLintCheck = (check: CheckResult): CheckResult => ({
  ...check,
  name: CheckNameSchema.parse(`lint:${check.name}`),
});

export const runVerify = (
  options: { readonly cwd: string },
  deps: VerifyDeps = {},
): ResultAsync<VerifyReport, never> => {
  const { cwd } = options;
  const exec = deps.exec ?? runExec;
  const rootScripts = readPackageScripts(join(cwd, 'package.json'));
  const apiScripts = readPackageScripts(join(cwd, 'apps', 'api', 'package.json'));

  const typecheckTask = newExecParams({
    name: 'typecheck',
    command: 'pnpm',
    args: rootScripts.typecheck ? ['run', 'typecheck'] : ['-r', '--if-present', 'typecheck'],
    cwd,
  });

  const testTask = newExecParams({
    name: 'test',
    command: 'pnpm',
    args: rootScripts.test ? ['run', 'test'] : ['-r', '--if-present', 'test'],
    cwd,
  });

  return exec(typecheckTask)
    .andThen((typecheckResult) =>
      runLint({ cwd, fix: false }, { exec }).map((lintReport) => [
        typecheckResult,
        ...lintReport.checks.map(prefixLintCheck),
      ]),
    )
    .andThen((priorChecks) => exec(testTask).map((testResult) => [...priorChecks, testResult]))
    .andThen((priorChecks) =>
      apiScripts['openapi:check']
        ? exec(
            newExecParams({
              name: 'openapi',
              command: 'pnpm',
              args: ['--dir', join(cwd, 'apps', 'api'), 'run', 'openapi:check'],
              cwd,
            }),
          ).map((openApiResult) => [...priorChecks, openApiResult])
        : okAsync(priorChecks),
    )
    .map((checks) =>
      VerifyReportSchema.parse({
        command: 'verify',
        ok: checks.every((check) => check.ok),
        cwd: DirectoryPathSchema.parse(cwd),
        checks,
      }),
    );
};
