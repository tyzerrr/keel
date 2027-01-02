import { execFileSync } from 'node:child_process';
import type * as nodeFs from 'node:fs';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { newInternalError } from '@keel/runtime';
import { errAsync, okAsync, type Result } from 'neverthrow';
import { afterAll, afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import type { ExportedTree, TreeExportError, TreeRemovalError } from './exported-tree.type.ts';
import {
  AbsoluteDirectoryPathSchema,
  DirectoryMarkSchema,
  UserIdSchema,
} from './exported-tree.type.ts';
import { exportCommitTree, removeExportedTree } from './git-export-tree.ts';
import { fetchCommitsIsolated } from './git-fetch-isolated.ts';
import {
  GitCommitIdSchema,
  type IsolatedRepository,
  IsolatedRepositorySchema,
} from './git-fetch-isolated.type.ts';
import { runExec } from './runner.ts';
import {
  CheckResultSchema,
  type DirectoryPath,
  DirectoryPathSchema,
  EnvNameSchema,
  type ExecParams,
  type ExecRunner,
} from './runner.type.ts';

const beforeFsCall = vi.hoisted(() => vi.fn<(name: string, path: unknown) => void>());

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof nodeFs>();
  const observe =
    <TArgs extends readonly unknown[], TResult>(
      name: string,
      action: (...args: TArgs) => TResult,
    ) =>
    (...args: TArgs): TResult => {
      beforeFsCall(name, args[0]);
      return action(...args);
    };
  return {
    ...actual,
    lstatSync: observe('lstatSync', actual.lstatSync),
    readdirSync: observe('readdirSync', actual.readdirSync),
    readlinkSync: observe('readlinkSync', actual.readlinkSync),
    rmdirSync: observe('rmdirSync', actual.rmdirSync),
  };
});

const RETAINED_NOTICE = '（書き出し先を片づけられませんでした。残っていることがあります）';

const testRoot = realpathSync(mkdtempSync(join(tmpdir(), 'keel-export-test-')));

afterAll(() => {
  rmSync(testRoot, { recursive: true, force: true });
});

const createTempDir = (): DirectoryPath =>
  DirectoryPathSchema.parse(mkdtempSync(join(testRoot, 'case-')));

const place = (path: string, content: string): string => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  return path;
};

beforeEach(() => {
  const home = createTempDir();
  const emptyConfig = place(join(home, 'empty-config'), '');
  vi.stubEnv('HOME', home);
  vi.stubEnv('XDG_CONFIG_HOME', undefined);
  vi.stubEnv('GIT_CONFIG_GLOBAL', emptyConfig);
  vi.stubEnv('GIT_CONFIG_SYSTEM', emptyConfig);
});

afterEach(() => {
  beforeFsCall.mockReset();
  vi.unstubAllEnvs();
});

const homePath = (...segments: readonly string[]): string =>
  join(process.env['HOME'] ?? '', ...segments);

const git = (cwd: string, args: readonly string[], input?: Buffer | string): string =>
  execFileSync('git', ['-c', 'user.name=keel', '-c', 'user.email=keel@example.invalid', ...args], {
    cwd,
    encoding: 'utf8',
    ...(input === undefined ? {} : { input }),
  }).trim();

const commitAll = (cwd: string): string => {
  git(cwd, ['add', '-A']);
  git(cwd, ['commit', '-q', '--allow-empty', '-m', 'snapshot']);
  return git(cwd, ['rev-parse', 'HEAD']);
};

const createSource = (format = 'sha1'): DirectoryPath => {
  const source = createTempDir();
  git(source, ['init', '-q', '-b', 'main', `--object-format=${format}`]);
  place(join(source, 'src/a.ts'), 'export const a = 1;\n');
  return source;
};

const fetchRepository = async (
  source: DirectoryPath,
  commits: readonly string[],
): Promise<IsolatedRepository> =>
  (
    await fetchCommitsIsolated({ source, commits, parentDir: createTempDir() }, { exec: runExec })
  )._unsafeUnwrap().repository;

const createEmptyRepository = (): IsolatedRepository => {
  const root = createTempDir();
  return IsolatedRepositorySchema.parse({ root, gitDir: root, homeDir: root });
};

const currentUserId = statSync(testRoot).uid;

const beforeFsCallOn = (
  call: { readonly name: string; readonly path: string; readonly count?: number },
  action: () => void,
): void => {
  const seen: string[] = [];
  beforeFsCall.mockImplementation((name, path) => {
    if (name !== call.name || path !== call.path) {
      return;
    }
    seen.push(name);
    if (seen.length === (call.count ?? 1)) {
      action();
    }
  });
};

const afterGit =
  (step: string, action: () => void): ExecRunner =>
  (params) =>
    runExec(params).map((result) => {
      if (params.args.some((arg) => arg === step)) {
        action();
      }
      return result;
    });

const exportTo = (
  repository: IsolatedRepository,
  commit: string,
  directory: string,
  exec: ExecRunner = runExec,
  userId: number = currentUserId,
) =>
  exportCommitTree(
    {
      repository,
      commit: GitCommitIdSchema.parse(commit),
      directory: DirectoryPathSchema.parse(directory),
    },
    { exec, currentUserId: UserIdSchema.parse(userId) },
  );

const exportSource = async (
  source: DirectoryPath,
  exec: ExecRunner = runExec,
): Promise<{ readonly tree: ExportedTree; readonly commit: string }> => {
  const commit = commitAll(source);
  const repository = await fetchRepository(source, [commit]);
  const directory = join(createTempDir(), 'out');
  return { tree: (await exportTo(repository, commit, directory, exec))._unsafeUnwrap(), commit };
};

const expectRejected = async (
  repository: IsolatedRepository,
  commit: string,
  kind: TreeExportError['kind'],
  exec: ExecRunner = runExec,
): Promise<string> => {
  const parent = createTempDir();
  const error = (await exportTo(repository, commit, join(parent, 'out'), exec))._unsafeUnwrapErr();
  expect(error.kind).toBe(kind);
  expect(error.message).not.toContain(parent);
  expect(error.message).not.toContain(repository.root);
  expect(error.message).not.toContain(RETAINED_NOTICE);
  expect(readdirSync(parent)).toEqual([]);
  return error.message;
};

