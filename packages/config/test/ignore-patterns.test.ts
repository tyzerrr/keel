import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { afterEach, describe, expect, it } from 'vitest';
import { newKeelEslintConfig } from '../presets/eslint.config.mjs';

const configPackageDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const presetsDir = join(configPackageDir, 'presets');
const repositoryRoot = resolve(configPackageDir, '../..');
const oxlintBin = join(configPackageDir, 'node_modules', '.bin', 'oxlint');
const biomeBin = resolve(configPackageDir, '../cli/node_modules/.bin/biome');
const lsLintBin = join(configPackageDir, 'node_modules', '.bin', 'ls-lint');

const OUTPUT_DIR_NAMES = ['docs', 'dist', 'test-results', 'playwright-report', '.keel'];

const SOURCE_DIRS = OUTPUT_DIR_NAMES.flatMap((name) => [
  `apps/web/src/features/${name}`,
  `apps/api/src/${name}`,
  `packages/shared/src/${name}`,
]);

const OUTPUT_DIRS = [
  'docs',
  '.keel/qa-runs/1',
  '.direnv',
  'playwright-report',
  'test-results',
  'e2e/playwright-report',
  'e2e/test-results',
  'apps/web/dist',
  'packages/shared/dist',
];

const createdDirs: string[] = [];

const createRepository = (files: Readonly<Record<string, string>>): string => {
  const dir = mkdtempSync(join(tmpdir(), 'keel-ignore-patterns-'));
  createdDirs.push(dir);
  Object.entries(files).forEach(([path, content]) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  });
  return dir;
};

const collectBiomePaths = (output: string): readonly string[] =>
  output
    .split('\n')
    .flatMap((line) => /^(\S+) format ━/u.exec(line)?.[1] ?? [])
    .toSorted();

