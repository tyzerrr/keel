import { spawnSync } from 'node:child_process';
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
import { fileURLToPath, pathToFileURL } from 'node:url';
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

const linkKeelConfig = (cwd: string, target: string): void => {
  const link = join(cwd, 'node_modules', '@keel', 'config');
  rmSync(link, { recursive: true, force: true });
  mkdirSync(dirname(link), { recursive: true });
  symlinkSync(target, link, 'dir');
};

const createProjectAt = (cwd: string, files: Readonly<Record<string, string>> = {}): string => {
  linkKeelConfig(cwd, configPackageDir);
  writeFiles(cwd, {
    'package.json': '{ "devDependencies": { "@keel/config": "^0.1.0" } }',
    ...Object.fromEntries(TEMPLATE_PATHS.map((path) => [path, readTemplate(path)])),
    'apps/api/src/main.ts': 'export {};\n',
    ...files,
  });
  return cwd;
};

const createProject = (files: Readonly<Record<string, string>> = {}): string =>
  createProjectAt(createTempDir(), files);

const createProjectWithoutManifest = (cwd: string): string => {
  createProjectAt(cwd);
  rmSync(join(cwd, 'package.json'));
  return cwd;
};

const WEAK_BIOME = '{ "files": { "includes": ["**/*.mjs"] } }\n';

const copyConfigPackage = (dir: string): string => {
  ['package.json', 'presets', 'templates'].forEach((name) =>
    cpSync(join(configPackageDir, name), join(dir, name), { recursive: true }),
  );
  return dir;
};

const createWeakConfigPackage = (dir: string): string => {
  copyConfigPackage(dir);
  writeFileSync(join(dir, 'templates', 'biome.json.template'), WEAK_BIOME);
  return dir;
};

const newMismatchMessage = (installed: string, paired: string = configPackageDir): string =>
  [
    'node_modules/@keel/config の実体が、動いている keel の @keel/config と違います。',
    `案件の側: ${installed}`,
    `keel の側: ${paired}`,
    '同じ keel のチェックアウトの packages/cli と packages/config を link: で参照し、@keel/config を差し替える設定（overrides・パッチ・.pnpmfile.cjs など）を外してから、pnpm install を実行してください',
    'keel を案件の外から呼ぶときは、呼ぶ keel と link: の先を、同じ keel のチェックアウトにしてください',
  ].join('\n');

const newKeelScopedNameMessage = (path: string, name: string): string =>
  `${path}: name（${name}）は使えません。@keel/ は keel 自身のパッケージの名前です。案件のパッケージが名乗ると、設定ファイルが読む @keel/… が、node_modules ではなく案件の中のファイルに向くことがあります。name を変えてください`;

const newUnreadableNameMessage = (path: string): string =>
  `${path}: name を読めません。package.json は JSON のオブジェクトにして、name は文字列で書いてください`;

const newEscapedNameKeyMessage = (path: string): string =>
  `${path}: 読み込めません: name のキーをエスケープして書いています。キーは "name" とそのまま書いてください`;

const newManifest = (fields: Readonly<Record<string, unknown>>): string =>
  JSON.stringify({ ...fields, devDependencies: { '@keel/config': '^0.1.0' } });

const ROOT_EXPORTS_MESSAGE =
  'package.json: ルートの package.json には exports を書けません。exports の行を消してください';

const PRESET_EXPORTS = {
  './eslint': './src/eslint-preset.mjs',
  './depcruise': './src/depcruise-preset.cjs',
  './tsconfig.base.json': './src/tsconfig-preset.json',
};

const newRawManifest = (members: string): string =>
  `{ ${members}, "exports": ${JSON.stringify(PRESET_EXPORTS)}, "devDependencies": { "@keel/config": "^0.1.0" } }`;

const ESCAPED_NAME_KEY_MANIFEST = newRawManifest(
  String.raw`"name": "@keel/config", "n\u0061me": "@acme/app"`,
);

const copyKeelCli = (keelDir: string): string => {
  const cliDir = join(keelDir, 'packages', 'cli');
  cpSync(join(cliPackageDir, 'src'), join(cliDir, 'src'), {
    recursive: true,
    filter: (source) => !source.endsWith('.test.ts'),
  });
  writeFileSync(join(cliDir, 'package.json'), '{ "type": "module" }');
  symlinkSync(join(cliPackageDir, 'node_modules'), join(cliDir, 'node_modules'), 'dir');
  return cliDir;
};

