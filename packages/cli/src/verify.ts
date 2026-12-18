import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runLint } from './lint.js';
import { runExec, type CheckResult } from './runner.js';

export interface VerifyOptions {
  readonly cwd: string;
}

export interface VerifyReport {
  readonly command: 'verify';
  readonly ok: boolean;
  readonly cwd: string;
  readonly checks: readonly CheckResult[];
}

function readPackageScripts(pkgPath: string): Record<string, string> {
  if (!existsSync(pkgPath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
      scripts?: Record<string, string>;
    };
    return parsed.scripts ?? {};
  } catch {
    return {};
  }
}

export async function runVerify(options: VerifyOptions): Promise<VerifyReport> {
  const { cwd } = options;
  const checks: CheckResult[] = [];

  const rootScripts = readPackageScripts(join(cwd, 'package.json'));
  const apiScripts = readPackageScripts(join(cwd, 'apps', 'api', 'package.json'));

  checks.push(
    await runExec({
      name: 'typecheck',
      command: 'pnpm',
      args: rootScripts.typecheck ? ['run', 'typecheck'] : ['-r', '--if-present', 'typecheck'],
      cwd,
    }),
  );

  const lintReport = await runLint({ cwd, fix: false });
  for (const check of lintReport.checks) {
    checks.push({
      ...check,
      name: `lint:${check.name}`,
    });
  }

  checks.push(
    await runExec({
      name: 'test',
      command: 'pnpm',
      args: rootScripts.test ? ['run', 'test'] : ['-r', '--if-present', 'test'],
      cwd,
    }),
  );

  if (apiScripts['openapi:check']) {
    checks.push(
      await runExec({
        name: 'openapi',
        command: 'pnpm',
        args: ['--dir', join(cwd, 'apps', 'api'), 'run', 'openapi:check'],
        cwd,
      }),
    );
  }

  return {
    command: 'verify',
    ok: checks.every((c) => c.ok),
    cwd,
    checks,
  };
}
