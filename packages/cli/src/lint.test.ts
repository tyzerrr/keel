import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newInternalError, validateZodSchema } from '@keel/runtime';
import { okAsync } from 'neverthrow';
import { afterEach, describe, expect, it } from 'vitest';
import { runLint } from './lint.ts';
import { LintReportSchema } from './lint.type.ts';
import { CheckResultSchema, type ExecParams, type ExecRunner } from './runner.type.ts';

const tempDirs: string[] = [];

const createTempProject = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'keel-lint-'));
  tempDirs.push(dir);
  return dir;
};

const writeStandardConfigs = (cwd: string): void => {
  writeFileSync(join(cwd, 'biome.json'), '{}');
  writeFileSync(join(cwd, 'oxlint.json'), '{}');
  writeFileSync(join(cwd, 'eslint.config.mjs'), 'export default [];');
  writeFileSync(join(cwd, '.dependency-cruiser.cjs'), 'module.exports = {};');
  writeFileSync(join(cwd, '.ls-lint.yml'), 'ls: {}');
  mkdirSync(join(cwd, 'apps'), { recursive: true });
  mkdirSync(join(cwd, 'packages'), { recursive: true });
};

const createRecordingExec = (calls: ExecParams[], failingName?: string): ExecRunner => {
  return (params) => {
    calls.push(params);
    const failed = params.name === failingName;
    return validateZodSchema(CheckResultSchema, {
      status: failed ? 'failed' : 'passed',
      ok: !failed,
      name: params.name,
      durationMs: 5,
      exitCode: failed ? 1 : 0,
      stdout: '',
      stderr: failed ? 'lint error' : '',
    })
      .mapErr(newInternalError)
      .asyncAndThen((result) => okAsync(result));
  };
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('runLint', () => {
  it('設定ファイルが 1 つも無い場合はツールを起動せず全チェックを失敗として記録し ok=false を返す', async () => {
    const cwd = createTempProject();
    const calls: ExecParams[] = [];

    const result = await runLint({ cwd }, { exec: createRecordingExec(calls) });

    const report = result._unsafeUnwrap();
    expect(LintReportSchema.safeParse(report).success).toBe(true);
    expect(report.ok).toBe(false);
    expect(report.command).toBe('lint');
    expect(calls).toEqual([]);
    expect(report.checks.map((c) => c.name)).toEqual([
      'biome',
      'oxlint',
      'eslint',
      'dependency-cruiser',
      'ls-lint',
    ]);
    expect(report.checks.every((c) => !c.ok && c.exitCode === 2)).toBe(true);
    expect(report.checks[2]?.stderr).toContain('eslint.config.js');
    expect(report.checks[4]?.stderr).toContain('.ls-lint.yaml');
  });

  it('fix=true と標準設定ファイルがある場合は全 5 チェックを cwd 相対の設定パスで実行する', async () => {
    const cwd = createTempProject();
    writeStandardConfigs(cwd);
    const calls: ExecParams[] = [];

    const result = await runLint({ cwd, fix: true }, { exec: createRecordingExec(calls) });

    expect(result._unsafeUnwrap().ok).toBe(true);
    expect(calls.map((c) => c.name)).toEqual([
      'biome',
      'oxlint',
      'eslint',
      'dependency-cruiser',
      'ls-lint',
    ]);
    expect(calls.map((c) => c.args)).toEqual([
      ['format', '--write', '.'],
      ['-c', 'oxlint.json', '--deny-warnings', '.'],
      ['--no-warn-ignored', '.'],
      ['--config', '.dependency-cruiser.cjs', 'apps', 'packages'],
      ['--config', '.ls-lint.yml'],
    ]);
  });

  it('別拡張子の設定ファイルと src 構成でもスキップせず全チェックを実行する', async () => {
    const cwd = createTempProject();
    writeFileSync(join(cwd, 'biome.jsonc'), '{}');
    writeFileSync(join(cwd, '.oxlintrc.json'), '{}');
    writeFileSync(join(cwd, 'eslint.config.js'), 'export default [];');
    writeFileSync(join(cwd, '.dependency-cruiser.js'), 'module.exports = {};');
    writeFileSync(join(cwd, '.ls-lint.yaml'), 'ls: {}');
    mkdirSync(join(cwd, 'src'), { recursive: true });
    const calls: ExecParams[] = [];

    const result = await runLint({ cwd }, { exec: createRecordingExec(calls) });

    expect(result._unsafeUnwrap().ok).toBe(true);
    expect(calls.map((c) => c.args)).toEqual([
      ['format', '.'],
      ['-c', '.oxlintrc.json', '--deny-warnings', '.'],
      ['--no-warn-ignored', '.'],
      ['--config', '.dependency-cruiser.js', 'src'],
      ['--config', '.ls-lint.yaml'],
    ]);
  });

  it('dependency-cruiser 設定があっても検査対象ディレクトリが無ければ失敗として記録する', async () => {
    const cwd = createTempProject();
    writeStandardConfigs(cwd);
    rmSync(join(cwd, 'apps'), { recursive: true });
    rmSync(join(cwd, 'packages'), { recursive: true });
    const calls: ExecParams[] = [];

    const result = await runLint({ cwd }, { exec: createRecordingExec(calls) });

    const report = result._unsafeUnwrap();
    expect(report.ok).toBe(false);
    expect(calls.map((c) => c.name)).toEqual(['biome', 'oxlint', 'eslint', 'ls-lint']);
    const depCheck = report.checks.find((c) => c.name === 'dependency-cruiser');
    expect(depCheck?.ok).toBe(false);
    expect(depCheck?.exitCode).toBe(2);
  });

  it('いずれかのチェックが失敗すると後続も実行した上でレポートの ok が false になる', async () => {
    const cwd = createTempProject();
    writeStandardConfigs(cwd);
    const calls: ExecParams[] = [];

    const result = await runLint({ cwd }, { exec: createRecordingExec(calls, 'oxlint') });

    const report = result._unsafeUnwrap();
    expect(report.ok).toBe(false);
    expect(report.checks.map((c) => c.ok)).toEqual([true, false, true, true, true]);
  });

  it('異なるディレクトリの同一構成プロジェクトでは実行内容とレポートが一致し絶対パスを含まない', async () => {
    const first = createTempProject();
    const second = createTempProject();
    writeStandardConfigs(first);
    writeStandardConfigs(second);
    const firstCalls: ExecParams[] = [];
    const secondCalls: ExecParams[] = [];

    const firstResult = await runLint({ cwd: first }, { exec: createRecordingExec(firstCalls) });
    const secondResult = await runLint({ cwd: second }, { exec: createRecordingExec(secondCalls) });

    expect(firstCalls.map((c) => c.args)).toEqual(secondCalls.map((c) => c.args));
    expect(JSON.stringify(firstResult._unsafeUnwrap())).toBe(
      JSON.stringify(secondResult._unsafeUnwrap()),
    );
    expect(JSON.stringify(firstResult._unsafeUnwrap())).not.toContain(first);
  });

  it('cwd が空文字の場合は例外を投げず InvalidArgument エラーを返す', async () => {
    const calls: ExecParams[] = [];

    const result = await runLint({ cwd: '' }, { exec: createRecordingExec(calls) });

    expect(result._unsafeUnwrapErr().kind).toBe('InvalidArgument');
    expect(calls).toEqual([]);
  });

  it('実プロセス実行でフォーマット違反がある場合は reject せず biome チェックを失敗として返す', async () => {
    const cwd = createTempProject();
    writeFileSync(join(cwd, 'biome.json'), '{}');
    writeFileSync(join(cwd, 'bad.ts'), 'export const   x =   1 ;\n');

    const result = await runLint({ cwd });

    const report = result._unsafeUnwrap();
    expect(report.ok).toBe(false);
    const biomeCheck = report.checks.find((c) => c.name === 'biome');
    expect(biomeCheck?.ok).toBe(false);
    expect(biomeCheck?.exitCode).toBe(1);
  });
});
