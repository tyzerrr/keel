import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type InternalError,
  type InvalidArgumentError,
  newInternalError,
  validateZodSchema,
} from '@keel/runtime';
import { err, ok, okAsync, type Result, type ResultAsync } from 'neverthrow';
import { runConfigCheck } from './lint-config.ts';
import { type LintDeps, LintOptionsSchema, type LintReport, type LintTask } from './lint.type.ts';
import { resolveProjectShape } from './project-shape.ts';
import { parseExecParams, resolveBin, runExec } from './runner.ts';
import {
  type CheckResult,
  CheckResultSchema,
  type CommandName,
  type DirectoryPath,
  type ExecRunner,
  type ToolBinName,
  ToolBinNameSchema,
} from './runner.type.ts';

const BIOME_CONFIGS = ['biome.json', 'biome.jsonc', '.biome.json', '.biome.jsonc'];
const OXLINT_CONFIGS = [
  'oxlint.json',
  '.oxlintrc.json',
  '.oxlintrc.jsonc',
  'oxlint.config.ts',
  'oxlint.config.mts',
];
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
  '.dependency-cruiser.json',
];
const DEPCRUISE_TARGET_DIRS = ['apps', 'packages', 'e2e', 'src'];
const LSLINT_CONFIGS = ['.ls-lint.yml', '.ls-lint.yaml', 'ls-lint.yml', 'ls-lint.yaml'];
const MISSING_REQUIREMENT_EXIT_CODE = 2;
export const PROJECT_SHAPE_CHECK = 'project-shape';
const SHAPE_NOTICE = '次の minor から失敗になります:';
const SHAPE_NOTICE_MAX_BYTES = 2048;
const cliModulesDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'node_modules');
const MISSING_TSGOLINT_MESSAGE = `keel の側に oxlint-tsgolint が見つかりません。探した場所: ${cliModulesDir}。案件の node_modules は使いません。keel のリポジトリで pnpm install を実行してください`;

const findExisting = (cwd: DirectoryPath, candidates: readonly string[]): readonly string[] =>
  candidates.filter((name) => existsSync(join(cwd, name)));

const selectConfig = (
  cwd: DirectoryPath,
  candidates: readonly string[],
): Result<string, string> => {
  const [configName, ...rest] = findExisting(cwd, candidates);
  if (configName === undefined) {
    return err(
      `設定ファイルが見つかりません。次のいずれかを配置してください: ${candidates.join(', ')}`,
    );
  }
  return rest.length === 0
    ? ok(configName)
    : err(
        `設定ファイルが複数あり、どれを使うか決められません。1 つだけ残してください: ${[configName, ...rest].join(', ')}`,
      );
};

