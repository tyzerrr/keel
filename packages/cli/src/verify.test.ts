import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newInternalError, validate } from '@keel/runtime';
import { okAsync } from 'neverthrow';
import { afterEach, describe, expect, it } from 'vitest';
import { CheckResultSchema, type ExecParams, type ExecRunner } from './runner.type.js';
import { runVerify } from './verify.js';
import { VerifyReportSchema } from './verify.type.js';

const tempDirs: string[] = [];

const createTempProject = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'keel-verify-'));
  tempDirs.push(dir);
  return dir;
};

const createLintReadyProject = (): string => {
  const cwd = createTempProject();
  writeFileSync(join(cwd, 'biome.json'), '{}');
  writeFileSync(join(cwd, 'oxlint.json'), '{}');
  writeFileSync(join(cwd, 'eslint.config.mjs'), 'export default [];');
  writeFileSync(join(cwd, '.dependency-cruiser.cjs'), 'module.exports = {};');
  writeFileSync(join(cwd, '.ls-lint.yml'), 'ls: {}');
  mkdirSync(join(cwd, 'packages'), { recursive: true });
  return cwd;
};

const writeRootScripts = (cwd: string, scripts: Readonly<Record<string, string>>): void => {
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ scripts }));
};

const writeApiPackageJson = (cwd: string, content: string): void => {
  mkdirSync(join(cwd, 'apps', 'api'), { recursive: true });
  writeFileSync(join(cwd, 'apps', 'api', 'package.json'), content);
};

