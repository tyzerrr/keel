import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { newInternalError, validateZodSchema } from '@keel/runtime';
import { okAsync } from 'neverthrow';
import { afterEach, describe, expect, it } from 'vitest';
import { runLint } from './lint.ts';
import { type CheckResult, CheckResultSchema, type ExecRunner } from './runner.type.ts';

const cliPackageDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const keelRootDir = resolve(cliPackageDir, '../..');
const configPackageDir = resolve(cliPackageDir, '../config');
const templatesDir = join(configPackageDir, 'templates');

const TEMPLATE_PATHS = [
  '.dependency-cruiser.cjs',
  '.ls-lint.yml',
  'biome.json',
  'eslint.config.mjs',
  'oxlint.json',
  'tsconfig.base.json',
];

const SKIPPED_FOR_KEEL_ITSELF = {
  status: 'skipped',
  ok: true,
  skipped: true,
  reason: 'keel 自身は設定テンプレートの配布元のため対象外です',
  basis: 'keel-itself',
  name: 'config',
  durationMs: 0,
  exitCode: 0,
  stdout: '',
  stderr: '',
};

const tempDirs: string[] = [];

const createTempDir = (): string => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'keel-lint-config-')));
  tempDirs.push(dir);
  return dir;
};

const writeFiles = (cwd: string, files: Readonly<Record<string, string>>): void => {
  Object.entries(files).forEach(([path, content]) => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), content);
  });
};

const readTemplate = (path: string): string =>
  readFileSync(join(templatesDir, `${path}.template`), 'utf8');

const installKeelConfig = (cwd: string): void => {
  mkdirSync(join(cwd, 'node_modules', '@keel'), { recursive: true });
  symlinkSync(configPackageDir, join(cwd, 'node_modules', '@keel', 'config'), 'dir');
};

const createProject = (files: Readonly<Record<string, string>> = {}): string => {
  const cwd = createTempDir();
  installKeelConfig(cwd);
  writeFiles(cwd, {
    'package.json': '{ "devDependencies": { "@keel/config": "^0.1.0" } }',
    ...Object.fromEntries(TEMPLATE_PATHS.map((path) => [path, readTemplate(path)])),
    'apps/api/src/main.ts': 'export {};\n',
    ...files,
  });
  return cwd;
};

const passingExec: ExecRunner = ({ name }) =>
  validateZodSchema(CheckResultSchema, {
    status: 'passed',
    ok: true,
    name,
    durationMs: 1,
    exitCode: 0,
    stdout: '',
    stderr: '',
  })
    .mapErr(newInternalError)
    .asyncAndThen((check) => okAsync(check));

const lintChecks = async (cwd: string, fix = false): Promise<readonly CheckResult[]> =>
  (await runLint({ cwd, fix }, { exec: passingExec }))._unsafeUnwrap().checks;

const runConfigCheck = async (cwd: string, fix = false): Promise<CheckResult | undefined> =>
  (await lintChecks(cwd, fix)).find(({ name }) => name === 'config');