const listExported = (directory: string, prefix = ''): readonly string[] =>
  readdirSync(join(directory, prefix), { withFileTypes: true })
    .flatMap((entry) => {
      const path = `${prefix}${entry.name}`;
      if (entry.isDirectory()) {
        return listExported(directory, `${path}/`);
      }
      return entry.isSymbolicLink()
        ? [`120000 ${path}`]
        : [`100${(statSync(join(directory, path)).mode & 0o100) === 0 ? '644' : '755'} ${path}`];
    })
    .toSorted();

const expectSameAsCommit = (source: string, commit: string, directory: string): void => {
  const entries = git(source, ['ls-tree', '-r', '-z', commit])
    .split('\0')
    .filter((line) => line !== '')
    .map((line) => /^(\d+) \w+ (\w+)\t(.+)$/s.exec(line)?.slice(1) ?? [])
    .filter(([mode]) => mode !== '160000');
  expect(listExported(directory)).toEqual(
    entries.map(([mode, , path]) => `${mode} ${path}`).toSorted(),
  );
  entries.forEach(([mode, id, path = '']) => {
    const written = join(directory, path);
    const content = mode === '120000' ? Buffer.from(readlinkSync(written)) : readFileSync(written);
    expect(git(source, ['hash-object', '--no-filters', '--stdin'], content), path).toBe(id);
  });
};

describe('exportCommitTree (書き出す中身)', () => {
  it.each(['sha1', 'sha256'])(
    '%s のリポジトリで、中身・実行ビット・リンクをツリーのとおりに書き出し、.git を作らない',
    async (format) => {
      const source = createSource(format);
      chmodSync(place(join(source, 'bin/run.sh'), '#!/bin/sh\n'), 0o755);
      place(join(source, '日本語 と空白.txt'), 'x');
      place(join(source, '.hidden/binary'), '\0\r\n\0');
      symlinkSync('../src/a.ts', join(source, 'bin/link'));
      symlinkSync('src', join(source, 'linked-dir'));
      symlinkSync('日本語 と空白.txt', join(source, ' 日本語のリンク\n'));

      const { tree, commit } = await exportSource(source);
      expectSameAsCommit(source, commit, tree.directory);
      expect(listExported(tree.directory)).toContain('100755 bin/run.sh');
      expect(listExported(tree.directory)).toContain('120000 linked-dir');
      expect(existsSync(join(tree.directory, '.git'))).toBe(false);
    },
  );

  it('ツリーの中の属性ファイルが、改行・文字コード・ID の埋め込みを指定していても、中身を変えない', async () => {
    const source = createSource();
    place(join(source, 'lf.txt'), 'a\nb\n');
    place(join(source, 'crlf.txt'), 'a\r\nb\r\n');
    place(join(source, 'ident.txt'), '$Id$\n');
    place(join(source, 'encoded.txt'), 'é\n');
    git(source, ['add', '-A']);
    place(
      join(source, '.gitattributes'),
      'lf.txt text eol=crlf\ncrlf.txt text\nident.txt ident\nencoded.txt working-tree-encoding=UTF-16LE\n',
    );
    git(source, ['add', '.gitattributes']);
    git(source, ['commit', '-q', '-m', 'attributes']);
    const commit = git(source, ['rev-parse', 'HEAD']);
    const repository = await fetchRepository(source, [commit]);

    const tree = (await exportTo(repository, commit, join(createTempDir(), 'out')))._unsafeUnwrap();
    expect(readFileSync(join(tree.directory, 'lf.txt'), 'utf8')).toBe('a\nb\n');
    expectSameAsCommit(source, commit, tree.directory);
  });

  it('利用者のホームと環境変数に、改行の変換とフィルタの指定があっても、中身を変えない', async () => {
    const source = createSource();
    const marker = homePath('executed');
    const attributes = place(homePath('.config/git/attributes'), '* text eol=crlf filter=evil\n');
    vi.stubEnv('GIT_CONFIG_GLOBAL', undefined);
    place(
      homePath('.gitconfig'),
      `[core]\n\tautocrlf = true\n\tattributesFile = ${attributes}\n[filter "evil"]\n\tsmudge = touch '${marker}'; cat\n`,
    );
    const env = {
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'core.autocrlf',
      GIT_CONFIG_VALUE_0: 'true',
      GIT_ATTR_SOURCE: 'HEAD',
    };
    const commit = commitAll(source);
    const repository = await fetchRepository(source, [commit]);
    Object.entries(env).forEach(([name, value]) => {
      vi.stubEnv(name, value);
    });
    const passEnv = Object.keys(env).map((name) => EnvNameSchema.parse(name));
    rmSync(marker, { force: true });

    const tree = (
      await exportTo(repository, commit, join(createTempDir(), 'out'), (params) =>
        runExec({ ...params, passEnv }),
      )
    )._unsafeUnwrap();
    expect(readFileSync(join(tree.directory, 'src/a.ts'), 'utf8')).toBe('export const a = 1;\n');
    expect(existsSync(marker)).toBe(false);
  });

  it('サブモジュールの項目は、空のディレクトリだけを作り、中身を取りに行かない', async () => {
    const source = createSource();
    place(
      join(source, '.gitmodules'),
      `[submodule "sub"]\n\tpath = sub\n\turl = file://${source}\n`,
    );
    git(source, ['add', '-A']);
    git(source, ['update-index', '--add', '--cacheinfo', `160000,${'a'.repeat(40)},sub`]);
    git(source, ['commit', '-q', '-m', 'submodule']);
    const commit = git(source, ['rev-parse', 'HEAD']);
    const repository = await fetchRepository(source, [commit]);

    const tree = (await exportTo(repository, commit, join(createTempDir(), 'out')))._unsafeUnwrap();
    expect(readdirSync(join(tree.directory, 'sub'))).toEqual([]);
    expectSameAsCommit(source, commit, tree.directory);
  });

  it('1 つのリポジトリから、2 つのコミットを同時に、別の場所へ書き出せる', async () => {
    const source = createSource();
    const first = commitAll(source);
    place(join(source, 'src/a.ts'), 'export const a = 2;\n');
    place(join(source, 'src/b.ts'), 'export const b = 1;\n');
    const second = commitAll(source);
    const repository = await fetchRepository(source, [first, second]);
    const parent = createTempDir();

    const trees = await Promise.all([
      exportTo(repository, first, join(parent, 'first')),
      exportTo(repository, second, join(parent, 'second')),
    ]);
    expect(trees.map((tree) => tree._unsafeUnwrap().directory)).toEqual([
      join(parent, 'first'),
      join(parent, 'second'),
    ]);
    expectSameAsCommit(source, first, join(parent, 'first'));
    expectSameAsCommit(source, second, join(parent, 'second'));
  });
});

