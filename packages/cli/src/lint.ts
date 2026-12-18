import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { okAsync, type ResultAsync } from 'neverthrow';
import { LintReportSchema, type LintDeps, type LintReport } from './lint.type.js';
import { newExecParams, resolveBin, runExec } from './runner.js';
import {
  DirectoryPathSchema,
  type CheckResult,
  type ExecParams,
  type ExecRunner,
} from './runner.type.js';

const buildLintTasks = (cwd: string, fix: boolean): readonly ExecParams[] => {
  const oxlintConfig = join(cwd, 'oxlint.json');
  const eslintConfig = join(cwd, 'eslint.config.mjs');
  const depCruiserConfig = join(cwd, '.dependency-cruiser.cjs');
  const depTargets = ['apps', 'packages'].filter((dir) => existsSync(join(cwd, dir)));
  const lsLintConfig = join(cwd, '.ls-lint.yml');

  return [
    newExecParams({
      name: 'biome',
      command: resolveBin(cwd, 'biome'),
      args: ['format', ...(fix ? ['--write'] : []), '.'],
      cwd,
    }),
    newExecParams({
      name: 'oxlint',
      command: resolveBin(cwd, 'oxlint'),
      args: [...(existsSync(oxlintConfig) ? ['-c', oxlintConfig] : []), '--deny-warnings', '.'],
      cwd,
    }),
    ...(existsSync(eslintConfig)
      ? [
          newExecParams({
            name: 'eslint',
            command: resolveBin(cwd, 'eslint'),
            args: ['--no-warn-ignored', '.'],
            cwd,
          }),
        ]
      : []),
    ...(existsSync(depCruiserConfig) && depTargets.length > 0
      ? [
          newExecParams({
            name: 'dependency-cruiser',
            command: resolveBin(cwd, 'depcruise'),
            args: ['--config', depCruiserConfig, ...depTargets],
            cwd,
          }),
        ]
      : []),
    ...(existsSync(lsLintConfig)
      ? [
          newExecParams({
            name: 'ls-lint',
            command: resolveBin(cwd, 'ls-lint'),
            args: ['--config', lsLintConfig],
            cwd,
          }),
        ]
      : []),
  ];
};

const runSequentially = (
  tasks: readonly ExecParams[],
  exec: ExecRunner,
): ResultAsync<readonly CheckResult[], never> =>
  tasks.reduce<ResultAsync<readonly CheckResult[], never>>(
    (acc, task) => acc.andThen((results) => exec(task).map((result) => [...results, result])),
    okAsync([]),
  );

export const runLint = (
  options: { readonly cwd: string; readonly fix?: boolean },
  deps: LintDeps = {},
): ResultAsync<LintReport, never> => {
  const exec = deps.exec ?? runExec;
  const tasks = buildLintTasks(options.cwd, options.fix ?? false);
  return runSequentially(tasks, exec).map((checks) =>
    LintReportSchema.parse({
      command: 'lint',
      ok: checks.every((check) => check.ok),
      cwd: DirectoryPathSchema.parse(options.cwd),
      checks,
    }),
  );
};