const runConfigCheckWithCli = (
  cliDir: string,
  cwd: string,
  nodeArgs: readonly string[] = [],
): CheckResult | undefined => {
  const script = [
    `import { runConfigCheck } from ${JSON.stringify(pathToFileURL(join(cliDir, 'src', 'lint-config.ts')).href)};`,
    `import { runExec } from ${JSON.stringify(pathToFileURL(join(cliDir, 'src', 'runner.ts')).href)};`,
    'const result = await runConfigCheck({ cwd: process.argv[1], fix: false, exec: runExec });',
    'console.log(JSON.stringify(result.match((checks) => checks, (error) => error)));',
  ].join('\n');
  const { stdout, stderr } = spawnSync(
    process.execPath,
    [...nodeArgs, '--input-type=module', '-e', script, cwd],
    { encoding: 'utf8' },
  );
  expect(stderr).toBe('');
  return CheckResultSchema.array().parse(JSON.parse(stdout))[0];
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
      stderr: expect.stringContaining(
        'node_modules/@keel/config を読めません。pnpm install を実行してください: ENOENT',
      ),
    });
  });
});

describe('ルートの package.json の name', () => {
  it('@keel/config を名乗って exports を持つ案件は、node_modules の実体が正しくても失敗する', async () => {
    const cwd = createProject({
      'package.json': newManifest({ name: '@keel/config', exports: PRESET_EXPORTS }),
    });

    expect(await runConfigCheck(cwd)).toEqual({
      status: 'failed',
      ok: false,
      name: 'config',
      durationMs: 0,
      exitCode: 2,
      stdout: '',
      stderr: newKeelScopedNameMessage(join(cwd, 'package.json'), '@keel/config'),
    });
  });

  it('@keel/config を名乗る案件では、--fix を付けても何も書かない', async () => {
    const cwd = createProject({
      'package.json': newManifest({ name: '@keel/config', exports: PRESET_EXPORTS }),
      'biome.json': '{}',
    });
    rmSync(join(cwd, 'oxlint.json'));

    expect(await runConfigCheck(cwd, true)).toMatchObject({
      ok: false,
      exitCode: 2,
      stdout: '',
      stderr: newKeelScopedNameMessage(join(cwd, 'package.json'), '@keel/config'),
    });
    expect(readFileSync(join(cwd, 'biome.json'), 'utf8')).toBe('{}');
    expect(existsSync(join(cwd, 'oxlint.json'))).toBe(false);
  });

  it.each(['@keel/config', '@keel/app'])(
    'exports が無くても、%s を名乗る案件は失敗する',
    async (name) => {
      const cwd = createProject({ 'package.json': newManifest({ name }) });

      expect(await runConfigCheck(cwd)).toMatchObject({
        ok: false,
        exitCode: 2,
        stderr: newKeelScopedNameMessage(join(cwd, 'package.json'), name),
      });
    },
  );

  it.each([
    ['@acme/app', { name: '@acme/app' }],
    ['@keelx/app', { name: '@keelx/app' }],
    ['keel', { name: 'keel' }],
    ['@acme/keel', { name: '@acme/keel' }],
    ['name 無し', {}],
  ])('%s の案件は、name を問題にしない', async (_label, fields) => {
    const withExports = createProject({
      'package.json': newManifest({ ...fields, exports: PRESET_EXPORTS }),
    });
    const withoutExports = createProject({ 'package.json': newManifest(fields) });

    expect(await runConfigCheck(withExports)).toMatchObject({
      ok: false,
      exitCode: 1,
      stderr: ROOT_EXPORTS_MESSAGE,
    });
    expect(await runConfigCheck(withoutExports)).toMatchObject({
      ok: true,
      exitCode: 0,
      stderr: '',
    });
  });

  it('package.json が無くても、@keel/config が入っていれば通る', async () => {
    const cwd = createProject();
    rmSync(join(cwd, 'package.json'));

    expect(await runConfigCheck(cwd)).toMatchObject({ ok: true, exitCode: 0, stderr: '' });
  });

  it.each([
    ['name が数値', newManifest({ name: 1 })],
    ['name が配列', newManifest({ name: ['@keel/config'] })],
    ['オブジェクトではない', '[]'],
  ])('%s の package.json は、name を読めないものとして失敗する', async (_label, content) => {
    const cwd = createProject({ 'package.json': content });

    expect(await runConfigCheck(cwd)).toMatchObject({
      ok: false,
      exitCode: 2,
      stderr: newUnreadableNameMessage(join(cwd, 'package.json')),
    });
  });

  it('JSON ではない package.json は、読み込めないものとして失敗する', async () => {
    const cwd = createProject({ 'package.json': '{ broken' });

    const check = await runConfigCheck(cwd);

    expect(check).toMatchObject({ ok: false, exitCode: 2 });
    expect(check?.stderr.startsWith(`${join(cwd, 'package.json')}: 読み込めません: `)).toBe(true);
  });
});

