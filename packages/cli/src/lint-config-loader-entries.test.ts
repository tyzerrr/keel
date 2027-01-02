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

const WEB_ENTRY = 'apps/web/index.html';
const WEB_ENTRY_TEMPLATE = readFileSync(
  join(templatesDir, `${WEB_ENTRY}${TEMPLATE_SUFFIX}`),
  'utf8',
);
const WEB_ENTRY_PROBLEM = `${WEB_ENTRY}: 決まった形と違います。変えてよいのは、アイコンの href（data:image/…）、<title> の文字、<title> の直後に足す /src/ の .css の <link> だけです。keel lint --fix では直らないので、@keel/config の templates/${WEB_ENTRY} に合わせて書き直してください`;
const WEB_ENTRY_NOT_REGULAR_PROBLEM = `${WEB_ENTRY}: 通常のファイルではありません。削除して、@keel/config の templates/${WEB_ENTRY} をもとに通常のファイルで作ってください`;
const STYLESHEET = '    <link rel="stylesheet" href="/src/styles/app.css" />\n';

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

const newExtraHtmlProblem = (path: string): string =>
  `${path}: apps の下に置ける HTML は ${WEB_ENTRY} の 1 つだけです。このファイルを削除してください`;

const replaceIconLink = (link: string): string =>
  WEB_ENTRY_TEMPLATE.replace(/ {4}<link\n[^>]*\/>\n/u, () => link);

const newIconLink = (href: string): string => `    <link rel="icon" href="${href}" />\n`;

const insertBeforeHeadEnd = (line: string): string =>
  WEB_ENTRY_TEMPLATE.replace('  </head>', () => `${line}  </head>`);

const newStylesheet = (href: string): string => `    <link rel="stylesheet" href="${href}" />\n`;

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