describe('exportCommitTree (信用できないツリー)', () => {
  const writeTree = (gitDir: string, entries: readonly (readonly [string, string, string])[]) =>
    git(
      gitDir,
      ['hash-object', '-t', 'tree', '-w', '--literally', '--stdin'],
      Buffer.concat(
        entries.flatMap(([mode, name, id]) => [
          Buffer.from(`${mode} ${name}\0`),
          Buffer.from(id, 'hex'),
        ]),
      ),
    );

  const writeBlob = (gitDir: string, content: string): string =>
    git(gitDir, ['hash-object', '-w', '--stdin'], content);

  const createRepository = async (): Promise<IsolatedRepository> => {
    const source = createSource();
    return fetchRepository(source, [commitAll(source)]);
  };

  it.each([
    { name: '.git という名前のディレクトリ', mode: '40000', path: '.git' },
    { name: '綴りの違う .GIT', mode: '40000', path: '.GIT' },
    { name: '.git という名前のファイル', mode: '100644', path: '.git' },
    { name: '.. という名前のディレクトリ', mode: '40000', path: '..' },
    { name: '.. を含む名前', mode: '100644', path: '../escaped' },
    { name: '/ で始まる名前', mode: '100644', path: '/escaped' },
  ])('$name があると断り、書き出し先の外にも中にも何も残さない', async ({ mode, path }) => {
    const repository = await createRepository();
    const blob = writeBlob(repository.gitDir, 'escaped\n');
    const id = mode === '40000' ? writeTree(repository.gitDir, [['100644', 'f', blob]]) : blob;
    const tree = writeTree(repository.gitDir, [[mode, path, id]]);
    const commit = git(repository.gitDir, ['commit-tree', '-m', 'hostile', tree]);

    expect(await expectRejected(repository, commit, 'TreeRejected')).toContain('invalid path');
  });

  it.each([
    { name: '隣の場所', target: '../../outside' },
    { name: '絶対パス', target: null },
    { name: '無い場所', target: 'missing' },
    { name: '自分自身', target: 'link' },
    { name: '名前の前が同じだけの隣の場所', target: '../../out-2' },
  ])('行き先が $name のリンクがあると、リンクの名前を示して断る', async ({ target }) => {
    const source = createSource();
    symlinkSync(target ?? createTempDir(), join(source, 'src/link'));
    symlinkSync('a.ts', join(source, 'src/inner'));
    const commit = commitAll(source);
    const repository = await fetchRepository(source, [commit]);
    const parent = createTempDir();
    place(join(parent, 'out-2/file'), 'kept');
    place(join(parent, 'outside/file'), 'kept');

    const error = (await exportTo(repository, commit, join(parent, 'out')))._unsafeUnwrapErr();
    expect(error.kind).toBe('LinkRejected');
    expect(error.message).toContain('src/link');
    expect(error.message).not.toContain('src/inner');
    expect(error.message).not.toContain(parent);
    expect(readdirSync(parent).toSorted()).toEqual(['out-2', 'outside']);
    expect(readdirSync(join(parent, 'outside'))).toEqual(['file']);
  });

  it.each([
    { name: '途中に NUL があり、その前が中のファイル', content: 'src/a.ts\0ignored' },
    { name: '途中に NUL があり、その前が外の場所', content: '../../outside\0ignored' },
    { name: 'NUL で始まる', content: '\0src/a.ts' },
    { name: '空', content: '' },
  ])('行き先が $name のリンクは、切り詰めて書き出さずに断る', async ({ content }) => {
    const repository = await createRepository();
    const source = writeTree(repository.gitDir, [
      ['100644', 'a.ts', writeBlob(repository.gitDir, 'x\n')],
    ]);
    const root = writeTree(repository.gitDir, [
      ['120000', 'link', writeBlob(repository.gitDir, content)],
      ['40000', 'src', source],
    ]);
    const commit = git(repository.gitDir, ['commit-tree', '-m', 'truncated', root]);
    const parent = createTempDir();

    const error = (await exportTo(repository, commit, join(parent, 'out')))._unsafeUnwrapErr();
    expect(['LinkRejected', 'TreeRejected']).toContain(error.kind);
    expect(error.message).toContain('link');
    expect(readdirSync(parent)).toEqual([]);
  });

  it('書き出した後に、行き先が別の中のファイルに替わったリンクは、その名前だけを示して断る', async () => {
    const source = createSource();
    symlinkSync('a.ts', join(source, 'src/kept'));
    symlinkSync('a.ts', join(source, 'src/changed'));
    const commit = commitAll(source);
    const repository = await fetchRepository(source, [commit]);
    const directory = join(createTempDir(), 'out');
    const exec = afterGit('checkout-index', () => {
      rmSync(join(directory, 'src/changed'));
      symlinkSync('./a.ts', join(directory, 'src/changed'));
    });

    const error = (await exportTo(repository, commit, directory, exec))._unsafeUnwrapErr();
    expect(error.kind).toBe('LinkRejected');
    expect(error.message).toContain('"src/changed"');
    expect(error.message).not.toContain('src/kept');
    expect(existsSync(directory)).toBe(false);
  });

  it('書き出した後に、中身と同じ文字列を行き先にしたリンクへ替わったファイルは断る', async () => {
    const source = createSource();
    place(join(source, 'pointer'), 'src/a.ts');
    const commit = commitAll(source);
    const repository = await fetchRepository(source, [commit]);
    const directory = join(createTempDir(), 'out');
    const exec = afterGit('checkout-index', () => {
      rmSync(join(directory, 'pointer'));
      symlinkSync('src/a.ts', join(directory, 'pointer'));
    });

    const error = (await exportTo(repository, commit, directory, exec))._unsafeUnwrapErr();
    expect(error.kind).toBe('LinkRejected');
    expect(error.message).toContain('"pointer"');
  });

  it('確かめている間にファイルへ替わり、行き先を読めないリンクは断る', async () => {
    const source = createSource();
    symlinkSync('a.ts', join(source, 'src/link'));
    const commit = commitAll(source);
    const repository = await fetchRepository(source, [commit]);
    const directory = join(createTempDir(), 'out');
    const link = join(directory, 'src/link');
    beforeFsCallOn({ name: 'readlinkSync', path: link }, () => {
      rmSync(link);
      place(link, 'a.ts');
    });

    const error = (await exportTo(repository, commit, directory))._unsafeUnwrapErr();
    expect(error.kind).toBe('LinkRejected');
    expect(error.message).toContain('"src/link"');
  });

  it('別のリンクを通ると外へ出るリンクは、文字の上では中に見えても断る', async () => {
    const source = createSource();
    mkdirSync(join(source, 'deep/er'), { recursive: true });
    symlinkSync('../..', join(source, 'deep/er/root'));
    symlinkSync('deep/er/root/..', join(source, 'escape'));
    const commit = commitAll(source);
    const repository = await fetchRepository(source, [commit]);

    const message = await expectRejected(repository, commit, 'LinkRejected');
    expect(message).toContain('escape');
    expect(message).not.toContain('deep/er/root');
  });

  it('書き出し先そのものを指して輪になるリンクが何本あっても、中に入らずに通す', async () => {
    const source = createSource();
    ['one', 'two', 'three'].forEach((name) => {
      symlinkSync('..', join(source, 'src', name));
    });
    const { tree, commit } = await exportSource(source);
    expectSameAsCommit(source, commit, tree.directory);
  });

  it('外を指すリンクと、綴りだけが違う名前のディレクトリがあっても、外へ書かない', async () => {
    const repository = await createRepository();
    const link = writeBlob(repository.gitDir, '../outside');
    const blob = writeBlob(repository.gitDir, 'escaped\n');
    const inner = writeTree(repository.gitDir, [['100644', 'f', blob]]);
    const tree = writeTree(repository.gitDir, [
      ['120000', 'A', link],
      ['40000', 'a', inner],
    ]);
    const commit = git(repository.gitDir, ['commit-tree', '-m', 'collision', tree]);
    const parent = createTempDir();
    mkdirSync(join(parent, 'outside'));

    const error = (await exportTo(repository, commit, join(parent, 'out')))._unsafeUnwrapErr();
    expect(error.kind).toBe('TreeRejected');
    expect(readdirSync(parent)).toEqual(['outside']);
    expect(readdirSync(join(parent, 'outside'))).toEqual([]);
  });

  it.each([
    { name: '大文字と小文字', first: 'A', second: 'a' },
    { name: '合成済みと分解済みの文字', first: 'e\u0301', second: '\u00e9' },
    { name: '畳むと 2 文字になる文字', first: 'SS', second: '\u1e9e' },
    { name: '重ねた印の順番', first: '\u03b1\u0301\u0345', second: '\u03b1\u0345\u0301' },
    { name: '語の終わりの形', first: '\u03c2', second: '\u03c3' },
  ])(
    '$name だけが違うディレクトリは、1 つに混ぜずに、両方の名前を示して断る',
    async ({ first, second }) => {
      const repository = await createRepository();
      const blob = writeBlob(repository.gitDir, 'x\n');
      const tree = writeTree(repository.gitDir, [
        ['40000', first, writeTree(repository.gitDir, [['100644', 'x', blob]])],
        ['40000', second, writeTree(repository.gitDir, [['100644', 'y', blob]])],
        ['100644', 'zz', blob],
      ]);
      const root = writeTree(repository.gitDir, [['40000', 'deep', tree]]);
      const commit = git(repository.gitDir, ['commit-tree', '-m', 'collision', root]);
      const message = await expectRejected(repository, commit, 'TreeRejected');
      expect(message).toContain(`"deep/${first}"`);
      expect(message).toContain(`"deep/${second}"`);
      expect(message).not.toContain('zz');
    },
  );

  it.each([
    { name: '空白で始まる', first: ' A', second: ' a' },
    { name: 'タブで始まる', first: '\tA', second: '\ta' },
    { name: '改行で始まる', first: '\nA', second: '\na' },
    { name: '空白で終わる', first: '\u{1f600}A ', second: '\u{1f600}a ' },
    { name: '空白で始まって改行で終わる', first: ' A\n', second: ' a\n' },
  ])(
    '$name名前が、いちばん上で綴りだけが違っても、空白を落とさずに両方を示して断る',
    async ({ first, second }) => {
      const repository = await createRepository();
      const blob = writeBlob(repository.gitDir, 'x\n');
      const root = writeTree(repository.gitDir, [
        ['40000', first, writeTree(repository.gitDir, [['100644', 'x', blob]])],
        ['40000', second, writeTree(repository.gitDir, [['100644', 'y', blob]])],
      ]);
      const commit = git(repository.gitDir, ['commit-tree', '-m', 'collision', root]);
      const message = await expectRejected(repository, commit, 'TreeRejected');
      expect(message).toContain(JSON.stringify(first));
      expect(message).toContain(JSON.stringify(second));
    },
  );

  it('前後の空白だけが違う名前と、空白だけの名前は、断らずにそのまま書き出す', async () => {
    const source = createSource();
    [' ', '\n', '\t', ' a', 'a', '\u{1f600}', '\u{1f600} '].forEach((name) => {
      place(join(source, name, 'x'), name);
    });
    const { tree, commit } = await exportSource(source);
    expectSameAsCommit(source, commit, tree.directory);
  });

  it('別のディレクトリにある、綴りだけが違う名前は断らない', async () => {
    const source = createSource();
    place(join(source, 'one/A'), 'x');
    place(join(source, 'two/a'), 'x');
    const { tree, commit } = await exportSource(source);
    expectSameAsCommit(source, commit, tree.directory);
  });

  it('断るリンクが多くても、名前に改行があっても、文面を短い 1 行に収める', async () => {
    const source = createSource();
    Array.from({ length: 30 }, (_, index) => index).forEach((index) => {
      symlinkSync('/', join(source, `@link\n${index}-${'x'.repeat(200)}`));
    });
    const commit = commitAll(source);
    const message = await expectRejected(
      await fetchRepository(source, [commit]),
      commit,
      'LinkRejected',
    );
    expect(message).toContain('ほか 10 件');
    expect(message).not.toContain('\n');
    expect(message.length).toBeLessThan(3_000);
  });

  it('リポジトリに無いコミットと、コミットではない ID は断る', async () => {
    const repository = await createRepository();
    const tree = writeTree(repository.gitDir, []);
    await expectRejected(repository, 'a'.repeat(40), 'TreeRejected');
    await expectRejected(repository, tree, 'TreeRejected');
  });
});