describe('実行する場所に package.json が無いときの、上の階層の name', () => {
  const KEEL_CONFIG_MANIFEST = newManifest({ name: '@keel/config', exports: PRESET_EXPORTS });

  it.each([
    ['親', 'app'],
    ['親の親', 'group/app'],
  ])('%s が @keel/config を名乗ると、その場所を示して失敗する', async (_label, path) => {
    const root = createTempDir();
    writeFiles(root, { 'package.json': KEEL_CONFIG_MANIFEST });
    const cwd = createProjectWithoutManifest(join(root, path));

    expect(await runConfigCheck(cwd)).toMatchObject({
      ok: false,
      exitCode: 2,
      stderr: newKeelScopedNameMessage(join(root, 'package.json'), '@keel/config'),
    });
  });

  it('親が @keel/config を名乗るときは、--fix を付けても何も書かない', async () => {
    const root = createTempDir();
    writeFiles(root, { 'package.json': KEEL_CONFIG_MANIFEST });
    const cwd = createProjectWithoutManifest(join(root, 'app'));
    writeFileSync(join(cwd, 'biome.json'), '{}');
    rmSync(join(cwd, 'oxlint.json'));

    expect(await runConfigCheck(cwd, true)).toMatchObject({ ok: false, exitCode: 2, stdout: '' });
    expect(readFileSync(join(cwd, 'biome.json'), 'utf8')).toBe('{}');
    expect(existsSync(join(cwd, 'oxlint.json'))).toBe(false);
  });

  it('親の名前が @keel/ で始まらなければ通る', async () => {
    const root = createTempDir();
    writeFiles(root, {
      'package.json': newManifest({ name: '@acme/app', exports: PRESET_EXPORTS }),
    });

    expect(await runConfigCheck(createProjectWithoutManifest(join(root, 'app')))).toMatchObject({
      ok: true,
      stderr: '',
    });
  });

  it.each([
    ['実行する場所', 'app', 'app/package.json'],
    ['親', 'group/app', 'group/package.json'],
  ])('%s に別の名前の package.json があれば、それより上は見ない', async (_label, path, nearest) => {
    const root = createTempDir();
    const cwd = createProjectWithoutManifest(join(root, path));
    writeFiles(root, {
      'package.json': KEEL_CONFIG_MANIFEST,
      [nearest]: newManifest({ name: '@acme/app' }),
    });

    expect(await runConfigCheck(cwd)).toMatchObject({ ok: true, stderr: '' });
  });

  it('親の package.json の name が文字列でなければ失敗する', async () => {
    const root = createTempDir();
    writeFiles(root, { 'package.json': newManifest({ name: 1 }) });

    expect(await runConfigCheck(createProjectWithoutManifest(join(root, 'app')))).toMatchObject({
      ok: false,
      exitCode: 2,
      stderr: newUnreadableNameMessage(join(root, 'package.json')),
    });
  });

  it('親の package.json が JSON でなければ失敗する', async () => {
    const root = createTempDir();
    writeFiles(root, { 'package.json': '{ broken' });

    const check = await runConfigCheck(createProjectWithoutManifest(join(root, 'app')));

    expect(check).toMatchObject({ ok: false, exitCode: 2 });
    expect(check?.stderr.startsWith(`${join(root, 'package.json')}: 読み込めません: `)).toBe(true);
  });

  it('リンク越しに実行しても、Node.js と同じく実体の側の親を見る', async () => {
    const physical = createTempDir();
    const logical = createTempDir();
    writeFiles(physical, { 'package.json': KEEL_CONFIG_MANIFEST });
    writeFiles(logical, { 'package.json': newManifest({ name: '@acme/app' }) });
    const link = join(logical, 'app');
    symlinkSync(createProjectWithoutManifest(join(physical, 'app')), link, 'dir');

    expect(await runConfigCheck(link)).toMatchObject({
      ok: false,
      exitCode: 2,
      stderr: newKeelScopedNameMessage(join(physical, 'package.json'), '@keel/config'),
    });
  });
});