describe('apps/web/index.html の内容', () => {
  it.each([false, true])('無ければ何もしない（--fix: %s）', async (fix) => {
    const cwd = createProject({ 'apps/web/src/main.tsx': 'export {};\n' });

    expect(await check(cwd, fix)).toMatchObject({ ok: true, stdout: '', stderr: '' });
    expect(existsSync(join(cwd, WEB_ENTRY))).toBe(false);
  });

  it.each([
    ['テンプレートのまま', WEB_ENTRY_TEMPLATE],
    ['末尾の改行が無い', WEB_ENTRY_TEMPLATE.trimEnd()],
    ['1 行のアイコン', replaceIconLink(newIconLink('data:image/png;base64,AAAA'))],
    [
      'タグの文字をそのまま含むアイコン',
      replaceIconLink(
        `    <link\n      rel="icon"\n      href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'><rect width='16'/></svg>"\n    />\n`,
      ),
    ],
    ['別の <title>', WEB_ENTRY_TEMPLATE.replace('アプリ名', '請求 — 承認・回収 & 管理')],
    ['スタイルシートが 1 つ', insertBeforeHeadEnd(STYLESHEET)],
    [
      'スタイルシートが 2 つ',
      insertBeforeHeadEnd(`${STYLESHEET}${newStylesheet('/src/a_b/theme.dark-1.css')}`),
    ],
  ])('%sなら通す', async (_label, content) => {
    const cwd = createProject({ [WEB_ENTRY]: content });

    expect(await check(cwd)).toMatchObject({ ok: true, stdout: '', stderr: '' });
  });

  it.each([
    ['空', ''],
    ['先頭に余分な行がある形', `\n${WEB_ENTRY_TEMPLATE}`],
    ['末尾に余分な要素がある形', `${WEB_ENTRY_TEMPLATE}<p></p>\n`],
    ['改行が CRLF の形', WEB_ENTRY_TEMPLATE.replaceAll('\n', '\r\n')],
    ['1 行だけ改行が CRLF の形', WEB_ENTRY_TEMPLATE.replace('<head>\n', '<head>\r\n')],
    ['コメントを足した形', insertBeforeHeadEnd('    <!-- メモ -->\n')],
    ['<head> に <script> を足した形', insertBeforeHeadEnd('    <script src="/a.js"></script>\n')],
    [
      '<body> に <script> を足した形',
      WEB_ENTRY_TEMPLATE.replace('  </body>', '    <script src="/a.js"></script>\n  </body>'),
    ],
    ['<script> の src を変えた形', WEB_ENTRY_TEMPLATE.replace('/src/main.tsx', '/src/other.tsx')],
    [
      '<script> の src の . を別の文字にした形',
      WEB_ENTRY_TEMPLATE.replace('/src/main.tsx', '/src/main-tsx'),
    ],
    ['<base> を足した形', insertBeforeHeadEnd('    <base href="/public/" />\n')],
    [
      '<meta http-equiv> を足した形',
      insertBeforeHeadEnd('    <meta http-equiv="refresh" content="0;url=/a" />\n'),
    ],
    [
      'viewport の値を変えた形',
      WEB_ENTRY_TEMPLATE.replace('initial-scale=1.0', 'initial-scale=1x0'),
    ],
    ['属性を足した形', WEB_ENTRY_TEMPLATE.replace('<div id="root">', '<div id="root" class="a">')],
    ['アイコンが無い形', replaceIconLink('')],
    ['アイコンが 2 つの形', replaceIconLink(newIconLink('data:image/png,a').repeat(2))],
    ['アイコンの rel を変えた形', WEB_ENTRY_TEMPLATE.replace('rel="icon"', 'rel="preload"')],
    ['アイコンが外部の URL の形', replaceIconLink(newIconLink('https://example.com/a.png'))],
    ['アイコンが画像でない data: の形', replaceIconLink(newIconLink('data:text/html,a'))],
    ['アイコンの data: の前に文字がある形', replaceIconLink(newIconLink('/data:image/png,a'))],
    ['アイコンの中身が空の形', replaceIconLink(newIconLink('data:image/'))],
    [
      'アイコンの href を " で閉じて属性を足した形',
      replaceIconLink(newIconLink('data:image/png,a" onload="a')),
    ],
    ['アイコンの href に改行がある形', replaceIconLink(newIconLink('data:image/png,a\nb'))],
    ['アイコンの href に CR がある形', replaceIconLink(newIconLink('data:image/png,a\rb'))],
    ['アイコンの href にタブがある形', replaceIconLink(newIconLink('data:image/png,a\tb'))],
    ['アイコンの href に NUL がある形', replaceIconLink(newIconLink('data:image/png,a\0b'))],
    ['アイコンの href に DEL がある形', replaceIconLink(newIconLink('data:image/png,a\x7fb'))],
    ['<title> が空の形', WEB_ENTRY_TEMPLATE.replace('アプリ名', '')],
    [
      '<title> を閉じてタグを足した形',
      WEB_ENTRY_TEMPLATE.replace('アプリ名', 'a</title><script src="/a.js"></script><title>b'),
    ],
    ['<title> に > がある形', WEB_ENTRY_TEMPLATE.replace('アプリ名', 'a > b')],
    ['<title> に < がある形', WEB_ENTRY_TEMPLATE.replace('アプリ名', 'a < b')],
    ['<title> に改行がある形', WEB_ENTRY_TEMPLATE.replace('アプリ名', 'a\nb')],
    ['<title> に CR がある形', WEB_ENTRY_TEMPLATE.replace('アプリ名', 'a\rb')],
    [
      'スタイルシートが <title> より前の形',
      WEB_ENTRY_TEMPLATE.replace('    <title>', () => `${STYLESHEET}    <title>`),
    ],
  ])('%sは失敗にする', async (_label, content) => {
    const cwd = createProject({ [WEB_ENTRY]: content });

    expect(content).not.toBe(WEB_ENTRY_TEMPLATE);
    expect(await check(cwd)).toMatchObject({
      ok: false,
      exitCode: 1,
      stdout: '',
      stderr: WEB_ENTRY_PROBLEM,
    });
  });

  it.each([
    ['/src/ の外', '/styles/app.css'],
    ['外部の URL', 'https://example.com/src/app.css'],
    ['.css でないファイル', '/src/app.js'],
    ['拡張子の . が別の文字のもの', '/src/app-css'],
    ['.css の後ろに続きがあるもの', '/src/app.css.js'],
    ['.. の区切り', '/src/../app.css'],
    ['. の区切り', '/src/./app.css'],
    ['// の並び', '/src//app.css'],
    ['途中の // の並び', '/src/a//app.css'],
    ['\\', '/src/a\\app.css'],
    ['?', '/src/a?b.css'],
    ['#', '/src/a#b.css'],
    ['%', '/src/%2e%2e/app.css'],
    ['&', '/src/&period;&period;/app.css'],
    ['空白', '/src/a b.css'],
    ['タブ', '/src/a\tb.css'],
    ["'", "/src/a'b.css"],
    ['"', '/src/a" media="b.css'],
    ['<', '/src/a<b.css'],
    ['>', '/src/a>b.css'],
  ])('スタイルシートの行き先が %s なら失敗にする: %s', async (_label, href) => {
    const cwd = createProject({ [WEB_ENTRY]: insertBeforeHeadEnd(newStylesheet(href)) });

    expect(await check(cwd)).toMatchObject({ ok: false, exitCode: 1, stderr: WEB_ENTRY_PROBLEM });
  });

  it('--fix を付けても書き換えず、失敗のままにする', async () => {
    const content = WEB_ENTRY_TEMPLATE.replace('/src/main.tsx', '/src/other.tsx');
    const cwd = createProject({ [WEB_ENTRY]: content });

    expect(await check(cwd, true)).toMatchObject({
      ok: false,
      exitCode: 1,
      stdout: '',
      stderr: WEB_ENTRY_PROBLEM,
    });
    expect(readFileSync(join(cwd, WEB_ENTRY), 'utf8')).toBe(content);
  });
});

