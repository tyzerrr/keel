import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readQaLocalPaths, redactLocalPaths } from './qa-redact.ts';
import { QaLocalPathSchema, type QaLocalPaths, QaLocalPathsSchema } from './qa-redact.type.ts';

const newPaths = (params: {
  readonly projects: readonly string[];
  readonly homes: readonly string[];
}): QaLocalPaths => QaLocalPathsSchema.parse(params);

const PATHS = newPaths({ projects: ['/abs/project'], homes: ['/home/tester'] });

const tempDirs: string[] = [];

afterEach(() => {
  vi.unstubAllEnvs();
  tempDirs.splice(0).forEach((dir) => {
    rmSync(dir, { recursive: true, force: true });
  });
});

const createTempDir = (): string => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'keel-qa-redact-')));
  tempDirs.push(dir);
  return dir;
};

describe('QaLocalPathSchema', () => {
  it.each(['', '/', '//', '.', 'abs', './abs/project'])(
    '絶対パスでない値やルートそのもの "%s" は受け付けない',
    (path) => {
      expect(QaLocalPathSchema.safeParse(path).success).toBe(false);
    },
  );

  it.each(['/.', '/..', '/./', '/a/..', '/a/./b', '/a/../b', '//abs/project'])(
    'ルートや別の場所に縮まり得る、正規化されていない "%s" は受け付けない',
    (path) => {
      expect(QaLocalPathSchema.safeParse(path).success).toBe(false);
    },
  );

  it.each(['/.hidden', '/..hidden', '/abs/.config/app', '/abs/a..b', '/abs/project/'])(
    '点を名前に含むだけの絶対パス "%s" は受け付ける',
    (path) => {
      expect(QaLocalPathSchema.safeParse(path).success).toBe(true);
    },
  );
});

