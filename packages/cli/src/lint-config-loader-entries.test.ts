import { execFileSync } from 'node:child_process';
import {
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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runConfigCheck } from './lint-config.ts';
import { runExec } from './runner.ts';
import { type CheckResult, DirectoryPathSchema } from './runner.type.ts';

const configPackageDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../config');
const templatesDir = join(configPackageDir, 'templates');
const TEMPLATE_SUFFIX = '.template';
const PLAYWRIGHT_CONFIG = 'e2e/playwright.config.ts';
const PLAYWRIGHT_TEMPLATE = readFileSync(
  join(templatesDir, `${PLAYWRIGHT_CONFIG}${TEMPLATE_SUFFIX}`),
  'utf8',
);
const NOT_REGULAR_PROBLEM = `${PLAYWRIGHT_CONFIG}: 通常のファイルではありません。削除して同じ場所に空のファイルを作り、keel lint --fix で内容を書いてください`;

const tempDirs: string[] = [];

const createTempDir = (): string => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'keel-lint-loader-entries-')));
  tempDirs.push(dir);
  return dir;
};

const writeFiles = (cwd: string, files: Readonly<Record<string, string>>): void => {
  Object.entries(files).forEach(([path, content]) => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), content);
  });
};

const createProject = (files: Readonly<Record<string, string>> = {}): string => {
  const cwd = createTempDir();
  mkdirSync(join(cwd, 'node_modules', '@keel'), { recursive: true });
  symlinkSync(configPackageDir, join(cwd, 'node_modules', '@keel', 'config'), 'dir');
  readdirSync(templatesDir)
    .filter((name) => name.endsWith(TEMPLATE_SUFFIX))
    .forEach((name) =>
      cpSync(join(templatesDir, name), join(cwd, name.slice(0, -TEMPLATE_SUFFIX.length))),
    );
  writeFiles(cwd, {
    'package.json': '{ "devDependencies": { "@keel/config": "^0.1.0" } }',
    '.gitignore': 'node_modules/\ndist/\n',
    'apps/api/src/main.ts': 'export {};\n',
    ...files,
  });
  return cwd;
};

const git = (cwd: string, ...args: readonly string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8' });

const check = async (cwd: string, fix = false): Promise<CheckResult | undefined> =>
  (
    await runConfigCheck({ cwd: DirectoryPathSchema.parse(cwd), fix, exec: runExec })
  )._unsafeUnwrap()[0];

const newExtraPlaywrightProblem = (path: string): string =>
  `${path}: Playwright の設定は ${PLAYWRIGHT_CONFIG} の 1 つだけにしてください。このファイルを削除してください`;

beforeEach(() => {
  const home = createTempDir();
  writeFiles(home, { gitconfig: '' });
  vi.stubEnv('HOME', home);
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(home, 'gitconfig'));
  vi.stubEnv('GIT_CONFIG_SYSTEM', join(home, 'gitconfig'));
});

