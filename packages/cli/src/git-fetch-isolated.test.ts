import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { deflateSync } from 'node:zlib';
import { okAsync } from 'neverthrow';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fetchCommitsIsolated,
  newIsolatedExec,
  removeIsolatedRepository,
} from './git-fetch-isolated.ts';
import type { IsolatedRepository } from './git-fetch-isolated.type.ts';
import { runExec } from './runner.ts';
import {
  CheckResultSchema,
  type DirectoryPath,
  DirectoryPathSchema,
  EnvNameSchema,
  type ExecParams,
  ExecParamsSchema,
  type ExecRunner,
} from './runner.type.ts';

const tempDirs: string[] = [];

const createTempDir = (): DirectoryPath => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'keel-isolated-test-')));
  tempDirs.push(dir);
  return DirectoryPathSchema.parse(dir);
};

const place = (path: string, content: string): string => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  return path;
};

const placeScript = (path: string, marker: string): string => {
  place(path, `#!/bin/sh\ntouch '${marker}'\n`);
  chmodSync(path, 0o755);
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
  vi.unstubAllEnvs();
  tempDirs.splice(0).forEach((dir) => {
    rmSync(dir, { recursive: true, force: true });
  });
});

const homePath = (...segments: readonly string[]): string =>
  join(process.env['HOME'] ?? '', ...segments);

const git = (cwd: string, args: readonly string[], input?: Buffer): string =>
  execFileSync('git', ['-c', 'user.name=keel', '-c', 'user.email=keel@example.invalid', ...args], {
    cwd,
    encoding: 'utf8',
    ...(input === undefined ? {} : { input }),
  }).trim();

const commitAll = (cwd: string, message: string): string => {
  git(cwd, ['add', '-A']);
  git(cwd, ['commit', '-q', '--allow-empty', '-m', message]);
  return git(cwd, ['rev-parse', 'HEAD']);
};

const createSource = (
  options: { readonly dir?: string; readonly initArgs?: readonly string[] } = {},
): { readonly source: DirectoryPath; readonly first: string; readonly second: string } => {
  const source = DirectoryPathSchema.parse(options.dir ?? createTempDir());
  mkdirSync(source, { recursive: true });
  git(source, ['init', '-q', '-b', 'main', ...(options.initArgs ?? [])]);
  place(join(source, 'src/a.ts'), 'export const a = 1;\n');
  vi.stubEnv('GIT_COMMITTER_DATE', '2026-01-01T00:00:00Z');
  const first = commitAll(source, 'first');
  place(join(source, 'src/b.ts'), 'export const b = 1;\n');
  vi.stubEnv('GIT_COMMITTER_DATE', '2026-01-02T00:00:00Z');
  return { source, first, second: commitAll(source, 'second') };
};

const forgeObject = (source: string, id: string, type: string, content: Buffer): void => {
  const path = join(source, '.git', 'objects', id.slice(0, 2), id.slice(2));
  rmSync(path, { force: true });
  writeFileSync(
    path,
    deflateSync(Buffer.concat([Buffer.from(`${type} ${content.length}\0`), content])),
  );
};

const readObject = (source: string, type: string, id: string): Buffer =>
  execFileSync('git', ['cat-file', type, id], { cwd: source });

const leakEnv =
  (...names: readonly string[]): ExecRunner =>
  (params) =>
    runExec({ ...params, passEnv: names.map((name) => EnvNameSchema.parse(name)) });

const fetchFrom = (
  source: DirectoryPath,
  commits: readonly string[],
  options: { readonly parentDir?: DirectoryPath; readonly exec?: ExecRunner } = {},
) =>
  fetchCommitsIsolated(
    { source, commits, parentDir: options.parentDir ?? createTempDir() },
    { exec: options.exec ?? runExec },
  );

const runIsolated = async (
  repository: IsolatedRepository,
  args: readonly string[],
  exec: ExecRunner = runExec,
) =>
  (
    await newIsolatedExec(
      exec,
      repository,
    )(ExecParamsSchema.parse({ name: 'git', command: 'git', args, cwd: repository.gitDir }))
  )._unsafeUnwrap();