describe('exportCommitTree (書き出し先)', () => {
  const prepare = async () => {
    const source = createSource();
    const commit = commitAll(source);
    return { source, commit, repository: await fetchRepository(source, [commit]) };
  };

  const expectDestinationRejected = async (
    directory: string,
    userId: number = currentUserId,
  ): Promise<string> => {
    const exec = vi.fn<ExecRunner>(runExec);
    const error = (
      await exportTo(createEmptyRepository(), 'a'.repeat(40), directory, exec, userId)
    )._unsafeUnwrapErr();
    expect(error.kind).toBe('DestinationRejected');
    expect(error.message).not.toContain(directory);
    expect(exec).not.toHaveBeenCalled();
    return error.message;
  };

  it('無ければ、新しいファイルの権限を絞らない設定でも、ほかの利用者が読めない場所を作る', async () => {
    const previous = process.umask(0);
    const exported = await exportSource(createSource()).finally(() => process.umask(previous));
    expect(statSync(exported.tree.directory).mode & 0o777).toBe(0o700);
  });

  it('既にある空の場所を使い、ほかの利用者が読めないようにする。途中のリンクは解いて返す', async () => {
    const { source, commit, repository } = await prepare();
    const parent = createTempDir();
    mkdirSync(join(parent, 'out'), { mode: 0o755 });
    const alias = join(createTempDir(), 'alias');
    symlinkSync(parent, alias);

    const tree = (await exportTo(repository, commit, join(alias, 'out/')))._unsafeUnwrap();
    expect(tree.directory).toBe(join(parent, 'out'));
    expect(statSync(tree.directory).mode & 0o777).toBe(0o700);
    expectSameAsCommit(source, commit, tree.directory);
  });

  it('相対パスは断る', async () => {
    expect(await expectDestinationRejected('relative-destination')).toContain('絶対パス');
  });

  it('空でない場所は断り、中のものを残す', async () => {
    const directory = createTempDir();
    place(join(directory, '.kept'), 'kept');
    expect(await expectDestinationRejected(directory)).toContain('空');
    expect(readFileSync(join(directory, '.kept'), 'utf8')).toBe('kept');
  });

  it.each(['', '/', '/.'])(
    '空の場所を指すリンクは、末尾が「%s」でも断り、先に書かない',
    async (suffix) => {
      const target = createTempDir();
      const link = join(createTempDir(), 'link');
      symlinkSync(target, link);
      expect(await expectDestinationRejected(`${link}${suffix}`)).toContain('ディレクトリ');
      expect(readdirSync(target)).toEqual([]);
    },
  );

  it('ファイルは断る', async () => {
    const file = place(join(createTempDir(), 'file'), 'kept');
    expect(await expectDestinationRejected(file)).toContain('ディレクトリ');
    expect(readFileSync(file, 'utf8')).toBe('kept');
  });

  it.each([0o720, 0o702, 0o1777])('ほかの利用者が書ける場所（%o）は、空でも断る', async (mode) => {
    const directory = createTempDir();
    chmodSync(directory, mode);
    expect(await expectDestinationRejected(directory)).toContain('ほかの利用者');
  });

  it('ほかの利用者の持ちものは、上の階層が管理者のものでも断る', async () => {
    expect(await expectDestinationRejected('/usr', 1)).toContain('ほかの利用者の持ちもの');
  });

  it('上の階層の持ち主が、管理者でも自分でもなければ、作らずに断る', async () => {
    const parent = createTempDir();
    const message = await expectDestinationRejected(join(parent, 'out'), currentUserId + 1);
    expect(message).toContain('1 つ上の階層がほかの利用者の持ちもの');
    expect(readdirSync(parent)).toEqual([]);
  });

  it.each([0o720, 0o702])(
    '上の階層をほかの利用者が書ける（%o）なら、作らずに断る',
    async (mode) => {
      const top = createTempDir();
      mkdirSync(join(top, 'middle'));
      chmodSync(top, mode);
      expect(await expectDestinationRejected(join(top, 'middle/out'))).toContain('2 つ上');
      expect(readdirSync(join(top, 'middle'))).toEqual([]);
    },
  );

  it('上の階層が、自分のものしか消せない共有の場所なら使える', async () => {
    const { repository, commit } = await prepare();
    const shared = createTempDir();
    chmodSync(shared, 0o1777);
    const tree = (await exportTo(repository, commit, join(shared, 'out')))._unsafeUnwrap();
    expect(tree.directory).toBe(join(shared, 'out'));
  });

  it.each([
    '.git',
    '.npmrc',
    'jsconfig.json',
    'node_modules',
    'package.json',
    'pnpm-workspace.yaml',
    'tsconfig.json',
  ])('上の階層に %s があると、名前と何階層上かを示して断る', async (name) => {
    const top = createTempDir();
    mkdirSync(join(top, 'middle'));
    symlinkSync('missing', join(top, name));
    const message = await expectDestinationRejected(join(top, 'middle/out'));
    expect(message).toContain(`2 つ上の階層に ${name}`);
    expect(readdirSync(join(top, 'middle'))).toEqual([]);
  });

  it('上の階層が無ければ、作らずに WorkspaceFailed で止める', async () => {
    const parent = createTempDir();
    const error = (
      await exportTo(createEmptyRepository(), 'a'.repeat(40), join(parent, 'missing/out'))
    )._unsafeUnwrapErr();
    expect(error.kind).toBe('WorkspaceFailed');
    expect(error.message).not.toContain(parent);
    expect(readdirSync(parent)).toEqual([]);
  });
});

