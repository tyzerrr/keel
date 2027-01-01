import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { findExtraConfigs } from './lint-config-files.ts';
import { runConfigCheck } from './lint-config.ts';
import { ProjectPathSchema } from './lint-config.type.ts';
import { runExec } from './runner.ts';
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

const createProjectWithMisspelledManifests = (files: Readonly<Record<string, string>>): string => {
  const cwd = createProject({});
  rmSync(join(cwd, 'apps/api/package.json'));
  Object.entries(files).forEach(([path, content]) => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), content);
    expect(readdirSync(dirname(join(cwd, path)))).toContain(basename(path));
  });
  return cwd;
};

const checkAfterFix = async (cwd: string): Promise<CheckResult | undefined> =>
  (
    await runConfigCheck({ cwd: DirectoryPathSchema.parse(cwd), fix: true, exec: runExec })
  )._unsafeUnwrap()[0];

const newExtraMessage = (path: string): string =>
  `${path}: 余計な設定ファイルです。削除してください。設定はルートの決まったファイルだけに置きます`;

const newMisspelledMessage = (path: string): string =>
  `${path}: ファイル名は package.json（半角の小文字だけ）にしてください。大文字と小文字を区別しないファイルシステムでは、Node.js がこのファイルを package.json として読みます`;

const newKeelScopedNameMessage = (path: string): string =>
  `${path}: name（@keel/config）は使えません。@keel/ は keel 自身のパッケージの名前です。案件のパッケージが名乗ると、設定ファイルが読む @keel/… が、node_modules ではなく案件の中のファイルに向くことがあります。name を変えてください`;

const UNRELATED_CHARACTERS = ['-', 'x'];

const listNamesOffByOneCharacter = (name: string): readonly string[] => {
  const names = Array.from({ length: name.length + 1 }, (_, index) => index).flatMap((index) => {
    const head = name.slice(0, index);
    const tail = name.slice(index);
    const inserted = UNRELATED_CHARACTERS.map((character) => `${head}${character}${tail}`);
    const removedOrReplaced = ['', ...UNRELATED_CHARACTERS].map(
      (character) => `${head}${character}${tail.slice(1)}`,
    );
    return tail === '' ? inserted : [...inserted, ...removedOrReplaced];
  });
  return [...new Set(names)];
};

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
  ])('ルートの %s を、--fix でも消さずに報告する', async (path) => {
    expect(await checkAfterFix(createProject({ [path]: '{}' }))).toMatchObject({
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
  ])('ルートなら決まったファイルと同じ名前でも、下位の %s は報告する', async (path) => {
    expect(await checkAfterFix(createProject({ [path]: '{}' }))).toMatchObject({
      ok: false,
      stderr: newExtraMessage(path),
    });
  });

  it('シンボリックリンクで置いた設定ファイルも報告する', async () => {
    const cwd = createProject({ 'shared/lint.txt': '{}' });
    symlinkSync(join(cwd, 'shared/lint.txt'), join(cwd, 'apps/api/biome.json'));

    expect((await checkAfterFix(cwd))?.stderr).toBe(newExtraMessage('apps/api/biome.json'));
  });

  it('依存パッケージと出力先の中は見ない', async () => {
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
    execFileSync('git', ['init', '-q'], { cwd });

    expect(await checkAfterFix(cwd)).toMatchObject({ ok: true, stderr: '' });
  });

  it('ツールの設定ではないファイルは通す', async () => {
    const cwd = createProject({
      'apps/web/vite.config.ts': '',
      'apps/web/src/biome.ts': '',
      'apps/api/drizzle.config.ts': '',
      'e2e/playwright.config.ts': '',
      '.gitignore': 'dist/\n',
    });

    expect(await checkAfterFix(cwd)).toMatchObject({ ok: true });
  });

  it('複数見つけたときは、パスの順に並べる', async () => {
    const cwd = createProject({ 'e2e/biome.json': '', 'apps/web/biome.json': '', '.eslintrc': '' });

    expect((await checkAfterFix(cwd))?.stderr.split('\n')).toEqual(
      ['.eslintrc', 'apps/web/biome.json', 'e2e/biome.json'].map(newExtraMessage),
    );
  });
});

describe('package.json に埋め込んだ設定', () => {
  it.each([
    ['package.json', 'eslintConfig'],
    ['apps/api/package.json', 'eslintIgnore'],
  ])('%s の %s を報告する', async (path, key) => {
    const cwd = createProject({
      [path]: JSON.stringify({ devDependencies: { '@keel/config': '^0.1.0' }, [key]: null }),
    });

    expect(await checkAfterFix(cwd)).toMatchObject({
      ok: false,
      stderr: `${path}: ${key} は書けません。削除してください。設定はルートの決まったファイルだけに置きます`,
    });
  });

  it.each(['{ broken', '[]', 'null'])(
    '下位の package.json が %s のように読めない形なら、黙って通さず報告する',
    async (content) => {
      const cwd = createProject({ 'apps/api/package.json': content });

      expect(await checkAfterFix(cwd)).toMatchObject({
        ok: false,
        stderr: expect.stringContaining('apps/api/package.json: '),
      });
    },
  );
});