describe('案件の中の package.json の name', () => {
  it('@keel/ を名乗るものを、パスの順に 1 行ずつ報告する', async () => {
    const cwd = createProject({
      'packages/shared/package.json': '{ "name": "@keel/app", "exports": "./src/index.ts" }',
      'apps/api/package.json': JSON.stringify({ name: '@keel/config', exports: PRESET_EXPORTS }),
    });

    expect(await runConfigCheck(cwd)).toMatchObject({
      ok: false,
      exitCode: 1,
      stderr: [
        newKeelScopedNameMessage('apps/api/package.json', '@keel/config'),
        newKeelScopedNameMessage('packages/shared/package.json', '@keel/app'),
      ].join('\n'),
    });
  });

  it.each(['{ "name": "@acme/api" }', '{ "name": "@keelx/api" }', '{}'])(
    '%s は通る',
    async (content) => {
      const cwd = createProject({ 'apps/api/package.json': content });

      expect(await runConfigCheck(cwd)).toMatchObject({ ok: true, stderr: '' });
    },
  );

  it('name が文字列でないものは、1 行で報告する', async () => {
    const cwd = createProject({ 'apps/api/package.json': '{ "name": 1 }' });

    expect(await runConfigCheck(cwd)).toMatchObject({
      ok: false,
      exitCode: 1,
      stderr: newUnreadableNameMessage('apps/api/package.json'),
    });
  });

  it.each(['{ broken', '[]'])('読み込めない %s を、二重に報告しない', async (content) => {
    const cwd = createProject({ 'apps/api/package.json': content });

    const check = await runConfigCheck(cwd);

    expect(check).toMatchObject({ ok: false, exitCode: 1 });
    expect(check?.stderr.match(/apps\/api\/package\.json: /gu)).toHaveLength(1);
  });

  it('node_modules の下の package.json は数えない', async () => {
    const cwd = createProject({
      'node_modules/keel-alias/package.json': '{ "name": "@keel/config" }',
      'apps/api/node_modules/@keel/runtime/package.json': '{ "name": "@keel/runtime" }',
    });

    expect(await runConfigCheck(cwd)).toMatchObject({ ok: true, stderr: '' });
  });

  it('--fix はテンプレートを書くが、名前の問題は残して失敗にする', async () => {
    const cwd = createProject({
      'biome.json': '{}',
      'apps/api/package.json': '{ "name": "@keel/app" }',
    });

    expect(await runConfigCheck(cwd, true)).toMatchObject({
      ok: false,
      exitCode: 1,
      stdout: 'テンプレートの内容で書きました: biome.json',
      stderr: newKeelScopedNameMessage('apps/api/package.json', '@keel/app'),
    });
    expect(readFileSync(join(cwd, 'biome.json'), 'utf8')).toBe(readTemplate('biome.json'));
  });

  it.each([false, true])(
    'Package.json という名前で置いたものも報告し、ファイルには触れない（--fix: %s）',
    async (fix) => {
      const content = JSON.stringify({ name: '@keel/config', exports: PRESET_EXPORTS });
      const cwd = createProject({ 'apps/api/Package.json': content });

      expect(await runConfigCheck(cwd, fix)).toMatchObject({
        status: 'failed',
        ok: false,
        exitCode: 1,
        stdout: '',
        stderr: [
          'apps/api/Package.json: ファイル名は package.json（半角の小文字だけ）にしてください。大文字と小文字を区別しないファイルシステムでは、Node.js がこのファイルを package.json として読みます',
          newKeelScopedNameMessage('apps/api/Package.json', '@keel/config'),
        ].join('\n'),
      });
      expect(readdirSync(join(cwd, 'apps/api'))).toEqual(['Package.json', 'src']);
      expect(readFileSync(join(cwd, 'apps/api/Package.json'), 'utf8')).toBe(content);
    },
  );
});