describe('redactLocalPaths', () => {
  it.each([
    {
      label: 'プロジェクト配下はプロジェクト相対にする',
      text: 'at /abs/project/e2e/qa/a.spec.ts:30:51',
      expected: 'at e2e/qa/a.spec.ts:30:51',
    },
    {
      label: '括弧や引用符の直後でも置換する',
      text: 'at fn (/abs/project/a.ts:1:2) "/home/tester/b.ts"',
      expected: 'at fn (a.ts:1:2) "~/b.ts"',
    },
    {
      label: 'ホーム配下は ~ にする',
      text: 'at /home/tester/work/keel/packages/e2e/x.ts:1:2',
      expected: 'at ~/work/keel/packages/e2e/x.ts:1:2',
    },
    {
      label: 'ホームそのものも、文末の句点や日本語が続いても置換する',
      text: 'HOME=/home/tester, /home/tester. 場所は/home/testerです',
      expected: 'HOME=~, ~. 場所は~です',
    },
    {
      label: 'file URL は file:// ごと置換する',
      text: 'at file:///abs/project/a.ts:1 / file:///home/tester/b.ts:2',
      expected: 'at a.ts:1 / ~/b.ts:2',
    },
    {
      label: '1 行に複数あっても、複数行でもすべて置換する',
      text: '/abs/project/a.ts:/abs/project/b.ts\n/abs/project/c.ts',
      expected: 'a.ts:b.ts\nc.ts',
    },
  ])('$label', ({ text, expected }) => {
    expect(redactLocalPaths(text, PATHS)).toBe(expected);
  });

  it.each([
    '/abs/project-other/a.ts',
    '/abs/project.bak/a.ts',
    '/abs/project2/a.ts',
    '/mnt/abs/project/a.ts',
    '/home/tester-else/a.ts',
    '/home/tester.old/a.ts',
    '/home/tester2/a.ts',
    '/mnt/home/tester/a.ts',
    'https://example.com/home/tester/a',
    'https://example.com:8080/home/tester/a',
    'http://localhost:3000/abs/project/a.ts',
    'http://[::1]/home/tester/a',
    'https://home/tester/a',
    'foo/home/tester/a.ts',
    'bar/abs/project/a.ts',
    './home/tester/a.ts',
    '~/home/tester/a.ts',
    'my-app/home/tester/a.ts',
    '/dir with space/home/tester/a.ts',
  ])('前後が一致するだけの別のパス %s は変えない', (text) => {
    expect(redactLocalPaths(text, PATHS)).toBe(text);
  });

  it.each([
    {
      label: '色付けの制御文字',
      text: '\u001b[36m/home/tester/a.ts\u001b[0m \u001b[2m/abs/project/b.ts',
      expected: '\u001b[36m~/a.ts\u001b[0m \u001b[2mb.ts',
    },
    {
      label: 'JSON の中で文字のまま残った改行',
      text: String.raw`"at x\n/home/tester/a.ts\n/abs/project/b.ts"`,
      expected: String.raw`"at x\n~/a.ts\nb.ts"`,
    },
    {
      label: '空白を挟まないコマンドの引数',
      text: 'cc -I/home/tester/include -L/abs/project/lib -d @/home/tester/body.json',
      expected: 'cc -I~/include -Llib -d @~/body.json',
    },
    {
      label: '差分の行頭の記号',
      text: '+/home/tester/a.ts\n-/home/tester/b.ts',
      expected: '+~/a.ts\n-~/b.ts',
    },
    {
      label: 'Markdown の強調記号',
      text: '_/home/tester/a.ts_ ~~/home/tester/b.ts~~',
      expected: '_~/a.ts_ ~~~/b.ts~~',
    },
    {
      label: '省略記号',
      text: '.../home/tester/a.ts',
      expected: '...~/a.ts',
    },
  ])('$label の直後にある絶対パスは伏せる', ({ text, expected }) => {
    expect(redactLocalPaths(text, PATHS)).toBe(expected);
  });

  it.each([
    { text: '../home/tester/a.ts', expected: '~/a.ts' },
    { text: 'at ../../../home/tester/a.ts:1:2', expected: 'at ~/a.ts:1:2' },
    { text: '(../../abs/project/a.ts)', expected: '(a.ts)' },
    { text: 'http://localhost:5173/@fs/home/tester/a.js:1', expected: '~/a.js:1' },
    { text: 'http://localhost:5173/@fs/abs/project/a.js:1', expected: 'a.js:1' },
    { text: 'sqlite:///home/tester/a.db', expected: 'sqlite://~/a.db' },
    { text: '/mnt/app//home/tester/a.ts', expected: '/mnt/app/~/a.ts' },
    { text: '/abs/project//abs/project/a.ts', expected: 'a.ts' },
  ])('別の表記の中に絶対パスが丸ごと入っている $text も伏せる', ({ text, expected }) => {
    const once = redactLocalPaths(text, PATHS);

    expect(once).toBe(expected);
    expect(redactLocalPaths(once, PATHS)).toBe(once);
  });

  it.each([
    { text: "scandir '/abs/project'", expected: "scandir '.'" },
    { text: 'Error in /abs/project', expected: 'Error in .' },
    { text: 'file:///abs/project', expected: '.' },
    { text: 'dir=/abs/project/', expected: 'dir=.' },
    { text: 'cwd: "/abs/project/", next', expected: 'cwd: ".", next' },
    { text: '(/abs/project/) `/abs/project/`', expected: '(.) `.`' },
    { text: '/abs/project:/abs/project/:/usr/bin', expected: '.:.:/usr/bin' },
    { text: '/abs/project//', expected: '.' },
    { text: '/abs/project/\n/abs/project\n', expected: '.\n.\n' },
    { text: String.raw`"/abs/project/\n"`, expected: String.raw`".\n"` },
    { text: '\u001b[2m/abs/project/\u001b[22m', expected: '\u001b[2m.\u001b[22m' },
    { text: '場所は/abs/projectです。/abs/project/。', expected: '場所は.です。.。' },
    { text: '<file:///abs/project/>', expected: '<.>' },
  ])('プロジェクトルートそのものを指す $text は . にする', ({ text, expected }) => {
    const once = redactLocalPaths(text, PATHS);

    expect(once).toBe(expected);
    expect(redactLocalPaths(once, PATHS)).toBe(once);
  });

  it.each([
    { text: '/abs/project/.keel/a.json', expected: '.keel/a.json' },
    { text: '/abs/project/(app)/[id].tsx', expected: '(app)/[id].tsx' },
    { text: '/abs/project/*.ts', expected: '*.ts' },
    { text: '/abs/project/../other/a.ts', expected: '../other/a.ts' },
    { text: '/abs/project/資料/a.ts', expected: '資料/a.ts' },
    { text: '/abs/project//home/tester/a.ts', expected: '~/a.ts' },
  ])(
    'プロジェクト配下の $text は、記号や日本語で始まる名前でも相対にする',
    ({ text, expected }) => {
      expect(redactLocalPaths(text, PATHS)).toBe(expected);
    },
  );

  it('ホーム配下にあるプロジェクトルートそのものは、親ディレクトリの構成を残さない', () => {
    const paths = newPaths({ projects: ['/home/tester/client-a/app'], homes: ['/home/tester'] });

    expect(
      redactLocalPaths(
        '/home/tester/client-a/app /home/tester/client-a/app/ /home/tester/client-a',
        paths,
      ),
    ).toBe('. . ~/client-a');
  });

  it.each([
    { text: 'at file://localhost/abs/project/a.ts:1', expected: 'at a.ts:1' },
    { text: 'at file://localhost/home/tester/a.ts:1', expected: 'at ~/a.ts:1' },
    { text: 'file://localhost/abs/project', expected: '.' },
    { text: 'file://build-01.example/home/tester/a.ts', expected: '~/a.ts' },
    { text: 'file:/home/tester/a.ts', expected: '~/a.ts' },
    { text: 'file://home/tester/a.ts', expected: '~/a.ts' },
  ])('file URL は、ホスト名やスラッシュの数によらず $text も伏せる', ({ text, expected }) => {
    expect(redactLocalPaths(text, PATHS)).toBe(expected);
  });

  it('ホーム配下のプロジェクトはホームより先にプロジェクト相対へ置換する', () => {
    const paths = newPaths({ projects: ['/home/tester/app'], homes: ['/home/tester'] });

    expect(redactLocalPaths('/home/tester/app/a.ts /home/tester/app2/b.ts', paths)).toBe(
      'a.ts ~/app2/b.ts',
    );
  });

  it('解決前のパスと実パスの両方を置換する', () => {
    const paths = newPaths({ projects: ['/tmp/app', '/private/tmp/app'], homes: [] });

    expect(redactLocalPaths('/tmp/app/a.ts /private/tmp/app/b.ts', paths)).toBe('a.ts b.ts');
  });

  it('正規表現の記号・空白・日本語を含むパスを、file URL の符号化された形も含めて置換する', () => {
    const paths = newPaths({ projects: ['/abs/my (app)+[1]'], homes: ['/home/試験'] });

    expect(
      redactLocalPaths(
        '/abs/my (app)+[1]/a.ts file:///abs/my%20(app)+%5B1%5D/b.ts file:///home/%E8%A9%A6%E9%A8%93/c.ts',
        paths,
      ),
    ).toBe('a.ts b.ts ~/c.ts');
  });

  it('末尾の / の有無によらず同じ結果になる', () => {
    const paths = newPaths({ projects: ['/abs/project/'], homes: ['/home/tester/'] });

    expect(redactLocalPaths('/abs/project/a.ts /home/tester/b.ts', paths)).toBe('a.ts ~/b.ts');
  });

  it.each([
    { text: '//home/tester/a.ts', expected: '~/a.ts' },
    { text: '/home//tester/a.ts', expected: '~/a.ts' },
    { text: '/home/./tester/a.ts', expected: '~/a.ts' },
    { text: '/home/x/../tester/a.ts', expected: '~/a.ts' },
    { text: '/mnt/../home/tester/a.ts', expected: '~/a.ts' },
    { text: 'file:////home/tester/a.ts', expected: '~/a.ts' },
    { text: '//abs//project/a.ts', expected: 'a.ts' },
  ])('正規化されていない表記 $text も、同じパスとして伏せる', ({ text, expected }) => {
    expect(redactLocalPaths(text, PATHS)).toBe(expected);
  });

  it('伏せる対象が無ければ何も変えず、伏せた結果をもう一度通しても変わらない', () => {
    const text = 'at /abs/project/a.ts /home/tester/b.ts /home/tester';
    const once = redactLocalPaths(text, PATHS);

    expect(redactLocalPaths(text, newPaths({ projects: [], homes: [] }))).toBe(text);
    expect(redactLocalPaths(once, PATHS)).toBe(once);
  });
});