describe('exportCommitTree (失敗した後の片づけ)', () => {
  const prepareRejectedLink = async () => {
    const source = createSource();
    symlinkSync('/', join(source, 'link'));
    const commit = commitAll(source);
    return { commit, repository: await fetchRepository(source, [commit]) };
  };

  const prepareCollision = async () => {
    const { repository } = await prepareRejectedLink();
    const { gitDir } = repository;
    const blob = git(gitDir, ['hash-object', '-w', '--stdin'], 'x\n');
    const root = git(gitDir, ['mktree'], `100644 blob ${blob}\tA\n100644 blob ${blob}\ta\n`);
    return { commit: git(gitDir, ['commit-tree', '-m', 'collision', root]), repository };
  };

  const createDestination = () => {
    const parent = createTempDir();
    const directory = join(parent, 'out');
    return { parent, directory, moved: join(parent, 'moved') };
  };

  it.skipIf(currentUserId === 0)(
    '書き出し先を消せない場所では、元の失敗に、残っていることがあると書き足す',
    async () => {
      const { commit, repository } = await prepareRejectedLink();
      const exportUnder = async (mode: number) => {
        const { parent, directory } = createDestination();
        mkdirSync(directory, { mode: 0o700 });
        chmodSync(parent, mode);
        const exported = await Promise.resolve(exportTo(repository, commit, directory)).finally(
          () => chmodSync(parent, 0o700),
        );
        return { parent, directory, error: exported._unsafeUnwrapErr() };
      };
      const removed = await exportUnder(0o700);
      const retained = await exportUnder(0o500);

      expect(removed.error.kind).toBe('LinkRejected');
      expect(removed.error.message).not.toContain(RETAINED_NOTICE);
      expect(existsSync(removed.directory)).toBe(false);
      expect(retained.error).toEqual({
        kind: 'LinkRejected',
        message: `${removed.error.message}${RETAINED_NOTICE}`,
      });
      expect(retained.error.message).not.toContain(retained.parent);
      expect(retained.error.message).not.toContain('\n');
      expect(existsSync(retained.directory)).toBe(true);
    },
  );

  const swapDirectory = (directory: string, moved: string): void => {
    renameSync(directory, moved);
    place(join(directory, 'kept'), 'kept');
  };

  it('リンクを断った後、片づける前に別の場所へ替わったら、消さずに、そう書き足す', async () => {
    const { commit, repository } = await prepareRejectedLink();
    const { directory, moved } = createDestination();
    const exec = afterGit('checkout-index', () => {
      beforeFsCallOn({ name: 'lstatSync', path: directory, count: 2 }, () =>
        swapDirectory(directory, moved),
      );
    });
    const error = (await exportTo(repository, commit, directory, exec))._unsafeUnwrapErr();
    expect(error.kind).toBe('LinkRejected');
    expect(error.message).toContain('"link"');
    expect(error.message.endsWith(RETAINED_NOTICE)).toBe(true);
    expect(readdirSync(directory)).toEqual(['kept']);
    expect(existsSync(join(moved, 'src/a.ts'))).toBe(true);
  });

  it('ツリーを断った後、片づける前に別の場所へ替わったら、消さずに、そう書き足す', async () => {
    const { commit, repository } = await prepareCollision();
    const { directory, moved } = createDestination();
    const exec = afterGit('ls-tree', () => {
      beforeFsCallOn({ name: 'lstatSync', path: directory, count: 2 }, () =>
        swapDirectory(directory, moved),
      );
    });
    const error = (await exportTo(repository, commit, directory, exec))._unsafeUnwrapErr();
    expect(error.kind).toBe('TreeRejected');
    expect(error.message.endsWith(RETAINED_NOTICE)).toBe(true);
    expect(readdirSync(directory)).toEqual(['kept']);
    expect(existsSync(moved)).toBe(true);
  });

  it.skipIf(currentUserId === 0)(
    '作った書き出し先を使えずに失敗したら、作ったものを消し、次の書き出しを妨げない',
    async () => {
      const source = createSource();
      const commit = commitAll(source);
      const repository = await fetchRepository(source, [commit]);
      const { parent, directory } = createDestination();
      const previous = process.umask(0o700);
      const failed = await Promise.resolve(exportTo(repository, commit, directory)).finally(() =>
        process.umask(previous),
      );
      const error = failed._unsafeUnwrapErr();
      expect(error.kind).toBe('WorkspaceFailed');
      expect(error.message).not.toContain(RETAINED_NOTICE);
      expect(error.message).not.toContain(parent);
      expect(readdirSync(parent)).toEqual([]);

      const tree = (await exportTo(repository, commit, directory))._unsafeUnwrap();
      expectSameAsCommit(source, commit, tree.directory);
    },
  );

  it.skipIf(currentUserId === 0)('前からある書き出し先は、使えずに失敗しても消さない', async () => {
    const { directory } = createDestination();
    mkdirSync(directory, { mode: 0 });
    const exported = await Promise.resolve(
      exportTo(createEmptyRepository(), 'a'.repeat(40), directory),
    ).finally(() => chmodSync(directory, 0o700));
    const error = exported._unsafeUnwrapErr();
    expect(error.kind).toBe('WorkspaceFailed');
    expect(error.message).not.toContain(RETAINED_NOTICE);
    expect(existsSync(directory)).toBe(true);
  });

  const exportWithFailingClaim = async (directory: string, change: () => void) => {
    beforeFsCallOn({ name: 'readdirSync', path: directory }, () => {
      change();
      throw Object.assign(new Error(directory), { code: 'EACCES' });
    });
    const exported = await exportTo(createEmptyRepository(), 'a'.repeat(40), directory);
    const error = exported._unsafeUnwrapErr();
    expect(error.kind).toBe('WorkspaceFailed');
    expect(error.message).toContain('EACCES');
    expect(error.message).not.toContain(directory);
    return error.message;
  };

  const expectNoRemoval = (): void => {
    expect(beforeFsCall).not.toHaveBeenCalledWith('rmdirSync', expect.anything());
  };

  it('作った書き出し先が空の別のディレクトリに替わっていたら、消さずに、そう書き足す', async () => {
    const { parent, directory, moved } = createDestination();
    const message = await exportWithFailingClaim(directory, () => {
      renameSync(directory, moved);
      mkdirSync(directory);
    });
    expect(message.endsWith(RETAINED_NOTICE)).toBe(true);
    expectNoRemoval();
    expect(readdirSync(parent).toSorted()).toEqual(['moved', 'out']);
  });

  it('作った書き出し先がもう無ければ、片づけたことにせず、そう書き足す', async () => {
    const { parent, directory, moved } = createDestination();
    const message = await exportWithFailingClaim(directory, () => renameSync(directory, moved));
    expect(message.endsWith(RETAINED_NOTICE)).toBe(true);
    expect(readdirSync(parent)).toEqual(['moved']);
  });

  it('作った書き出し先に何か入っていたら、中身ごとは消さずに、そう書き足す', async () => {
    const { directory } = createDestination();
    const message = await exportWithFailingClaim(directory, () => {
      place(join(directory, 'kept'), 'kept');
    });
    expect(message.endsWith(RETAINED_NOTICE)).toBe(true);
    expect(readFileSync(join(directory, 'kept'), 'utf8')).toBe('kept');
  });

  it('作った直後にリンクへ替わった書き出し先は、リンクも先も消さずに、そう書き足す', async () => {
    const { directory, moved } = createDestination();
    beforeFsCallOn({ name: 'lstatSync', path: directory, count: 2 }, () => {
      renameSync(directory, moved);
      symlinkSync(moved, directory);
    });
    const exported = await exportTo(createEmptyRepository(), 'a'.repeat(40), directory);
    const error = exported._unsafeUnwrapErr();
    expect(error.kind).toBe('DestinationRejected');
    expect(error.message.endsWith(RETAINED_NOTICE)).toBe(true);
    expectNoRemoval();
    expect(readlinkSync(directory)).toBe(moved);
    expect(readdirSync(moved)).toEqual([]);
  });
});