describe('package.json の name のキーのエスケープ', () => {
  it.each([
    ['後ろに書いた形', String.raw`"name": "@keel/config", "n\u0061me": "@acme/app"`],
    ['前に書いた形', String.raw`"n\u0061me": "@acme/app", "name": "@keel/config"`],
    ['別の文字を変えた形', String.raw`"name": "@keel/config", "\u006eame": "@acme/app"`],
    [
      '直前の値がコロンだけの形',
      String.raw`"name": "@keel/config", "note": ":", "n\u0061me": "@acme/app"`,
    ],
    [
      '直前の値がバックスラッシュで終わる形',
      String.raw`"name": "@keel/config", "note": "a\\", "n\u0061me": "@acme/app"`,
    ],
    [
      '直前の値が引用符とコロンの形',
      String.raw`"name": "@keel/config", "note": "\":", "n\u0061me": "@acme/app"`,
    ],
    [
      'キーとコロンの間に空白がある形',
      String.raw`"name": "@keel/config", "n\u0061me" : "@acme/app"`,
    ],
    [
      'キーとコロンの間にタブ・復帰・改行がある形',
      String.raw`"name": "@keel/config", "n\u0061me"${'\t\r\n'}: "@acme/app"`,
    ],
    ['16 進を大文字で書いた形', String.raw`"name": "@keel/config", "\u006Eame": "@acme/app"`],
    [
      '4 文字ともエスケープした形',
      String.raw`"name": "@keel/config", "\u006e\u0061\u006d\u0065": "@acme/app"`,
    ],
    ['入れ子の中に書いた形', String.raw`"name": "@acme/app", "config": { "n\u0061me": "x" }`],
  ])('ルートの %s は、読み込めないものとして失敗する', async (_label, members) => {
    const cwd = createProject({ 'package.json': newRawManifest(members) });

    expect(await runConfigCheck(cwd)).toMatchObject({
      ok: false,
      exitCode: 2,
      stderr: newEscapedNameKeyMessage(join(cwd, 'package.json')),
    });
  });

  it('ルートにあるときは、--fix を付けても何も書かない', async () => {
    const cwd = createProject({ 'package.json': ESCAPED_NAME_KEY_MANIFEST, 'biome.json': '{}' });
    rmSync(join(cwd, 'oxlint.json'));

    expect(await runConfigCheck(cwd, true)).toMatchObject({
      ok: false,
      exitCode: 2,
      stdout: '',
      stderr: newEscapedNameKeyMessage(join(cwd, 'package.json')),
    });
    expect(readFileSync(join(cwd, 'biome.json'), 'utf8')).toBe('{}');
    expect(existsSync(join(cwd, 'oxlint.json'))).toBe(false);
  });

  it('上の階層にあるときも失敗する', async () => {
    const root = createTempDir();
    writeFiles(root, { 'package.json': ESCAPED_NAME_KEY_MANIFEST });

    expect(await runConfigCheck(createProjectWithoutManifest(join(root, 'app')))).toMatchObject({
      ok: false,
      exitCode: 2,
      stderr: newEscapedNameKeyMessage(join(root, 'package.json')),
    });
  });

  it('案件の中にあるときは、1 行で報告する', async () => {
    const cwd = createProject({ 'apps/api/package.json': ESCAPED_NAME_KEY_MANIFEST });

    expect(await runConfigCheck(cwd)).toMatchObject({
      ok: false,
      exitCode: 1,
      stderr: newEscapedNameKeyMessage('apps/api/package.json'),
    });
  });

  it.each([
    [
      'name にならないエスケープつきのキー',
      String.raw`"name": "@acme/app", "jest": { "\\.(css)$": "x" }`,
    ],
    [
      '値の中の "name": ',
      String.raw`"name": "@acme/app", "scripts": { "say": "echo \"name\": 1" }`,
    ],
    ['そのまま 2 回書いた name（後ろが別の名前）', '"name": "@keel/config", "name": "@acme/app"'],
  ])('%s は、読み込めないものとして扱わない', async (_label, members) => {
    const withExports = createProject({ 'package.json': newRawManifest(members) });
    const withoutExports = createProject({
      'package.json': `{ ${members}, "devDependencies": { "@keel/config": "^0.1.0" } }`,
    });

    expect(await runConfigCheck(withExports)).toMatchObject({
      ok: false,
      exitCode: 1,
      stderr: ROOT_EXPORTS_MESSAGE,
    });
    expect(await runConfigCheck(withoutExports)).toMatchObject({
      ok: true,
      exitCode: 0,
      stderr: '',
    });
  });

  it('そのまま 2 回書いた name は、後ろが @keel/config なら名前の問題として失敗する', async () => {
    const cwd = createProject({
      'package.json': newRawManifest('"name": "@acme/app", "name": "@keel/config"'),
    });

    expect(await runConfigCheck(cwd)).toMatchObject({
      ok: false,
      exitCode: 2,
      stderr: newKeelScopedNameMessage(join(cwd, 'package.json'), '@keel/config'),
    });
  });
});