const expectFetched = async (
  source: DirectoryPath,
  commits: readonly string[],
  exec: ExecRunner = runExec,
): Promise<void> => {
  const repository = (await fetchFrom(source, commits, { exec }))._unsafeUnwrap();
  const listed = await runIsolated(repository, ['rev-list', '--no-walk=unsorted', ...commits]);
  expect(listed.stdout.split('\n')).toEqual([...new Set(commits)]);
};

const expectRejected = async (
  source: DirectoryPath,
  commits: readonly string[],
  exec?: ExecRunner,
): Promise<string> => {
  const parentDir = createTempDir();
  const error = (
    await fetchFrom(source, commits, { parentDir, ...(exec === undefined ? {} : { exec }) })
  )._unsafeUnwrapErr();
  expect(error.kind).toBe('FetchRejected');
  expect(error.message).not.toContain(parentDir);
  expect(readdirSync(parentDir)).toEqual([]);
  return error.message;
};

describe('fetchCommitsIsolated (取り寄せ)', () => {
  it('2 つのコミットと間の履歴を、置き場の下の新しいリポジトリへ取り寄せ、消すと何も残らない', async () => {
    const { source, first, second } = createSource();
    const parentDir = createTempDir();
    const repository = (await fetchFrom(source, [first, second], { parentDir }))._unsafeUnwrap();

    expect(dirname(repository.root)).toBe(parentDir);
    expect(await runIsolated(repository, ['rev-list', second])).toMatchObject({
      stdout: `${second}\n${first}`,
    });
    expect(await runIsolated(repository, ['cat-file', 'blob', `${second}:src/b.ts`])).toMatchObject(
      { stdout: 'export const b = 1;' },
    );
    expect(removeIsolatedRepository(repository)._unsafeUnwrap()).toBeUndefined();
    expect(readdirSync(parentDir)).toEqual([]);
  });

  it('取り寄せるたびに、別の新しい場所を使う', async () => {
    const { source, second } = createSource();
    const parentDir = createTempDir();
    const left = (await fetchFrom(source, [second], { parentDir }))._unsafeUnwrap();
    const right = (await fetchFrom(source, [second], { parentDir }))._unsafeUnwrap();

    expect(left.root).not.toBe(right.root);
    expect(readdirSync(left.homeDir)).toEqual([]);
  });

  it('同じコミットを 2 回並べても、取り寄せられる', async () => {
    const { source, second } = createSource();
    await expectFetched(source, [second, second]);
  });

  it.each(['空白 と%20と#と?', "quote'and$(x)"])(
    '元のリポジトリの場所に特別な文字（%s）があっても、取り寄せられる',
    async (name) => {
      const { source, second } = createSource({ dir: join(createTempDir(), name) });
      await expectFetched(source, [second]);
    },
  );

  it('どの参照からも届かず、push もしていないコミットを、古いプロトコルの指定があっても取り寄せられる', async () => {
    const { source, first, second } = createSource();
    git(source, ['reset', '-q', '--hard', first]);
    place(join(source, 'src/c.ts'), 'export {};\n');
    commitAll(source, 'third');
    vi.stubEnv('GIT_CONFIG_COUNT', '1');
    vi.stubEnv('GIT_CONFIG_KEY_0', 'protocol.version');
    vi.stubEnv('GIT_CONFIG_VALUE_0', '0');

    const exec = leakEnv('GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0');
    await expectFetched(source, [second], exec);
  });

  it('ほかの参照を持ち込まず、裏で動き続ける整理の処理も起動しない', async () => {
    const { source, first, second } = createSource();
    git(source, ['tag', '-a', '-m', 'v1', 'v1', first]);
    const trace = homePath('trace');
    vi.stubEnv('GIT_TRACE', trace);

    const exec = leakEnv('GIT_TRACE');
    const repository = (await fetchFrom(source, [second], { exec }))._unsafeUnwrap();
    expect(await runIsolated(repository, ['for-each-ref'])).toMatchObject({ stdout: '' });
    const traced = readFileSync(trace, 'utf8');
    expect(traced).toContain('upload-pack');
    expect(traced).not.toContain('maintenance run');
  });

  it('追加した worktree の場所から取り寄せられる', async () => {
    const { source, first, second } = createSource();
    const worktree = DirectoryPathSchema.parse(join(createTempDir(), 'lane'));
    git(source, ['worktree', 'add', '-q', '--detach', worktree, first]);
    await expectFetched(worktree, [first, second]);
  });

  it('SHA-256 のリポジトリから取り寄せられる', async () => {
    const { source, first, second } = createSource({ initArgs: ['--object-format=sha256'] });
    expect(first).toHaveLength(64);
    await expectFetched(source, [first, second]);
  });

  it('浅い clone からは、範囲の中のコミットを、祖先を判定できる形で取り寄せる', async () => {
    const { source, second } = createSource();
    const third = commitAll(source, 'third');
    const parent = createTempDir();
    git(parent, ['clone', '-q', '--depth=2', `file://${source}`, 'shallow']);
    const shallow = DirectoryPathSchema.parse(join(parent, 'shallow'));
    const unrelated = git(shallow, ['commit-tree', '-m', 'unrelated', `${third}^{tree}`]);

    const repository = (await fetchFrom(shallow, [second, third, unrelated]))._unsafeUnwrap();
    expect(
      await runIsolated(repository, ['merge-base', '--is-ancestor', second, third]),
    ).toMatchObject({ exitCode: 0 });
    expect(
      await runIsolated(repository, ['merge-base', '--is-ancestor', unrelated, third]),
    ).toMatchObject({ exitCode: 1 });
  });

  it('浅い clone の範囲の外のコミットは断る', async () => {
    const { source, first, second } = createSource();
    const parent = createTempDir();
    git(parent, ['clone', '-q', '--depth=1', `file://${source}`, 'shallow']);
    await expectRejected(DirectoryPathSchema.parse(join(parent, 'shallow')), [first, second]);
  });
});

