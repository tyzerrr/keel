import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { newInternalError, validateZodSchema } from '@keel/runtime';
import { okAsync } from 'neverthrow';
import { afterEach, describe, expect, it } from 'vitest';
import { runLint } from './lint.ts';
import { type LintReport, LintReportSchema } from './lint.type.ts';
import { CheckResultSchema, type ExecParams, type ExecRunner } from './runner.type.ts';

const cliPackageDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS = [
  ['biome', 'biome'],
  ['oxlint', 'oxlint'],
  ['eslint', 'eslint'],
  ['dependency-cruiser', 'depcruise'],
  ['ls-lint', 'ls-lint'],
] as const;
const TOOL_BINS = TOOLS.map(([, bin]) => bin);
const TSGOLINT_SCRIPT = join('node_modules', 'oxlint-tsgolint', 'bin', 'tsgolint.js');

const tempDirs: string[] = [];

const createTempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'keel-trusted-tools-'));
  tempDirs.push(dir);
  return dir;
};

const createProject = (): string => {
  const cwd = createTempDir();
  writeFileSync(join(cwd, 'biome.json'), '{}');
  writeFileSync(join(cwd, 'oxlint.json'), '{}');
  writeFileSync(join(cwd, 'eslint.config.mjs'), 'export default [];');
  writeFileSync(join(cwd, '.dependency-cruiser.cjs'), 'module.exports = {};');
  writeFileSync(join(cwd, '.ls-lint.yml'), 'ls: {}');
  mkdirSync(join(cwd, 'apps', 'api'), { recursive: true });
  mkdirSync(join(cwd, 'packages', 'shared'), { recursive: true });
  return cwd;
};

const writeFakeBins = (binDir: string, names: readonly string[]): void => {
  mkdirSync(binDir, { recursive: true });
  names.forEach((name) => {
    const path = join(binDir, name);
    rmSync(path, { force: true });
    writeFileSync(path, '#!/bin/sh\nexit 0\n');
    chmodSync(path, 0o755);
  });
};

const lintWithRecordingExec = async (cwd: string): Promise<readonly ExecParams[]> => {
  const calls: ExecParams[] = [];
  const exec: ExecRunner = (params) => {
    calls.push(params);
    return validateZodSchema(CheckResultSchema, {
      status: 'passed',
      ok: true,
      name: params.name,
      durationMs: 1,
      exitCode: 0,
      stdout: '',
      stderr: '',
    })
      .mapErr(newInternalError)
      .asyncAndThen((result) => okAsync(result));
  };
  (await runLint({ cwd }, { exec }))._unsafeUnwrap();
  return calls;
};

const findLaunchedBin = ({ command, args }: ExecParams): string | undefined =>
  command === 'env' ? args.find((arg) => !arg.includes('=')) : command;

const copyCliWithout = (missing: readonly string[]): string => {
  const cliDir = join(createTempDir(), 'keel', 'packages', 'cli');
  cpSync(join(cliPackageDir, 'src'), join(cliDir, 'src'), {
    recursive: true,
    filter: (path) => !path.endsWith('.test.ts'),
  });
  writeFileSync(join(cliDir, 'package.json'), '{ "type": "module" }');
  mkdirSync(join(cliDir, 'node_modules'));
  readdirSync(join(cliPackageDir, 'node_modules'))
    .filter((name) => !missing.includes(name))
    .forEach((name) => {
      symlinkSync(join(cliPackageDir, 'node_modules', name), join(cliDir, 'node_modules', name));
    });
  return cliDir;
};

