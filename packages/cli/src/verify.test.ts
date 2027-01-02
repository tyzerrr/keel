import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { newInternalError, validateZodSchema } from '@keel/runtime';
import { okAsync } from 'neverthrow';
import { afterEach, describe, expect, it } from 'vitest';
import { runExec } from './runner.ts';
import { CheckResultSchema, type ExecParams, type ExecRunner } from './runner.type.ts';
import { MAX_VERIFY_OUTPUT_BYTES, runVerify } from './verify.ts';
import { VerifyCheckResultSchema, VerifyReportSchema } from './verify.type.ts';

const keelRootDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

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
      stdout: output.stdout.trim(),
      stderr: output.stderr.trim(),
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

const EMPTY_FEATURE_MAP_JSON = JSON.stringify({
  schemaVersion: 1,
  roles: ['admin', 'accounting', 'viewer'],
  shell: null,
  features: [],
  allApis: [],
  diagnostics: { authMissing: [], missingSeedScenarios: [], unmapped: [] },
});

const newOpenApiDocJson = (
  endpoints: readonly { readonly method: string; readonly path: string }[],
): string => {
  const paths: Record<string, Record<string, { readonly responses: Record<string, unknown> }>> = {};
  for (const endpoint of endpoints) {
    const existing = paths[endpoint.path] ?? {};
    existing[endpoint.method.toLowerCase()] = { responses: { '200': { description: 'ok' } } };
    paths[endpoint.path] = existing;
  }
  return `${JSON.stringify({ openapi: '3.0.0', info: { title: 'api', version: '0.1.0' }, paths }, null, 2)}\n`;
};

const EMPTY_OPENAPI_STDOUT = newOpenApiDocJson([]);

const byteLength = (text: string): number => Buffer.byteLength(text, 'utf8');

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('VerifyReportSchema / VerifyCheckResultSchema', () => {
  it('skipped チェックは空でない reason を必須とする', () => {
    expect(
      VerifyCheckResultSchema.safeParse({
        status: 'skipped',
        ok: true,
        skipped: true,
        reason: 'apps/api ディレクトリが存在しないため対象外です',
        name: 'openapi',
        durationMs: 0,
        exitCode: 0,
        stdout: '',
        stderr: '',
      }).success,
    ).toBe(true);
    expect(
      VerifyCheckResultSchema.safeParse({
        status: 'skipped',
        ok: true,
        skipped: true,
        name: 'openapi',
        durationMs: 0,
        exitCode: 0,
        stdout: '',
        stderr: '',
      }).success,
    ).toBe(false);
    expect(
      VerifyCheckResultSchema.safeParse({
        status: 'skipped',
        ok: true,
        skipped: true,
        reason: '',
        name: 'openapi',
        durationMs: 0,
        exitCode: 0,
        stdout: '',
        stderr: '',
      }).success,
    ).toBe(false);
  });

  it.each([
    ['省略', undefined, true],
    ['keel-itself', 'keel-itself', true],
    ['declared', 'declared', true],
    ['unused', 'unused', true],
    ['3 つのどれでもない値', 'apps/api が無い', false],
  ])('skipped チェックの根拠が%sのとき、受け入れるかどうかを決める', (_label, basis, accepted) => {
    expect(
      VerifyCheckResultSchema.safeParse({
        status: 'skipped',
        ok: true,
        skipped: true,
        reason: 'keel 自身のため対象外です',
        basis,
        name: 'lint:config',
        durationMs: 0,
        exitCode: 0,
        stdout: '',
        stderr: '',
      }).success,
    ).toBe(accepted);
  });

  it('VerifyReportSchema は ok と各チェック成否の矛盾を拒否する', () => {
    expect(
      VerifyReportSchema.safeParse({
        command: 'verify',
        ok: true,
        checks: [
          {
            status: 'failed',
            ok: false,
            name: 'featuremap',
            durationMs: 0,
            exitCode: 2,
            stdout: '',
            stderr: 'missing',
          },
        ],
      }).success,
    ).toBe(false);
  });
});