describe('案件の @keel/config の実体', () => {
  it('リポジトリの中に置いた写しは使わない', async () => {
    const cwd = createProject({ 'biome.json': WEAK_BIOME });
    const copy = createWeakConfigPackage(join(cwd, 'packages', 'fake-config'));
    linkKeelConfig(cwd, copy);

    expect(await runConfigCheck(cwd)).toMatchObject({
      ok: false,
      exitCode: 2,
      stderr: newMismatchMessage(copy),
    });
  });

  it('リポジトリの外に置いた写しは使わない', async () => {
    const cwd = createProject({ 'biome.json': WEAK_BIOME });
    const copy = createWeakConfigPackage(join(createTempDir(), 'config'));
    linkKeelConfig(cwd, copy);

    expect(await runConfigCheck(cwd)).toEqual({
      status: 'failed',
      ok: false,
      name: 'config',
      durationMs: 0,
      exitCode: 2,
      stdout: '',
      stderr: newMismatchMessage(copy),
    });
  });

  it.each([
    'node_modules/.pnpm/@keel+config@file+vendor+config.tgz/node_modules/@keel/config',
    'node_modules/_config',
  ])('%s に置いた写しは使わない', async (path) => {
    const cwd = createProject({ 'biome.json': WEAK_BIOME });
    const copy = createWeakConfigPackage(join(cwd, path));
    linkKeelConfig(cwd, copy);

    expect(await runConfigCheck(cwd)).toMatchObject({
      ok: false,
      exitCode: 2,
      stderr: newMismatchMessage(copy),
    });
  });

  it('リンクではなく実ディレクトリとして置いた写しは使わない', async () => {
    const cwd = createProject({ 'biome.json': WEAK_BIOME });
    const installed = join(cwd, 'node_modules', '@keel', 'config');
    rmSync(installed);
    createWeakConfigPackage(installed);

    expect(await runConfigCheck(cwd)).toMatchObject({
      ok: false,
      exitCode: 2,
      stderr: newMismatchMessage(installed),
    });
  });

  it('中身が一字一句同じ写しでも、実体が違えば使わない', async () => {
    const cwd = createProject();
    const copy = copyConfigPackage(join(createTempDir(), 'config'));
    linkKeelConfig(cwd, copy);

    expect(await runConfigCheck(cwd)).toMatchObject({
      ok: false,
      exitCode: 2,
      stderr: newMismatchMessage(copy),
    });
  });

  it('@keel/cli と @keel/config がそろって別の keel を指していても、動いている keel の側と比べる', async () => {
    const cwd = createProject({ 'biome.json': WEAK_BIOME });
    const otherKeel = createTempDir();
    const copy = createWeakConfigPackage(join(otherKeel, 'packages', 'config'));
    linkKeelConfig(cwd, copy);
    symlinkSync(copyKeelCli(otherKeel), join(cwd, 'node_modules', '@keel', 'cli'), 'dir');

    expect(await runConfigCheck(cwd)).toMatchObject({
      ok: false,
      exitCode: 2,
      stderr: newMismatchMessage(copy),
    });
  });

  it('実体が違うときは、--fix を付けても何も書かない', async () => {
    const cwd = createProject({ 'biome.json': '{}' });
    rmSync(join(cwd, 'oxlint.json'));
    linkKeelConfig(cwd, createWeakConfigPackage(join(createTempDir(), 'config')));

    expect(await runConfigCheck(cwd, true)).toMatchObject({ ok: false, exitCode: 2, stdout: '' });
    expect(readFileSync(join(cwd, 'biome.json'), 'utf8')).toBe('{}');
    expect(existsSync(join(cwd, 'oxlint.json'))).toBe(false);
  });

  it('別のリンクを経由していても、たどり着く実体が同じなら通る', async () => {
    const cwd = createProject();
    const keelLink = join(createTempDir(), 'keel');
    symlinkSync(keelRootDir, keelLink, 'dir');
    linkKeelConfig(cwd, join(keelLink, 'packages', 'config'));

    expect(await runConfigCheck(cwd)).toMatchObject({ ok: true });
  });
});