const lintWithCopiedCli = (params: {
  readonly cliDir: string;
  readonly cwd: string;
  readonly pathDir: string;
}): LintReport => {
  const script = [
    `import { runLint } from ${JSON.stringify(pathToFileURL(join(params.cliDir, 'src', 'lint.ts')).href)};`,
    'const result = await runLint({ cwd: process.argv[1] });',
    'console.log(JSON.stringify(result.match((report) => report, (error) => error)));',
  ].join('\n');
  const { stdout } = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', script, params.cwd],
    {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${params.pathDir}${delimiter}${process.env.PATH ?? ''}` },
    },
  );
  return LintReportSchema.parse(JSON.parse(stdout));
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('runLint が起動する道具の出どころ', () => {
  it.each([
    ['ルート', []],
    ['apps/api', ['apps', 'api']],
    ['packages/shared', ['packages', 'shared']],
  ])(
    '案件の%sの node_modules/.bin に偽物があっても、5 つの道具を CLI 自身の node_modules/.bin から起動する',
    async (_label, segments) => {
      const cwd = createProject();
      writeFakeBins(join(cwd, ...segments, 'node_modules', '.bin'), TOOL_BINS);

      const calls = await lintWithRecordingExec(cwd);

      expect(calls.map((call) => [call.name, findLaunchedBin(call)])).toEqual(
        TOOLS.map(([name, bin]) => [name, join(cliPackageDir, 'node_modules', '.bin', bin)]),
      );
    },
  );

  it('CLI 自身の側に道具が無ければ、案件や PATH にある同じ名前の道具を使わずに 5 つとも失敗にする', () => {
    const cwd = createProject();
    const pathDir = createTempDir();
    writeFakeBins(join(cwd, 'node_modules', '.bin'), TOOL_BINS);
    writeFakeBins(pathDir, TOOL_BINS);
    const cliDir = copyCliWithout(['.bin']);

    const report = lintWithCopiedCli({ cliDir, cwd, pathDir });

    expect(report.ok).toBe(false);
    expect(
      report.checks
        .filter(({ name }) => name !== 'project-shape')
        .map(({ name, status, exitCode, stderr }) => ({ name, status, exitCode, stderr })),
    ).toEqual(
      TOOLS.map(([name, bin]) => ({
        name,
        status: 'failed',
        exitCode: 2,
        stderr: expect.stringContaining(`keel の側に ${bin} が見つかりません`),
      })),
    );
  });
});

describe('runLint が使う tsgolint の出どころ', () => {
  it('案件の node_modules/.bin に偽物の tsgolint があっても、CLI 自身の oxlint-tsgolint を oxlint に渡す', async () => {
    const cwd = createProject();
    writeFakeBins(join(cwd, 'node_modules', '.bin'), ['tsgolint']);

    const calls = await lintWithRecordingExec(cwd);

    const oxlintCall = calls.find(({ name }) => name === 'oxlint');
    expect(oxlintCall?.command).toBe('env');
    expect(oxlintCall?.args[0]).toBe(
      `OXLINT_TSGOLINT_PATH=${join(cliPackageDir, TSGOLINT_SCRIPT)}`,
    );
  });

  it('CLI 自身の側に oxlint-tsgolint が無ければ、CLI の外の上位ディレクトリにあっても使わずに失敗にする', () => {
    const cwd = createProject();
    const pathDir = createTempDir();
    writeFakeBins(pathDir, ['tsgolint']);
    const cliDir = copyCliWithout(['.bin', 'oxlint-tsgolint']);
    writeFakeBins(join(cliDir, 'node_modules', '.bin'), TOOL_BINS);
    const outerScript = join(cliDir, '..', '..', '..', TSGOLINT_SCRIPT);
    mkdirSync(dirname(outerScript), { recursive: true });
    writeFileSync(outerScript, '');

    const report = lintWithCopiedCli({ cliDir, cwd, pathDir });

    expect(
      report.checks
        .filter(({ name }) => name !== 'project-shape')
        .map(({ name, status }) => [name, status]),
    ).toEqual(TOOLS.map(([name]) => [name, name === 'oxlint' ? 'failed' : 'passed']));
    expect(report.checks.find(({ name }) => name === 'oxlint')).toMatchObject({
      exitCode: 2,
      stderr: expect.stringContaining('keel の側に oxlint-tsgolint が見つかりません'),
    });
  });
});