afterEach(() => {
  createdDirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

describe('ESLint プリセットの無視パターン', () => {
  const eslint = new ESLint({
    cwd: '/repo',
    overrideConfigFile: true,
    overrideConfig: newKeelEslintConfig(),
  });

  it.each(SOURCE_DIRS)('%s のソースを無視しない', async (dir) => {
    expect(await eslint.isPathIgnored(`/repo/${dir}/x.ts`)).toBe(false);
  });

  it('src の中にある routeTree.gen.ts という名前のファイルは、生成先以外なら無視しない', async () => {
    expect(await eslint.isPathIgnored('/repo/apps/web/src/features/x/routeTree.gen.ts')).toBe(
      false,
    );
  });

  it.each([...OUTPUT_DIRS.map((dir) => `${dir}/x.ts`), 'apps/web/src/routeTree.gen.ts'])(
    '出力先の %s は無視する',
    async (path) => {
      expect(await eslint.isPathIgnored(`/repo/${path}`)).toBe(true);
    },
  );
});

describe('newKeelEslintConfig', () => {
  it('無視パターンを引数で渡されても、検査の対象から外さない', async () => {
    const [overrideConfig] = [['apps/api/src/**']].map(newKeelEslintConfig);
    const eslint = new ESLint({ cwd: '/repo', overrideConfigFile: true, overrideConfig });

    expect(await eslint.isPathIgnored('/repo/apps/api/src/x.ts')).toBe(false);
  });
});

describe('Biome プリセットの無視パターン', () => {
  const formatWithPreset = (files: Readonly<Record<string, string>>) => {
    const dir = createRepository({
      ...files,
      'biome.json':
        '{ "root": true, "extends": ["./node_modules/@keel/config/presets/biome.json"] }\n',
    });
    const installedPresetsDir = join(dir, 'node_modules', '@keel', 'config', 'presets');
    mkdirSync(installedPresetsDir, { recursive: true });
    copyFileSync(join(presetsDir, 'biome.json'), join(installedPresetsDir, 'biome.json'));
    return spawnSync(biomeBin, ['format', '--max-diagnostics=none', '.'], {
      cwd: dir,
      encoding: 'utf8',
    });
  };

  const newUnformattedFiles = (paths: readonly string[]): Readonly<Record<string, string>> =>
    Object.fromEntries(paths.map((path) => [path, 'export const   x = 1\n']));

  it('src の中の、出力先と同じ名前のディレクトリでも書式の違反を報告する', () => {
    const paths = SOURCE_DIRS.map((dir) => `${dir}/x.ts`);

    const result = formatWithPreset(newUnformattedFiles(paths));

    expect(collectBiomePaths(result.stderr)).toEqual(paths.toSorted());
    expect(result.status).not.toBe(0);
  });

  it('出力先と生成ファイルは検査しない', () => {
    const result = formatWithPreset({
      ...newUnformattedFiles([
        ...OUTPUT_DIRS.map((dir) => `${dir}/x.ts`),
        'apps/web/src/routeTree.gen.ts',
      ]),
      'featuremap.json': '{"a":1}',
      'pnpm-lock.yaml': 'a:   1\n',
      'pnpm-workspace.yaml': 'a:   1\n',
      'README.md': '*  a\n',
      'apps/web/src/ok.ts': 'export const x = 1;\n',
    });

    expect(collectBiomePaths(result.stderr)).toEqual([]);
    expect(result.status).toBe(0);
  });
});

describe('ls-lint プリセットの無視パターン', () => {
  it('src の中の、出力先と同じ名前のディレクトリでも命名の違反を報告する', () => {
    const paths = SOURCE_DIRS.map((dir) => `${dir}/Bad_Name.ts`);
    const dir = createRepository(Object.fromEntries(paths.map((path) => [path, 'export {};\n'])));
    copyFileSync(join(presetsDir, 'ls-lint.yaml'), join(dir, '.ls-lint.yml'));

    const result = spawnSync(lsLintBin, ['--config', '.ls-lint.yml'], {
      cwd: dir,
      encoding: 'utf8',
    });

    expect(paths.filter((path) => !result.stderr.includes(path))).toEqual([]);
    expect(result.status).not.toBe(0);
  });
});

describe('keel 自身の設定の無視パターン', () => {
  const sourcePaths = OUTPUT_DIR_NAMES.map((name) => `packages/cli/src/${name}/x.ts`).toSorted();
  const outputPaths = [
    'packages/cli/dist/x.ts',
    'packages/cli/node_modules/a/x.ts',
    'packages/e2e/playwright-report/x.ts',
    'packages/e2e/test-results/x.ts',
    'node_modules/a/x.ts',
    '.direnv/x.ts',
  ];

  const createKeelLikeRepository = (configName: string): string => {
    const dir = createRepository({
      ...Object.fromEntries(
        [...sourcePaths, ...outputPaths].map((path) => [path, 'export const   x: any = 1\n']),
      ),
      '.gitignore': readFileSync(join(repositoryRoot, '.gitignore'), 'utf8'),
    });
    const copiedPresetsDir = join(dir, 'packages', 'config', 'presets');
    mkdirSync(copiedPresetsDir, { recursive: true });
    copyFileSync(join(presetsDir, configName), join(copiedPresetsDir, configName));
    copyFileSync(join(repositoryRoot, configName), join(dir, configName));
    return dir;
  };

  it('Biome は出力先だけを外し、src の中の同じ名前のディレクトリを検査する', () => {
    const result = spawnSync(biomeBin, ['format', '--max-diagnostics=none', '.'], {
      cwd: createKeelLikeRepository('biome.json'),
      encoding: 'utf8',
    });

    expect(collectBiomePaths(result.stderr)).toEqual(sourcePaths);
  });

  it('oxlint は出力先だけを外し、src の中の同じ名前のディレクトリを検査する', () => {
    const result = spawnSync(
      oxlintBin,
      ['-c', 'oxlint.json', '--no-ignore=vcs,cli', '-f', 'unix', '.'],
      { cwd: createKeelLikeRepository('oxlint.json'), encoding: 'utf8' },
    );

    const reported = result.stdout
      .split('\n')
      .flatMap((line) => /^([^:]+):\d+:/u.exec(line)?.[1] ?? []);
    expect([...new Set(reported)].toSorted()).toEqual(sourcePaths);
  });
});