describe('fetchCommitsIsolated (信用できない中身)', () => {
  it.each([
    { type: 'blob', name: 'src/a.ts', pick: (first: string) => `${first}:src/a.ts` },
    { type: 'tree', name: '下の階層', pick: (first: string) => `${first}:src` },
    { type: 'tree', name: 'ルート', pick: (first: string) => `${first}^{tree}` },
    { type: 'commit', name: '取り寄せるコミット', pick: (first: string) => first },
  ])('差し替えた $type（$name）があると断り、途中のものを残さない', async ({ type, pick }) => {
    const { source, first, second } = createSource();
    const id = git(source, ['rev-parse', pick(first)]);
    const replacement = git(source, ['rev-parse', pick(second)]);
    const content =
      type === 'blob' ? Buffer.from('export {};\n') : readObject(source, type, replacement);
    forgeObject(source, id, type, content);

    await expectRejected(source, [first, second]);
  });

  it('差し替えた後に詰め直しても断る', async () => {
    const { source, first, second } = createSource();
    const id = git(source, ['rev-parse', `${first}:src/a.ts`]);
    forgeObject(source, id, 'blob', Buffer.from('export {};\n'));
    git(source, ['repack', '-a', '-d', '-q']);

    await expectRejected(source, [first, second]);
  });

  it('設定で中身の検査を切っても、.git という名前を含むツリーを断る', async () => {
    const { source, second } = createSource();
    const blob = git(source, ['rev-parse', `${second}:src/a.ts`]);
    const inner = git(source, ['mktree'], Buffer.from(`100644 blob ${blob}\tconfig\n`));
    const entry = Buffer.concat([Buffer.from('40000 .git\0'), Buffer.from(inner, 'hex')]);
    const tree = git(source, ['hash-object', '-t', 'tree', '-w', '--literally', '--stdin'], entry);
    const commit = git(source, ['commit-tree', '-m', 'dot git', tree]);
    vi.stubEnv('GIT_CONFIG_COUNT', '1');
    vi.stubEnv('GIT_CONFIG_KEY_0', 'fetch.fsckObjects');
    vi.stubEnv('GIT_CONFIG_VALUE_0', 'false');

    const exec = leakEnv('GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0');
    expect(await expectRejected(source, [commit], exec)).toContain('hasDotgit');
  });

  it.each([
    { name: 'ツリー', pick: (source: string) => git(source, ['rev-parse', 'HEAD^{tree}']) },
    {
      name: '注釈つきのタグ',
      pick: (source: string) => {
        git(source, ['tag', '-a', '-m', 'v1', 'v1']);
        return git(source, ['rev-parse', 'v1']);
      },
    },
  ])('取り寄せが成功しても、コミットではないもの（$name）の ID なら断る', async ({ pick }) => {
    const { source, first } = createSource();
    expect(await expectRejected(source, [first, pick(source)])).toContain('コミットがそろいません');
  });

  it('元のリポジトリに無いコミットと、リポジトリではない場所は断る', async () => {
    const { source, first } = createSource();
    await expectRejected(source, [first, 'a'.repeat(40)]);
    await expectRejected(createTempDir(), [first]);
  });

  it('足りないものを外へ取りに行く設定があっても、仕込まれたコマンドを動かさずに断る', async () => {
    const { source, first, second } = createSource();
    const marker = homePath('executed');
    const command = placeScript(homePath('upload-pack'), marker);
    const blob = git(source, ['rev-parse', `${first}:src/a.ts`]);
    [
      ['core.repositoryformatversion', '1'],
      ['extensions.partialClone', 'origin'],
      ['remote.origin.url', `file://${source}`],
      ['remote.origin.promisor', 'true'],
      ['remote.origin.uploadpack', command],
    ].forEach((pair) => {
      git(source, ['config', ...pair]);
    });
    rmSync(join(source, '.git', 'objects', blob.slice(0, 2), blob.slice(2)), { force: true });

    await expectRejected(source, [first, second]);
    expect(existsSync(marker)).toBe(false);
  });

  it('grafts で親を足しても、取り寄せた側では祖先にならない', async () => {
    const { source, second } = createSource();
    const unrelated = git(source, ['commit-tree', '-m', 'unrelated', `${second}^{tree}`]);
    const parent = git(source, ['rev-parse', `${second}^`]);
    place(join(source, '.git/info/grafts'), `${second} ${parent} ${unrelated}\n`);
    expect(git(source, ['merge-base', unrelated, second])).toBe(unrelated);

    const repository = (await fetchFrom(source, [unrelated, second]))._unsafeUnwrap();
    expect(
      await runIsolated(repository, ['merge-base', '--is-ancestor', unrelated, second]),
    ).toMatchObject({ exitCode: 1 });
  });
});