describe('大文字と小文字の違いだけで package.json と読まれうるファイル名', () => {
  it.each([
    'apps/api/Package.json',
    'apps/api/PACKAGE.JSON',
    'apps/api/package.JSON',
    'packages/shared/Package.json',
    'tools/deep/dir/Package.json',
    'apps/api/pac\u212Aage.json',
    'apps/api/package.j\u017Fon',
    'apps/api/PAC\u212AAGE.J\u017FON',
  ])('%s は、中身に問題が無くても、名前の直し方を出して失敗する', async (path) => {
    const cwd = createProjectWithMisspelledManifests({ [path]: '{ "name": "@example/x" }' });

    const check = await checkAfterFix(cwd);

    expect(check).toMatchObject({ status: 'failed', ok: false, exitCode: 1 });
    expect(check?.stderr).toBe(newMisspelledMessage(path));
  });

  it.each([
    [
      '@keel/ を名乗る name',
      '{ "name": "@keel/config" }',
      newKeelScopedNameMessage('apps/api/Package.json'),
    ],
    [
      '埋め込んだ eslintConfig',
      '{ "name": "@example/x", "eslintConfig": {} }',
      'apps/api/Package.json: eslintConfig は書けません。削除してください。設定はルートの決まったファイルだけに置きます',
    ],
    [
      'エスケープした name のキー',
      '{ "n\\u0061me": "@keel/config" }',
      'apps/api/Package.json: 読み込めません: name のキーをエスケープして書いています。キーは "name" とそのまま書いてください',
    ],
  ])('名前の問題に続けて、%s も同じ実行で報告する', async (_, content, contentProblem) => {
    const cwd = createProjectWithMisspelledManifests({ 'apps/api/Package.json': content });

    expect((await checkAfterFix(cwd))?.stderr).toBe(
      [newMisspelledMessage('apps/api/Package.json'), contentProblem].join('\n'),
    );
  });

  it('名前の問題に続けて、JSON として読めないことも同じ実行で報告する', async () => {
    const cwd = createProjectWithMisspelledManifests({ 'apps/api/Package.json': '{ broken' });

    expect((await checkAfterFix(cwd))?.stderr.split('\n')).toEqual([
      newMisspelledMessage('apps/api/Package.json'),
      expect.stringMatching(/^apps\/api\/Package\.json: 読み込めません: ./u),
    ]);
  });

  it.each([
    'package.json5',
    'package.jsonc',
    'package.yaml',
    'package.json.bak',
    'my-package.json',
    'package-lock.json',
    'xpackage.json',
  ])('package.json とは読まれない %s は、中身も見ずに通す', async (name) => {
    const cwd = createProject({ [`apps/api/${name}`]: '{ "name": "@keel/config" }' });

    expect(await checkAfterFix(cwd)).toMatchObject({ status: 'passed', ok: true, stderr: '' });
  });

  it.each(listNamesOffByOneCharacter('package.json'))(
    'package.json と 1 文字だけ違う %s は、中身も見ずに通す',
    async (name) => {
      const cwd = createProject({ [`apps/api/${name}`]: '{ "name": "@keel/config" }' });

      expect(await checkAfterFix(cwd)).toMatchObject({ status: 'passed', ok: true, stderr: '' });
    },
  );

  it('複数見つけたときは、パスの順に並べる', async () => {
    const cwd = createProjectWithMisspelledManifests({
      'packages/shared/PACKAGE.JSON': '{}',
      'apps/api/Package.json': '{}',
    });

    expect((await checkAfterFix(cwd))?.stderr).toBe(
      ['apps/api/Package.json', 'packages/shared/PACKAGE.JSON']
        .map(newMisspelledMessage)
        .join('\n'),
    );
  });

  it('同じディレクトリに両方あるときは、正しい名前の方は中身の問題だけを報告する', () => {
    const files = ['apps/api/Package.json', 'apps/api/package.json'];
    const cwd = createProject(
      Object.fromEntries(files.map((path) => [path, '{ "name": "@keel/config" }'])),
    );

    expect(
      findExtraConfigs({
        cwd: DirectoryPathSchema.parse(cwd),
        files: files.map((path) => ProjectPathSchema.parse(path)),
        allowed: [],
      }),
    ).toEqual([
      newMisspelledMessage('apps/api/Package.json'),
      newKeelScopedNameMessage('apps/api/Package.json'),
      newKeelScopedNameMessage('apps/api/package.json'),
    ]);
  });

  it('依存パッケージと出力先の中は見ない', async () => {
    const cwd = createProject(
      Object.fromEntries(
        ['node_modules/a', 'apps/api/node_modules/a', '.git', 'docs', 'apps/api/dist'].map(
          (dir) => [`${dir}/Package.json`, '{ "name": "@keel/config" }'],
        ),
      ),
    );
    execFileSync('git', ['init', '-q'], { cwd });

    expect(await checkAfterFix(cwd)).toMatchObject({ ok: true, stderr: '' });
  });
});