describe('exportCommitTree (書き出している間の差し替え)', () => {
  const exportWhileSwapping = async (timing: 'before' | 'after', kind: 'link' | 'directory') => {
    const source = createSource();
    const commit = commitAll(source);
    const repository = await fetchRepository(source, [commit]);
    const parent = createTempDir();
    const directory = join(parent, 'out');
    const outside = join(parent, 'outside');
    mkdirSync(outside);
    const swap = (): void => {
      renameSync(directory, join(parent, 'moved'));
      if (kind === 'link') {
        symlinkSync(outside, directory);
      } else {
        mkdirSync(directory);
      }
    };
    const exec: ExecRunner = (params) => {
      if (!params.args.some((arg) => arg === 'checkout-index')) {
        return runExec(params);
      }
      if (timing === 'before') {
        swap();
        return runExec(params);
      }
      return runExec(params).map((result) => {
        swap();
        return result;
      });
    };
    const exported = await exportTo(repository, commit, directory, exec);
    return { exported, outside, directory };
  };

  it.each([
    { timing: 'before' as const, kind: 'link' as const },
    { timing: 'before' as const, kind: 'directory' as const },
    { timing: 'after' as const, kind: 'link' as const },
    { timing: 'after' as const, kind: 'directory' as const },
  ])(
    '書く $timing に $kind へ替わったら、替わった先には書かず、消さず、失敗にする',
    async ({ timing, kind }) => {
      const { exported, outside, directory } = await exportWhileSwapping(timing, kind);
      expect(readdirSync(outside)).toEqual([]);
      expect(readdirSync(directory)).toEqual([]);
      const error = exported._unsafeUnwrapErr();
      expect(error.kind).toBe('WorkspaceFailed');
      expect(error.message).toBe(
        `書き出している間に、書き出し先が別のものに替わりました${RETAINED_NOTICE}`,
      );
    },
  );
});

