import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  type InternalError,
  type InvalidArgumentError,
  type NotFoundError,
  newInternalError,
  validateZodSchema,
} from '@keel/runtime';
import { okAsync, Result, type ResultAsync } from 'neverthrow';
import { isKeelItself } from './lint-config.ts';
import type { ProjectPath } from './lint-config.type.ts';
import { listProjectFiles } from './lint-config-files.ts';
import { isProjectTsconfig } from './lint-config-tsconfig.ts';
import { parseExecParams, resolveBin } from './runner.ts';
import {
  type CommandName,
  type DirectoryPath,
  type ExecRunner,
  ToolBinNameSchema,
} from './runner.type.ts';
import {
  PackageJsonVersionSchema,
  type PackageVersion,
  type VerifyCheckResult,
  VerifyCheckResultSchema,
  type VerifyError,
} from './verify.type.ts';
import type { KeelTypeScript, TsconfigOutcome } from './verify-keel-typecheck.type.ts';

const KEEL_TYPECHECK_CHECK = 'typecheck:keel';
const SETUP_FAILURE_EXIT_CODE = 2;
const KEEL_ITSELF_REASON = 'keel 自身は案件の形ではないため対象外です';
const NO_TSCONFIG_REASON =
  'apps/*・packages/*・e2e の直下に tsconfig*.json が 1 つも無いため対象外です';
const TSC_FLAGS = [
  '--noEmit',
  '--composite',
  'false',
  '--incremental',
  'false',
  '--pretty',
  'false',
];

const describeCause = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

const readJson = Result.fromThrowable(
  (path: string): unknown => JSON.parse(readFileSync(path, 'utf8')),
  (cause) => newInternalError(cause),
);

const describeToolError = (error: InternalError | InvalidArgumentError | NotFoundError): string =>
  error.kind === 'Internal'
    ? `keel の側の TypeScript の版を読めません。keel のリポジトリで pnpm install を実行してください: ${describeCause(error.cause)}`
    : error.message;

const readInstalledVersion = (
  command: CommandName,
): Result<PackageVersion, InternalError | InvalidArgumentError> =>
  readJson(join(dirname(dirname(command)), 'typescript', 'package.json'))
    .andThen((raw) => validateZodSchema(PackageJsonVersionSchema, raw))
    .map(({ version }) => version);

const findKeelTypeScript = (): Result<KeelTypeScript, string> =>
  validateZodSchema(ToolBinNameSchema, 'tsc')
    .andThen(resolveBin)
    .andThen((command) => readInstalledVersion(command).map((version) => ({ command, version })))
    .mapErr(describeToolError);

const liftCheck = (raw: unknown): ResultAsync<VerifyCheckResult, VerifyError> =>
  validateZodSchema(VerifyCheckResultSchema, raw).asyncAndThen((check) => okAsync(check));

const UNMEASURED_FIELDS = { name: KEEL_TYPECHECK_CHECK, durationMs: 0, stdout: '' };

const newSetupFailedCheck = (message: string): ResultAsync<VerifyCheckResult, VerifyError> =>
  liftCheck({
    ...UNMEASURED_FIELDS,
    status: 'failed',
    ok: false,
    exitCode: SETUP_FAILURE_EXIT_CODE,
    stderr: message,
  });

const newSkippedCheck = (params: {
  readonly reason: string;
  readonly basis?: 'keel-itself';
}): ResultAsync<VerifyCheckResult, VerifyError> =>
  liftCheck({
    ...UNMEASURED_FIELDS,
    ...params,
    status: 'skipped',
    ok: true,
    skipped: true,
    exitCode: 0,
    stderr: '',
  });

const describeOutcome = ({ tsconfig, check }: TsconfigOutcome): readonly string[] =>
  [`[${tsconfig}] 終了コード ${check.exitCode}`, check.stdout, check.stderr].filter(
    (text) => text !== '',
  );

const describeFailures = (failures: readonly TsconfigOutcome[], version: PackageVersion): string =>
  [
    `keel が持っている TypeScript ${version} の型チェックが失敗しました。案件の typecheck が通っているときは、案件の TypeScript の版と、案件の typecheck がどの tsconfig を見ているかを確かめてください。失敗した tsconfig:`,
    ...failures.map(({ tsconfig, check }) => `- ${tsconfig}（終了コード ${check.exitCode}）`),
  ].join('\n');

const newTypecheckResult = (
  outcomes: readonly TsconfigOutcome[],
  version: PackageVersion,
): ResultAsync<VerifyCheckResult, VerifyError> => {
  const failures = outcomes.filter(({ check }) => !check.ok);
  const passed = failures.length === 0;
  return liftCheck({
    status: passed ? 'passed' : 'failed',
    ok: passed,
    name: KEEL_TYPECHECK_CHECK,
    durationMs: outcomes.reduce((total, { check }) => total + check.durationMs, 0),
    exitCode: failures[0]?.check.exitCode ?? 0,
    stdout: [
      ...outcomes.flatMap(describeOutcome),
      `keel が持っている TypeScript ${version} で ${outcomes.length} 件の tsconfig を型チェックしました`,
    ].join('\n'),
    stderr: passed ? '' : describeFailures(failures, version),
  });
};

const runTsconfig = (params: {
  readonly exec: ExecRunner;
  readonly cwd: DirectoryPath;
  readonly command: CommandName;
  readonly tsconfig: ProjectPath;
}): ResultAsync<TsconfigOutcome, VerifyError> =>
  parseExecParams({
    name: KEEL_TYPECHECK_CHECK,
    command: params.command,
    args: ['-p', params.tsconfig, ...TSC_FLAGS],
    cwd: params.cwd,
  })
    .asyncAndThen(params.exec)
    .map((check) => ({ tsconfig: params.tsconfig, check }));

const runTsconfigsInOrder = (params: {
  readonly exec: ExecRunner;
  readonly cwd: DirectoryPath;
  readonly command: CommandName;
  readonly tsconfigs: readonly ProjectPath[];
}): ResultAsync<readonly TsconfigOutcome[], VerifyError> =>
  params.tsconfigs.reduce<ResultAsync<readonly TsconfigOutcome[], VerifyError>>(
    (prior, tsconfig) =>
      prior.andThen((outcomes) =>
        runTsconfig({ ...params, tsconfig }).map((outcome) => [...outcomes, outcome]),
      ),
    okAsync([]),
  );

const checkTsconfigs = (params: {
  readonly exec: ExecRunner;
  readonly cwd: DirectoryPath;
  readonly tsconfigs: readonly ProjectPath[];
}): ResultAsync<VerifyCheckResult, VerifyError> =>
  params.tsconfigs.length === 0
    ? newSkippedCheck({ reason: NO_TSCONFIG_REASON })
    : findKeelTypeScript().match(
        ({ command, version }) =>
          runTsconfigsInOrder({ ...params, command }).andThen((outcomes) =>
            newTypecheckResult(outcomes, version),
          ),
        newSetupFailedCheck,
      );

export const runKeelTypecheck = (
  exec: ExecRunner,
  cwd: DirectoryPath,
): ResultAsync<VerifyCheckResult, VerifyError> =>
  isKeelItself(cwd)
    ? newSkippedCheck({ reason: KEEL_ITSELF_REASON, basis: 'keel-itself' })
    : listProjectFiles(cwd).match(
        (files) => checkTsconfigs({ exec, cwd, tsconfigs: files.filter(isProjectTsconfig) }),
        newSetupFailedCheck,
      );