const resolveBundledTsgolint = (): string | undefined => {
  const path = join(cliModulesDir, 'oxlint-tsgolint', 'bin', 'tsgolint.js');
  return existsSync(path) ? path : undefined;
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
  (params: {
    readonly cwd: DirectoryPath;
    readonly name: string;
    readonly binName: string;
    readonly newInvocation: (bin: CommandName) => {
      readonly command: string;
      readonly args: readonly string[];
    };
  }): LintTask =>
  (exec) =>
    validateZodSchema<ToolBinName>(ToolBinNameSchema, params.binName)
      .mapErr(newInternalError)
      .asyncAndThen((binName) =>
        resolveBin(binName).match(
          (bin) =>
            parseExecParams({
              name: params.name,
              cwd: params.cwd,
              ...params.newInvocation(bin),
            })
              .mapErr(newInternalError)
              .asyncAndThen(exec),
          ({ message }) => newMissingTask(params.name, message)(exec),
        ),
      );

const newConfiguredTask = (
  cwd: DirectoryPath,
  spec: {
    readonly name: string;
    readonly binName: string;
    readonly candidates: readonly string[];
    readonly newArgs: (configName: string) => readonly string[];
  },
): LintTask =>
  selectConfig(cwd, spec.candidates).match(
    (configName) =>
      newExecTask({
        cwd,
        name: spec.name,
        binName: spec.binName,
        newInvocation: (bin) => ({ command: bin, args: spec.newArgs(configName) }),
      }),
    (message) => newMissingTask(spec.name, message),
  );

const newOxlintExecTask = (
  cwd: DirectoryPath,
  configName: string,
  tsgolintPath: string,
): LintTask =>
  newExecTask({
    cwd,
    name: 'oxlint',
    binName: 'oxlint',
    newInvocation: (bin) => ({
      command: 'env',
      args: [
        `OXLINT_TSGOLINT_PATH=${tsgolintPath}`,
        bin,
        '-c',
        configName,
        '--type-aware',
        '--type-check',
        '--deny-warnings',
        '--disable-nested-config',
        '--no-ignore=vcs,cli',
        '.',
      ],
    }),
  });

const newOxlintTask = (cwd: DirectoryPath, tsgolintPath: string | undefined): LintTask =>
  selectConfig(cwd, OXLINT_CONFIGS).match(
    (configName) =>
      tsgolintPath === undefined
        ? newMissingTask('oxlint', MISSING_TSGOLINT_MESSAGE)
        : newOxlintExecTask(cwd, configName, tsgolintPath),
    (message) => newMissingTask('oxlint', message),
  );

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

const newShapeNotice = (problems: readonly string[]): string => {
  const shown = problems.filter(
    (_, index) =>
      index === 0 ||
      Buffer.byteLength([SHAPE_NOTICE, ...problems.slice(0, index + 1)].join('\n'), 'utf8') <=
        SHAPE_NOTICE_MAX_BYTES,
  );
  const omitted = problems.length - shown.length;
  return [
    SHAPE_NOTICE,
    ...shown,
    ...(omitted === 0 ? [] : [`ほか ${omitted} 件は省きました`]),
  ].join('\n');
};

const reportProjectShape = (cwd: DirectoryPath): Result<CheckResult, InternalError> =>
  validateZodSchema(CheckResultSchema, {
    status: 'passed',
    ok: true,
    name: PROJECT_SHAPE_CHECK,
    durationMs: 0,
    exitCode: 0,
    stdout: resolveProjectShape(cwd).match(
      () => '',
      ({ problems }) => newShapeNotice(problems),
    ),
    stderr: '',
  }).mapErr(newInternalError);

const buildLintTasks = (
  cwd: DirectoryPath,
  fix: boolean,
  tsgolintPath: string | undefined,
): readonly LintTask[] => [
  newConfiguredTask(cwd, {
    name: 'biome',
    binName: 'biome',
    candidates: BIOME_CONFIGS,
    newArgs: () => ['format', ...(fix ? ['--write'] : []), '.'],
  }),
  newOxlintTask(cwd, tsgolintPath),
  newConfiguredTask(cwd, {
    name: 'eslint',
    binName: 'eslint',
    candidates: ESLINT_CONFIGS,
    newArgs: (configName) => ['-c', configName, '--no-warn-ignored', '--max-warnings', '0', '.'],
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
  deps: LintDeps & { readonly resolveTsgolint?: () => string | undefined } = {},
): ResultAsync<LintReport, InvalidArgumentError | InternalError> =>
  validateZodSchema(LintOptionsSchema, options).asyncAndThen((parsed) =>
    reportProjectShape(parsed.cwd)
      .andThen((shapeCheck) =>
        runConfigCheck({ cwd: parsed.cwd, fix: parsed.fix ?? false }).map((configChecks) => ({
          shapeCheck,
          configChecks,
        })),
      )
      .asyncAndThen(({ shapeCheck, configChecks }) =>
        runSequentially(
          buildLintTasks(
            parsed.cwd,
            parsed.fix ?? false,
            (deps.resolveTsgolint ?? resolveBundledTsgolint)(),
          ),
          deps.exec ?? runExec,
        ).map((toolChecks) => [shapeCheck, ...configChecks, ...toolChecks]),
      )
      .map((checks) => ({
        command: 'lint',
        ok: checks.length > 0 && checks.every((check) => check.ok),
        checks,
      })),
  );