describe('exportCommitTree (Git の失敗)', () => {
  it('Git が別の場所で始まったら、その後で元に戻っていても、何も書かずに GitUnavailable で止める', async () => {
    const source = createSource();
    const commit = commitAll(source);
    const repository = await fetchRepository(source, [commit]);
    const parent = createTempDir();
    const directory = join(parent, 'out');
    const moved = join(parent, 'moved');
    const other = join(parent, 'other');
    mkdirSync(other);
    const exec: ExecRunner = (params) => {
      renameSync(directory, moved);
      renameSync(other, directory);
      return runExec(params).map((result) => {
        renameSync(directory, other);
        renameSync(moved, directory);
        return result;
      });
    };
    const error = (await exportTo(repository, commit, directory, exec))._unsafeUnwrapErr();
    expect(error.kind).toBe('GitUnavailable');
    expect(readdirSync(parent)).toEqual(['other']);
    expect(readdirSync(other)).toEqual([]);
  });

  const failAt =
    (step: string, exitCode: number): ExecRunner =>
    (params) => {
      const isFailing = params.args.some((arg) => arg === step);
      return okAsync(
        CheckResultSchema.parse({
          status: isFailing ? 'failed' : 'passed',
          ok: !isFailing,
          name: 'git',
          durationMs: 1,
          exitCode: isFailing ? exitCode : 0,
          stdout: '',
          stderr: `fatal: ${params.cwd} ${params.args.join(' ')}\n@everyone`,
        }),
      );
    };

  it.each(
    ['read-tree', 'ls-tree', 'checkout-index'].flatMap((step) =>
      [
        { exitCode: 1, kind: 'TreeRejected' as const },
        { exitCode: 126, kind: 'TreeRejected' as const },
        { exitCode: 128, kind: 'TreeRejected' as const },
        ...[124, 127, 130, 137, 143].map((exitCode) => ({
          exitCode,
          kind: 'GitUnavailable' as const,
        })),
      ].map((failure) => ({ step, ...failure })),
    ),
  )(
    'git $step が終了コード $exitCode で失敗したら、$kind で止め、パスを文面に出さず、何も残さない',
    async ({ step, exitCode, kind }) => {
      const exec = failAt(step, exitCode);
      const message = await expectRejected(createEmptyRepository(), 'a'.repeat(40), kind, exec);
      expect(message).toContain(`git ${step} が失敗しました (exit ${exitCode})`);
      expect(message).not.toContain('\n');
    },
  );

  it.each([
    { name: 'モードの桁が足りない', entry: `10064 blob ${'a'.repeat(40)}\tx` },
    { name: 'モードの桁が多い', entry: `1006440 blob ${'a'.repeat(40)}\tx` },
    { name: 'モードに 8 進数ではない桁がある', entry: `100648 blob ${'a'.repeat(40)}\tx` },
    { name: 'ID の桁が足りない', entry: `100644 blob ${'a'.repeat(39)}\tx` },
    { name: 'ID の桁が多い', entry: `100644 blob ${'a'.repeat(65)}\tx` },
    { name: '名前が空', entry: `100644 blob ${'a'.repeat(40)}\t` },
    { name: '名前との区切りが無い', entry: `100644 blob ${'a'.repeat(40)}` },
  ])('ls-tree の項目が読めなければ（$name）、ファイルを書く前に断る', async ({ entry }) => {
    const steps: string[] = [];
    const exec: ExecRunner = (params) => {
      steps.push(...params.args.filter((arg) => arg === 'ls-tree' || arg === 'checkout-index'));
      return okAsync(
        CheckResultSchema.parse({
          status: 'passed',
          ok: true,
          name: 'git',
          durationMs: 1,
          exitCode: 0,
          stdout: steps.length === 0 ? '' : `100644 blob ${'b'.repeat(40)}\tfirst\0${entry}\0`,
          stderr: '',
        }),
      );
    };
    expect(
      await expectRejected(createEmptyRepository(), 'a'.repeat(40), 'TreeRejected', exec),
    ).toContain('読み取れません');
    expect(steps).toEqual(['ls-tree']);
  });

  it.each([1, 124, 126, 127, 128, 130, 137, 143])(
    '終了コード %d を環境の失敗とみなすかどうかは、取り寄せと同じ',
    async (exitCode) => {
      const failFetch: ExecRunner = (params) =>
        params.args.some((arg) => arg === 'init')
          ? failAt('init', exitCode)(params)
          : runExec(params);
      const fetched = await fetchCommitsIsolated(
        { source: createTempDir(), commits: ['a'.repeat(40)], parentDir: createTempDir() },
        { exec: failFetch },
      );
      const exported = await exportTo(
        createEmptyRepository(),
        'a'.repeat(40),
        join(createTempDir(), 'out'),
        failAt('read-tree', exitCode),
      );
      expect(exported._unsafeUnwrapErr().kind === 'GitUnavailable').toBe(
        fetched._unsafeUnwrapErr().kind === 'GitUnavailable',
      );
    },
  );

  it('書き出した場所の型は、絶対パスだけを受け取る', () => {
    expect(AbsoluteDirectoryPathSchema.safeParse('out').success).toBe(false);
    expect(AbsoluteDirectoryPathSchema.safeParse('/out').success).toBe(true);
    expectTypeOf<DirectoryPath>().not.toExtend<ExportedTree['directory']>();
  });

  it('起こる種類だけを、関数ごとのエラーの型にする', () => {
    expectTypeOf<TreeExportError['kind']>().toEqualTypeOf<
      'DestinationRejected' | 'WorkspaceFailed' | 'GitUnavailable' | 'TreeRejected' | 'LinkRejected'
    >();
    expectTypeOf(removeExportedTree).returns.toEqualTypeOf<Result<void, TreeRemovalError>>();
    expectTypeOf<TreeRemovalError['kind']>().toEqualTypeOf<'WorkspaceFailed' | 'RemovalRejected'>();
  });

  it('git を起動する口が失敗したら GitUnavailable で止め、何も残さない', async () => {
    const exec: ExecRunner = () => errAsync(newInternalError(new Error('broken runner')));
    expect(
      await expectRejected(createEmptyRepository(), 'a'.repeat(40), 'GitUnavailable', exec),
    ).toContain('broken runner');
  });

  it('どの Git も、1 本目と同じ切り離した環境で動かす', async () => {
    const calls: ExecParams[] = [];
    await exportSource(createSource(), (params) => {
      calls.push(params);
      return runExec(params);
    });
    expect(calls).toHaveLength(3);
    calls.forEach((call) => {
      expect([...call.args]).toEqual(
        expect.arrayContaining([
          'GIT_CONFIG_GLOBAL=/dev/null',
          'GIT_CONFIG_NOSYSTEM=1',
          'GIT_ATTR_NOSYSTEM=1',
        ]),
      );
    });
  });
});

