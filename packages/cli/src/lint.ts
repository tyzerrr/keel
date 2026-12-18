import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { resolveBin, runExec, type CheckResult } from './runner.js';

export interface LintOptions {
  readonly cwd: string;
  readonly fix?: boolean;
}

export interface LintReport {
  readonly command: 'lint';
  readonly ok: boolean;
  readonly cwd: string;
  readonly checks: readonly CheckResult[];
}

export async function runLint(options: LintOptions): Promise<LintReport> {
  const { cwd, fix = false } = options;
  const checks: CheckResult[] = [];

  const biomeArgs = ['format', ...(fix ? ['--write'] : []), '.'];
  checks.push(
    await runExec({
      name: 'biome',
      command: resolveBin(cwd, 'biome'),
      args: biomeArgs,
      cwd,
    }),
  );

  const oxlintConfig = join(cwd, 'oxlint.json');
  const oxlintArgs = [
    ...(existsSync(oxlintConfig) ? ['-c', oxlintConfig] : []),
    '--deny-warnings',
    '.',
  ];
  checks.push(
    await runExec({
      name: 'oxlint',
      command: resolveBin(cwd, 'oxlint'),
      args: oxlintArgs,
      cwd,
    }),
  );

  const eslintConfig = join(cwd, 'eslint.config.mjs');
  if (existsSync(eslintConfig)) {
    checks.push(
      await runExec({
        name: 'eslint',
        command: resolveBin(cwd, 'eslint'),
        args: ['--no-warn-ignored', '.'],
        cwd,
      }),
    );
  }

  const depCruiserConfig = join(cwd, '.dependency-cruiser.cjs');
  const depTargets = ['apps', 'packages'].filter((dir) => existsSync(join(cwd, dir)));
  if (existsSync(depCruiserConfig) && depTargets.length > 0) {
    checks.push(
      await runExec({
        name: 'dependency-cruiser',
        command: resolveBin(cwd, 'depcruise'),
        args: ['--config', depCruiserConfig, ...depTargets],
        cwd,
      }),
    );
  }

  const lsLintConfig = join(cwd, '.ls-lint.yml');
  if (existsSync(lsLintConfig)) {
    checks.push(
      await runExec({
        name: 'ls-lint',
        command: resolveBin(cwd, 'ls-lint'),
        args: ['--config', lsLintConfig],
        cwd,
      }),
    );
  }

  return {
    command: 'lint',
    ok: checks.every((c) => c.ok),
    cwd,
    checks,
  };
}