describe('通常のファイルではない apps/web/index.html', () => {
  it.each([false, true])(
    'シンボリックリンクは、先の内容が正しくても失敗にする（--fix: %s）',
    async (fix) => {
      const cwd = createProject({ 'apps/web/src/main.tsx': '' });
      const outside = join(createTempDir(), 'shared.html');
      writeFileSync(outside, WEB_ENTRY_TEMPLATE);
      symlinkSync(outside, join(cwd, WEB_ENTRY));

      expect(await check(cwd, fix)).toMatchObject({
        ok: false,
        exitCode: 1,
        stdout: '',
        stderr: WEB_ENTRY_NOT_REGULAR_PROBLEM,
      });
    },
  );

  it('apps/web がシンボリックリンクのときも失敗にする', async () => {
    const cwd = createProject();
    const outside = createTempDir();
    writeFiles(outside, { 'index.html': WEB_ENTRY_TEMPLATE });
    symlinkSync(outside, join(cwd, 'apps/web'), 'dir');

    expect(await check(cwd)).toMatchObject({ ok: false, stderr: WEB_ENTRY_NOT_REGULAR_PROBLEM });
  });

  it('ディレクトリは失敗にする', async () => {
    const cwd = createProject({ [`${WEB_ENTRY}/keep.txt`]: 'keep' });

    expect(await check(cwd)).toMatchObject({ ok: false, stderr: WEB_ENTRY_NOT_REGULAR_PROBLEM });
  });
});

describe('apps の下のほかの HTML', () => {
  const EXTRA_PATHS = [
    'apps/a.html',
    'apps/api/src/mail.html',
    'apps/web/a\nb.html',
    'apps/web/index.htm',
    'apps/web/other.HTML',
    'apps/web/public/x.html',
  ];

  it.each([false, true])(
    '正しい index.html があっても、パスの順に 1 行ずつ失敗にする（--fix: %s）',
    async (fix) => {
      const cwd = createProject({
        [WEB_ENTRY]: WEB_ENTRY_TEMPLATE,
        ...Object.fromEntries(EXTRA_PATHS.map((path) => [path, WEB_ENTRY_TEMPLATE])),
      });

      expect(await check(cwd, fix)).toMatchObject({
        ok: false,
        exitCode: 1,
        stdout: '',
        stderr: EXTRA_PATHS.map(newExtraHtmlProblem).join('\n'),
      });
      expect(EXTRA_PATHS.filter((path) => !existsSync(join(cwd, path)))).toEqual([]);
    },
  );

  it('大文字と小文字だけが違う index.html も失敗にする', async () => {
    const cwd = createProject({ 'apps/web/Index.html': WEB_ENTRY_TEMPLATE });

    expect((await check(cwd))?.stderr).toBe(newExtraHtmlProblem('apps/web/Index.html'));
  });

  it('Git が無視していてディスクにだけあるものも失敗にする', async () => {
    const cwd = createProject({
      '.gitignore': 'node_modules/\nlocal.html\n',
      'apps/web/local.html': '',
    });
    git(cwd, 'init', '-q');
    git(cwd, 'add', '-A');

    expect((await check(cwd))?.stderr).toBe(newExtraHtmlProblem('apps/web/local.html'));
  });

  it('ディスクに無く、Git にだけ入っているものも失敗にする', async () => {
    const cwd = createProject({ 'apps/web/gone.html': '' });
    git(cwd, 'init', '-q');
    git(cwd, 'add', '-A');
    rmSync(join(cwd, 'apps/web/gone.html'));

    expect((await check(cwd))?.stderr).toBe(newExtraHtmlProblem('apps/web/gone.html'));
  });

  it('ディスクと Git の両方にあるものは、1 行だけ出す', async () => {
    const cwd = createProject({ 'apps/web/other.html': '' });
    git(cwd, 'init', '-q');
    git(cwd, 'add', '-A');

    expect((await check(cwd))?.stderr).toBe(newExtraHtmlProblem('apps/web/other.html'));
  });

  it('apps の外の HTML、ビルドの出力、HTML でない名前は通す', async () => {
    const cwd = createProject({
      [WEB_ENTRY]: WEB_ENTRY_TEMPLATE,
      'docs/blueprint.html': '',
      'assets/apps/a.html': '',
      'apps/web/dist/index.html': '',
      'apps/web/src/a.html.ts': '',
      'apps/web/src/html.ts': '',
      'apps/web/src/html': '',
    });

    expect(await check(cwd)).toMatchObject({ ok: true, stderr: '' });
  });
});