describe('動いている CLI の隣の @keel/config', () => {
  it('隣にあるものがリンクでも、案件の側と実体が同じなら通る', () => {
    const cwd = createProject();
    const keelDir = createTempDir();
    const cliDir = copyKeelCli(keelDir);
    symlinkSync(configPackageDir, join(keelDir, 'packages', 'config'), 'dir');

    expect(runConfigCheckWithCli(cliDir, cwd)).toMatchObject({ ok: true, name: 'config' });
  });

  it.each(['packages/config-weak', 'packages/config/copy', 'packages/conf'])(
    '隣の packages/config と場所が似ているだけの %s は使わない',
    (path) => {
      const cwd = createProject();
      const keelDir = createTempDir();
      const cliDir = copyKeelCli(keelDir);
      const paired = copyConfigPackage(join(keelDir, 'packages', 'config'));
      const copy = createWeakConfigPackage(join(keelDir, path));
      linkKeelConfig(cwd, copy);

      expect(runConfigCheckWithCli(cliDir, cwd)).toMatchObject({
        ok: false,
        exitCode: 2,
        stderr: newMismatchMessage(copy, paired),
      });
    },
  );

  it('シンボリックリンクを実体へ進めない起動でも、CLI の実体の隣と比べる', () => {
    const cwd = createProject({ 'biome.json': WEAK_BIOME });
    const keelDir = createTempDir();
    const cliDir = copyKeelCli(keelDir);
    const paired = copyConfigPackage(join(keelDir, 'packages', 'config'));
    const copy = createWeakConfigPackage(join(createTempDir(), 'config'));
    linkKeelConfig(cwd, copy);
    symlinkSync(cliDir, join(cwd, 'node_modules', '@keel', 'cli'), 'dir');
    const modulesLink = join(createTempDir(), 'modules');
    symlinkSync(join(cwd, 'node_modules'), modulesLink, 'dir');

    expect(
      runConfigCheckWithCli(join(modulesLink, '@keel', 'cli'), cwd, [
        '--preserve-symlinks',
        '--preserve-symlinks-main',
      ]),
    ).toMatchObject({
      ok: false,
      exitCode: 2,
      stderr: newMismatchMessage(copy, paired),
    });
  });

  it('隣に無いときは、案件の側に @keel/config があっても失敗する', () => {
    const cwd = createProject();
    const cliDir = copyKeelCli(createTempDir());

    expect(runConfigCheckWithCli(cliDir, cwd)).toMatchObject({
      status: 'failed',
      ok: false,
      name: 'config',
      exitCode: 2,
      stderr: expect.stringContaining(
        `動いている keel の隣の @keel/config を読めません。いまは、keel のチェックアウトを link: でつなぐ形だけに対応しています。packages/cli と packages/config がそろった keel から実行してください（${resolve(cliDir, '../config')}）: ENOENT`,
      ),
    });
  });

  it('隣にテンプレートが 1 つもないときは失敗する', () => {
    const cwd = createProject();
    const keelDir = createTempDir();
    const cliDir = copyKeelCli(keelDir);
    const configDir = join(keelDir, 'packages', 'config');
    mkdirSync(join(configDir, 'templates'), { recursive: true });
    linkKeelConfig(cwd, configDir);

    expect(runConfigCheckWithCli(cliDir, cwd)).toMatchObject({
      ok: false,
      exitCode: 2,
      stderr: `動いている keel の @keel/config のテンプレートを読めません。keel のチェックアウトを確かめてください（${configDir}）: テンプレートが 1 つもありません`,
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
