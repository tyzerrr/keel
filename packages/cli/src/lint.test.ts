import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { newInternalError, validateZodSchema } from '@keel/runtime';
import { okAsync } from 'neverthrow';
import { afterEach, describe, expect, it } from 'vitest';
import { runLint } from './lint.ts';
import { LintReportSchema } from './lint.type.ts';
import {
  type CheckResult,
  CheckResultSchema,
  type ExecParams,
  type ExecRunner,
} from './runner.type.ts';

const cliPackageDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const oxlintPresetPath = resolve(cliPackageDir, '../config/presets/oxlint.json');
const neverthrowPackageDir = join(cliPackageDir, 'node_modules', 'neverthrow');
const minimalSystemPath = `${dirname(process.execPath)}:/usr/bin:/bin`;

const tempDirs: string[] = [];

const createTempProject = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'keel-lint-'));
  tempDirs.push(dir);
  return dir;
};

const setupTypedOxlintProject = (cwd: string): void => {
  const installedPresetsDir = join(cwd, 'node_modules', '@keel', 'config', 'presets');
  mkdirSync(installedPresetsDir, { recursive: true });
  copyFileSync(oxlintPresetPath, join(installedPresetsDir, 'oxlint.json'));
  symlinkSync(neverthrowPackageDir, join(cwd, 'node_modules', 'neverthrow'), 'dir');
  writeFileSync(
    join(cwd, 'oxlint.json'),
    JSON.stringify({
      extends: ['./node_modules/@keel/config/presets/oxlint.json'],
      ignorePatterns: ['**/dist/**', '**/node_modules/**'],
    }),
  );
  writeFileSync(
    join(cwd, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        target: 'ES2024',
        module: 'ESNext',
        moduleResolution: 'Bundler',
        strict: true,
        noEmit: true,
      },
      include: ['src'],
    }),
  );
  mkdirSync(join(cwd, 'src'), { recursive: true });
};