describe('fetchCommitsIsolated (利用者の設定から切り離す)', () => {
  const placeHostileConfig = (path: string, source: string, marker: string): void => {
    const template = homePath('template');
    placeScript(join(template, 'hooks/reference-transaction'), marker);
    placeScript(homePath('hooks/reference-transaction'), marker);
    place(
      path,
      [
        '[init]',
        `\ttemplateDir = ${template}`,
        '[core]',
        `\thooksPath = ${homePath('hooks')}`,
        `[url "file://${homePath('elsewhere')}"]`,
        `\tinsteadOf = file://${source}`,
        '',
      ].join('\n'),
    );
  };

  it.each([
    { name: 'ホームの既定の場所', leaked: [], variable: null, path: ['.gitconfig'] },
    {
      name: '設定の場所を指す環境変数の先',
      leaked: ['XDG_CONFIG_HOME'],
      variable: 'XDG_CONFIG_HOME',
      path: ['xdg', 'git', 'config'],
    },
    {
      name: '利用者の設定を指す環境変数の先',
      leaked: ['GIT_CONFIG_GLOBAL'],
      variable: 'GIT_CONFIG_GLOBAL',
      path: ['global'],
    },
    {
      name: 'システムの設定を指す環境変数の先',
      leaked: ['GIT_CONFIG_SYSTEM'],
      variable: 'GIT_CONFIG_SYSTEM',
      path: ['system'],
    },
  ])(
    '$name に、ひな形・フックの置き場・URL の読み替えがあっても効かない',
    async ({ leaked, variable, path }) => {
      const { source, first, second } = createSource();
      const marker = homePath('executed');
      vi.stubEnv('GIT_CONFIG_GLOBAL', undefined);
      if (variable !== null) {
        vi.stubEnv(variable, variable === 'XDG_CONFIG_HOME' ? homePath('xdg') : homePath(...path));
      }
      placeHostileConfig(homePath(...path), source, marker);

      const exec = leakEnv(...leaked);
      const repository = (await fetchFrom(source, [first, second], { exec }))._unsafeUnwrap();
      expect(existsSync(join(repository.gitDir, 'hooks'))).toBe(false);
      const configured = await runIsolated(repository, ['config', '--list', '--show-scope'], exec);
      expect(configured.stdout.split('\n').filter((line) => !line.startsWith('local\t'))).toEqual(
        [],
      );
      expect(existsSync(marker)).toBe(false);
    },
  );

  it('ひな形の場所を指す環境変数があっても、空のひな形で作る', async () => {
    const { source, second } = createSource();
    placeScript(homePath('template/hooks/reference-transaction'), homePath('executed'));
    vi.stubEnv('GIT_TEMPLATE_DIR', homePath('template'));

    const repository = (
      await fetchFrom(source, [second], { exec: leakEnv('GIT_TEMPLATE_DIR') })
    )._unsafeUnwrap();
    expect(existsSync(join(repository.gitDir, 'hooks'))).toBe(false);
  });

  it.each([
    { name: 'ホームの既定の場所', leaked: [], path: ['.config', 'git', 'attributes'] },
    {
      name: '設定の場所を指す環境変数の先',
      leaked: ['XDG_CONFIG_HOME'],
      path: ['xdg', 'git', 'attributes'],
    },
  ])('$name に属性ファイルがあっても、書き出したファイルに CR が入らない', async (variant) => {
    const { source, second } = createSource();
    place(homePath(...variant.path), '* text eol=crlf\n');
    if (variant.leaked.length > 0) {
      vi.stubEnv('XDG_CONFIG_HOME', homePath('xdg'));
    }
    const exec = leakEnv(...variant.leaked);
    const repository = (await fetchFrom(source, [second], { exec }))._unsafeUnwrap();
    const output = createTempDir();

    await runIsolated(repository, ['read-tree', second], exec);
    await runIsolated(repository, [`--work-tree=${output}`, 'checkout-index', '-a'], exec);
    expect(readFileSync(join(output, 'src/a.ts'), 'utf8')).toBe('export const a = 1;\n');
  });

  it('file:// を付けた場所から取り寄せ、どのコマンドにも、システムの属性を読ませない指定と新しいホームを渡す', async () => {
    const { source, second } = createSource();
    const calls: ExecParams[] = [];
    const repository = (
      await fetchFrom(source, [second], {
        exec: (params) => {
          calls.push(params);
          return runExec(params);
        },
      })
    )._unsafeUnwrap();

    const fetchCall = calls.find((call) => call.args.some((arg) => arg === 'fetch'));
    expect(fetchCall?.args.slice(-2)).toEqual([pathToFileURL(source).href, second]);
    calls.forEach((call) => {
      expect([...call.args]).toEqual(
        expect.arrayContaining(['GIT_ATTR_NOSYSTEM=1', `HOME=${repository.homeDir}`]),
      );
    });
  });
});

