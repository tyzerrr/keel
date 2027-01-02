import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { newInternalError, validateZodSchema } from '@keel/runtime';
import { okAsync } from 'neverthrow';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runConfigCheck } from './lint-config.ts';
import { runLint } from './lint.ts';
import { listPathSpellings } from './lint-config-path-listing.ts';
import { ProjectPathSchema } from './lint-config.type.ts';
import { runExec } from './runner.ts';
import {
  type CheckResult,
  CheckResultSchema,
  DirectoryPathSchema,
  type ExecParams,
  type ExecRunner,
} from './runner.type.ts';

const cliPackageDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const configPackageDir = resolve(cliPackageDir, '../config');

const tempDirs: string[] = [];

const writeFiles = (cwd: string, paths: readonly string[]): void => {
  paths.forEach((path) => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), '');
  });
};

const createProjectAt = (cwd: string, paths: readonly string[]): string => {
  mkdirSync(join(cwd, 'node_modules', '@keel'), { recursive: true });
  symlinkSync(configPackageDir, join(cwd, 'node_modules', '@keel', 'config'), 'dir');
  writeFiles(cwd, paths);
  writeFileSync(join(cwd, 'package.json'), '{ "devDependencies": { "@keel/config": "^0.1.0" } }');
  writeFileSync(join(cwd, '.gitignore'), 'node_modules/\nignored/\n');
  return cwd;
};

const createTempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'keel-lint-path-listing-'));
  tempDirs.push(dir);
  return dir;
};

const git = (cwd: string, ...args: readonly string[]): string =>
  execFileSync('git', [...args], { cwd, encoding: 'utf8' });

const addToIndex = (cwd: string, paths: readonly string[]): void => {
  const blob = git(cwd, 'hash-object', '-w', '--stdin').trim();
  paths.forEach((path) =>
    git(cwd, 'update-index', '--add', '--cacheinfo', `100644,${blob},${path}`),
  );
};

const createRepository = (params: {
  readonly untracked?: readonly string[];
  readonly indexed?: readonly string[];
}): string => {
  const cwd = createProjectAt(createTempDir(), params.untracked ?? []);
  git(cwd, 'init', '-q');
  addToIndex(cwd, params.indexed ?? []);
  return cwd;
};

const createNestedRepository = (cwd: string, paths: readonly string[]): void => {
  writeFiles(cwd, paths);
  git(cwd, 'init', '-q');
};

const newFakeExec =
  (
    calls: ExecParams[],
    listing: { readonly exitCode: number; readonly stdout: string; readonly stderr?: string },
  ): ExecRunner =>
  (params) => {
    calls.push(params);
    const {
      exitCode,
      stdout,
      stderr = '',
    } = params.command === 'git' &&
    (listing.exitCode !== 0 || !params.args.some((arg) => arg === '--stage'))
      ? listing
      : { exitCode: 0, stdout: '' };
    return validateZodSchema(CheckResultSchema, {
      status: exitCode === 0 ? 'passed' : 'failed',
      ok: exitCode === 0,
      name: params.name,
      durationMs: 1,
      exitCode,
      stdout,
      stderr,
    })
      .mapErr(newInternalError)
      .asyncAndThen((result) => okAsync(result));
  };

const check = async (
  cwd: string,
  { fix = true, exec = runExec }: { readonly fix?: boolean; readonly exec?: ExecRunner } = {},
): Promise<CheckResult | undefined> =>
  (await runConfigCheck({ cwd: DirectoryPathSchema.parse(cwd), fix, exec }))._unsafeUnwrap()[0];

const listProblemPaths = (result: CheckResult | undefined): readonly string[] =>
  (result?.stderr ?? 'チェックがありません').split('\n').map((line) => line.split(': ')[0] ?? '');

