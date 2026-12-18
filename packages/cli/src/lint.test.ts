import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { okAsync } from 'neverthrow';
import { afterEach, describe, expect, it } from 'vitest';
import { runLint } from './lint.js';
import { LintReportSchema } from './lint.type.js';
import { newCheckResult } from './runner.js';
import type { ExecParams, ExecRunner } from './runner.type.js';

const tempDirs: string[] = [];

const createTempProject = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'keel-lint-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('runLint', () => {
  it('設定ファイルが存在しない場合は biome と oxlint のみを実行する', async () => {
    const cwd = createTempProject();
    const calls: ExecParams[] = [];
    const fakeExec: ExecRunner = (params) => {
      calls.push(params);
      return okAsync(
        newCheckResult({
          name: params.name,
          ok: true,
          durationMs: 5,
          exitCode: 0,
          stdout: '',
          stderr: '',
        }),
      );
    };

    const result = await runLint({ cwd }, { exec: fakeExec });

    expect(result.isOk()).toBe(true);
    const report = result._unsafeUnwrap();
    expect(LintReportSchema.safeParse(report).success).toBe(true);
    expect(report.ok).toBe(true);
    expect(report.command).toBe('lint');
    expect(report.cwd).toBe(cwd);
    expect(calls.map((c) => c.name)).toEqual(['biome', 'oxlint']);
    expect(calls[0]?.args).toEqual(['format', '.']);
    expect(calls[1]?.args).toEqual(['--deny-warnings', '.']);
  });

  it('fix=true と全設定ファイルがある場合は全 5 チェックを適切な引数で実行する', async () => {
    const cwd = createTempProject();
    writeFileSync(join(cwd, 'oxlint.json'), '{}');
    writeFileSync(join(cwd, 'eslint.config.mjs'), 'export default [];');
    writeFileSync(join(cwd, '.dependency-cruiser.cjs'), 'module.exports = {};');
    writeFileSync(join(cwd, '.ls-lint.yml'), 'ls: {}');
    mkdirSync(join(cwd, 'apps'), { recursive: true });
    mkdirSync(join(cwd, 'packages'), { recursive: true });

    const calls: ExecParams[] = [];
    const fakeExec: ExecRunner = (params) => {
      calls.push(params);
      return okAsync(
        newCheckResult({
          name: params.name,
          ok: true,
          durationMs: 10,
          exitCode: 0,
          stdout: '',
          stderr: '',
        }),
      );
    };

    const result = await runLint({ cwd, fix: true }, { exec: fakeExec });
    const report = result._unsafeUnwrap();

    expect(report.ok).toBe(true);
    expect(calls.map((c) => c.name)).toEqual([
      'biome',
      'oxlint',
      'eslint',
      'dependency-cruiser',
      'ls-lint',
    ]);
    expect(calls[0]?.args).toEqual(['format', '--write', '.']);
    expect(calls[1]?.args).toEqual(['-c', join(cwd, 'oxlint.json'), '--deny-warnings', '.']);
    expect(calls[2]?.args).toEqual(['--no-warn-ignored', '.']);
    expect(calls[3]?.args).toEqual([
      '--config',
      join(cwd, '.dependency-cruiser.cjs'),
      'apps',
      'packages',
    ]);
    expect(calls[4]?.args).toEqual(['--config', join(cwd, '.ls-lint.yml')]);
  });

  it('dependency-cruiser 設定があっても apps と packages が無ければ実行しない', async () => {
    const cwd = createTempProject();
    writeFileSync(join(cwd, '.dependency-cruiser.cjs'), 'module.exports = {};');

    const calls: ExecParams[] = [];
    const fakeExec: ExecRunner = (params) => {
      calls.push(params);
      return okAsync(
        newCheckResult({
          name: params.name,
          ok: true,
          durationMs: 1,
          exitCode: 0,
          stdout: '',
          stderr: '',
        }),
      );
    };

    await runLint({ cwd }, { exec: fakeExec });

    expect(calls.map((c) => c.name)).toEqual(['biome', 'oxlint']);
  });

  it('いずれかのチェックが失敗すると後続も実行した上でレポートの ok が false になる', async () => {
    const cwd = createTempProject();
    writeFileSync(join(cwd, 'eslint.config.mjs'), 'export default [];');

    const fakeExec: ExecRunner = (params) =>
      okAsync(
        newCheckResult({
          name: params.name,
          ok: params.name !== 'oxlint',
          durationMs: 3,
          exitCode: params.name === 'oxlint' ? 1 : 0,
          stdout: '',
          stderr: params.name === 'oxlint' ? 'lint error' : '',
        }),
      );

    const result = await runLint({ cwd }, { exec: fakeExec });
    const report = result._unsafeUnwrap();

    expect(report.ok).toBe(false);
    expect(report.checks.map((c) => c.name)).toEqual(['biome', 'oxlint', 'eslint']);
    expect(report.checks.map((c) => c.ok)).toEqual([true, false, true]);
  });
});