describe('fetchCommitsIsolated (渡す値と Git の版)', () => {
  it.each([
    { name: 'オプションに見える値', commits: ['--upload-pack=touch x'] },
    { name: '短い ID', commits: ['abcdef1'] },
    { name: '39 桁', commits: ['a'.repeat(39)] },
    { name: '41 桁', commits: ['a'.repeat(41)] },
    { name: '大文字', commits: ['A'.repeat(40)] },
    { name: '16 進ではない文字', commits: ['g'.repeat(40)] },
    { name: '前に余分な文字', commits: [`+${'a'.repeat(40)}`] },
    { name: '末尾の改行', commits: [`${'a'.repeat(40)}\n`] },
    { name: '参照の名前', commits: ['HEAD'] },
    { name: '正しい値に混ざった不正な値', commits: ['a'.repeat(40), 'main'] },
    { name: '長さの違う ID', commits: ['a'.repeat(40), 'b'.repeat(64)] },
    { name: '空の一覧', commits: [] },
  ])('コミットの ID として不正な値（$name）は、Git を起動せずに断る', async ({ commits }) => {
    const exec = vi.fn<ExecRunner>(runExec);
    const parentDir = createTempDir();
    const error = (
      await fetchFrom(createTempDir(), commits, { parentDir, exec })
    )._unsafeUnwrapErr();

    expect(error.kind).toBe('InvalidCommits');
    expect(exec).not.toHaveBeenCalled();
    expect(readdirSync(parentDir)).toEqual([]);
  });

  const reportVersion =
    (version: string, calls: ExecParams[] = []): ExecRunner =>
    (params) => {
      calls.push(params);
      return params.args.some((arg) => arg === '--version')
        ? okAsync(
            CheckResultSchema.parse({
              status: 'passed',
              ok: true,
              name: 'git',
              durationMs: 1,
              exitCode: 0,
              stdout: version,
              stderr: '',
            }),
          )
        : runExec(params);
    };

  it.each([
    'git version 2.45.0',
    'git version 2.44.9',
    'git version 2.9.10',
    'git version 1.99.9',
    'git version 2.45',
    'git version unknown',
    'not git version 2.56.1',
    '',
  ])('%s では、リポジトリを作らずに、要る版を案内して止める', async (version) => {
    const { source, second } = createSource();
    const parentDir = createTempDir();
    const calls: ExecParams[] = [];
    const error = (
      await fetchFrom(source, [second], { parentDir, exec: reportVersion(version, calls) })
    )._unsafeUnwrapErr();

    expect(error.kind).toBe('UnsupportedGitVersion');
    expect(error.message).toContain('Git 2.45.1 以上');
    expect(error.message).toContain(version);
    expect(calls).toHaveLength(1);
    expect(readdirSync(parentDir)).toEqual([]);
  });

  it.each([
    'git version 2.45.1',
    'git version 2.45.10',
    'git version 2.46.0',
    'git version 2.46',
    'git version 2.50.1 (Apple Git-155)',
    'git version 2.45.1.windows.1',
    'git version 3.0.0',
  ])('%s なら取り寄せる', async (version) => {
    const { source, second } = createSource();
    await expectFetched(source, [second], reportVersion(version));
  });

  it('git が見つからなければ、置き場に何も残さずに GitUnavailable で止める', async () => {
    const { source, second } = createSource();
    const parentDir = createTempDir();
    vi.stubEnv('PATH', createTempDir());

    const error = (await fetchFrom(source, [second], { parentDir }))._unsafeUnwrapErr();
    expect(error.kind).toBe('GitUnavailable');
    expect(readdirSync(parentDir)).toEqual([]);
  });

  it('Git のエラーに一時の場所のパスが出ても、文面には出さない', async () => {
    const { source, second } = createSource();
    const parentDir = createTempDir();
    const exec: ExecRunner = (params) =>
      params.args.some((arg) => arg === 'init')
        ? okAsync(
            CheckResultSchema.parse({
              status: 'failed',
              ok: false,
              name: 'git',
              durationMs: 1,
              exitCode: 128,
              stdout: '',
              stderr: `fatal: cannot write ${params.cwd}/config in ${params.cwd}`,
            }),
          )
        : runExec(params);

    const error = (await fetchFrom(source, [second], { parentDir, exec }))._unsafeUnwrapErr();
    expect(error.kind).toBe('FetchRejected');
    expect(error.message).toContain('git init が失敗しました (exit 128)');
    expect(error.message).toContain('<一時の場所>/repository.git/config');
    expect(error.message).not.toContain(parentDir);
    expect(readdirSync(parentDir)).toEqual([]);
  });

  it('置き場が無ければ、作らずに WorkspaceFailed で止める', async () => {
    const { source, second } = createSource();
    const parentDir = DirectoryPathSchema.parse(join(createTempDir(), 'missing'));

    const error = (await fetchFrom(source, [second], { parentDir }))._unsafeUnwrapErr();
    expect(error.kind).toBe('WorkspaceFailed');
    expect(existsSync(parentDir)).toBe(false);
  });
});