afterEach(() => {
  vi.unstubAllEnvs();
  tempDirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

describe('Git に入っているパスの綴り', () => {
  it('3 種類を同じ実行でまとめて、パスの順に出す', async () => {
    const cwd = createRepository({
      indexed: [
        'packages/shared/src/z.TS',
        'apps/web/src/a.ts',
        'apps/web/src/A.ts',
        'apps/api/SRC/b.ts',
      ],
    });

    const result = await check(cwd);

    expect(result).toMatchObject({ status: 'failed', ok: false, exitCode: 1 });
    expect(listProblemPaths(result)).toEqual([
      'apps/api/SRC',
      'apps/web/src/A.ts, apps/web/src/a.ts',
      'packages/shared/src/z.TS',
    ]);
  });

  it('まだ git add していないファイルも断り、--fix でも名前を変えない', async () => {
    const cwd = createRepository({
      untracked: ['apps/api/src/bad.TS'],
      indexed: ['apps/api/src/ok.ts'],
    });

    expect(listProblemPaths(await check(cwd))).toEqual(['apps/api/src/bad.TS']);
    expect(readdirSync(join(cwd, 'apps/api/src'))).toEqual(['bad.TS']);
  });

  it('無視しているパスは見ない', async () => {
    const cwd = createRepository({ untracked: ['ignored/SRC/bad.TS'] });

    expect(await check(cwd)).toMatchObject({ ok: true, stderr: '' });
  });

  it('ディスクの綴りではなく、Git に入っている綴りで決める', async () => {
    const cwd = createRepository({ indexed: ['apps/api/src/only-in-index.TS'] });

    expect(listProblemPaths(await check(cwd))).toEqual(['apps/api/src/only-in-index.TS']);
  });

  it('空白・日本語・引用符を含むパスも、そのままの綴りで出す', async () => {
    const path = 'apps/api/src/請求 "書".TS';

    expect(listProblemPaths(await check(createRepository({ indexed: [path] })))).toEqual([path]);
  });

  it('規則に当たらない大文字だけの案件は通す', async () => {
    const cwd = createRepository({
      untracked: ['README.md', 'apps/web/src/shared/Button.tsx'],
      indexed: ['apps/web/src/routes/$invoiceId/index.tsx'],
    });

    expect(await check(cwd)).toMatchObject({ status: 'passed', ok: true, stderr: '' });
  });

  it('リポジトリの下位にある案件では、案件の中のパスだけを、案件からの相対パスで見る', async () => {
    const repository = createTempDir();
    git(repository, 'init', '-q');
    addToIndex(repository, ['other/bad.TS', 'billing/apps/api/src/bad.TS']);
    const cwd = createProjectAt(join(repository, 'billing'), []);

    expect(listProblemPaths(await check(cwd))).toEqual(['apps/api/src/bad.TS']);
  });

  it('案件を指すリンクから実行しても、リンクの先の親にあるリポジトリの一覧を使う', async () => {
    const root = createTempDir();
    const repository = join(root, 'repo');
    mkdirSync(repository);
    git(repository, 'init', '-q');
    createProjectAt(join(repository, 'proj'), []);
    addToIndex(repository, ['proj/apps/a.ts', 'proj/apps/A.ts']);
    symlinkSync(join(repository, 'proj'), join(root, 'link'), 'dir');

    expect(listProblemPaths(await check(join(root, 'link')))).toEqual(['apps/A.ts, apps/a.ts']);
  });

  it('runLint に渡した exec で一覧を取り、その一覧の綴りを config の結果に出す', async () => {
    const cwd = createProjectAt(createTempDir(), []);
    mkdirSync(join(cwd, '.git'));
    const calls: ExecParams[] = [];
    const exec = newFakeExec(calls, { exitCode: 0, stdout: 'H apps/api/src/only-listed.TS\0' });

    const { checks } = (await runLint({ cwd, fix: true }, { exec }))._unsafeUnwrap();

    expect(calls.filter(({ command }) => command === 'git').map(({ args }) => args)).toEqual([
      ['ls-files', '-z', '-t', '--cached', '--others', '--exclude-standard'],
      ['ls-files', '-z', '--stage'],
      [
        '-c',
        'core.ignoreCase=false',
        'ls-files',
        '-z',
        '--stage',
        '--cached',
        '--ignored',
        '--exclude-per-directory=.gitignore',
      ],
    ]);
    expect(listProblemPaths(checks.find(({ name }) => name === 'config'))).toEqual([
      'apps/api/src/only-listed.TS',
    ]);
  });
});

describe('案件の中の、別の Git リポジトリ', () => {
  it('名前も中身も見ず、ふつうのファイルの綴りだけを断る', async () => {
    const cwd = createRepository({ untracked: ['apps/api/src/bad.TS'] });
    createNestedRepository(join(cwd, 'vendor.JS'), ['x.TS']);

    expect(listProblemPaths(await check(cwd))).toEqual(['apps/api/src/bad.TS']);
  });

  it('規則が当たるディレクトリ名の、綴りが違う場所にあっても断らない', async () => {
    const cwd = createRepository({ untracked: ['apps/api/ok.ts'] });
    createNestedRepository(join(cwd, 'apps/api/SRC'), ['a.ts']);

    expect(await check(cwd)).toMatchObject({ status: 'passed', ok: true, stderr: '' });
  });

  it.each([
    ['ファイルと一緒に出れば', 'H apps/api/src/a.ts\0? vendor.JS/\0', ['apps/api/src/a.ts']],
    ['それだけが出ても', '? vendor.JS/\0', []],
  ])('一覧に%s、それを除いた Git の一覧を使う', async (_, stdout, files) => {
    const cwd = createTempDir();
    mkdirSync(join(cwd, '.git'));

    const listed = (
      await listPathSpellings({
        cwd: DirectoryPathSchema.parse(cwd),
        diskFiles: [ProjectPathSchema.parse('vendor.JS/x.TS')],
        exec: newFakeExec([], { exitCode: 0, stdout }),
      })
    )._unsafeUnwrap();

    expect(listed._unsafeUnwrap()).toEqual({ source: 'git', files });
  });

  it('追跡しているファイルのほかに 2 つ在っても、config は通る', async () => {
    const tracked = ['packages/shared/src/ok.ts'];
    const cwd = createRepository({ untracked: tracked, indexed: tracked });
    createNestedRepository(join(cwd, 'vendor.JS'), ['x.TS']);
    createNestedRepository(join(cwd, 'apps/api/SRC'), ['a.ts']);

    expect(await check(cwd)).toMatchObject({ status: 'passed', ok: true, stderr: '' });
  });

  it('一覧にそれだけが出ても、config はディスクの一覧へ切り替えない', async () => {
    const cwd = createProjectAt(createTempDir(), ['apps/api/src/bad.TS']);
    mkdirSync(join(cwd, '.git'));
    const exec = newFakeExec([], { exitCode: 0, stdout: '? vendor.JS/\0' });

    expect(await check(cwd, { exec })).toMatchObject({ status: 'passed', ok: true, stderr: '' });
  });
});

describe('先頭空白を含むファイル名の正規化', () => {
  const listFiles = async (params: {
    readonly untracked?: readonly string[];
    readonly indexed?: readonly string[];
  }): Promise<readonly string[]> => {
    const cwd = createTempDir();
    writeFiles(cwd, params.untracked ?? []);
    git(cwd, 'init', '-q');
    addToIndex(cwd, params.indexed ?? []);
    const listed = (
      await listPathSpellings({
        cwd: DirectoryPathSchema.parse(cwd),
        diskFiles: [],
        exec: runExec,
      })
    )._unsafeUnwrap();
    const { source, files } = listed._unsafeUnwrap();
    expect(source).toBe('git');
    return files;
  };

  it.each([
    ['追跡しているファイル', { indexed: [' first.ts', 'second.ts'] }, [' first.ts', 'second.ts']],
    ['追跡していないファイル', { untracked: [' first.ts', 'z.ts'] }, [' first.ts', 'z.ts']],
    [
      '追跡していないファイルと追跡しているファイルの両方',
      { untracked: [' new.ts'], indexed: [' old.ts'] },
      [' new.ts', ' old.ts'],
    ],
    ['ディレクトリ名', { indexed: [' notes/a.md', 'b.md'] }, [' notes/a.md', 'b.md']],
    ['空白が 2 つ続く名前', { indexed: ['  a.ts'] }, ['  a.ts']],
    ['末尾にも空白がある名前', { indexed: [' a.ts '] }, [' a.ts ']],
    ['改行で始まり、途中にも改行がある名前', { indexed: ['\na\nb.ts'] }, ['\na\nb.ts']],
  ])('%sの空白を、一覧の先頭でも失わずに読み取る', async (_, tree, files) => {
    expect(await listFiles(tree)).toEqual(files);
  });

  it('大文字と小文字だけが違う組を、空白を含む綴りのまま断る', async () => {
    const cwd = createRepository({ indexed: [' notes/A.md', ' notes/a.md'] });
    rmSync(join(cwd, '.gitignore'));
    writeFileSync(join(cwd, '.git/info/exclude'), '/node_modules/\n/package.json\n');

    expect((await check(cwd, { fix: false }))?.stderr.split('\n')).toContainEqual(
      expect.stringMatching(/^ notes\/A\.md, {2}notes\/a\.md: /u),
    );
  });
});

describe('ほかの検査も断る名前', () => {
  it('package.JSON は、package.json の名前の問題だけを出す', async () => {
    const cwd = createRepository({});
    mkdirSync(join(cwd, 'apps/api'), { recursive: true });
    writeFileSync(join(cwd, 'apps/api/package.JSON'), '{}');

    expect(listProblemPaths(await check(cwd))).toEqual(['apps/api/package.JSON']);
  });

  it('余計な設定ファイルの拡張子の綴りも違うときは、両方を出す', async () => {
    const cwd = createRepository({ untracked: ['apps/web/eslint.config.MJS'] });

    expect((await check(cwd))?.stderr.split('\n')).toEqual([
      expect.stringContaining('apps/web/eslint.config.MJS: 余計な設定ファイルです'),
      expect.stringContaining('apps/web/eslint.config.MJS: 拡張子は .mjs'),
    ]);
  });
});

describe('Git の一覧を使えないとき', () => {
  it('Git のリポジトリでなければ、ディスクの一覧で拡張子と階層の綴りを断る', async () => {
    const cwd = createProjectAt(createTempDir(), ['apps/api/SRC/bad.TS']);

    expect(listProblemPaths(await check(cwd))).toEqual(['apps/api/SRC', 'apps/api/SRC/bad.TS']);
  });

  it('外側のリポジトリが案件を無視していて一覧が空なら、ディスクの一覧で綴りを断る', async () => {
    const repository = createTempDir();
    git(repository, 'init', '-q');
    writeFileSync(join(repository, '.gitignore'), 'proj/\n');
    const cwd = createProjectAt(join(repository, 'proj'), ['apps/api/SRC/bad.TS']);

    expect(listProblemPaths(await check(cwd))).toEqual(['apps/api/SRC', 'apps/api/SRC/bad.TS']);
  });

  it('場所を読めなければ、一覧を取らずに、読めないことを返す', async () => {
    const calls: ExecParams[] = [];
    const cwd = DirectoryPathSchema.parse(join(createTempDir(), 'missing'));

    const listed = (
      await listPathSpellings({
        cwd,
        diskFiles: [],
        exec: newFakeExec(calls, { exitCode: 0, stdout: '' }),
      })
    )._unsafeUnwrap();

    expect(listed._unsafeUnwrapErr()).toContain(`${cwd}: 読み込めません: ENOENT`);
    expect(calls).toEqual([]);
  });

  it('Git のリポジトリでなく、読めないディレクトリがあれば、その 1 行だけで失敗する', async () => {
    const cwd = createProjectAt(createTempDir(), ['apps/api/src/a.ts']);
    chmodSync(join(cwd, 'apps/api/src'), 0o000);

    const result = await check(cwd);
    chmodSync(join(cwd, 'apps/api/src'), 0o755);

    expect(result).toMatchObject({ status: 'failed', exitCode: 1 });
    expect(listProblemPaths(result)).toEqual(['apps/api/src']);
  });

  it('Git のリポジトリなのに一覧を取れなければ、ほかの問題と一緒に、終了コード 2 で失敗する', async () => {
    const cwd = createProjectAt(createTempDir(), ['apps/web/biome.json']);
    mkdirSync(join(cwd, '.git'));

    const result = await check(cwd);

    expect(result).toMatchObject({ status: 'failed', ok: false, exitCode: 2 });
    expect(result?.stderr.split('\n').slice(0, 2)).toEqual([
      expect.stringContaining('apps/web/biome.json: 余計な設定ファイルです'),
      expect.stringMatching(
        /^git ls-files -z -t --cached --others --exclude-standard が失敗したため、パスの綴りを確かめられません（終了コード 128）: .+/u,
      ),
    ]);
  });

  it.each([
    ['理由があれば、かっこに入れ', 'spawn git EACCES', '（spawn git EACCES）'],
    ['理由が空なら、かっこごと省き', '', ''],
  ])(
    'git コマンドを起動できず、%s、直し方を添えて終了コード 2 で失敗する',
    async (_, reason, shown) => {
      const cwd = createProjectAt(createTempDir(), ['apps/api/src/bad.TS']);
      mkdirSync(join(cwd, '.git'));
      const exec = newFakeExec([], { exitCode: 127, stdout: '', stderr: reason });

      expect(await check(cwd, { exec })).toMatchObject({
        status: 'failed',
        ok: false,
        exitCode: 2,
        stderr: `Git のリポジトリの中ですが、git コマンドを起動できません${shown}。パスの綴りは Git に入っている一覧で確かめるので、開発環境に git を入れてください`,
      });
    },
  );

  it.each([
    ['終わりの NUL がない', 'H apps/a.ts\0H apps/b.ts', '終わりに NUL がありません'],
    ['1 件だけで、終わりの NUL がない', 'H apps/a.ts', '終わりに NUL がありません'],
    ['状態の印がない', 'H apps/a.ts\0a b.ts\0', '"a b.ts"'],
    ['状態の印の後に空白がない', 'Happs/a.ts\0', '"Happs/a.ts"'],
    ['空の要素が混ざった', 'H apps/a.ts\0\0H apps/b.ts\0', '""'],
    ['空の要素だけの', '\0', '""'],
    ['パスが空の', 'H \0', '"H "'],
  ])('%s出力は、ディスクの一覧へ切り替えず、終了コード 2 で失敗する', async (_, stdout, detail) => {
    const cwd = createProjectAt(createTempDir(), []);
    mkdirSync(join(cwd, '.git'));
    const exec = newFakeExec([], { exitCode: 0, stdout });

    expect(await check(cwd, { exec })).toMatchObject({
      status: 'failed',
      ok: false,
      exitCode: 2,
      stderr: `git ls-files -z -t --cached --others --exclude-standard の出力を読めないため、パスの綴りを確かめられません: ${detail}`,
    });
  });

  it.each([1, 124, 126])(
    'git が終了コード %i で失敗すれば、その終了コードと理由を添えて終了コード 2 で失敗する',
    async (exitCode) => {
      const cwd = createProjectAt(createTempDir(), []);
      mkdirSync(join(cwd, '.git'));
      const exec = newFakeExec([], { exitCode, stdout: '', stderr: 'fatal: 理由' });

      expect(await check(cwd, { exec })).toMatchObject({
        status: 'failed',
        ok: false,
        exitCode: 2,
        stderr: `git ls-files -z -t --cached --others --exclude-standard が失敗したため、パスの綴りを確かめられません（終了コード ${exitCode}）: fatal: 理由`,
      });
    },
  );

  it.each([{ fix: true }, { fix: false }])(
    'PATH に git が無ければ、fix が $fix でも、直し方を添えて終了コード 2 で失敗する',
    async ({ fix }) => {
      const cwd = createRepository({ indexed: ['apps/api/src/bad.TS'] });
      vi.stubEnv('PATH', createTempDir());

      const result = await check(cwd, { fix });

      expect(result).toMatchObject({ status: 'failed', ok: false, exitCode: 2 });
      expect(result?.stderr.split('\n').at(-1)).toBe(
        'Git のリポジトリの中ですが、git コマンドを起動できません（spawn git ENOENT）。パスの綴りは Git に入っている一覧で確かめるので、開発環境に git を入れてください',
      );
    },
  );

  it('keel lint の config も、一覧を取れなければ失敗する', async () => {
    const cwd = createProjectAt(createTempDir(), []);
    mkdirSync(join(cwd, '.git'));
    const exec = newFakeExec([], { exitCode: 128, stdout: '' });

    const { ok, checks } = (await runLint({ cwd, fix: true }, { exec }))._unsafeUnwrap();

    expect(ok).toBe(false);
    expect(checks.find(({ name }) => name === 'config')).toMatchObject({ exitCode: 2 });
  });

  it('keel 自身では、一覧を取らずに省く', async () => {
    const keelRoot = resolve(cliPackageDir, '../..');
    const launched: string[] = [];
    const exec: ExecRunner = (params) => {
      launched.push(params.command);
      return runExec(params);
    };

    expect(await check(keelRoot, { fix: false, exec })).toMatchObject({
      status: 'skipped',
      basis: 'keel-itself',
    });
    expect(launched).toEqual([]);
  });
});
