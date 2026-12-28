import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type InternalError,
  type InvalidArgumentError,
  newInternalError,
  validateZodSchema,
} from '@keel/runtime';
import { okAsync, type ResultAsync } from 'neverthrow';
import { type LintDeps, LintOptionsSchema, type LintReport, type LintTask } from './lint.type.ts';
import { parseExecParams, resolveBin, runExec } from './runner.ts';
import {
  type CheckResult,
  CheckResultSchema,
  CommandNameSchema,
  type DirectoryPath,
  type ExecRunner,
} from './runner.type.ts';

const BIOME_CONFIGS = ['biome.json', 'biome.jsonc'];
const OXLINT_CONFIGS = ['oxlint.json', '.oxlintrc.json'];
const ESLINT_CONFIGS = [
  'eslint.config.mjs',
  'eslint.config.js',
  'eslint.config.cjs',
  'eslint.config.ts',
  'eslint.config.mts',
  'eslint.config.cts',
];
const DEPCRUISE_CONFIGS = [
  '.dependency-cruiser.cjs',
  '.dependency-cruiser.js',
  '.dependency-cruiser.mjs',
];
const DEPCRUISE_TARGET_DIRS = ['apps', 'packages', 'src'];
const LSLINT_CONFIGS = ['.ls-lint.yml', '.ls-lint.yaml', 'ls-lint.yml', 'ls-lint.yaml'];
const MISSING_REQUIREMENT_EXIT_CODE = 2;
const MISSING_TSGOLINT_MARKER = 'Failed to find type-aware linter executable';
const MISSING_TSGOLINT_GUIDANCE =
  '解決方法: ルートの package.json に oxlint-tsgolint を追加してください (pnpm add -D oxlint-tsgolint)';
const cliRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const findExisting = (cwd: DirectoryPath, candidates: readonly string[]): readonly string[] =>
  candidates.filter((name) => existsSync(join(cwd, name)));

const findBundledTsgolint = (dir: string): string | undefined => {
  const candidate = join(dir, 'node_modules', 'oxlint-tsgolint', 'bin', 'tsgolint.js');
  if (existsSync(candidate)) {
    return candidate;
  }
  const parent = dirname(dir);
  return parent === dir ? undefined : findBundledTsgolint(parent);
};

const defaultResolveTsgolint = (cwd: DirectoryPath): string | undefined => {
  const localBin = join(cwd, 'node_modules', '.bin', 'tsgolint');
  return existsSync(localBin) ? undefined : findBundledTsgolint(cliRoot);
};

const enrichOxlintResult = (result: CheckResult): ResultAsync<CheckResult, InternalError> => {
  if (result.ok) {
    return okAsync(result);
  }
  const combined = `${result.stdout}\n${result.stderr}`;
  if (!combined.includes(MISSING_TSGOLINT_MARKER)) {
    return okAsync(result);
  }
  const stderr =
    result.stderr === ''
      ? MISSING_TSGOLINT_GUIDANCE
      : `${result.stderr}\n${MISSING_TSGOLINT_GUIDANCE}`;
  return validateZodSchema(CheckResultSchema, { ...result, stderr })
    .mapErr(newInternalError)
    .asyncAndThen((enriched) => okAsync(enriched));
};

const newMissingTask =
  (name: string, message: string): LintTask =>
  () =>
    validateZodSchema(CheckResultSchema, {
      status: 'failed',
      ok: false,
      name,
      durationMs: 0,
      exitCode: MISSING_REQUIREMENT_EXIT_CODE,
      stdout: '',
      stderr: message,
    })
      .mapErr(newInternalError)
      .asyncAndThen((result) => okAsync(result));

const newExecTask =
  (cwd: DirectoryPath, name: string, binName: string, args: readonly string[]): LintTask =>
  (exec) =>
    validateZodSchema(CommandNameSchema, binName)
      .andThen((command) => parseExecParams({ name, command: resolveBin(cwd, command), args, cwd }))
      .mapErr(newInternalError)
      .asyncAndThen(exec);

const newConfiguredTask = (
  cwd: DirectoryPath,
  spec: {
    readonly name: string;
    readonly binName: string;
    readonly candidates: readonly string[];
    readonly newArgs: (configName: string) => readonly string[];
  },
): LintTask => {
  const [configName] = findExisting(cwd, spec.candidates);
  return configName === undefined
    ? newMissingTask(
        spec.name,
        `設定ファイルが見つかりません。次のいずれかを配置してください: ${spec.candidates.join(', ')}`,
      )
    : newExecTask(cwd, spec.name, spec.binName, spec.newArgs(configName));
};