afterEach(() => {
  tempDirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

describe('config チェックを行うリポジトリ', () => {
  it('テンプレートどおりの案件リポジトリでは、project-shape の次のチェックとして通る', async () => {
    const checks = await lintChecks(createProject());

    expect(checks.map(({ name }) => name)).toEqual([
      'project-shape',
      'config',
      'biome',
      'oxlint',
      'eslint',
      'dependency-cruiser',
      'ls-lint',
    ]);
    expect(checks[1]).toEqual({
      status: 'passed',
      ok: true,
      name: 'config',
      durationMs: 0,
      exitCode: 0,
      stdout: '',
      stderr: '',
    });
  });

  it('この CLI 自身を含む keel のリポジトリでは、省いたことを理由と根拠つきで残す', async () => {
    expect(await runConfigCheck(keelRootDir)).toEqual(SKIPPED_FOR_KEEL_ITSELF);
  });

  it.each([
    ['リンク', ''],
    ['末尾に / が付いたパス', '/'],
    ['末尾に /. が付いたパス', '/.'],
  ])('keel のリポジトリを %s で渡しても、省いたことを残す', async (_label, suffix) => {
    const link = join(createTempDir(), 'keel');
    symlinkSync(keelRootDir, link, 'dir');

    expect(await runConfigCheck(`${link}${suffix}`)).toEqual(SKIPPED_FOR_KEEL_ITSELF);
  });

  it.each([
    ['packages/cli', cliPackageDir],
    ['packages', dirname(cliPackageDir)],
  ])('%s を実行中の CLI へのリンクにしても、対象から外れない', async (path, target) => {
    const cwd = createProject({ 'biome.json': '{}' });
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    symlinkSync(target, join(cwd, path), 'dir');
    const link = join(createTempDir(), 'project');
    symlinkSync(cwd, link, 'dir');

    expect(
      await Promise.all([cwd, `${cwd}/`, `${cwd}/.`, link].map((dir) => runConfigCheck(dir))),
    ).toEqual(
      Array.from({ length: 4 }, () =>
        expect.objectContaining({
          ok: false,
          exitCode: 1,
          stderr: 'biome.json: テンプレートと違います。keel lint --fix で戻してください',
        }),
      ),
    );
  });

  it('外にある keel を link: で参照する案件リポジトリも、対象にする', async () => {
    const cwd = createProject({
      'package.json': '{ "devDependencies": { "@keel/cli": "link:../keel/packages/cli" } }',
      'biome.json': '{}',
    });
    symlinkSync(cliPackageDir, join(cwd, 'node_modules', '@keel', 'cli'), 'dir');

    expect(await runConfigCheck(cwd)).toMatchObject({
      ok: false,
      exitCode: 1,
      stderr: 'biome.json: テンプレートと違います。keel lint --fix で戻してください',
    });
  });

  it('keel と同じ名前・同じ配置のパッケージを置いただけでは、対象から外れない', async () => {
    const cwd = createProject({
      'package.json': '{ "name": "keel", "devDependencies": { "@keel/cli": "workspace:*" } }',
      'packages/cli/package.json': '{ "name": "@keel/cli" }',
      'packages/config/package.json': '{ "name": "@keel/config" }',
      'biome.json': '{}',
    });

    expect(await runConfigCheck(cwd)).toMatchObject({ ok: false });
  });

  it.each(['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'])(
    'ルートの %s が @keel/ のパッケージを宣言していれば、インストールの前でも対象にする',
    async (field) => {
      const cwd = createTempDir();
      writeFiles(cwd, {
        'package.json': JSON.stringify({ [field]: { '@keel/eslint-plugin': '^0.1.0' } }),
      });

      expect(await runConfigCheck(cwd)).toMatchObject({ ok: false, exitCode: 2 });
    },
  );

  it.each(['cli', 'config'])(
    'package.json から宣言を消しても、@keel/%s が入っていれば対象にする',
    async (name) => {
      const cwd = createTempDir();
      writeFiles(cwd, {
        'package.json': '{}',
        [`node_modules/@keel/${name}/package.json`]: '{}',
      });

      expect(await runConfigCheck(cwd)).toMatchObject({ ok: false });
    },
  );

  it('ルートの package.json を読めないときは、対象として失敗にする', async () => {
    const cwd = createTempDir();
    writeFiles(cwd, { 'package.json': '{ broken' });

    expect(await runConfigCheck(cwd)).toMatchObject({ ok: false });
  });

  it('keel でも案件でもない場所では、まだ一覧から消える（次の段で失敗に変える）', async () => {
    const cwd = createTempDir();
    writeFiles(cwd, { 'package.json': '{ "devDependencies": { "eslint": "^10.0.0" } }' });

    expect(await runConfigCheck(cwd)).toBeUndefined();
  });
});

describe('設定ファイルの内容', () => {
  it.each(TEMPLATE_PATHS)('%s を 1 行足しただけで失敗し、直し方を出す', async (path) => {
    const cwd = createProject({ [path]: `${readTemplate(path)}# added\n` });

    expect(await runConfigCheck(cwd)).toMatchObject({
      ok: false,
      exitCode: 1,
      stderr: `${path}: テンプレートと違います。keel lint --fix で戻してください`,
    });
  });

  it.each(TEMPLATE_PATHS)('%s がないと失敗し、直し方を出す', async (path) => {
    const cwd = createProject();
    rmSync(join(cwd, path));

    expect(await runConfigCheck(cwd)).toMatchObject({
      ok: false,
      exitCode: 1,
      stderr: `${path}: ありません。keel lint --fix で作ってください`,
    });
  });

  it('末尾の改行の数だけの違いは通す', async () => {
    const cwd = createProject({
      'biome.json': readTemplate('biome.json').trimEnd(),
      'oxlint.json': `${readTemplate('oxlint.json')}\n\n`,
    });

    expect(await runConfigCheck(cwd)).toMatchObject({ ok: true });
  });

  it('プリセットから検査の対象を外す設定を足すと失敗する', async () => {
    const cwd = createProject({
      'eslint.config.mjs': [
        "import { newKeelEslintConfig } from '@keel/config/eslint';",
        '',
        "export default [{ ignores: ['apps/api/src/**'] }, ...newKeelEslintConfig()];",
        '',
      ].join('\n'),
    });

    expect(await runConfigCheck(cwd)).toMatchObject({
      ok: false,
      stderr: expect.stringContaining('eslint.config.mjs'),
    });
  });

  it('複数の違いは、パスの順に並べる', async () => {
    const cwd = createProject({ 'oxlint.json': '{}', '.ls-lint.yml': 'ls: {}\n' });
    rmSync(join(cwd, 'biome.json'));

    expect((await runConfigCheck(cwd))?.stderr.split('\n')).toEqual([
      expect.stringMatching(/^\.ls-lint\.yml: /u),
      expect.stringMatching(/^biome\.json: /u),
      expect.stringMatching(/^oxlint\.json: /u),
    ]);
  });
});

describe('テンプレートの読み込み', () => {
  it('@keel/config が入っていないと、インストールを案内して失敗する', async () => {
    const cwd = createProject();
    rmSync(join(cwd, 'node_modules'), { recursive: true });

    expect(await runConfigCheck(cwd)).toMatchObject({
      ok: false,
      exitCode: 2,
      stderr: expect.stringContaining('pnpm install'),
    });
  });

  it('テンプレートが 1 つもない @keel/config では失敗する', async () => {
    const cwd = createProject();
    rmSync(join(cwd, 'node_modules', '@keel', 'config'));
    mkdirSync(join(cwd, 'node_modules', '@keel', 'config', 'templates'), { recursive: true });

    expect(await runConfigCheck(cwd)).toMatchObject({ ok: false, exitCode: 2 });
  });

  it('リポジトリの中に置いた偽物の @keel/config は使わない', async () => {
    const cwd = createProject({ 'biome.json': '{}' });
    const fakeDir = join(cwd, 'packages', 'fake-config');
    cpSync(templatesDir, join(fakeDir, 'templates'), { recursive: true });
    writeFileSync(join(fakeDir, 'templates', 'biome.json.template'), '{}');
    rmSync(join(cwd, 'node_modules', '@keel', 'config'));
    symlinkSync(fakeDir, join(cwd, 'node_modules', '@keel', 'config'), 'dir');

    expect(await runConfigCheck(cwd)).toMatchObject({
      ok: false,
      exitCode: 2,
      stderr: expect.stringContaining('packages/fake-config'),
    });
  });
});

describe('--fix', () => {
  it('違うファイルとないファイルだけをテンプレートの内容で書き、書いたファイルを結果に出す', async () => {
    const cwd = createProject({ 'biome.json': '{}' });
    rmSync(join(cwd, 'oxlint.json'));

    const check = await runConfigCheck(cwd, true);

    expect(check).toMatchObject({
      ok: true,
      stdout: 'テンプレートの内容で書きました: biome.json, oxlint.json',
      stderr: '',
    });
    expect(TEMPLATE_PATHS.map((path) => readFileSync(join(cwd, path), 'utf8'))).toEqual(
      TEMPLATE_PATHS.map(readTemplate),
    );
    expect(await runConfigCheck(cwd)).toMatchObject({ ok: true, stdout: '' });
  });

  it('1 つも設定がない状態から、同じ実行の中でほかのツールまで起動できる', async () => {
    const cwd = createProject();
    TEMPLATE_PATHS.forEach((path) => rmSync(join(cwd, path)));

    expect((await lintChecks(cwd, true)).map(({ ok }) => ok)).toEqual([
      true,
      true,
      true,
      true,
      true,
      true,
      true,
    ]);
  });

  it('--fix を付けなければ何も書かない', async () => {
    const cwd = createProject({ 'biome.json': '{}' });
    rmSync(join(cwd, 'oxlint.json'));

    await runConfigCheck(cwd);

    expect(readFileSync(join(cwd, 'biome.json'), 'utf8')).toBe('{}');
    expect(existsSync(join(cwd, 'oxlint.json'))).toBe(false);
  });

  it('シンボリックリンクの先へは書かず、失敗として報告する', async () => {
    const cwd = createProject();
    const outside = join(createTempDir(), 'shared.json');
    writeFileSync(outside, '{}');
    rmSync(join(cwd, 'biome.json'));
    symlinkSync(outside, join(cwd, 'biome.json'));

    expect(await runConfigCheck(cwd, true)).toMatchObject({
      ok: false,
      stdout: '',
      stderr:
        'biome.json: 通常のファイルではありません。削除してから keel lint --fix で作ってください',
    });
    expect(readFileSync(outside, 'utf8')).toBe('{}');
  });

  it('同じ名前のディレクトリがあっても、中身に触れず失敗として報告する', async () => {
    const cwd = createProject();
    rmSync(join(cwd, 'biome.json'));
    writeFiles(cwd, { 'biome.json/keep.txt': 'keep' });

    expect(await runConfigCheck(cwd, true)).toMatchObject({
      ok: false,
      stdout: '',
      stderr: expect.stringContaining('biome.json: 通常のファイルではありません'),
    });
    expect(readdirSync(join(cwd, 'biome.json'))).toEqual(['keep.txt']);
  });

  it('書き込めないときは、書いたことにせず理由を報告する', async () => {
    const cwd = createProject({ 'biome.json': '{}', 'oxlint.json': '{}' });
    chmodSync(join(cwd, 'biome.json'), 0o444);

    expect(await runConfigCheck(cwd, true)).toMatchObject({
      ok: false,
      stdout: 'テンプレートの内容で書きました: oxlint.json',
      stderr: expect.stringContaining('biome.json: 書き込めません: EACCES'),
    });
  });
});
