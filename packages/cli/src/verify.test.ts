import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newInternalError, validateZodSchema } from '@keel/runtime';
import { okAsync } from 'neverthrow';
import { afterEach, describe, expect, it } from 'vitest';
import { CheckResultSchema, type ExecParams, type ExecRunner } from './runner.type.ts';
import { MAX_VERIFY_OUTPUT_BYTES, runVerify } from './verify.ts';
import { VerifyReportSchema } from './verify.type.ts';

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
    return validateZodSchema(CheckResultSchema, {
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

type FakeOutput = {
  readonly ok: boolean;
  readonly stdout: string;
  readonly stderr: string;
};

const newScriptedExec = (
  outputs: Readonly<Record<string, FakeOutput>>,
): { readonly calls: ExecParams[]; readonly exec: ExecRunner } => {
  const calls: ExecParams[] = [];
  const exec: ExecRunner = (params) => {
    calls.push(params);
    const output = outputs[params.name] ?? { ok: true, stdout: '', stderr: '' };
    return validateZodSchema(CheckResultSchema, {
      status: output.ok ? 'passed' : 'failed',
      ok: output.ok,
      name: params.name,
      durationMs: 2,
      exitCode: output.ok ? 0 : 1,
      stdout: output.stdout,
      stderr: output.stderr,
    })
      .mapErr(newInternalError)
      .asyncAndThen((result) => okAsync(result));
  };
  return { calls, exec };
};

const createVerifyReadyProject = (): string => {
  const cwd = createLintReadyProject();
  writeRootScripts(cwd, { typecheck: 'tsc --noEmit', test: 'vitest run' });
  return cwd;
};

const byteLength = (text: string): number => Buffer.byteLength(text, 'utf8');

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

  it('MAX_VERIFY_OUTPUT_BYTES は 4096 バイトである', () => {
    expect(MAX_VERIFY_OUTPUT_BYTES).toBe(4096);
  });

  it('stdout と stderr が上限ちょうどのバイト数以下なら変更しない', async () => {
    const cwd = createVerifyReadyProject();
    const exact = 'a'.repeat(MAX_VERIFY_OUTPUT_BYTES);
    const { exec } = newScriptedExec({
      typecheck: { ok: false, stdout: exact, stderr: '型エラー' },
    });

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();

    expect(report.checks.find((c) => c.name === 'typecheck')).toMatchObject({
      stdout: exact,
      stderr: '型エラー',
    });
  });

  it('上限を超える stdout / stderr は末尾 4KB に切り詰め、省略バイト数のマーカーを先頭に付ける', async () => {
    const cwd = createVerifyReadyProject();
    const head = 'h'.repeat(10_000);
    const tail = `${'x'.repeat(3_000)}最後の行`;
    const { exec } = newScriptedExec({
      test: { ok: false, stdout: `${head}${tail}`, stderr: `${head}${tail}` },
    });

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();
    const check = report.checks.find((c) => c.name === 'test');

    expect(check?.ok).toBe(false);
    const stdout = check?.stdout ?? '';
    const stderr = check?.stderr ?? '';
    expect(byteLength(stdout)).toBeLessThanOrEqual(MAX_VERIFY_OUTPUT_BYTES);
    expect(stdout).toMatch(/^\.\.\.\[truncated \d+ bytes\]\n/);
    expect(stdout.endsWith(tail)).toBe(true);
    expect(stderr).toBe(stdout);
  });

  it('マーカーの省略バイト数は元の出力から実際に取り除いたバイト数と一致する', async () => {
    const cwd = createVerifyReadyProject();
    const original = 'z'.repeat(MAX_VERIFY_OUTPUT_BYTES * 3);
    const { exec } = newScriptedExec({ typecheck: { ok: true, stdout: original, stderr: '' } });

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();
    const stdout = report.checks.find((c) => c.name === 'typecheck')?.stdout ?? '';
    const [marker = '', kept = ''] = stdout.split('\n');
    const omitted = Number(marker.replace(/\D/g, ''));

    expect(omitted + byteLength(kept)).toBe(byteLength(original));
    expect(byteLength(stdout)).toBe(MAX_VERIFY_OUTPUT_BYTES);
  });

  it('日本語のマルチバイト文字を途中で分断せずに切り詰める', async () => {
    const cwd = createVerifyReadyProject();
    const japanese = 'あいうえお漢字テスト'.repeat(400);
    const { exec } = newScriptedExec({
      biome: { ok: false, stdout: `a${japanese}`, stderr: `ab${japanese}` },
    });

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();
    const check = report.checks.find((c) => c.name === 'lint:biome');

    const outputs = [check?.stdout ?? '', check?.stderr ?? ''];
    expect(outputs.map(byteLength).every((n) => n <= MAX_VERIFY_OUTPUT_BYTES)).toBe(true);
    expect(outputs.some((text) => text.includes('\uFFFD'))).toBe(false);
    expect(outputs.map((text) => text.split('\n')[1]?.slice(-10))).toEqual([
      'あいうえお漢字テスト',
      'あいうえお漢字テスト',
    ]);
    expect(outputs.map((text) => japanese.endsWith(text.split('\n')[1] ?? 'x'))).toEqual([
      true,
      true,
    ]);
  });

  it('openapi チェックの出力も切り詰める', async () => {
    const cwd = createVerifyReadyProject();
    writeApiPackageJson(cwd, JSON.stringify({ scripts: { 'openapi:check': 'tsx check.ts' } }));
    const { exec } = newScriptedExec({
      openapi: { ok: false, stdout: 'o'.repeat(9_000), stderr: 'e'.repeat(9_000) },
    });

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();
    const check = report.checks.find((c) => c.name === 'openapi');

    expect(byteLength(check?.stdout ?? '')).toBeLessThanOrEqual(MAX_VERIFY_OUTPUT_BYTES);
    expect(byteLength(check?.stderr ?? '')).toBeLessThanOrEqual(MAX_VERIFY_OUTPUT_BYTES);
    expect(check?.stderr).toMatch(/^\.\.\.\[truncated \d+ bytes\]\ne+$/);
  });

  it('featuremap.json が無い場合は featuremap チェックを実行しない', async () => {
    const cwd = createVerifyReadyProject();
    const { calls, exec } = newScriptedExec({});

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();

    expect(report.checks.map((c) => c.name)).not.toContain('featuremap');
    expect(calls.map((c) => c.name)).not.toContain('featuremap');
  });

  it('featuremap.json がある場合は keel featuremap --check --json を最後のチェックとして実行する', async () => {
    const cwd = createVerifyReadyProject();
    writeFileSync(join(cwd, 'featuremap.json'), '{}');
    const { calls, exec } = newScriptedExec({});

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();
    const featuremapCall = calls.find((c) => c.name === 'featuremap');

    expect(report.ok).toBe(true);
    expect(report.checks.map((c) => c.name).at(-1)).toBe('featuremap');
    expect(featuremapCall?.args).toEqual(['featuremap', '--check', '--json']);
    expect(featuremapCall?.command).toMatch(/(^|[\\/])keel$/);
    expect(featuremapCall?.cwd).toBe(cwd);
    expect(featuremapCall?.args.some((arg) => arg.includes(cwd))).toBe(false);
  });

  it('featuremap チェックが失敗した場合は ok=false を集約し出力も切り詰める', async () => {
    const cwd = createVerifyReadyProject();
    writeFileSync(join(cwd, 'featuremap.json'), '{}');
    const { exec } = newScriptedExec({
      featuremap: { ok: false, stdout: `{"drifted":true}${'d'.repeat(8_000)}`, stderr: '' },
    });

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();
    const check = report.checks.find((c) => c.name === 'featuremap');

    expect(report.ok).toBe(false);
    expect(check).toMatchObject({ ok: false, exitCode: 1, stderr: '' });
    expect(byteLength(check?.stdout ?? '')).toBeLessThanOrEqual(MAX_VERIFY_OUTPUT_BYTES);
  });
});