afterEach(() => {
  vi.unstubAllEnvs();
  tempDirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

describe('e2e/playwright.config.ts の内容', () => {
  it.each([false, true])('無ければ何もしない（--fix: %s）', async (fix) => {
    const cwd = createProject({ 'e2e/fixtures.ts': 'export {};\n' });

    expect(await check(cwd, fix)).toMatchObject({ ok: true, stdout: '', stderr: '' });
    expect(existsSync(join(cwd, PLAYWRIGHT_CONFIG))).toBe(false);
  });

  it('テンプレートと同じなら通り、末尾の改行の数だけの違いも通す', async () => {
    const same = createProject({ [PLAYWRIGHT_CONFIG]: PLAYWRIGHT_TEMPLATE });
    const withoutEnding = createProject({ [PLAYWRIGHT_CONFIG]: PLAYWRIGHT_TEMPLATE.trimEnd() });

    expect(await check(same)).toMatchObject({ ok: true, stderr: '' });
    expect(await check(withoutEnding)).toMatchObject({ ok: true, stderr: '' });
  });

  it.each([
    ['項目を足した', PLAYWRIGHT_TEMPLATE.replace("testDir: '.',", "testDir: '.',\n  retries: 1,")],
    ['値を変えた', PLAYWRIGHT_TEMPLATE.replace("'.'", "'..'")],
    ['コメントを足した', `// メモ\n${PLAYWRIGHT_TEMPLATE}`],
    ['空の', ''],
  ])('%s設定は、書き換えずに失敗し、直し方を出す', async (_label, content) => {
    const cwd = createProject({ [PLAYWRIGHT_CONFIG]: content });

    expect(await check(cwd)).toMatchObject({
      ok: false,
      exitCode: 1,
      stdout: '',
      stderr: `${PLAYWRIGHT_CONFIG}: テンプレートと違います。keel lint --fix で戻してください`,
    });
    expect(readFileSync(join(cwd, PLAYWRIGHT_CONFIG), 'utf8')).toBe(content);
  });

  it('--fix はテンプレートの内容に戻し、書いたファイルをパスの順に結果に出す', async () => {
    const cwd = createProject({
      [PLAYWRIGHT_CONFIG]: 'export default {};\n',
      'biome.json': '{}',
      'oxlint.json': '{}',
    });

    expect(await check(cwd, true)).toMatchObject({
      ok: true,
      stdout: `テンプレートの内容で書きました: biome.json, ${PLAYWRIGHT_CONFIG}, oxlint.json`,
      stderr: '',
    });
    expect(readFileSync(join(cwd, PLAYWRIGHT_CONFIG), 'utf8')).toBe(PLAYWRIGHT_TEMPLATE);
  });
});

describe('通常のファイルではない e2e/playwright.config.ts', () => {
  it.each([false, true])(
    'シンボリックリンクは、先の内容が同じでも失敗にする（--fix: %s）',
    async (fix) => {
      const cwd = createProject({ 'e2e/fixtures.ts': '' });
      const outside = join(createTempDir(), 'shared.ts');
      writeFileSync(outside, PLAYWRIGHT_TEMPLATE);
      symlinkSync(outside, join(cwd, PLAYWRIGHT_CONFIG));

      expect(await check(cwd, fix)).toMatchObject({
        ok: false,
        exitCode: 1,
        stdout: '',
        stderr: NOT_REGULAR_PROBLEM,
      });
    },
  );

  it('--fix はシンボリックリンクの先へ書かない', async () => {
    const cwd = createProject({ 'e2e/fixtures.ts': '' });
    const outside = join(createTempDir(), 'shared.ts');
    writeFileSync(outside, 'export default {};\n');
    symlinkSync(outside, join(cwd, PLAYWRIGHT_CONFIG));

    await check(cwd, true);

    expect(readFileSync(outside, 'utf8')).toBe('export default {};\n');
  });

  it('e2e がシンボリックリンクのときも、--fix は先のディレクトリへ書かずに失敗にする', async () => {
    const cwd = createProject();
    const outside = createTempDir();
    writeFiles(outside, { 'playwright.config.ts': 'export default {};\n' });
    symlinkSync(outside, join(cwd, 'e2e'), 'dir');

    expect(await check(cwd, true)).toMatchObject({
      ok: false,
      stdout: '',
      stderr: NOT_REGULAR_PROBLEM,
    });
    expect(readFileSync(join(outside, 'playwright.config.ts'), 'utf8')).toBe(
      'export default {};\n',
    );
  });

  it('ディレクトリは、--fix を付けても中身に触れず失敗にする', async () => {
    const cwd = createProject({ [`${PLAYWRIGHT_CONFIG}/keep.txt`]: 'keep' });

    expect(await check(cwd, true)).toMatchObject({
      ok: false,
      stdout: '',
      stderr: NOT_REGULAR_PROBLEM,
    });
    expect(readdirSync(join(cwd, PLAYWRIGHT_CONFIG))).toEqual(['keep.txt']);
  });
});

describe('ほかの場所・名前の Playwright の設定', () => {
  const EXTRA_PATHS = [
    'apps/web/playwright.config.ts',
    'e2e/playwright.config.cjs',
    'e2e/playwright.config.cts',
    'e2e/playwright.config.js',
    'e2e/playwright.config.mjs',
    'e2e/playwright.config.mts',
    'e2e/qa/Playwright.Config.ts',
    'playwright.config.ts',
  ];

  it.each([false, true])(
    '正しい設定があっても、パスの順に 1 行ずつ失敗にする（--fix: %s）',
    async (fix) => {
      const cwd = createProject({
        [PLAYWRIGHT_CONFIG]: PLAYWRIGHT_TEMPLATE,
        ...Object.fromEntries(EXTRA_PATHS.map((path) => [path, PLAYWRIGHT_TEMPLATE])),
      });

      expect(await check(cwd, fix)).toMatchObject({
        ok: false,
        exitCode: 1,
        stdout: '',
        stderr: EXTRA_PATHS.map(newExtraPlaywrightProblem).join('\n'),
      });
      expect(EXTRA_PATHS.filter((path) => !existsSync(join(cwd, path)))).toEqual([]);
    },
  );

  it('Git が無視していてディスクにだけあるものも失敗にする', async () => {
    const cwd = createProject({
      '.gitignore': 'node_modules/\nplaywright.config.js\n',
      'playwright.config.js': '',
    });
    git(cwd, 'init', '-q');
    git(cwd, 'add', '-A');

    expect((await check(cwd))?.stderr).toBe(newExtraPlaywrightProblem('playwright.config.js'));
  });

  it('ディスクに無く、Git にだけ入っているものも失敗にする', async () => {
    const cwd = createProject({ 'playwright.config.mts': '' });
    git(cwd, 'init', '-q');
    git(cwd, 'add', '-A');
    rmSync(join(cwd, 'playwright.config.mts'));

    expect((await check(cwd))?.stderr).toBe(newExtraPlaywrightProblem('playwright.config.mts'));
  });

  it('ディスクと Git の両方にあるものは、1 行だけ出す', async () => {
    const cwd = createProject({ 'playwright.config.ts': '' });
    git(cwd, 'init', '-q');
    git(cwd, 'add', '-A');

    expect((await check(cwd))?.stderr).toBe(newExtraPlaywrightProblem('playwright.config.ts'));
  });

  it('名前の一部が同じだけのファイルと、node_modules の下の設定は通す', async () => {
    const cwd = createProject({
      'e2e/playwright.config.test.ts': '',
      'e2e/my-playwright.config.ts': '',
      'e2e/playwright.config.json': '{}',
      'apps/web/src/playwright.ts': '',
      'node_modules/a/playwright.config.ts': '',
    });

    expect(await check(cwd)).toMatchObject({ ok: true, stderr: '' });
  });
});