const createMinimalPathExec = (): ExecRunner => (params) => {
  const result = spawnSync(params.command, [...params.args], {
    cwd: params.cwd,
    env: {
      PATH: minimalSystemPath,
      CI: '1',
      FORCE_COLOR: '0',
    },
    encoding: 'utf8',
    timeout: params.timeoutMs,
  });
  const exitCode = result.status ?? 1;
  return validateZodSchema(CheckResultSchema, {
    status: exitCode === 0 ? 'passed' : 'failed',
    ok: exitCode === 0,
    name: params.name,
    durationMs: 1,
    exitCode,
    stdout: (result.stdout ?? '').trim(),
    stderr: (result.stderr ?? '').trim(),
  })
    .mapErr(newInternalError)
    .asyncAndThen((check) => okAsync(check));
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
    const [shapeCheck, ...toolChecks] = report.checks;
    expect(shapeCheck).toMatchObject({ name: 'project-shape', ok: true });
    expect(toolChecks.map((c) => c.name)).toEqual([
      'biome',
      'oxlint',
      'eslint',
      'dependency-cruiser',
      'ls-lint',
    ]);
    expect(toolChecks.every((c) => !c.ok && c.exitCode === 2)).toBe(true);
    expect(toolChecks[2]?.stderr).toContain('eslint.config.js');
    expect(toolChecks[4]?.stderr).toContain('.ls-lint.yaml');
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
      [
        expect.stringMatching(/^OXLINT_TSGOLINT_PATH=/),
        expect.stringContaining('oxlint'),
        '-c',
        'oxlint.json',
        '--type-aware',
        '--type-check',
        '--deny-warnings',
        '--disable-nested-config',
        '--no-ignore=vcs,cli',
        '.',
      ],
      ['-c', 'eslint.config.mjs', '--no-warn-ignored', '--max-warnings', '0', '.'],
      ['--config', '.dependency-cruiser.cjs', '--output-type', 'err-long', 'apps', 'packages'],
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
      [
        expect.stringMatching(/^OXLINT_TSGOLINT_PATH=/),
        expect.stringContaining('oxlint'),
        '-c',
        '.oxlintrc.json',
        '--type-aware',
        '--type-check',
        '--deny-warnings',
        '--disable-nested-config',
        '--no-ignore=vcs,cli',
        '.',
      ],
      ['-c', 'eslint.config.js', '--no-warn-ignored', '--max-warnings', '0', '.'],
      ['--config', '.dependency-cruiser.js', '--output-type', 'err-long', 'src'],
      ['--config', '.ls-lint.yaml'],
    ]);
  });

  it.each([
    ['biome', 'biome.json', '.biome.jsonc'],
    ['oxlint', 'oxlint.json', '.oxlintrc.jsonc'],
    ['eslint', 'eslint.config.mjs', 'eslint.config.js'],
    ['dependency-cruiser', '.dependency-cruiser.cjs', '.dependency-cruiser.json'],
    ['ls-lint', '.ls-lint.yml', 'ls-lint.yaml'],
  ])(
    'ルートに %s の設定ファイルが 2 つ (%s と %s) あると、起動せず失敗にして両方の名前を出す',
    async (name, existing, extra) => {
      const cwd = createTempProject();
      writeStandardConfigs(cwd);
      writeFileSync(join(cwd, extra), '{}');
      const calls: ExecParams[] = [];

      const result = await runLint({ cwd }, { exec: createRecordingExec(calls) });

      const report = result._unsafeUnwrap();
      const check = report.checks.find((c) => c.name === name);
      expect(report.ok).toBe(false);
      expect(check).toMatchObject({ ok: false, exitCode: 2 });
      expect(check?.stderr).toContain(existing);
      expect(check?.stderr).toContain(extra);
      expect(calls.map((c) => c.name)).not.toContain(name);
    },
  );

  it('e2e ディレクトリがあれば dependency-cruiser の検査対象に含める', async () => {
    const cwd = createTempProject();
    writeStandardConfigs(cwd);
    mkdirSync(join(cwd, 'e2e'));
    const calls: ExecParams[] = [];

    await runLint({ cwd }, { exec: createRecordingExec(calls) });

    expect(calls.find((c) => c.name === 'dependency-cruiser')?.args).toEqual([
      '--config',
      '.dependency-cruiser.cjs',
      '--output-type',
      'err-long',
      'apps',
      'packages',
      'e2e',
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
    expect(report.checks.map((c) => c.ok)).toEqual([true, true, false, true, true, true]);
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

  it.each([
    [
      '待たれていない Promise (p();)',
      ['export const run = (p: () => Promise<number>): void => {', '  p();', '};', ''].join('\n'),
    ],
    [
      '待たれていない ResultAsync (ra();)',
      [
        "import type { ResultAsync } from 'neverthrow';",
        'export const run = (ra: () => ResultAsync<number, string>): void => {',
        '  ra();',
        '};',
        '',
      ].join('\n'),
    ],
    [
      '待たれていない okAsync(1);',
      [
        "import { okAsync } from 'neverthrow';",
        'export const run = (): void => {',
        '  okAsync(1);',
        '};',
        '',
      ].join('\n'),
    ],
    [
      '待たれていない ra().map(...);',
      [
        "import type { ResultAsync } from 'neverthrow';",
        'export const run = (ra: () => ResultAsync<number, string>): void => {',
        '  ra().map((n) => n + 1);',
        '};',
        '',
      ].join('\n'),
    ],
  ])(
    '実バイナリの型つき検査で %s を検出し oxlint チェックを失敗させる（案件側に oxlint-tsgolint が無くても動作）',
    async (_label, source) => {
      const cwd = createTempProject();
      setupTypedOxlintProject(cwd);
      writeFileSync(join(cwd, 'src', 'floating.ts'), source);

      const result = await runLint({ cwd }, { exec: createMinimalPathExec() });

      const report = result._unsafeUnwrap();
      const oxlintCheck = report.checks.find((c) => c.name === 'oxlint');
      expect(oxlintCheck?.ok).toBe(false);
      expect(oxlintCheck?.exitCode).toBe(1);
      expect(`${oxlintCheck?.stdout ?? ''}\n${oxlintCheck?.stderr ?? ''}`).toContain(
        'no-floating-promises',
      );
    },
  );

  it('案件の node_modules/.bin に何も報告しない偽物の tsgolint があっても、実バイナリの型つき検査が no-floating-promises を検出する', async () => {
    const cwd = createTempProject();
    setupTypedOxlintProject(cwd);
    const localBinDir = join(cwd, 'node_modules', '.bin');
    mkdirSync(localBinDir, { recursive: true });
    writeFileSync(join(localBinDir, 'tsgolint'), '#!/bin/sh\nexit 0\n');
    chmodSync(join(localBinDir, 'tsgolint'), 0o755);
    writeFileSync(
      join(cwd, 'src', 'floating.ts'),
      ['export const run = (p: () => Promise<number>): void => {', '  p();', '};', ''].join('\n'),
    );

    const result = await runLint({ cwd }, { exec: createMinimalPathExec() });

    const oxlintCheck = result._unsafeUnwrap().checks.find((c) => c.name === 'oxlint');
    expect(oxlintCheck).toMatchObject({ ok: false, exitCode: 1 });
    expect(`${oxlintCheck?.stdout ?? ''}\n${oxlintCheck?.stderr ?? ''}`).toContain(
      'no-floating-promises',
    );
  });

  it('実バイナリの型つき検査で void p() と await p() は通る', async () => {
    const cwd = createTempProject();
    setupTypedOxlintProject(cwd);
    writeFileSync(
      join(cwd, 'src', 'ok.ts'),
      [
        'export const run = async (p: () => Promise<number>): Promise<number> => {',
        '  void p();',
        '  return await p();',
        '};',
        '',
      ].join('\n'),
    );

    const result = await runLint({ cwd }, { exec: createMinimalPathExec() });

    const report = result._unsafeUnwrap();
    const oxlintCheck = report.checks.find((c) => c.name === 'oxlint');
    expect(oxlintCheck?.ok).toBe(true);
    expect(oxlintCheck?.exitCode).toBe(0);
  });

  it('依存するパッケージの dist がない状態では黙って通さず oxlint チェックが失敗する', async () => {
    const cwd = createTempProject();
    setupTypedOxlintProject(cwd);
    const depDir = join(cwd, 'node_modules', '@example', 'unbuilt');
    mkdirSync(depDir, { recursive: true });
    writeFileSync(
      join(depDir, 'package.json'),
      JSON.stringify({
        name: '@example/unbuilt',
        type: 'module',
        exports: {
          '.': {
            types: './dist/index.d.ts',
            import: './dist/index.js',
          },
        },
      }),
    );
    writeFileSync(
      join(cwd, 'src', 'consumer.ts'),
      [
        "import { fetchValue } from '@example/unbuilt';",
        'export const run = (): void => {',
        '  fetchValue();',
        '};',
        '',
      ].join('\n'),
    );

    const result = await runLint({ cwd }, { exec: createMinimalPathExec() });

    const report = result._unsafeUnwrap();
    const oxlintCheck = report.checks.find((c) => c.name === 'oxlint');
    expect(oxlintCheck?.ok).toBe(false);
    expect(oxlintCheck?.exitCode).toBe(1);
    expect(`${oxlintCheck?.stdout ?? ''}\n${oxlintCheck?.stderr ?? ''}`).toContain('TS2307');
  });

  it('oxlint-tsgolint が見つからないときは oxlint を起動せず ok=false と keel の側の直し方を返す', async () => {
    const cwd = createTempProject();
    writeStandardConfigs(cwd);
    const calls: ExecParams[] = [];

    const result = await runLint(
      { cwd },
      { exec: createRecordingExec(calls), resolveTsgolint: () => undefined },
    );

    const report = result._unsafeUnwrap();
    const oxlintCheck = report.checks.find((c) => c.name === 'oxlint');
    expect(report.ok).toBe(false);
    expect(calls.map((c) => c.name)).toEqual(['biome', 'eslint', 'dependency-cruiser', 'ls-lint']);
    expect(oxlintCheck).toMatchObject({ ok: false, exitCode: 2 });
    expect(oxlintCheck?.stderr).toBe(
      `keel の側に oxlint-tsgolint が見つかりません。探した場所: ${join(cliPackageDir, 'node_modules')}。案件の node_modules は使いません。keel のリポジトリで pnpm install を実行してください`,
    );
  });

  it('cwd 側に node_modules/.bin/tsgolint があっても、CLI 自身の oxlint-tsgolint を env で渡して oxlint を起動する', async () => {
    const cwd = createTempProject();
    writeStandardConfigs(cwd);
    const localBinDir = join(cwd, 'node_modules', '.bin');
    mkdirSync(localBinDir, { recursive: true });
    writeFileSync(join(localBinDir, 'tsgolint'), '#!/usr/bin/env node\n');
    const calls: ExecParams[] = [];

    const result = await runLint({ cwd }, { exec: createRecordingExec(calls) });

    expect(result._unsafeUnwrap().ok).toBe(true);
    const oxlintCall = calls.find((c) => c.name === 'oxlint');
    expect(oxlintCall?.command).toBe('env');
    expect(oxlintCall?.args).toEqual([
      `OXLINT_TSGOLINT_PATH=${join(cliPackageDir, 'node_modules', 'oxlint-tsgolint', 'bin', 'tsgolint.js')}`,
      join(cliPackageDir, 'node_modules', '.bin', 'oxlint'),
      '-c',
      'oxlint.json',
      '--type-aware',
      '--type-check',
      '--deny-warnings',
      '--disable-nested-config',
      '--no-ignore=vcs,cli',
      '.',
    ]);
  });
});

describe('project-shape チェック', () => {
  const NOTICE = '次の minor から失敗になります:';
  const TOOL_NAMES = ['biome', 'oxlint', 'eslint', 'dependency-cruiser', 'ls-lint'];

  const newShapeCheck = (stdout: string): Readonly<Record<string, unknown>> => ({
    status: 'passed',
    ok: true,
    name: 'project-shape',
    durationMs: 0,
    exitCode: 0,
    stdout,
    stderr: '',
  });

  const createShapedProject = (): string => {
    const cwd = createTempProject();
    writeStandardConfigs(cwd);
    writeFileSync(join(cwd, 'keel.config.json'), '{}');
    mkdirSync(join(cwd, 'apps', 'api'));
    mkdirSync(join(cwd, 'apps', 'web'));
    return cwd;
  };

  const lintWithRecordingExec = async (
    cwd: string,
  ): Promise<{
    readonly ok: boolean;
    readonly checks: readonly CheckResult[];
    readonly launched: readonly string[];
  }> => {
    const calls: ExecParams[] = [];
    const report = (await runLint({ cwd }, { exec: createRecordingExec(calls) }))._unsafeUnwrap();
    return { ok: report.ok, checks: report.checks, launched: calls.map(({ name }) => name) };
  };

  it('形がそろった案件では、先頭に何も書かずに通る', async () => {
    const { ok, checks } = await lintWithRecordingExec(createShapedProject());

    expect(ok).toBe(true);
    expect(checks[0]).toEqual(newShapeCheck(''));
    expect(checks.map(({ name }) => name)).toEqual(['project-shape', ...TOOL_NAMES]);
  });

  it('w4: 許可外の場所のソースは予告として出すだけで、全ツールを起動し ok を変えない', async () => {
    const cwd = createShapedProject();
    mkdirSync(join(cwd, 'services', 'billing', 'src'), { recursive: true });
    writeFileSync(join(cwd, 'services', 'billing', 'src', 'a.ts'), 'export {};\n');

    const { ok, checks, launched } = await lintWithRecordingExec(cwd);

    expect(ok).toBe(true);
    expect(launched).toEqual(TOOL_NAMES);
    expect(checks[0]).toEqual(
      newShapeCheck(
        [
          NOTICE,
          'services: ここにソースは置けません (services/billing/src/a.ts)。使える場所: apps, packages, e2e, scripts',
        ].join('\n'),
      ),
    );
  });

  it('問題が複数ある案件では、予告の後にすべての問題を 1 行ずつ並べる', async () => {
    const cwd = createShapedProject();
    mkdirSync(join(cwd, 'services', 'billing', 'src'), { recursive: true });
    writeFileSync(join(cwd, 'services', 'billing', 'src', 'a.ts'), 'export {};\n');
    mkdirSync(join(cwd, 'tools'));
    writeFileSync(join(cwd, 'tools', 'b.ts'), 'export {};\n');

    const { ok, checks, launched } = await lintWithRecordingExec(cwd);

    expect(ok).toBe(true);
    expect(launched).toEqual(TOOL_NAMES);
    expect(checks[0]).toEqual(
      newShapeCheck(
        [
          NOTICE,
          'services: ここにソースは置けません (services/billing/src/a.ts)。使える場所: apps, packages, e2e, scripts',
          'tools: ここにソースは置けません (tools/b.ts)。使える場所: apps, packages, e2e, scripts',
        ].join('\n'),
      ),
    );
  });

  it.each([
    { bytes: 2048, shown: 16, omission: [] },
    { bytes: 2049, shown: 15, omission: ['ほか 1 件は省きました'] },
  ])(
    '16 件を並べると $bytes バイトになる予告では、$shown 件を並べる',
    async ({ bytes, shown, omission }) => {
      const cwd = createShapedProject();
      const describeProblem = (directory: string, file: string): string =>
        `${directory}: ここにソースは置けません (${directory}/${file})。使える場所: apps, packages, e2e, scripts`;
      const directories = Array.from({ length: 16 }, (_, index) => `misplaced-${index + 10}`);
      const unpadded = directories.map((directory) => describeProblem(directory, 'x.ts'));
      const padding = bytes - Buffer.byteLength([NOTICE, ...unpadded].join('\n'), 'utf8');
      const files = directories.map((_, index) => `${'x'.repeat(index === 15 ? padding : 0)}x.ts`);
      directories.forEach((directory, index) => {
        mkdirSync(join(cwd, directory));
        writeFileSync(join(cwd, directory, files[index] ?? ''), 'export {};\n');
      });
      const problems = directories.map((directory, index) =>
        describeProblem(directory, files[index] ?? ''),
      );
      expect(Buffer.byteLength([NOTICE, ...problems].join('\n'), 'utf8')).toBe(bytes);

      const { checks } = await lintWithRecordingExec(cwd);

      expect(checks[0]).toEqual(
        newShapeCheck([NOTICE, ...problems.slice(0, shown), ...omission].join('\n')),
      );
    },
  );

  it('1 件だけで上限を超える問題は、省かずに予告に残す', async () => {
    const cwd = createShapedProject();
    const longKey = 'x'.repeat(2100);
    writeFileSync(join(cwd, 'keel.config.json'), JSON.stringify({ [longKey]: true }));

    const { checks } = await lintWithRecordingExec(cwd);

    expect(checks[0]?.stdout.split('\n')).toEqual([NOTICE, expect.stringContaining(longKey)]);
  });

  it('2 件目で上限を超える予告では、先頭の 1 件だけを並べて、省いた件数を伝える', async () => {
    const cwd = createShapedProject();
    const [first = '', second = ''] = ['a', 'b'].map((letter) => letter.repeat(250));
    [first, second].forEach((directory) => {
      const nested = join(cwd, directory, 'n'.repeat(250), 'n'.repeat(250));
      mkdirSync(nested, { recursive: true });
      writeFileSync(join(nested, 'x.ts'), 'export {};\n');
    });

    const { checks } = await lintWithRecordingExec(cwd);

    expect(checks[0]?.stdout.split('\n')).toEqual([
      NOTICE,
      expect.stringContaining(`${first}: ここにソースは置けません`),
      'ほか 1 件は省きました',
    ]);
  });

  it.each([
    ['unknown', (cwd: string) => rmSync(join(cwd, 'keel.config.json'))],
    ['invalid_config', (cwd: string) => writeFileSync(join(cwd, 'keel.config.json'), '{')],
    ['layout', (cwd: string) => rmSync(join(cwd, 'apps', 'web'), { recursive: true })],
  ])(
    '入口が %s を返す案件でも、予告を出して全ツールを起動し ok を変えない',
    async (_code, breakShape) => {
      const cwd = createShapedProject();
      breakShape(cwd);

      const { ok, checks, launched } = await lintWithRecordingExec(cwd);

      expect(ok).toBe(true);
      expect(launched).toEqual(TOOL_NAMES);
      expect(checks[0]).toMatchObject({ name: 'project-shape', status: 'passed', exitCode: 0 });
      expect(checks[0]?.stdout.split('\n')).toEqual([NOTICE, expect.stringMatching(/\S/u)]);
    },
  );

  it('下位の案件でも、予告を出して全ツールを起動し ok を変えない', async () => {
    const repository = createTempProject();
    mkdirSync(join(repository, '.git'));
    const cwd = join(repository, 'billing');
    cpSync(createShapedProject(), cwd, { recursive: true });

    const { ok, checks, launched } = await lintWithRecordingExec(cwd);

    expect(ok).toBe(true);
    expect(launched).toEqual(TOOL_NAMES);
    expect(checks[0]).toEqual(
      newShapeCheck(
        `${NOTICE}\n案件が git リポジトリの下位にあります。案件はリポジトリの直下に置いてください`,
      ),
    );
  });

  it('w1: CLI を packages/cli に写した案件では、config は省かれたまま、矛盾が予告に出る', () => {
    const cwd = createTempProject();
    const copiedCli = join(cwd, 'packages', 'cli');
    cpSync(join(cliPackageDir, 'src'), join(copiedCli, 'src'), {
      recursive: true,
      filter: (path) => !path.endsWith('.test.ts'),
    });
    writeFileSync(join(copiedCli, 'package.json'), '{ "type": "module" }');
    symlinkSync(join(cliPackageDir, 'node_modules'), join(copiedCli, 'node_modules'), 'dir');
    writeFileSync(join(cwd, 'keel.config.json'), '{}');
    const script = [
      `import { runLint } from ${JSON.stringify(pathToFileURL(join(copiedCli, 'src', 'lint.ts')).href)};`,
      'const result = await runLint({ cwd: process.argv[1] });',
      'console.log(JSON.stringify(result.match((report) => report, (error) => error)));',
    ].join('\n');

    const { stdout, stderr } = spawnSync(
      process.execPath,
      ['--input-type=module', '-e', script, cwd],
      { encoding: 'utf8' },
    );

    expect(stderr).toBe('');
    const { checks } = LintReportSchema.parse(JSON.parse(stdout));
    expect(checks[0]).toEqual(
      newShapeCheck(
        `${NOTICE}\nkeel 自身の CLI で実行していますが、案件の keel.config.json があります。@keel/cli を packages/ に置かず、依存として入れてください`,
      ),
    );
    expect(checks[1]).toMatchObject({ name: 'config', status: 'skipped', basis: 'keel-itself' });
  });

  it('keel 自身では、project-shape・省いた config・5 つのツールの順に 7 件を並べる', async () => {
    const { ok, checks } = await lintWithRecordingExec(resolve(cliPackageDir, '../..'));

    expect(ok).toBe(true);
    expect(checks.map(({ name, status }) => [name, status])).toEqual([
      ['project-shape', 'passed'],
      ['config', 'skipped'],
      ...TOOL_NAMES.map((name) => [name, 'passed']),
    ]);
    expect(checks[0]?.stdout).toBe('');
  });
});