describe('runVerify', () => {
  it('lint が省いた検査の理由と根拠を、lint: を付けた行にそのまま残す', async () => {
    const cwd = createVerifyReadyProject();
    const { exec: passingExec } = newRecordingExec();
    const exec: ExecRunner = (params) =>
      params.name === 'ls-lint'
        ? validateZodSchema(CheckResultSchema, {
            status: 'skipped',
            ok: true,
            skipped: true,
            reason: '宣言していないため対象外です',
            basis: 'declared',
            name: params.name,
            durationMs: 0,
            exitCode: 0,
            stdout: '',
            stderr: '',
          })
            .mapErr(newInternalError)
            .asyncAndThen((result) => okAsync(result))
        : passingExec(params);

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();

    expect(report.checks.find((c) => c.name === 'lint:ls-lint')).toMatchObject({
      status: 'skipped',
      reason: '宣言していないため対象外です',
      basis: 'declared',
    });
  });

  it('keel 自身では、省いた config を lint:config として理由と根拠つきで残す', async () => {
    const { exec } = newRecordingExec();

    const report = (await runVerify({ cwd: keelRootDir }, { exec }))._unsafeUnwrap();

    expect(report.checks.find((c) => c.name === 'lint:config')).toMatchObject({
      status: 'skipped',
      ok: true,
      reason: 'keel 自身は設定テンプレートの配布元のため対象外です',
      basis: 'keel-itself',
    });
  });

  it('ルート scripts と apps/api の openapi:print が定義されている場合はそれらを実行し lint チェックに lint: 接頭辞を付ける', async () => {
    const cwd = createLintReadyProject();
    writeRootScripts(cwd, { typecheck: 'tsc --noEmit', test: 'vitest run' });
    writeApiPackageJson(cwd, JSON.stringify({ scripts: { 'openapi:print': 'tsx print.ts' } }));
    writeFileSync(join(cwd, 'featuremap.json'), EMPTY_FEATURE_MAP_JSON);
    writeFileSync(join(cwd, 'openapi.json'), EMPTY_OPENAPI_STDOUT);
    const { calls, exec } = newScriptedExec({
      openapi: { ok: true, stdout: EMPTY_OPENAPI_STDOUT, stderr: '' },
    });

    const result = await runVerify({ cwd }, { exec });
    const report = result._unsafeUnwrap();

    expect(VerifyReportSchema.safeParse(report).success).toBe(true);
    expect(report.command).toBe('verify');
    expect(report.ok).toBe(true);
    expect(report.checks.map((c) => c.name)).toEqual([
      'typecheck',
      'typecheck:keel',
      'lint:project-shape',
      'lint:biome',
      'lint:oxlint',
      'lint:eslint',
      'lint:dependency-cruiser',
      'lint:ls-lint',
      'test',
      'openapi',
      'featuremap',
      'web-api-access',
      'flake-lock',
      'peer-versions',
      'web-bundle',
    ]);
    expect(report.checks.find((c) => c.name === 'flake-lock')).toMatchObject({
      status: 'skipped',
      ok: true,
      skipped: true,
    });
    expect(report.checks.find((c) => c.name === 'peer-versions')).toMatchObject({
      status: 'skipped',
      ok: true,
      skipped: true,
    });
    expect(report.checks.find((c) => c.name === 'web-bundle')).toMatchObject({
      status: 'skipped',
      ok: true,
      skipped: true,
    });
    expect(calls[0]?.args).toEqual(['run', 'typecheck']);
    expect(calls[6]?.args).toEqual(['run', 'test']);
    expect(calls[7]?.command).toBe('pnpm');
    expect(calls[7]?.args).toEqual(['--silent', '--dir', 'apps/api', 'run', 'openapi:print']);
  });

  it('子プロセスの引数に cwd の絶対パスを含めない', async () => {
    const cwd = createLintReadyProject();
    writeRootScripts(cwd, { typecheck: 'tsc --noEmit', test: 'vitest run' });
    writeApiPackageJson(cwd, JSON.stringify({ scripts: { 'openapi:print': 'tsx print.ts' } }));
    const { calls, exec } = newRecordingExec();

    await runVerify({ cwd }, { exec });

    const pnpmArgs = calls.filter((c) => c.command === 'pnpm').flatMap((c) => c.args);
    expect(pnpmArgs.some((arg) => arg.includes(cwd))).toBe(false);
  });

  it('レポートに実行環境依存の cwd 絶対パスを含めない', async () => {
    const cwd = createLintReadyProject();
    writeRootScripts(cwd, { typecheck: 'tsc --noEmit', test: 'vitest run' });
    writeApiPackageJson(cwd, JSON.stringify({ scripts: { 'openapi:print': 'tsx print.ts' } }));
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

  it('apps/api が無い場合は openapi と peer-versions をスキップ理由付きでレポートに含める', async () => {
    const cwd = createLintReadyProject();
    writeRootScripts(cwd, { typecheck: 'tsc --noEmit', test: 'vitest run' });
    const { calls, exec } = newRecordingExec();

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();

    expect(report.ok).toBe(true);
    expect(report.checks.find((c) => c.name === 'openapi')).toMatchObject({
      status: 'skipped',
      ok: true,
      skipped: true,
      exitCode: 0,
      reason: expect.stringContaining('apps/api'),
    });
    expect(report.checks.find((c) => c.name === 'peer-versions')).toMatchObject({
      status: 'skipped',
      ok: true,
      skipped: true,
      exitCode: 0,
      reason: expect.stringContaining('apps/api'),
    });
    expect(calls.some((c) => c.name === 'openapi')).toBe(false);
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

  it('apps/api の package.json に openapi:print が無い場合は openapi チェックを失敗として記録する', async () => {
    const cwd = createLintReadyProject();
    writeRootScripts(cwd, { typecheck: 'tsc --noEmit', test: 'vitest run' });
    writeApiPackageJson(cwd, JSON.stringify({ scripts: { build: 'tsc' } }));
    const { calls, exec } = newRecordingExec();

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();

    expect(report.ok).toBe(false);
    expect(report.checks.find((c) => c.name === 'openapi')).toMatchObject({
      ok: false,
      exitCode: 2,
      failureKind: 'openapi_script_missing',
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
    writeApiPackageJson(cwd, JSON.stringify({ scripts: { 'openapi:print': 'tsx print.ts' } }));
    const { exec } = newScriptedExec({
      openapi: { ok: false, stdout: 'o'.repeat(9_000), stderr: 'e'.repeat(9_000) },
    });

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();
    const check = report.checks.find((c) => c.name === 'openapi');

    expect(byteLength(check?.stdout ?? '')).toBeLessThanOrEqual(MAX_VERIFY_OUTPUT_BYTES);
    expect(byteLength(check?.stderr ?? '')).toBeLessThanOrEqual(MAX_VERIFY_OUTPUT_BYTES);
    expect(check?.stderr).toMatch(/^\.\.\.\[truncated \d+ bytes\]\ne+$/);
  });

  it('apps/web・apps/api・featuremap.json がいずれも無い場合は featuremap をスキップ理由付きで記録し実行しない', async () => {
    const cwd = createVerifyReadyProject();
    const { calls, exec } = newScriptedExec({});

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();

    expect(report.ok).toBe(true);
    expect(report.checks.find((c) => c.name === 'featuremap')).toMatchObject({
      status: 'skipped',
      ok: true,
      skipped: true,
      exitCode: 0,
      reason: expect.stringContaining('featuremap.json'),
    });
    expect(calls.map((c) => c.name)).not.toContain('featuremap');
  });

  it('apps/web があるのに featuremap.json が無い場合は fail-closed で失敗し生成コマンドを案内する', async () => {
    const cwd = createVerifyReadyProject();
    mkdirSync(join(cwd, 'apps', 'web'), { recursive: true });
    const { calls, exec } = newScriptedExec({});

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();
    const check = report.checks.find((c) => c.name === 'featuremap');

    expect(report.ok).toBe(false);
    expect(check).toMatchObject({
      status: 'failed',
      ok: false,
      exitCode: 2,
    });
    expect(check?.stderr).toContain('keel featuremap --out featuremap.json');
    expect(calls.map((c) => c.name)).not.toContain('featuremap');
  });

  it('apps/api があるのに featuremap.json が無い場合は featuremap と openapi の両方が fail-closed で失敗する', async () => {
    const cwd = createVerifyReadyProject();
    writeApiPackageJson(cwd, JSON.stringify({ scripts: { 'openapi:print': 'tsx print.ts' } }));
    const { calls, exec } = newScriptedExec({
      openapi: { ok: true, stdout: EMPTY_OPENAPI_STDOUT, stderr: '' },
    });

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();
    const featuremapCheck = report.checks.find((c) => c.name === 'featuremap');
    const openApiCheck = report.checks.find((c) => c.name === 'openapi');

    expect(report.ok).toBe(false);
    expect(featuremapCheck).toMatchObject({ status: 'failed', ok: false, exitCode: 2 });
    expect(featuremapCheck?.stderr).toContain('keel featuremap --out featuremap.json');
    expect(openApiCheck).toMatchObject({
      status: 'failed',
      ok: false,
      exitCode: 2,
      failureKind: 'openapi_featuremap_missing',
    });
    expect(openApiCheck?.stderr).toContain('keel featuremap --out featuremap.json');
    expect(calls.map((c) => c.name)).not.toContain('featuremap');
  });

  it('featuremap.json が実際と合っている場合は、別のプロセスを起動せずに passed を返す', async () => {
    const cwd = createVerifyReadyProject();
    writeFileSync(join(cwd, 'featuremap.json'), EMPTY_FEATURE_MAP_JSON);
    const { calls, exec } = newScriptedExec({});

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();

    expect(report.ok).toBe(true);
    expect(report.checks.find((c) => c.name === 'featuremap')).toMatchObject({
      status: 'passed',
      ok: true,
      exitCode: 0,
    });
    expect(calls.map((c) => c.name)).not.toContain('featuremap');
  });

  it('featuremap チェックが失敗した場合は ok=false を集約し出力も切り詰める', async () => {
    const cwd = createVerifyReadyProject();
    writeFileSync(join(cwd, 'featuremap.json'), EMPTY_FEATURE_MAP_JSON);
    const routesDir = join(cwd, 'apps', 'web', 'src', 'routes');
    mkdirSync(routesDir, { recursive: true });
    for (const index of Array.from({ length: 60 }, (_, order) => order)) {
      writeFileSync(
        join(routesDir, `clients-${index}.tsx`),
        `export const Route = createFileRoute('/clients-${index}')({ component: () => null });\n`,
      );
    }
    const { exec } = newScriptedExec({});

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();
    const check = report.checks.find((c) => c.name === 'featuremap');

    expect(report.ok).toBe(false);
    expect(check).toMatchObject({ ok: false, exitCode: 1, stderr: '' });
    expect(check?.stdout).toMatch(/^\.\.\.\[truncated \d+ bytes\]\n/);
    expect(byteLength(check?.stdout ?? '')).toBeLessThanOrEqual(MAX_VERIFY_OUTPUT_BYTES);
  });

  it('shell.ui と features[].ui の testId 衝突や shell. 接頭辞違反がある場合は featuremap チェックが失敗する', async () => {
    const cwd = createVerifyReadyProject();
    mkdirSync(join(cwd, 'apps', 'web', 'src', 'routes'), { recursive: true });
    writeFileSync(
      join(cwd, 'apps', 'web', 'src', 'routes', '__root.tsx'),
      'export const Route = createRootRoute({ component: () => <Link data-testid="nav.home">ホーム</Link> });',
    );
    writeFileSync(
      join(cwd, 'apps', 'web', 'src', 'routes', 'clients.tsx'),
      `
export const Route = createFileRoute('/clients')({
  staticData: { featureId: 'clients.list', title: '取引先', allowedRoles: ['admin'], seedScenario: 'default' },
  component: () => <Button testId="shell.save">保存</Button>,
});
`,
    );
    writeFileSync(join(cwd, 'featuremap.json'), EMPTY_FEATURE_MAP_JSON);
    const { exec } = newScriptedExec({});

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();
    const check = report.checks.find((c) => c.name === 'featuremap');

    expect(report.ok).toBe(false);
    expect(check).toMatchObject({ status: 'failed', ok: false, exitCode: 1 });
    expect(check?.stdout).toContain('nav.home');
    expect(check?.stdout).toContain('shell.save');
  });
});

const VALID_FLAKE_LOCK = JSON.stringify({ version: 7, nodes: { root: {} }, root: 'root' });

const writeFlakeProject = (files: Readonly<Record<string, string>>): string => {
  const cwd = createVerifyReadyProject();
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(cwd, name), content);
  }
  return cwd;
};

describe('runVerify flake-lock チェック', () => {
  it('flake.nix も use flake の .envrc も無い場合は flake-lock をスキップ理由付きでレポートに含める', async () => {
    const cwd = writeFlakeProject({ '.envrc': 'export FOO=bar\n' });
    const { calls, exec } = newScriptedExec({});

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();

    expect(report.ok).toBe(true);
    expect(report.checks.find((c) => c.name === 'flake-lock')).toMatchObject({
      status: 'skipped',
      ok: true,
      skipped: true,
      exitCode: 0,
      reason: expect.stringContaining('flake.nix'),
    });
    expect(calls.map((c) => c.name)).not.toContain('flake-lock');
  });

  it('flake.nix があり flake.lock が無い場合は nix flake lock を促して失敗する', async () => {
    const cwd = writeFlakeProject({ 'flake.nix': '{ }' });
    const { calls, exec } = newScriptedExec({});

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();
    const check = report.checks.find((c) => c.name === 'flake-lock');

    expect(report.ok).toBe(false);
    expect(check).toMatchObject({ ok: false, exitCode: 2 });
    expect(check?.stderr).toContain('nix flake lock');
    expect(check?.stderr).toContain('git add flake.lock');
    expect(calls.map((c) => c.name)).not.toContain('flake-lock');
  });

  it('flake.lock が壊れた JSON の場合は失敗する', async () => {
    const cwd = writeFlakeProject({ 'flake.nix': '{ }', 'flake.lock': '{broken' });
    const { exec } = newScriptedExec({});

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();
    const check = report.checks.find((c) => c.name === 'flake-lock');

    expect(report.ok).toBe(false);
    expect(check).toMatchObject({ ok: false, exitCode: 2 });
    expect(check?.stderr).toContain('flake.lock');
  });

  it('flake.lock のスキーマが不正な場合は失敗する', async () => {
    const cwd = writeFlakeProject({
      'flake.nix': '{ }',
      'flake.lock': JSON.stringify({ version: '7', nodes: [] }),
    });
    const { exec } = newScriptedExec({});

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();

    expect(report.checks.find((c) => c.name === 'flake-lock')).toMatchObject({
      ok: false,
      exitCode: 2,
    });
  });

  it('flake.lock が git 未追跡の場合は git add を促して失敗する', async () => {
    const cwd = writeFlakeProject({ 'flake.nix': '{ }', 'flake.lock': VALID_FLAKE_LOCK });
    mkdirSync(join(cwd, '.git'));
    const { calls, exec } = newScriptedExec({
      'flake-lock': { ok: false, stdout: '', stderr: "error: pathspec 'flake.lock' did not match" },
    });

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();
    const check = report.checks.find((c) => c.name === 'flake-lock');
    const gitCall = calls.find((c) => c.name === 'flake-lock');

    expect(report.ok).toBe(false);
    expect(check).toMatchObject({ ok: false, exitCode: 1 });
    expect(check?.stderr).toContain('git add flake.lock');
    expect(check?.stderr).toContain('did not match');
    expect(gitCall?.command).toBe('git');
    expect(gitCall?.args).toEqual(['ls-files', '--error-unmatch', 'flake.lock']);
    expect(gitCall?.cwd).toBe(cwd);
  });

  it('git で追跡済みの正しい flake.lock は成功する', async () => {
    const cwd = writeFlakeProject({ 'flake.nix': '{ }', 'flake.lock': VALID_FLAKE_LOCK });
    writeFileSync(join(cwd, '.git'), 'gitdir: /somewhere/worktrees/x\n');
    const { calls, exec } = newScriptedExec({});

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();

    expect(report.ok).toBe(true);
    expect(report.checks.find((c) => c.name === 'flake-lock')).toMatchObject({
      ok: true,
      exitCode: 0,
    });
    expect(calls.filter((c) => c.name === 'flake-lock')).toHaveLength(1);
  });

  it('.envrc に use flake がある場合は flake.nix が無くてもチェックする', async () => {
    const cwd = writeFlakeProject({ '.envrc': 'dotenv\n  use flake\n' });
    const { exec } = newScriptedExec({});

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();

    expect(report.checks.find((c) => c.name === 'flake-lock')).toMatchObject({
      ok: false,
      exitCode: 2,
    });
  });

  it('.git が無い場合は git を呼ばず JSON 検証のみで成功する', async () => {
    const cwd = writeFlakeProject({ 'flake.nix': '{ }', 'flake.lock': VALID_FLAKE_LOCK });
    const { calls, exec } = newScriptedExec({});

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();

    expect(report.ok).toBe(true);
    expect(report.checks.find((c) => c.name === 'flake-lock')).toMatchObject({
      status: 'passed',
      ok: true,
    });
    expect(calls.map((c) => c.name)).not.toContain('flake-lock');
  });

  it('.envrc が読み込めない場合は flake-lock チェックを飛ばさず失敗として記録する', async () => {
    const cwd = createVerifyReadyProject();
    mkdirSync(join(cwd, '.envrc'));
    const { calls, exec } = newScriptedExec({});

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();
    const check = report.checks.find((c) => c.name === 'flake-lock');

    expect(report.ok).toBe(false);
    expect(check).toMatchObject({ ok: false, exitCode: 2 });
    expect(check?.stderr).toContain('.envrc');
    expect(calls.map((c) => c.name)).not.toContain('flake-lock');
  });

  it('親ディレクトリに .git があるサブディレクトリでも git ls-files で追跡状態を検証する', async () => {
    const root = createTempProject();
    mkdirSync(join(root, '.git'));
    const cwd = join(root, 'subapp');
    mkdirSync(cwd);
    writeFileSync(join(cwd, 'biome.json'), '{}');
    writeFileSync(join(cwd, 'oxlint.json'), '{}');
    writeFileSync(join(cwd, 'eslint.config.mjs'), 'export default [];');
    writeFileSync(join(cwd, '.dependency-cruiser.cjs'), 'module.exports = {};');
    writeFileSync(join(cwd, '.ls-lint.yml'), 'ls: {}');
    mkdirSync(join(cwd, 'packages'));
    writeRootScripts(cwd, { typecheck: 'tsc --noEmit', test: 'vitest run' });
    writeFileSync(join(cwd, 'flake.nix'), '{ }');
    writeFileSync(join(cwd, 'flake.lock'), VALID_FLAKE_LOCK);
    const { calls, exec } = newScriptedExec({
      'flake-lock': { ok: false, stdout: '', stderr: "error: pathspec 'flake.lock' did not match" },
    });

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();
    const gitCall = calls.find((c) => c.name === 'flake-lock');

    expect(report.checks.find((c) => c.name === 'flake-lock')).toMatchObject({
      ok: false,
      exitCode: 1,
    });
    expect(gitCall?.args).toEqual(['ls-files', '--error-unmatch', 'flake.lock']);
    expect(gitCall?.cwd).toBe(cwd);
  });

  it.each([
    ['version が 0', { version: 0, nodes: { root: {} }, root: 'root' }],
    ['version が負数', { version: -1, nodes: { root: {} }, root: 'root' }],
    ['version が小数', { version: 7.5, nodes: { root: {} }, root: 'root' }],
    ['version が安全な整数の範囲外', { version: 2 ** 53, nodes: { root: {} }, root: 'root' }],
    ['root が欠落', { version: 7, nodes: {} }],
    ['root が空文字', { version: 7, nodes: { '': {} }, root: '' }],
    ['nodes に root ノードが無い', { version: 7, nodes: { other: {} }, root: 'root' }],
    ['ノードがオブジェクトでない', { version: 7, nodes: { root: 'x' }, root: 'root' }],
    ['ノードが配列', { version: 7, nodes: { root: [] }, root: 'root' }],
    ['root がプロトタイプ由来のキー', { version: 7, nodes: {}, root: 'toString' }],
  ])('flake.lock の %s 場合は失敗する', async (_label, lock) => {
    const cwd = writeFlakeProject({ 'flake.nix': '{ }', 'flake.lock': JSON.stringify(lock) });
    const { exec } = newScriptedExec({});

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();

    expect(report.checks.find((c) => c.name === 'flake-lock')).toMatchObject({
      ok: false,
      exitCode: 2,
    });
  });

  it('version が 1 で入力を持つノードを含む flake.lock は成功する', async () => {
    const cwd = writeFlakeProject({
      'flake.nix': '{ }',
      'flake.lock': JSON.stringify({
        version: 1,
        nodes: { root: { inputs: { nixpkgs: 'nixpkgs' } }, nixpkgs: { locked: { rev: 'abc' } } },
        root: 'root',
      }),
    });
    const { exec } = newScriptedExec({});

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();

    expect(report.checks.find((c) => c.name === 'flake-lock')).toMatchObject({ ok: true });
  });
});

const writeJson = (filePath: string, value: unknown): void => {
  mkdirSync(join(filePath, '..'), { recursive: true });
  writeFileSync(filePath, JSON.stringify(value));
};

const writeInstalledPackage = (nodeModulesDir: string, name: string, version: string): void => {
  writeJson(join(nodeModulesDir, name, 'package.json'), { name, version });
};

const PEER_A = 'keel-verify-peer-a';
const PEER_B = '@keel-verify/peer-b';
const PEER_OPTIONAL = 'keel-verify-peer-optional';

const createPeerProject = (): { readonly cwd: string; readonly runtimeDir: string } => {
  const cwd = createVerifyReadyProject();
  writeApiPackageJson(
    cwd,
    JSON.stringify({
      name: 'api',
      scripts: { 'openapi:print': 'tsx print.ts' },
      dependencies: { '@keel/runtime': '0.1.0' },
    }),
  );
  writeFileSync(join(cwd, 'featuremap.json'), EMPTY_FEATURE_MAP_JSON);
  writeFileSync(join(cwd, 'openapi.json'), EMPTY_OPENAPI_STDOUT);
  const runtimeDir = join(cwd, 'packages', 'runtime');
  writeJson(join(runtimeDir, 'package.json'), {
    name: '@keel/runtime',
    version: '0.1.0',
    peerDependencies: { [PEER_A]: '^1.0.0', [PEER_B]: '^2.0.0', [PEER_OPTIONAL]: '*' },
  });
  mkdirSync(join(cwd, 'apps', 'api', 'node_modules', '@keel'), { recursive: true });
  symlinkSync(runtimeDir, join(cwd, 'apps', 'api', 'node_modules', '@keel', 'runtime'), 'dir');
  return { cwd, runtimeDir };
};

describe('runVerify peer-versions チェック', () => {
  it('apps/api が @keel/runtime に依存しておらずインストールも無い場合は skipped として記録する', async () => {
    const cwd = createVerifyReadyProject();
    writeApiPackageJson(
      cwd,
      JSON.stringify({ name: 'api', scripts: { 'openapi:print': 'tsx print.ts' } }),
    );
    writeFileSync(join(cwd, 'featuremap.json'), EMPTY_FEATURE_MAP_JSON);
    writeFileSync(join(cwd, 'openapi.json'), EMPTY_OPENAPI_STDOUT);
    const { exec } = newScriptedExec({
      openapi: { ok: true, stdout: EMPTY_OPENAPI_STDOUT, stderr: '' },
    });

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();

    expect(report.ok).toBe(true);
    expect(report.checks.find((c) => c.name === 'peer-versions')).toMatchObject({
      status: 'skipped',
      ok: true,
      skipped: true,
      exitCode: 0,
      reason: expect.stringContaining('@keel/runtime'),
    });
  });

  it('apps/api が @keel/runtime に依存しているのにインストールされていない場合は fail-closed で失敗する', async () => {
    const cwd = createVerifyReadyProject();
    writeApiPackageJson(
      cwd,
      JSON.stringify({
        name: 'api',
        scripts: { 'openapi:print': 'tsx print.ts' },
        dependencies: { '@keel/runtime': '^0.1.0' },
      }),
    );
    writeFileSync(join(cwd, 'featuremap.json'), EMPTY_FEATURE_MAP_JSON);
    writeFileSync(join(cwd, 'openapi.json'), EMPTY_OPENAPI_STDOUT);
    const { exec } = newScriptedExec({
      openapi: { ok: true, stdout: EMPTY_OPENAPI_STDOUT, stderr: '' },
    });

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();
    const check = report.checks.find((c) => c.name === 'peer-versions');

    expect(report.ok).toBe(false);
    expect(check).toMatchObject({ status: 'failed', ok: false, exitCode: 2 });
    expect(check?.stderr).toContain('pnpm install');
  });

  it.each(['devDependencies', 'peerDependencies'])(
    '%s だけで @keel/runtime を宣言し未インストールの場合も失敗する',
    async (field) => {
      const cwd = createVerifyReadyProject();
      writeApiPackageJson(
        cwd,
        JSON.stringify({
          scripts: { 'openapi:print': 'tsx print.ts' },
          [field]: { '@keel/runtime': '^0.1.0' },
        }),
      );
      writeFileSync(join(cwd, 'featuremap.json'), EMPTY_FEATURE_MAP_JSON);
      writeFileSync(join(cwd, 'openapi.json'), EMPTY_OPENAPI_STDOUT);
      const { exec } = newScriptedExec({
        openapi: { ok: true, stdout: EMPTY_OPENAPI_STDOUT, stderr: '' },
      });

      const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();
      const check = report.checks.find((c) => c.name === 'peer-versions');

      expect(report.ok).toBe(false);
      expect(check).toMatchObject({ status: 'failed', ok: false, exitCode: 2 });
      expect(check?.stderr).toContain('pnpm install');
    },
  );

  it('apps/api/package.json の dependencies が不正な型の場合は失敗する', async () => {
    const cwd = createVerifyReadyProject();
    writeApiPackageJson(
      cwd,
      JSON.stringify({
        scripts: { 'openapi:print': 'tsx print.ts' },
        dependencies: { '@keel/runtime': 1 },
      }),
    );
    writeFileSync(join(cwd, 'featuremap.json'), EMPTY_FEATURE_MAP_JSON);
    writeFileSync(join(cwd, 'openapi.json'), EMPTY_OPENAPI_STDOUT);
    const { exec } = newScriptedExec({
      openapi: { ok: true, stdout: EMPTY_OPENAPI_STDOUT, stderr: '' },
    });

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();
    const check = report.checks.find((c) => c.name === 'peer-versions');

    expect(report.ok).toBe(false);
    expect(check).toMatchObject({ status: 'failed', ok: false, exitCode: 2 });
    expect(check?.stderr).toContain('apps/api/package.json の形式が不正です');
  });

  it('apps/api はあるが package.json が無い場合は peer-versions も失敗する', async () => {
    const cwd = createVerifyReadyProject();
    mkdirSync(join(cwd, 'apps', 'api'), { recursive: true });
    const { exec } = newScriptedExec({});

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();
    const check = report.checks.find((c) => c.name === 'peer-versions');

    expect(report.ok).toBe(false);
    expect(check).toMatchObject({ status: 'failed', ok: false, exitCode: 2 });
    expect(check?.stderr).toContain('apps/api/package.json が見つかりません');
  });

  it('apps/api が無い場合はルートに @keel/runtime があっても skipped として記録する', async () => {
    const cwd = createVerifyReadyProject();
    writeJson(join(cwd, 'node_modules', '@keel', 'runtime', 'package.json'), {
      name: '@keel/runtime',
      version: '0.1.0',
      peerDependencies: { [PEER_A]: '^1.0.0' },
    });
    const { exec } = newScriptedExec({});

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();

    expect(report.ok).toBe(true);
    expect(report.checks.find((c) => c.name === 'peer-versions')).toMatchObject({
      status: 'skipped',
      ok: true,
      skipped: true,
      reason: expect.stringContaining('apps/api'),
    });
  });

  it('apps/api と @keel/runtime が同じ peer バージョンを解決する場合は成功する', async () => {
    const { cwd, runtimeDir } = createPeerProject();
    writeInstalledPackage(join(cwd, 'apps', 'api', 'node_modules'), PEER_A, '1.2.3');
    writeInstalledPackage(join(runtimeDir, 'node_modules'), PEER_A, '1.2.3');
    writeInstalledPackage(join(cwd, 'node_modules'), PEER_B, '2.0.0');
    const { exec } = newScriptedExec({
      openapi: { ok: true, stdout: EMPTY_OPENAPI_STDOUT, stderr: '' },
    });

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();

    expect(report.ok).toBe(true);
    expect(report.checks.find((c) => c.name === 'peer-versions')).toMatchObject({
      status: 'passed',
      ok: true,
    });
    expect(report.checks.map((c) => c.name).slice(-2)).toEqual(['peer-versions', 'web-bundle']);
  });

  it('ルートの node_modules に @keel/runtime があり両者が同一の peer を解決する場合は成功する', async () => {
    const cwd = createVerifyReadyProject();
    writeApiPackageJson(
      cwd,
      JSON.stringify({
        name: 'api',
        scripts: { 'openapi:print': 'tsx print.ts' },
        dependencies: { '@keel/runtime': '^0.1.0' },
      }),
    );
    writeFileSync(join(cwd, 'featuremap.json'), EMPTY_FEATURE_MAP_JSON);
    writeFileSync(join(cwd, 'openapi.json'), EMPTY_OPENAPI_STDOUT);
    writeJson(join(cwd, 'node_modules', '@keel', 'runtime', 'package.json'), {
      name: '@keel/runtime',
      version: '0.1.0',
      peerDependencies: { [PEER_A]: '^1.0.0', [PEER_OPTIONAL]: '*' },
    });
    writeInstalledPackage(join(cwd, 'node_modules'), PEER_A, '1.2.3');
    const { exec } = newScriptedExec({
      openapi: { ok: true, stdout: EMPTY_OPENAPI_STDOUT, stderr: '' },
    });

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();

    expect(report.ok).toBe(true);
    expect(report.checks.find((c) => c.name === 'peer-versions')).toMatchObject({
      status: 'passed',
      ok: true,
    });
  });

  it('peer のバージョンが食い違う場合はパッケージ名と双方のバージョンを示して失敗する', async () => {
    const { cwd, runtimeDir } = createPeerProject();
    writeInstalledPackage(join(cwd, 'apps', 'api', 'node_modules'), PEER_A, '1.2.3');
    writeInstalledPackage(join(runtimeDir, 'node_modules'), PEER_A, '1.3.0');
    writeInstalledPackage(join(cwd, 'apps', 'api', 'node_modules'), PEER_B, '2.0.0');
    writeInstalledPackage(join(runtimeDir, 'node_modules'), PEER_B, '2.1.0');
    const { exec } = newScriptedExec({});

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();
    const check = report.checks.find((c) => c.name === 'peer-versions');
    const stderr = check?.stderr ?? '';

    expect(report.ok).toBe(false);
    expect(check).toMatchObject({ ok: false, exitCode: 1 });
    expect(stderr).toContain(`${PEER_A}: apps/api=1.2.3 / @keel/runtime=1.3.0`);
    expect(stderr).toContain(`${PEER_B}: apps/api=2.0.0 / @keel/runtime=2.1.0`);
    expect(stderr.indexOf(PEER_B)).toBeLessThan(stderr.indexOf(PEER_A));
    expect(stderr).not.toContain(PEER_OPTIONAL);
  });

  it('片側にしか無い optional peer は比較対象から外す', async () => {
    const { cwd, runtimeDir } = createPeerProject();
    writeInstalledPackage(join(cwd, 'node_modules'), PEER_A, '1.2.3');
    writeInstalledPackage(join(cwd, 'node_modules'), PEER_B, '2.0.0');
    writeInstalledPackage(join(runtimeDir, 'node_modules'), PEER_OPTIONAL, '9.9.9');
    const { exec } = newScriptedExec({
      openapi: { ok: true, stdout: EMPTY_OPENAPI_STDOUT, stderr: '' },
    });

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();

    expect(report.ok).toBe(true);
    expect(report.checks.find((c) => c.name === 'peer-versions')).toMatchObject({
      status: 'passed',
    });
  });

  it('@keel/runtime の package.json が壊れている場合は失敗する', async () => {
    const { cwd, runtimeDir } = createPeerProject();
    writeFileSync(join(runtimeDir, 'package.json'), '{broken');
    const { exec } = newScriptedExec({});

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();

    expect(report.checks.find((c) => c.name === 'peer-versions')).toMatchObject({
      ok: false,
      exitCode: 2,
    });
  });
});

const newFeatureMapJson = (apis: readonly { readonly method: string; readonly path: string }[]) =>
  JSON.stringify({
    schemaVersion: 1,
    roles: ['admin', 'accounting', 'viewer'],
    shell: null,
    features: [],
    allApis: apis.map((api) => ({ ...api, roles: ['admin'], feature: 'invoices' })),
    diagnostics: { authMissing: [], missingSeedScenarios: [], unmapped: [] },
  });

const FEATURE_APIS = [
  { method: 'GET', path: '/api/invoices' },
  { method: 'POST', path: '/api/invoices' },
];

const writeInvoiceRoutes = (
  cwd: string,
  apis: readonly { readonly method: string; readonly path: string }[],
): void => {
  const featureDir = join(cwd, 'apps', 'api', 'src', 'features', 'invoices');
  mkdirSync(featureDir, { recursive: true });
  writeFileSync(
    join(featureDir, 'routes.ts'),
    apis
      .map(
        ({ method, path }, index) => `
const route${index} = createRoute({
  method: '${method.toLowerCase()}',
  path: '${path}',
  middleware: [requireRole(['admin'])],
});
app.openapi(route${index}, () => {});
`,
      )
      .join(''),
  );
};

const createOpenApiSyncProject = (
  apis: readonly { readonly method: string; readonly path: string }[],
  openApiFile?: string | null,
): string => {
  const cwd = createVerifyReadyProject();
  writeApiPackageJson(cwd, JSON.stringify({ scripts: { 'openapi:print': 'tsx print.ts' } }));
  writeInvoiceRoutes(cwd, apis);
  writeFileSync(join(cwd, 'featuremap.json'), newFeatureMapJson(apis));
  if (openApiFile !== null) {
    writeFileSync(join(cwd, 'openapi.json'), openApiFile ?? newOpenApiDocJson(apis));
  }
  return cwd;
};

describe('runVerify openapi と featuremap・openapi.json の突合', () => {
  it('featuremap.json が無い場合は openapi:print が成功しても fail-closed で失敗し生成コマンドを案内する', async () => {
    const cwd = createVerifyReadyProject();
    writeApiPackageJson(cwd, JSON.stringify({ scripts: { 'openapi:print': 'tsx print.ts' } }));
    const stdout = newOpenApiDocJson(FEATURE_APIS);
    const { exec } = newScriptedExec({ openapi: { ok: true, stdout, stderr: '' } });

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();
    const check = report.checks.find((c) => c.name === 'openapi');

    expect(report.ok).toBe(false);
    expect(check).toMatchObject({
      status: 'failed',
      ok: false,
      exitCode: 2,
      failureKind: 'openapi_featuremap_missing',
    });
    expect(check?.stderr).toContain('keel featuremap --out featuremap.json');
  });

  it('エンドポイント集合と openapi.json が一致する場合は成功する', async () => {
    const stdout = newOpenApiDocJson([
      { method: 'post', path: '/api/invoices' },
      { method: 'get', path: '/api/invoices' },
    ]);
    const cwd = createOpenApiSyncProject(FEATURE_APIS, stdout);
    const { exec } = newScriptedExec({
      openapi: { ok: true, stdout, stderr: '' },
    });

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();

    expect(report.ok).toBe(true);
    expect(report.checks.find((c) => c.name === 'openapi')).toMatchObject({ status: 'passed' });
  });

  it('featuremap にあって OpenAPI に無いエンドポイントを列挙して失敗する', async () => {
    const stdout = newOpenApiDocJson(FEATURE_APIS);
    const cwd = createOpenApiSyncProject(
      [...FEATURE_APIS, { method: 'DELETE', path: '/api/invoices/{id}' }],
      stdout,
    );
    const { exec } = newScriptedExec({
      openapi: { ok: true, stdout, stderr: '' },
    });

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();
    const check = report.checks.find((c) => c.name === 'openapi');

    expect(report.ok).toBe(false);
    expect(check).toMatchObject({
      ok: false,
      exitCode: 1,
      failureKind: 'openapi_featuremap_mismatch',
    });
    expect(check?.stderr).toContain('- OpenAPI に未登録: DELETE /api/invoices/{id}');
    expect(check?.stderr).not.toContain('featuremap.json に未登録');
  });

  it('OpenAPI にだけあるエンドポイントをソート順に列挙して失敗する', async () => {
    const stdout = newOpenApiDocJson([
      ...FEATURE_APIS,
      { method: 'PATCH', path: '/api/users' },
      { method: 'GET', path: '/api/users' },
    ]);
    const cwd = createOpenApiSyncProject(FEATURE_APIS, stdout);
    const { exec } = newScriptedExec({
      openapi: { ok: true, stdout, stderr: '' },
    });

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();
    const check = report.checks.find((c) => c.name === 'openapi');
    const stderr = check?.stderr ?? '';

    expect(report.ok).toBe(false);
    expect(check).toMatchObject({
      ok: false,
      exitCode: 1,
      failureKind: 'openapi_featuremap_mismatch',
    });
    expect(stderr.split('\n').slice(1)).toEqual([
      '- featuremap.json に未登録: GET /api/users',
      '- featuremap.json に未登録: PATCH /api/users',
    ]);
  });

  it('openapi:print の stdout が JSON でない場合は openapi_invalid_json で失敗する', async () => {
    const cwd = createOpenApiSyncProject(FEATURE_APIS);
    const { exec } = newScriptedExec({
      openapi: { ok: true, stdout: 'OpenAPI OK\n', stderr: '' },
    });

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();
    const check = report.checks.find((c) => c.name === 'openapi');

    expect(report.ok).toBe(false);
    expect(check).toMatchObject({
      ok: false,
      exitCode: 2,
      failureKind: 'openapi_invalid_json',
    });
    expect(check?.stderr).toContain('JSON');
  });

  it('openapi.json が未生成の場合は openapi_file_missing で失敗し生成コマンドを案内する', async () => {
    const stdout = newOpenApiDocJson(FEATURE_APIS);
    const cwd = createOpenApiSyncProject(FEATURE_APIS, null);
    const { exec } = newScriptedExec({
      openapi: { ok: true, stdout, stderr: '' },
    });

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();
    const check = report.checks.find((c) => c.name === 'openapi');

    expect(report.ok).toBe(false);
    expect(check).toMatchObject({
      ok: false,
      exitCode: 2,
      failureKind: 'openapi_file_missing',
    });
    expect(check?.stderr).toContain(
      'pnpm --silent --dir apps/api run openapi:print > openapi.json',
    );
  });

  it('openapi.json がずれている場合は openapi_file_drifted で失敗し生成コマンドを案内する', async () => {
    const stdout = newOpenApiDocJson(FEATURE_APIS);
    const cwd = createOpenApiSyncProject(FEATURE_APIS, `${stdout}\n`);
    const { exec } = newScriptedExec({
      openapi: { ok: true, stdout, stderr: '' },
    });

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();
    const check = report.checks.find((c) => c.name === 'openapi');

    expect(report.ok).toBe(false);
    expect(check).toMatchObject({
      ok: false,
      exitCode: 1,
      failureKind: 'openapi_file_drifted',
    });
    expect(check?.stderr).toContain(
      'pnpm --silent --dir apps/api run openapi:print > openapi.json',
    );
  });

  it('/__qa/ 配下は突合対象から外す', async () => {
    const stdout = newOpenApiDocJson([...FEATURE_APIS, { method: 'POST', path: '/__qa/reset' }]);
    const cwd = createOpenApiSyncProject(FEATURE_APIS, stdout);
    const { exec } = newScriptedExec({
      openapi: { ok: true, stdout, stderr: '' },
    });

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();

    expect(report.ok).toBe(true);
    expect(report.checks.find((c) => c.name === 'openapi')).toMatchObject({ status: 'passed' });
  });

  it('openapi:print 自体が失敗した場合は突合せず openapi_command_failed を返す', async () => {
    const cwd = createOpenApiSyncProject(FEATURE_APIS);
    const { exec } = newScriptedExec({
      openapi: { ok: false, stdout: '', stderr: 'spec error' },
    });

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();

    expect(report.checks.find((c) => c.name === 'openapi')).toMatchObject({
      ok: false,
      exitCode: 1,
      failureKind: 'openapi_command_failed',
      stderr: 'spec error',
    });
  });

  it('featuremap.json のスキーマが不正な場合は openapi_featuremap_invalid で失敗し再生成コマンドを案内する', async () => {
    const stdout = newOpenApiDocJson(FEATURE_APIS);
    const cwd = createOpenApiSyncProject(FEATURE_APIS, stdout);
    writeFileSync(join(cwd, 'featuremap.json'), '{}');
    const { exec } = newScriptedExec({
      openapi: { ok: true, stdout, stderr: '' },
    });

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();
    const check = report.checks.find((c) => c.name === 'openapi');

    expect(check).toMatchObject({
      ok: false,
      exitCode: 2,
      failureKind: 'openapi_featuremap_invalid',
    });
    expect(check?.stderr).toContain('featuremap.json');
    expect(check?.stderr).toContain('keel featuremap --out featuremap.json');
  });

  it('@keel/runtime の package.json が壊れている場合はそのファイルを示す', async () => {
    const { cwd, runtimeDir } = createPeerProject();
    writeFileSync(join(runtimeDir, 'package.json'), '{broken');
    const { exec } = newScriptedExec({});

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();

    expect(report.checks.find((c) => c.name === 'peer-versions')?.stderr).toContain(
      '@keel/runtime の package.json を読み込めません',
    );
  });

  it('peer の package.json に version が無い場合は peer 名と解決元・パスを示して失敗する', async () => {
    const { cwd, runtimeDir } = createPeerProject();
    writeInstalledPackage(join(cwd, 'apps', 'api', 'node_modules'), PEER_A, '1.2.3');
    writeJson(join(runtimeDir, 'node_modules', PEER_A, 'package.json'), { name: PEER_A });
    const { exec } = newScriptedExec({});

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();
    const check = report.checks.find((c) => c.name === 'peer-versions');
    const stderr = check?.stderr ?? '';

    expect(check).toMatchObject({ ok: false, exitCode: 2 });
    expect(stderr).toContain(
      `@keel/runtime が解決する peer 依存 ${PEER_A} の node_modules/${PEER_A}/package.json の形式が不正です`,
    );
    expect(stderr).not.toContain('@keel/runtime の package.json');
    expect(stderr).not.toContain(cwd);
  });

  it('peer の package.json が壊れた JSON の場合は apps/api 側の peer 名とパスを示す', async () => {
    const { cwd, runtimeDir } = createPeerProject();
    mkdirSync(join(cwd, 'apps', 'api', 'node_modules', PEER_A), { recursive: true });
    writeFileSync(join(cwd, 'apps', 'api', 'node_modules', PEER_A, 'package.json'), '{broken');
    writeInstalledPackage(join(runtimeDir, 'node_modules'), PEER_A, '1.2.3');
    const { exec } = newScriptedExec({});

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();

    expect(report.checks.find((c) => c.name === 'peer-versions')?.stderr).toContain(
      `apps/api が解決する peer 依存 ${PEER_A} の node_modules/${PEER_A}/package.json を読み込めません`,
    );
  });
});

describe('runVerify web-api-access チェック', () => {
  it('画面が呼ぶ API のルート定義がないと、コミットされた featuremap.json が古いままでも ok=false になる', async () => {
    const cwd = createVerifyReadyProject();
    mkdirSync(join(cwd, 'apps/web/src/features/clients'), { recursive: true });
    mkdirSync(join(cwd, 'apps/web/src/routes'), { recursive: true });
    writeFileSync(
      join(cwd, 'apps/web/src/features/clients/api.ts'),
      "import { apiGet } from '@keel/ui';\nexport const listClients = () => apiGet({ path: '/api/clients', schema });\n",
    );
    writeFileSync(
      join(cwd, 'apps/web/src/routes/clients.tsx'),
      "import { listClients } from '../features/clients/api.ts';\nexport const Route = createFileRoute('/clients')({ staticData: { featureId: 'clients', title: '取引先', allowedRoles: ['admin'], seedScenario: 'default' } });\n",
    );
    writeFileSync(join(cwd, 'featuremap.json'), EMPTY_FEATURE_MAP_JSON);
    const { exec } = newScriptedExec({});

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();
    const check = report.checks.find((c) => c.name === 'web-api-access');

    expect(report.ok).toBe(false);
    expect(check).toMatchObject({ status: 'failed', exitCode: 1 });
    expect(check?.stderr).toContain('GET /api/clients');
  });
});

describe('runVerify web-bundle チェック', () => {
  it('apps/web が @keel/ui に依存し vite.config.ts に keelVite() を持つ場合は成功する', async () => {
    const cwd = createVerifyReadyProject();
    writeJson(join(cwd, 'apps', 'web', 'package.json'), {
      name: 'web',
      type: 'module',
      dependencies: { '@keel/ui': '^0.1.0' },
    });
    writeFileSync(
      join(cwd, 'apps', 'web', 'vite.config.ts'),
      `import { keelVite } from '@keel/config/vite';\nimport { defineConfig } from 'vite';\nexport default defineConfig({ plugins: [keelVite()] });\n`,
    );
    writeFileSync(join(cwd, 'featuremap.json'), EMPTY_FEATURE_MAP_JSON);
    const { exec } = newScriptedExec({});

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();

    expect(report.ok).toBe(true);
    expect(report.checks.find((c) => c.name === 'web-bundle')).toMatchObject({
      status: 'passed',
      ok: true,
      exitCode: 0,
    });
  });

  it('apps/web が @keel/ui に依存し vite.config.ts に keelVite() が無い場合は ok=false になる', async () => {
    const cwd = createVerifyReadyProject();
    writeJson(join(cwd, 'apps', 'web', 'package.json'), {
      name: 'web',
      type: 'module',
      dependencies: { '@keel/ui': '^0.1.0' },
    });
    writeFileSync(
      join(cwd, 'apps', 'web', 'vite.config.ts'),
      `import { defineConfig } from 'vite';\nexport default defineConfig({ plugins: [] });\n`,
    );
    writeFileSync(join(cwd, 'featuremap.json'), EMPTY_FEATURE_MAP_JSON);
    const { exec } = newScriptedExec({});

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();
    const check = report.checks.find((c) => c.name === 'web-bundle');

    expect(report.ok).toBe(false);
    expect(check).toMatchObject({
      status: 'failed',
      ok: false,
      exitCode: 1,
    });
    expect(check?.stderr).toContain('@keel/config/vite');
    expect(check?.stderr).toContain('keelVite()');
  });
});

describe('runVerify の typecheck:keel', () => {
  const createProjectWithTsconfigs = (source: string): string => {
    const cwd = createVerifyReadyProject();
    writeRootScripts(cwd, { typecheck: 'true', test: 'true' });
    writeFileSync(
      join(cwd, 'tsconfig.base.json'),
      JSON.stringify({ compilerOptions: { strict: true } }),
    );
    for (const name of ['money', 'shared']) {
      mkdirSync(join(cwd, 'packages', name, 'src'), { recursive: true });
      writeFileSync(
        join(cwd, 'packages', name, 'tsconfig.json'),
        JSON.stringify({ extends: '../../tsconfig.base.json', include: ['src'] }),
      );
      writeFileSync(join(cwd, 'packages', name, 'src', 'amount.ts'), source);
    }
    return cwd;
  };

  it.each([
    ['通っても', true],
    ['落ちても', false],
  ])('案件の typecheck が%s、そのすぐ後に tsconfig ごとの tsc を流す', async (_label, ok) => {
    const cwd = createProjectWithTsconfigs('');
    const { calls, exec } = newScriptedExec({ typecheck: { ok, stdout: '', stderr: '' } });

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();

    expect(calls.slice(0, 4).map((c) => c.name)).toEqual([
      'typecheck',
      'typecheck:keel',
      'typecheck:keel',
      'biome',
    ]);
    expect(report.checks.slice(0, 2).map((c) => [c.name, c.status])).toEqual([
      ['typecheck', ok ? 'passed' : 'failed'],
      ['typecheck:keel', 'passed'],
    ]);
  });

  it('typecheck:keel だけが落ちても、全体を ok=false にする', async () => {
    const cwd = createProjectWithTsconfigs('');
    const { exec } = newScriptedExec({ 'typecheck:keel': { ok: false, stdout: '', stderr: '' } });

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();

    expect(report.ok).toBe(false);
    expect(report.checks.filter((c) => !c.ok).map((c) => c.name)).toEqual(['typecheck:keel']);
  });

  it('出力を切り詰めた後も、落ちた tsconfig を全部読める', async () => {
    const cwd = createProjectWithTsconfigs('');
    const long = 'x'.repeat(MAX_VERIFY_OUTPUT_BYTES * 2);
    const { exec } = newScriptedExec({
      'typecheck:keel': { ok: false, stdout: long, stderr: long },
    });

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();
    const check = report.checks.find((c) => c.name === 'typecheck:keel');

    expect(check?.stdout).toContain('...[truncated ');
    expect(check?.stderr).toContain('- packages/money/tsconfig.json');
    expect(check?.stderr).toContain('- packages/shared/tsconfig.json');
  });

  it('案件の typecheck スクリプトが何もしなくても、本物の tsc で型エラーを報告する', async () => {
    const cwd = createProjectWithTsconfigs("export const amount: number = '1';\n");
    const { exec: passingExec } = newRecordingExec();
    const exec: ExecRunner = (params) =>
      params.name.startsWith('typecheck') ? runExec(params) : passingExec(params);

    const report = (await runVerify({ cwd }, { exec }))._unsafeUnwrap();

    expect(report.checks.find((c) => c.name === 'typecheck')?.status).toBe('passed');
    expect(report.checks.find((c) => c.name === 'typecheck:keel')).toMatchObject({
      status: 'failed',
      stdout: expect.stringContaining('packages/shared/src/amount.ts(1,14): error TS2322'),
    });
  });
});