describe('readQaLocalPaths', () => {
  it('プロジェクトとホームのどちらも、リンク経由のパスと実パスの両方を返す', () => {
    const project = createTempDir();
    const linked = join(createTempDir(), 'linked');
    symlinkSync(project, linked);
    vi.stubEnv('HOME', linked);

    expect(readQaLocalPaths(linked)._unsafeUnwrap()).toEqual({
      projects: [linked, project],
      homes: [linked, project],
    });
  });

  it.each([
    { home: '/.', homes: [] },
    { home: '/a/..', homes: [] },
    { home: '//', homes: [] },
    { home: '//home/no-such-user', homes: ['/home/no-such-user'] },
    { home: '/home/./x/../no-such-user/', homes: ['/home/no-such-user'] },
  ])('ホームが $home のときは、正規化した $homes を伏せる対象にする', ({ home, homes }) => {
    const project = createTempDir();
    vi.stubEnv('HOME', home);

    expect(readQaLocalPaths(project)._unsafeUnwrap()).toEqual({ projects: [project], homes });
  });

  it('存在しないパスはプロジェクトではないので、伏せる対象に含めない', () => {
    const missing = join(createTempDir(), 'missing');

    expect(readQaLocalPaths(missing)._unsafeUnwrap().projects).toEqual([]);
  });

  it('ディレクトリではないパスも、伏せる対象に含めない', () => {
    const file = join(createTempDir(), 'file.txt');
    writeFileSync(file, '');

    expect(readQaLocalPaths(file)._unsafeUnwrap().projects).toEqual([]);
  });

  it('存在しない --cwd を知らせる文では、ホームだけを伏せて、どのパスかを残す', () => {
    const home = createTempDir();
    vi.stubEnv('HOME', home);
    const missing = join(home, 'work', 'missing');

    expect(
      redactLocalPaths(
        `--cwd が存在しません: ${missing}`,
        readQaLocalPaths(missing)._unsafeUnwrap(),
      ),
    ).toBe('--cwd が存在しません: ~/work/missing');
  });

  it('相対パスは絶対パスに直し、ルートそのものは伏せる対象に含めない', () => {
    const project = createTempDir();

    expect(readQaLocalPaths(relative(process.cwd(), project))._unsafeUnwrap().projects).toEqual([
      project,
    ]);
    expect(readQaLocalPaths('/')._unsafeUnwrap().projects).toEqual([]);
  });
});
