import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { runConfigCheck } from './lint-config.ts';
import { type CheckResult, DirectoryPathSchema } from './runner.type.ts';

const configPackageDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../config');

const tempDirs: string[] = [];

const createProject = (files: Readonly<Record<string, string>>): string => {
  const cwd = mkdtempSync(join(tmpdir(), 'keel-lint-config-files-'));
  tempDirs.push(cwd);
  mkdirSync(join(cwd, 'node_modules', '@keel'), { recursive: true });
  symlinkSync(configPackageDir, join(cwd, 'node_modules', '@keel', 'config'), 'dir');
  Object.entries({
    'package.json': '{ "devDependencies": { "@keel/config": "^0.1.0" } }',
    'apps/api/package.json': '{ "name": "@example/api" }',
    'apps/api/src/main.ts': 'export {};\n',
    ...files,
  }).forEach(([path, content]) => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), content);
  });
  return cwd;
};

const checkAfterFix = (cwd: string): CheckResult | undefined =>
  runConfigCheck({ cwd: DirectoryPathSchema.parse(cwd), fix: true })._unsafeUnwrap()[0];

const newExtraMessage = (path: string): string =>
  `${path}: 余計な設定ファイルです。削除してください。設定はルートの決まったファイルだけに置きます`;

afterEach(() => {
  tempDirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

describe('余計な設定ファイル', () => {
  it.each([
    'eslint.config.js',
    'eslint.config.cjs',
    'eslint.config.ts',
    'eslint.config.mts',
    'eslint.config.cts',
    '.eslintrc',
    '.eslintrc.js',
    '.eslintrc.cjs',
    '.eslintrc.json',
    '.eslintrc.yaml',
    '.eslintrc.yml',
    '.eslintignore',
    'eslint-suppressions.json',
    '.oxlintrc.json',
    '.oxlintrc.jsonc',
    'oxlint.config.ts',
    'oxlint.config.mts',
    'biome.jsonc',
    '.biome.json',
    '.biome.jsonc',
    '.dependency-cruiser.js',
    '.dependency-cruiser.mjs',
    '.dependency-cruiser.json',
    '.dependency-cruiser-known-violations.json',
    '.ls-lint.yaml',
    'ls-lint.yml',
    'ls-lint.yaml',
  ])('ルートの %s を、--fix でも消さずに報告する', (path) => {
    expect(checkAfterFix(createProject({ [path]: '{}' }))).toMatchObject({
      ok: false,
      exitCode: 1,
      stderr: newExtraMessage(path),
    });
  });

  it.each([
    'apps/web/eslint.config.mjs',
    'apps/web/src/features/docs/eslint.config.mjs',
    'apps/web/biome.json',
    'apps/web/Biome.JSON',
    'apps/web/ESLint.config.mjs',
    'apps/web/.ESLintRC.json',
    'apps/web/.EslintIgnore',
    'apps/web/ESLint-Suppressions.json',
    'apps/web/.OxlintRC.json',
    'apps/web/.Dependency-Cruiser.cjs',
    'apps/web/.LS-Lint.yml',
    'packages/shared/oxlint.json',
    'e2e/.ls-lint.yml',
    'apps/api/.dependency-cruiser.cjs',
    'scripts/eslint.config.mjs',
  ])('ルートなら決まったファイルと同じ名前でも、下位の %s は報告する', (path) => {
    expect(checkAfterFix(createProject({ [path]: '{}' }))).toMatchObject({
      ok: false,
      stderr: newExtraMessage(path),
    });
  });

  it('シンボリックリンクで置いた設定ファイルも報告する', () => {
    const cwd = createProject({ 'shared/lint.txt': '{}' });
    symlinkSync(join(cwd, 'shared/lint.txt'), join(cwd, 'apps/api/biome.json'));

    expect(checkAfterFix(cwd)?.stderr).toBe(newExtraMessage('apps/api/biome.json'));
  });

  it('依存パッケージと出力先の中は見ない', () => {
    const cwd = createProject(
      Object.fromEntries(
        [
          'node_modules/a',
          'apps/api/node_modules/a',
          '.git',
          '.keel/qa-runs/1',
          '.direnv',
          'docs',
          'playwright-report',
          'test-results',
          'e2e/playwright-report',
          'e2e/test-results',
          'apps/api/dist',
          'packages/shared/dist',
        ].map((dir) => [`${dir}/biome.json`, '{}']),
      ),
    );

    expect(checkAfterFix(cwd)).toMatchObject({ ok: true, stderr: '' });
  });

  it('ツールの設定ではないファイルは通す', () => {
    const cwd = createProject({
      'apps/web/vite.config.ts': '',
      'apps/web/src/biome.ts': '',
      'apps/api/drizzle.config.ts': '',
      'e2e/playwright.config.ts': '',
      '.gitignore': 'dist/\n',
    });

    expect(checkAfterFix(cwd)).toMatchObject({ ok: true });
  });

  it('複数見つけたときは、パスの順に並べる', () => {
    const cwd = createProject({ 'e2e/biome.json': '', 'apps/web/biome.json': '', '.eslintrc': '' });

    expect(checkAfterFix(cwd)?.stderr.split('\n')).toEqual(
      ['.eslintrc', 'apps/web/biome.json', 'e2e/biome.json'].map(newExtraMessage),
    );
  });
});

describe('package.json に埋め込んだ設定', () => {
  it.each([
    ['package.json', 'eslintConfig'],
    ['apps/api/package.json', 'eslintIgnore'],
  ])('%s の %s を報告する', (path, key) => {
    const cwd = createProject({
      [path]: JSON.stringify({ devDependencies: { '@keel/config': '^0.1.0' }, [key]: null }),
    });

    expect(checkAfterFix(cwd)).toMatchObject({
      ok: false,
      stderr: `${path}: ${key} は書けません。削除してください。設定はルートの決まったファイルだけに置きます`,
    });
  });

  it.each(['{ broken', '[]', 'null'])(
    '下位の package.json が %s のように読めない形なら、黙って通さず報告する',
    (content) => {
      const cwd = createProject({ 'apps/api/package.json': content });

      expect(checkAfterFix(cwd)).toMatchObject({
        ok: false,
        stderr: expect.stringContaining('apps/api/package.json: '),
      });
    },
  );
});
