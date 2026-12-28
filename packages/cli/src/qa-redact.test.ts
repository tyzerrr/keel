import { mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readQaLocalPaths, redactLocalPaths } from './qa-redact.ts';
import { QaLocalPathSchema, type QaLocalPaths, QaLocalPathsSchema } from './qa-redact.type.ts';

const newPaths = (params: {
  readonly projects: readonly string[];
  readonly homes: readonly string[];
}): QaLocalPaths => QaLocalPathsSchema.parse(params);

const PATHS = newPaths({ projects: ['/abs/project'], homes: ['/home/tester'] });

const tempDirs: string[] = [];

afterEach(() => {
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
  ])('前後が一致するだけの別のパス %s は変えない', (text) => {
    expect(redactLocalPaths(text, PATHS)).toBe(text);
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

  it('伏せる対象が無ければ何も変えず、伏せた結果をもう一度通しても変わらない', () => {
    const text = 'at /abs/project/a.ts /home/tester/b.ts /home/tester';
    const once = redactLocalPaths(text, PATHS);

    expect(redactLocalPaths(text, newPaths({ projects: [], homes: [] }))).toBe(text);
    expect(redactLocalPaths(once, PATHS)).toBe(once);
  });
});

describe('readQaLocalPaths', () => {
  it('プロジェクトはリンク経由のパスと実パスの両方、ホームは OS のホームを返す', () => {
    const project = createTempDir();
    const linked = join(createTempDir(), 'linked');
    symlinkSync(project, linked);

    const paths = readQaLocalPaths(linked)._unsafeUnwrap();

    expect(paths.projects).toEqual([linked, project]);
    expect(paths.homes).toEqual([...new Set([homedir(), realpathSync(homedir())])]);
  });

  it('存在しないディレクトリは実パスが無いので、解決前のパスだけを返す', () => {
    const missing = join(createTempDir(), 'missing');

    expect(readQaLocalPaths(missing)._unsafeUnwrap().projects).toEqual([missing]);
  });

  it('相対パスは絶対パスに直し、ルートそのものは伏せる対象に含めない', () => {
    expect(readQaLocalPaths('missing-dir')._unsafeUnwrap().projects).toEqual([
      resolve('missing-dir'),
    ]);
    expect(readQaLocalPaths('/')._unsafeUnwrap().projects).toEqual([]);
  });
});