const newRecordingExec = (): { readonly calls: ExecParams[]; readonly exec: ExecRunner } => {
  const calls: ExecParams[] = [];
  const exec: ExecRunner = (params) => {
    calls.push(params);
    return validate(CheckResultSchema, {
      status: 'passed',
      ok: true,
      name: params.name,
      durationMs: 2,
      exitCode: 0,
      stdout: '',
      stderr: '',
    })
      .mapErr(newInternalError)
      .asyncAndThen((result) => okAsync(result));
  };
  return { calls, exec };
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('runVerify', () => {
  it('ルート scripts と apps/api の openapi:check が定義されている場合はそれらを実行し lint チェックに lint: 接頭辞を付ける', async () => {
    const cwd = createLintReadyProject();
    writeRootScripts(cwd, { typecheck: 'tsc --noEmit', test: 'vitest run' });
    writeApiPackageJson(cwd, JSON.stringify({ scripts: { 'openapi:check': 'tsx check.ts' } }));
    const { calls, exec } = newRecordingExec();

    const result = await runVerify({ cwd }, { exec });
    const report = result._unsafeUnwrap();

    expect(VerifyReportSchema.safeParse(report).success).toBe(true);
    expect(report.command).toBe('verify');
    expect(report.ok).toBe(true);
    expect(report.checks.map((c) => c.name)).toEqual([
      'typecheck',
      'lint:biome',
      'lint:oxlint',
      'lint:eslint',
      'lint:dependency-cruiser',
      'lint:ls-lint',
      'test',
      'openapi',
    ]);
    expect(calls[0]?.args).toEqual(['run', 'typecheck']);
    expect(calls[6]?.args).toEqual(['run', 'test']);
    expect(calls[7]?.command).toBe('pnpm');
    expect(calls[7]?.args).toEqual(['--dir', 'apps/api', 'run', 'openapi:check']);
  });

  it('子プロセスの引数に cwd の絶対パスを含めない', async () => {
    const cwd = createLintReadyProject();
    writeRootScripts(cwd, { typecheck: 'tsc --noEmit', test: 'vitest run' });
    writeApiPackageJson(cwd, JSON.stringify({ scripts: { 'openapi:check': 'tsx check.ts' } }));
    const { calls, exec } = newRecordingExec();

    await runVerify({ cwd }, { exec });

    const pnpmArgs = calls.filter((c) => c.command === 'pnpm').flatMap((c) => c.args);
    expect(pnpmArgs.some((arg) => arg.includes(cwd))).toBe(false);
  });

  it('レポートに実行環境依存の cwd 絶対パスを含めない', async () => {
    const cwd = createLintReadyProject();
    writeRootScripts(cwd, { typecheck: 'tsc --noEmit', test: 'vitest run' });
    writeApiPackageJson(cwd, JSON.stringify({ scripts: { 'openapi:check': 'tsx check.ts' } }));
    const { exec } = newRecordingExec();

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();

    expect(report).not.toHaveProperty('cwd');
    expect(JSON.stringify(report)).not.toContain(cwd);
  });

  it('apps/api ディレクトリはあるが package.json が無い場合は openapi チェックを失敗として記録する', async () => {
    const cwd = createLintReadyProject();
    writeRootScripts(cwd, { typecheck: 'tsc --noEmit', test: 'vitest run' });
    mkdirSync(join(cwd, 'apps', 'api'), { recursive: true });
    const { calls, exec } = newRecordingExec();

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();

    expect(report.ok).toBe(false);
    expect(report.checks.find((c) => c.name === 'openapi')).toMatchObject({
      ok: false,
      exitCode: 2,
    });
    expect(calls.some((c) => c.name === 'openapi')).toBe(false);
  });

  it('apps/api が無い場合は openapi チェックを含めない', async () => {
    const cwd = createLintReadyProject();
    writeRootScripts(cwd, { typecheck: 'tsc --noEmit', test: 'vitest run' });
    const { exec } = newRecordingExec();

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();

    expect(report.ok).toBe(true);
    expect(report.checks.map((c) => c.name)).not.toContain('openapi');
  });

  it('lint の設定ファイルが無い場合は lint チェックが失敗し ok=false になる', async () => {
    const cwd = createTempProject();
    writeRootScripts(cwd, { typecheck: 'tsc --noEmit', test: 'vitest run' });
    const { exec } = newRecordingExec();

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();

    expect(report.ok).toBe(false);
    expect(report.checks.find((c) => c.name === 'lint:biome')).toMatchObject({
      ok: false,
      exitCode: 2,
    });
    expect(report.checks.find((c) => c.name === 'typecheck')?.ok).toBe(true);
    expect(report.checks.find((c) => c.name === 'test')?.ok).toBe(true);
  });

  it('ルート package.json が無い場合は typecheck と test を実行せず失敗として記録する', async () => {
    const cwd = createLintReadyProject();
    const { calls, exec } = newRecordingExec();

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();

    expect(report.ok).toBe(false);
    expect(report.checks.find((c) => c.name === 'typecheck')).toMatchObject({
      ok: false,
      exitCode: 2,
    });
    expect(report.checks.find((c) => c.name === 'test')).toMatchObject({ ok: false, exitCode: 2 });
    expect(calls.map((c) => c.name)).not.toContain('typecheck');
    expect(calls.map((c) => c.name)).not.toContain('test');
  });

  it('ルート package.json が壊れた JSON の場合は他の全チェックが成功しても ok=false になる', async () => {
    const cwd = createLintReadyProject();
    writeFileSync(join(cwd, 'package.json'), '{broken json');
    const { exec } = newRecordingExec();

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();

    expect(report.ok).toBe(false);
    expect(report.checks.find((c) => c.name === 'typecheck')?.ok).toBe(false);
    expect(report.checks.find((c) => c.name === 'test')?.ok).toBe(false);
  });

  it('ルート package.json の scripts が不正な型の場合は ok=false になる', async () => {
    const cwd = createLintReadyProject();
    writeFileSync(join(cwd, 'package.json'), JSON.stringify({ scripts: { typecheck: 1 } }));
    const { exec } = newRecordingExec();

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();

    expect(report.ok).toBe(false);
  });

  it('test スクリプトが欠落している場合は test チェックを失敗として記録する', async () => {
    const cwd = createLintReadyProject();
    writeRootScripts(cwd, { typecheck: 'tsc --noEmit' });
    const { calls, exec } = newRecordingExec();

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();

    expect(report.ok).toBe(false);
    expect(report.checks.find((c) => c.name === 'typecheck')?.ok).toBe(true);
    expect(report.checks.find((c) => c.name === 'test')).toMatchObject({ ok: false, exitCode: 2 });
    expect(calls.map((c) => c.name)).not.toContain('test');
  });

  it('typecheck スクリプトが空文字の場合は ok=false になる', async () => {
    const cwd = createLintReadyProject();
    writeRootScripts(cwd, { typecheck: '', test: 'vitest run' });
    const { exec } = newRecordingExec();

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();

    expect(report.ok).toBe(false);
  });

  it('apps/api の package.json が壊れた JSON の場合は openapi チェックを失敗として記録する', async () => {
    const cwd = createLintReadyProject();
    writeRootScripts(cwd, { typecheck: 'tsc --noEmit', test: 'vitest run' });
    writeApiPackageJson(cwd, '{broken json');
    const { exec } = newRecordingExec();

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();

    expect(report.ok).toBe(false);
    expect(report.checks.find((c) => c.name === 'openapi')).toMatchObject({
      ok: false,
      exitCode: 2,
    });
  });

  it('apps/api の package.json に openapi:check が無い場合は openapi チェックを失敗として記録する', async () => {
    const cwd = createLintReadyProject();
    writeRootScripts(cwd, { typecheck: 'tsc --noEmit', test: 'vitest run' });
    writeApiPackageJson(cwd, JSON.stringify({ scripts: { build: 'tsc' } }));
    const { calls, exec } = newRecordingExec();

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();

    expect(report.ok).toBe(false);
    expect(report.checks.find((c) => c.name === 'openapi')).toMatchObject({
      ok: false,
      exitCode: 2,
    });
    expect(calls.map((c) => c.name)).not.toContain('openapi');
  });

  it('cwd が空文字の場合は例外を投げず InvalidArgument エラーを返す', async () => {
    const { exec } = newRecordingExec();

    const result = await runVerify({ cwd: '' }, { exec });

    expect(result.isErr()).toBe(true);
    expect(result._unsafeUnwrapErr().kind).toBe('InvalidArgument');
  });

  it('実プロセス実行で test スクリプトが失敗した場合に ok=false を集約する', async () => {
    const cwd = createTempProject();
    writeRootScripts(cwd, {
      typecheck: 'node -e "process.exit(0)"',
      test: 'node -e "process.exit(1)"',
    });

    const report = (await runVerify({ cwd }))._unsafeUnwrap();

    expect(report.ok).toBe(false);
    expect(report.checks.find((c) => c.name === 'typecheck')).toMatchObject({
      ok: true,
      exitCode: 0,
    });
    expect(report.checks.find((c) => c.name === 'test')).toMatchObject({ ok: false, exitCode: 1 });
  }, 60_000);
});