const newOxlintTask = (
  cwd: DirectoryPath,
  resolveTsgolint: (targetCwd: DirectoryPath) => string | undefined,
): LintTask => {
  const [configName] = findExisting(cwd, OXLINT_CONFIGS);
  if (configName === undefined) {
    return newMissingTask(
      'oxlint',
      `設定ファイルが見つかりません。次のいずれかを配置してください: ${OXLINT_CONFIGS.join(', ')}`,
    );
  }
  const oxlintArgs = ['-c', configName, '--type-aware', '--type-check', '--deny-warnings', '.'];
  const tsgolintPath = resolveTsgolint(cwd);
  return (exec) =>
    validateZodSchema(CommandNameSchema, 'oxlint')
      .andThen((command) => {
        const resolvedOxlint = resolveBin(cwd, command);
        return tsgolintPath === undefined
          ? parseExecParams({ name: 'oxlint', command: resolvedOxlint, args: oxlintArgs, cwd })
          : parseExecParams({
              name: 'oxlint',
              command: 'env',
              args: [`OXLINT_TSGOLINT_PATH=${tsgolintPath}`, resolvedOxlint, ...oxlintArgs],
              cwd,
            });
      })
      .mapErr(newInternalError)
      .asyncAndThen(exec)
      .andThen(enrichOxlintResult);
};

const newDepCruiseTask = (cwd: DirectoryPath): LintTask => {
  const targets = findExisting(cwd, DEPCRUISE_TARGET_DIRS);
  return targets.length === 0
    ? newMissingTask(
        'dependency-cruiser',
        `検査対象ディレクトリが見つかりません。次のいずれかを配置してください: ${DEPCRUISE_TARGET_DIRS.join(', ')}`,
      )
    : newConfiguredTask(cwd, {
        name: 'dependency-cruiser',
        binName: 'depcruise',
        candidates: DEPCRUISE_CONFIGS,
        newArgs: (configName) => ['--config', configName, ...targets],
      });
};

const buildLintTasks = (
  cwd: DirectoryPath,
  fix: boolean,
  resolveTsgolint: (targetCwd: DirectoryPath) => string | undefined,
): readonly LintTask[] => [
  newConfiguredTask(cwd, {
    name: 'biome',
    binName: 'biome',
    candidates: BIOME_CONFIGS,
    newArgs: () => ['format', ...(fix ? ['--write'] : []), '.'],
  }),
  newOxlintTask(cwd, resolveTsgolint),
  newConfiguredTask(cwd, {
    name: 'eslint',
    binName: 'eslint',
    candidates: ESLINT_CONFIGS,
    newArgs: () => ['--no-warn-ignored', '.'],
  }),
  newDepCruiseTask(cwd),
  newConfiguredTask(cwd, {
    name: 'ls-lint',
    binName: 'ls-lint',
    candidates: LSLINT_CONFIGS,
    newArgs: (configName) => ['--config', configName],
  }),
];

const runSequentially = (
  tasks: readonly LintTask[],
  exec: ExecRunner,
): ResultAsync<readonly CheckResult[], InternalError> =>
  tasks.reduce<ResultAsync<readonly CheckResult[], InternalError>>(
    (acc, task) => acc.andThen((results) => task(exec).map((result) => [...results, result])),
    okAsync<readonly CheckResult[], InternalError>([]),
  );

export const runLint = (
  options: { readonly cwd: string; readonly fix?: boolean },
  deps: LintDeps & { readonly resolveTsgolint?: (cwd: DirectoryPath) => string | undefined } = {},
): ResultAsync<LintReport, InvalidArgumentError | InternalError> =>
  validateZodSchema(LintOptionsSchema, options).asyncAndThen((parsed) =>
    runSequentially(
      buildLintTasks(
        parsed.cwd,
        parsed.fix ?? false,
        deps.resolveTsgolint ?? defaultResolveTsgolint,
      ),
      deps.exec ?? runExec,
    ).map((checks) => ({
      command: 'lint',
      ok: checks.length > 0 && checks.every((check) => check.ok),
      checks,
    })),
  );