describe('removeExportedTree (片づけ)', () => {
  it('書き出した場所を、後から増えたものごと消し、中のリンクの先は残す', async () => {
    const { tree } = await exportSource(createSource());
    const outside = createTempDir();
    place(join(outside, 'kept'), 'kept');
    place(join(tree.directory, 'node_modules/x/index.js'), '');
    symlinkSync(outside, join(tree.directory, 'node_modules/linked'));

    expect(removeExportedTree(tree)._unsafeUnwrap()).toBeUndefined();
    expect(readdirSync(dirname(tree.directory))).toEqual([]);
    expect(readdirSync(outside)).toEqual(['kept']);
  });

  it('印は、書き出した場所の装置・番号・作られた時刻で作る', async () => {
    const { tree } = await exportSource(createSource());
    const { dev, ino, birthtimeNs } = statSync(tree.directory, { bigint: true });
    expect(tree.mark).toBe(`${dev}:${ino}:${birthtimeNs}`);
  });

  const expectRefused = (tree: ExportedTree): void => {
    const error = removeExportedTree(tree)._unsafeUnwrapErr();
    expect(error.kind).toBe('RemovalRejected');
    expect(error.message).not.toContain(tree.directory);
  };

  it('同じパスに作り直された別の場所は消さない', async () => {
    const { tree } = await exportSource(createSource());
    rmSync(tree.directory, { recursive: true });
    place(join(tree.directory, 'kept'), 'kept');
    expectRefused(tree);
    expect(readdirSync(tree.directory)).toEqual(['kept']);
  });

  it.each([0, 1, 2])('印の %d 番目の値だけが違う場所も消さない', async (position) => {
    const { tree } = await exportSource(createSource());
    const mark = tree.mark
      .split(':')
      .map((part, index) => (index === position ? String(BigInt(part) + 1n) : part))
      .join(':');
    expectRefused({ ...tree, mark: DirectoryMarkSchema.parse(mark) });
    expect(existsSync(join(tree.directory, 'src/a.ts'))).toBe(true);
  });

  it('書き出した場所がリンクに替わっていたら、リンクも先も消さない', async () => {
    const { tree } = await exportSource(createSource());
    const outside = createTempDir();
    place(join(outside, 'kept'), 'kept');
    rmSync(tree.directory, { recursive: true });
    symlinkSync(outside, tree.directory);
    expectRefused(tree);
    expect(readdirSync(tree.directory)).toEqual(['kept']);
  });

  it('書き出した場所を動かしてリンクに替えても、リンクをたどって消さない', async () => {
    const { tree } = await exportSource(createSource());
    const moved = join(createTempDir(), 'moved');
    execFileSync('mv', [tree.directory, moved]);
    symlinkSync(moved, tree.directory);
    expectRefused(tree);
    expect(existsSync(join(moved, 'src/a.ts'))).toBe(true);
  });

  it('もう無い場所は、消したことにせず断る', async () => {
    const { tree } = await exportSource(createSource());
    removeExportedTree(tree)._unsafeUnwrap();
    expectRefused(tree);
  });
});
