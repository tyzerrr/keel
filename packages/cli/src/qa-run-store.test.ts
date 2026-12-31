import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { okAsync } from 'neverthrow';
import { afterEach, describe, expect, it } from 'vitest';
import { type QaEnv, QaRunArgsSchema, QaRunIdSchema, QaShaSchema } from './qa.type.ts';
import { QaGitShaSchema } from './qa-env.type.ts';
import {
  newQaRunStart,
  newQaRunStorePath,
  newQaStartedAt,
  openQaRunDir,
  parseQaGitLocation,
  resolveQaRepoKey,
  resolveQaRunsRoot,
} from './qa-run-store.ts';
import {
  QaProjectPathSchema,
  type QaRemoteListing,
  QaRemoteListingSchema,
  QaRepoKeySchema,
  QaRunStartSchema,
} from './qa-run-store.type.ts';
import { runExec } from './runner.ts';
import { CheckResultSchema, type DirectoryPath, DirectoryPathSchema } from './runner.type.ts';

const RUN_ID = QaRunIdSchema.parse('qr_20261231_090000_abcd1234');
const HEAD_SHA = '1111111111111111111111111111111111111111';
const QA_SHA = '2222222222222222222222222222222222222222';
const COMMON_DIR = DirectoryPathSchema.parse('/work/Invoice App/.git');
const HOME = DirectoryPathSchema.parse('/home/tester');

const listRemotes = (remotes: Readonly<Record<string, string>>): QaRemoteListing =>
  QaRemoteListingSchema.parse(
    Object.entries(remotes)
      .flatMap(([name, url]) => [`${name}\t${url} (fetch)`, `${name}\t${url} (push)`])
      .join('\n'),
  );

const repoKeyOf = (url: string): string =>
  resolveQaRepoKey({ remoteListing: listRemotes({ origin: url }), identityDir: COMMON_DIR });

describe('resolveQaRepoKey のリモート URL', () => {
  it.each([
    'https://github.com/Acme/Invoice.git',
    'https://github.com/acme/invoice',
    'https://github.com/acme/invoice/',
    'https://github.com:443/acme/invoice.git',
    'http://github.com/acme/invoice.git',
    'ssh://git@github.com/acme/invoice.git',
    'ssh://git@GitHub.com:22/acme/invoice.git',
    'git://github.com/acme/invoice.git',
    'git@github.com:acme/invoice.git',
    'git@github.com:Acme/Invoice',
    'git@github.com:/acme/invoice.git',
    'github.com:acme/invoice.git',
  ])('%s から小文字の <host>/<owner>/<name> を作る', (url) => {
    expect(repoKeyOf(url)).toBe('github.com/acme/invoice');
  });

  it.each([
    'https://user:hunter2@github.com/acme/invoice.git',
    'https://hunter2@github.com/acme/invoice.git',
    'ssh://user:hunter2@github.com/acme/invoice.git',
    'https://github.com/acme/invoice.git?token=hunter2',
    'https://github.com/acme/invoice.git#hunter2',
  ])('認証情報を含む URL から認証情報を落とす: %s', (url) => {
    expect(repoKeyOf(url)).toBe('github.com/acme/invoice');
  });

  it('先頭がドットの名前は .. と区別してそのまま使う', () => {
    expect(repoKeyOf('https://github.com/acme/.github.git')).toBe('github.com/acme/.github');
  });

  it.each([
    'https://github.com/../../etc',
    'https://github.com/acme/%2e%2e%2f%2e%2e',
    'git@github.com:../invoice.git',
    'git@github.com:acme/..',
    'git@..:acme/invoice',
    'https://github.com/acme/in voice',
    'https://github.com/acme/請求書',
    'https://github.com/acme/.git',
    'https://github.com/acme',
    'git@local:invoice.git',
    'https://gitlab.example.com/group/sub/invoice.git',
    'user:hunter2@github.com:acme/invoice.git',
    'https://user:hunter2/x@github.com/acme/invoice.git',
    'https://u:p@hunter2/x@github.com/invoice.git',
    'https://[::1]/acme/invoice.git',
    'file:///srv/git/acme/invoice.git',
    '/srv/git/invoice.git',
    '../invoice.git',
    'hunter2',
    '',
    `git@github.com:${'a'.repeat(129)}/invoice.git`,
    `git@github.com:acme/${'a'.repeat(129)}.git`,
    'https://local/app-12345678/invoice.git',
    'git@LOCAL:app-12345678/invoice.git',
  ])('決められない URL は local/ に落とし、URL の中身を残さない: %s', (url) => {
    expect(repoKeyOf(url)).toMatch(/^local\/invoice-app-[0-9a-f]{8}$/);
  });
});

describe('resolveQaRepoKey の名前の取り違えの防止', () => {
  it('段の長さは 128 文字まで使う', () => {
    const name = 'a'.repeat(128);
    expect(repoKeyOf(`git@github.com:acme/${name}.git`)).toBe(`github.com/acme/${name}`);
  });

  it('小文字にすると ASCII になる文字（U+212A）を含む URL を、別のリポジトリと同じ場所にしない', () => {
    expect('\u{212A}n'.toLowerCase()).toBe('kn');
    expect(repoKeyOf('git@github.com:acme/\u{212A}n.git')).toMatch(
      /^local\/invoice-app-[0-9a-f]{8}$/,
    );
  });
});

describe('resolveQaRepoKey のリモートの選び方', () => {
  const keyOf = (remoteListing: string): string =>
    resolveQaRepoKey({
      remoteListing: QaRemoteListingSchema.parse(remoteListing),
      identityDir: COMMON_DIR,
    });

  it('リモートが複数あれば origin を使う', () => {
    expect(
      keyOf(
        listRemotes({
          fork: 'git@github.com:someone/invoice.git',
          origin: 'git@github.com:acme/invoice.git',
        }),
      ),
    ).toBe('github.com/acme/invoice');
  });

  it('origin が無ければ唯一のリモートを使う', () => {
    expect(keyOf(listRemotes({ upstream: 'git@github.com:acme/invoice.git' }))).toBe(
      'github.com/acme/invoice',
    );
  });

  it('push 先ではなく fetch 元の URL を使い、部分 clone の注記を無視する', () => {
    expect(
      keyOf(
        [
          'origin\tgit@github.com:acme/invoice.git (fetch) [blob:none]',
          'origin\tgit@github.com:someone/invoice.git (push)',
        ].join('\n'),
      ),
    ).toBe('github.com/acme/invoice');
  });

  it.each([
    ['リモートが無い', ''],
    [
      'origin が無く複数ある',
      listRemotes({
        one: 'git@github.com:acme/one.git',
        two: 'git@github.com:acme/two.git',
      }),
    ],
    [
      'origin を読めない（ほかのリモートで代用しない）',
      listRemotes({ origin: '/srv/git/x.git', other: 'git@github.com:acme/invoice.git' }),
    ],
  ])('%s ときは local/ に落とす', (_label, listing) => {
    expect(keyOf(listing)).toMatch(/^local\/invoice-app-[0-9a-f]{8}$/);
  });
});

describe('resolveQaRepoKey の local/', () => {
  const localKeyOf = (path: string): string =>
    resolveQaRepoKey({
      remoteListing: QaRemoteListingSchema.parse(''),
      identityDir: DirectoryPathSchema.parse(path),
    });

  it('同じ共有ディレクトリなら同じ値、違えば名前が同じでも別の値になる', () => {
    expect(localKeyOf('/a/invoice/.git')).toBe(localKeyOf('/a/invoice/.git'));
    expect(localKeyOf('/a/invoice/.git')).not.toBe(localKeyOf('/b/invoice/.git'));
  });

  it.each([
    ['/a/invoice/.git', 'invoice'],
    ['/a/invoice.git', 'invoice'],
    ['/a/invoice', 'invoice'],
    ['/a/super/.git/modules/billing', 'billing'],
    ['/a/請求書/.git', 'repo'],
    ['/a/../.git', 'repo'],
    ['/.git', 'repo'],
    ['/', 'repo'],
  ])('%s の名前は %s になる', (path, name) => {
    const key = localKeyOf(path);
    expect(key.replace(/-[0-9a-f]{8}$/, '')).toBe(`local/${name}`);
    expect(QaRepoKeySchema.safeParse(key).success).toBe(true);
  });

  it('長いディレクトリ名でもファイル名の上限を超えない', () => {
    const segment = localKeyOf(`/a/${'x'.repeat(255)}/.git`).split('/')[1] ?? '';
    expect(segment.length).toBeLessThanOrEqual(255);
  });
});

describe('QaRepoKeySchema', () => {
  it.each([
    '../../etc',
    'github.com/../invoice',
    'github.com/acme/..',
    '/github.com/acme',
    'github.com/acme',
    'github.com/acme/invoice/extra',
    'GitHub.com/acme/invoice',
    'github.com//invoice',
    'local/app-12345678/invoice',
    `github.com/acme/${'a'.repeat(129)}`,
    'local',
    '',
  ])('保存先の外へ出る形や決まりと違う形を拒否する: %s', (key) => {
    expect(QaRepoKeySchema.safeParse(key).success).toBe(false);
  });
});

describe('parseQaGitLocation', () => {
  it('リポジトリのルートでは案件の相対パスを . にする', () => {
    expect(parseQaGitLocation('.git')._unsafeUnwrap()).toEqual({
      commonDir: '.git',
      projectPath: '.',
    });
    expect(parseQaGitLocation('/work/invoice/.git\n\n')._unsafeUnwrap()).toEqual({
      commonDir: '/work/invoice/.git',
      projectPath: '.',
    });
  });

  it('下位ディレクトリの案件は末尾の / を落とした相対パスにする', () => {
    expect(parseQaGitLocation('../../.git\nprojects/invoice/')._unsafeUnwrap()).toEqual({
      commonDir: '../../.git',
      projectPath: 'projects/invoice',
    });
  });

  it.each(['', '\n', '.git\n../outside/', '.git\n/absolute/'])(
    '読めない出力 %j は失敗にする',
    (output) => {
      expect(parseQaGitLocation(output)._unsafeUnwrapErr().kind).toBe('InvalidArgument');
    },
  );
});

describe('resolveQaRunsRoot', () => {
  it.each([undefined, ''])('KEEL_QA_RUNS_DIR が %j ならホームの下を使う', (configured) => {
    expect(resolveQaRunsRoot({ configured, homeDir: HOME })._unsafeUnwrap()).toBe(
      '/home/tester/.keel/qa-runs',
    );
  });

  it('KEEL_QA_RUNS_DIR の絶対パスはホームより優先する', () => {
    expect(resolveQaRunsRoot({ configured: '/mnt/qa', homeDir: HOME })._unsafeUnwrap()).toBe(
      '/mnt/qa',
    );
  });

  it.each(['qa-runs', './qa-runs', '../qa-runs', '~/qa-runs'])(
    'KEEL_QA_RUNS_DIR の相対パス %s は usage_error で止める',
    (configured) => {
      const failure = resolveQaRunsRoot({ configured, homeDir: HOME })._unsafeUnwrapErr();
      expect(failure).toMatchObject({
        exitCode: 2,
        category: 'usage_error',
        code: 'config_invalid',
        phase: 'PREFLIGHT',
      });
      expect(failure.message).toContain('KEEL_QA_RUNS_DIR');
    },
  );

  it('ホームが絶対パスでなければ、相対の保存先を作らずに止める', () => {
    const failure = resolveQaRunsRoot({
      configured: undefined,
      homeDir: DirectoryPathSchema.parse('relative-home'),
    })._unsafeUnwrapErr();
    expect(failure).toMatchObject({ exitCode: 2, code: 'config_invalid' });
    expect(failure.message).toContain('KEEL_QA_RUNS_DIR');
  });
});

describe('newQaRunStorePath', () => {
  it('<root>/<repo>/<runId> を返す', () => {
    expect(
      newQaRunStorePath({
        root: DirectoryPathSchema.parse('/mnt/qa'),
        repoKey: QaRepoKeySchema.parse('github.com/acme/invoice'),
        runId: RUN_ID,
      }),
    ).toBe(`/mnt/qa/github.com/acme/invoice/${RUN_ID}`);
  });
});

describe('newQaRunStart', () => {
  it('全体実行の開始の記録を keel.qa.start/v1 で作る', () => {
    const start = newQaRunStart({
      runId: RUN_ID,
      startedAt: newQaStartedAt(Date.UTC(2026, 11, 31, 9, 0, 0)),
      headSha: QaGitShaSchema.parse(HEAD_SHA),
      dirty: false,
      qaSha: QaShaSchema.parse(QA_SHA),
      spec: null,
      grep: null,
      projectPath: QaProjectPathSchema.parse('.'),
    });
    expect(start).toEqual({
      schema: 'keel.qa.start/v1',
      runId: RUN_ID,
      startedAt: '2026-12-31T09:00:00.000Z',
      headSha: HEAD_SHA,
      dirty: false,
      qaSha: QA_SHA,
      spec: null,
      grep: null,
      projectPath: '.',
    });
    expect(QaRunStartSchema.parse(JSON.parse(JSON.stringify(start)))).toEqual(start);
  });

  it('部分実行の指定と、git の外の実行（headSha なし）を残す', () => {
    expect(
      newQaRunStart({
        runId: RUN_ID,
        startedAt: newQaStartedAt(0),
        headSha: null,
        dirty: false,
        qaSha: null,
        spec: 'e2e/qa/a.spec.ts',
        grep: 'QA-a',
        projectPath: QaProjectPathSchema.parse('projects/invoice'),
      }),
    ).toMatchObject({
      headSha: null,
      qaSha: null,
      spec: 'e2e/qa/a.spec.ts',
      grep: 'QA-a',
      projectPath: 'projects/invoice',
    });
  });

  it('知らない項目があれば読まない', () => {
    const start = newQaRunStart({
      runId: RUN_ID,
      startedAt: newQaStartedAt(0),
      headSha: null,
      dirty: false,
      qaSha: null,
      spec: null,
      grep: null,
      projectPath: QaProjectPathSchema.parse('.'),
    });
    expect(QaRunStartSchema.safeParse({ ...start, extra: 1 }).success).toBe(false);
  });
});

describe('openQaRunDir', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    tempDirs.splice(0).forEach((dir) => {
      rmSync(dir, { recursive: true, force: true });
    });
  });

  const createTempDir = (): string => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'keel-qa-store-')));
    tempDirs.push(dir);
    return dir;
  };

  const git = (cwd: string, ...args: readonly string[]): void => {
    execFileSync('git', [...args], {
      cwd,
      stdio: 'ignore',
      env: {
        PATH: process.env.PATH,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_SYSTEM: '/dev/null',
      },
    });
  };

  const createRepo = (root: string, remote?: string): string => {
    const repo = join(root, 'invoice');
    mkdirSync(repo, { recursive: true });
    git(repo, 'init', '-q');
    git(repo, 'config', 'user.name', 't');
    git(repo, 'config', 'user.email', 't@example.com');
    git(repo, 'config', 'commit.gpgsign', 'false');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
    if (remote !== undefined) {
      git(repo, 'remote', 'add', 'origin', remote);
    }
    return repo;
  };

  const open = async (params: {
    readonly cwd: string;
    readonly home: string;
    readonly env?: QaEnv;
    readonly runId?: string;
    readonly spec?: string;
  }) =>
    openQaRunDir(
      {
        args: QaRunArgsSchema.parse({
          cwd: params.cwd,
          qaSha: null,
          spec: params.spec ?? null,
          grep: null,
        }),
        runId: QaRunIdSchema.parse(params.runId ?? RUN_ID),
        git: { sha: QaGitShaSchema.parse(HEAD_SHA), dirty: true },
      },
      {
        now: () => Date.UTC(2026, 11, 31, 9, 0, 0),
        env: params.env ?? {},
        homeDir: DirectoryPathSchema.parse(params.home),
        exec: runExec,
      },
    );

  const storeOf = (runDir: DirectoryPath): string => realpathSync(runDir);

  const listTree = (dir: string): readonly string[] =>
    existsSync(dir) ? readdirSync(dir, { recursive: true, encoding: 'utf8' }).toSorted() : [];

  it('実体をホームの下に作り、worktree にはリンクを置き、開始の記録を実体に書く', async () => {
    const root = createTempDir();
    const home = join(root, 'home');
    const repo = createRepo(root, 'git@github.com:Acme/Invoice.git');

    const runDir = (await open({ cwd: repo, home, spec: 'e2e/qa/a.spec.ts' }))._unsafeUnwrap();

    const store = join(home, '.keel/qa-runs/github.com/acme/invoice', RUN_ID);
    expect(runDir).toBe(join(repo, '.keel/qa-runs', RUN_ID));
    expect(lstatSync(runDir).isSymbolicLink()).toBe(true);
    expect(readlinkSync(runDir)).toBe(store);
    expect(lstatSync(store).isDirectory()).toBe(true);
    expect(
      QaRunStartSchema.parse(JSON.parse(readFileSync(join(store, 'started.json'), 'utf8'))),
    ).toEqual({
      schema: 'keel.qa.start/v1',
      runId: RUN_ID,
      startedAt: '2026-12-31T09:00:00.000Z',
      headSha: HEAD_SHA,
      dirty: true,
      qaSha: null,
      spec: 'e2e/qa/a.spec.ts',
      grep: null,
      projectPath: '.',
    });
  });

  it('リモートが無くても、同じ clone の worktree どうしは同じ場所に置く', async () => {
    const root = createTempDir();
    const home = join(root, 'home');
    const repo = createRepo(root);
    const worktree = join(root, 'feature');
    git(repo, 'worktree', 'add', '-q', worktree);

    const main = (await open({ cwd: repo, home }))._unsafeUnwrap();
    const linked = (
      await open({ cwd: worktree, home, runId: 'qr_20261231_090001_abcd1234' })
    )._unsafeUnwrap();

    expect(dirname(storeOf(linked))).toBe(dirname(storeOf(main)));
    expect(dirname(storeOf(main))).toMatch(/\/\.keel\/qa-runs\/local\/invoice-[0-9a-f]{8}$/);
  });

  it('リポジトリの下位にある案件は、ルートからの相対パスを開始の記録に残す', async () => {
    const root = createTempDir();
    const repo = createRepo(root, 'https://github.com/acme/invoice.git');
    const project = join(repo, 'projects', 'billing');
    mkdirSync(project, { recursive: true });

    const runDir = (await open({ cwd: project, home: join(root, 'home') }))._unsafeUnwrap();

    expect(storeOf(runDir)).toContain('/github.com/acme/invoice/');
    expect(JSON.parse(readFileSync(join(runDir, 'started.json'), 'utf8'))).toMatchObject({
      projectPath: 'projects/billing',
    });
  });

  it('git の外のディレクトリでも、そのディレクトリに固有の local/ に置く', async () => {
    const root = createTempDir();
    const cwd = join(root, 'plain');
    mkdirSync(cwd);

    const runDir = (await open({ cwd, home: join(root, 'home') }))._unsafeUnwrap();

    expect(dirname(storeOf(runDir))).toMatch(/\/local\/plain-[0-9a-f]{8}$/);
  });

  it('リモート URL の認証情報を、パスにも書いたファイルにも残さない', async () => {
    const root = createTempDir();
    const home = join(root, 'home');
    const repo = createRepo(root, 'https://user:hunter2@github.com/acme/invoice.git');

    const runDir = (await open({ cwd: repo, home }))._unsafeUnwrap();

    expect(storeOf(runDir)).toBe(join(home, '.keel/qa-runs/github.com/acme/invoice', RUN_ID));
    expect([...listTree(home), ...listTree(join(repo, '.keel'))].join('\n')).not.toContain(
      'hunter2',
    );
    expect(listTree(runDir)).toEqual(['started.json']);
    expect(readFileSync(join(runDir, 'started.json'), 'utf8')).not.toContain('hunter2');
  });

  it('KEEL_QA_RUNS_DIR の絶対パスに置き、ホームには何も作らない', async () => {
    const root = createTempDir();
    const home = join(root, 'home');
    const repo = createRepo(root, 'https://github.com/acme/invoice.git');

    const runDir = (
      await open({ cwd: repo, home, env: { KEEL_QA_RUNS_DIR: join(root, 'mounted') } })
    )._unsafeUnwrap();

    expect(storeOf(runDir)).toBe(join(root, 'mounted/github.com/acme/invoice', RUN_ID));
    expect(existsSync(home)).toBe(false);
  });

  it('KEEL_QA_RUNS_DIR が相対なら、何も作らずに usage_error で止める', async () => {
    const root = createTempDir();
    const home = join(root, 'home');
    const repo = createRepo(root);

    const failure = (
      await open({ cwd: repo, home, env: { KEEL_QA_RUNS_DIR: 'qa-runs' } })
    )._unsafeUnwrapErr();

    expect(failure).toMatchObject({ exitCode: 2, code: 'config_invalid', phase: 'PREFLIGHT' });
    expect(existsSync(join(repo, '.keel'))).toBe(false);
    expect(existsSync(home)).toBe(false);
  });

  const EVIDENCE_FAILURE = {
    exitCode: 3,
    category: 'infra_error',
    code: 'evidence_dir_unavailable',
    phase: 'PREFLIGHT',
  };

  it('実体を作れなければ止め、worktree の中に代わりのディレクトリを作らない', async () => {
    const root = createTempDir();
    const repo = createRepo(root);
    const blocked = join(root, 'blocked');
    writeFileSync(blocked, '');

    const failure = (
      await open({ cwd: repo, home: root, env: { KEEL_QA_RUNS_DIR: blocked } })
    )._unsafeUnwrapErr();

    expect(failure).toMatchObject(EVIDENCE_FAILURE);
    expect(failure.message).toContain('KEEL_QA_RUNS_DIR');
    expect(existsSync(join(repo, '.keel/qa-runs', RUN_ID))).toBe(false);
  });

  it('リンクを作れなければ止め、開始の記録を残さない', async () => {
    const root = createTempDir();
    const home = join(root, 'home');
    const repo = createRepo(root, 'https://github.com/acme/invoice.git');
    mkdirSync(join(repo, '.keel/qa-runs', RUN_ID), { recursive: true });

    const failure = (await open({ cwd: repo, home }))._unsafeUnwrapErr();

    expect(failure).toMatchObject(EVIDENCE_FAILURE);
    expect(listTree(home).filter((path) => path.endsWith('started.json'))).toEqual([]);
    expect(listTree(join(repo, '.keel/qa-runs', RUN_ID))).toEqual([]);
  });

  it.each([
    [
      '.keel がファイル',
      (repo: string): void => {
        writeFileSync(join(repo, '.keel'), '');
      },
    ],
    [
      '.keel/qa-runs が行き先の無いリンク',
      (repo: string): void => {
        mkdirSync(join(repo, '.keel'));
        symlinkSync(join(repo, 'missing'), join(repo, '.keel/qa-runs'));
      },
    ],
  ])('%sなら、保存先に何も作らずに止める', async (_label, breakLinkParent) => {
    const root = createTempDir();
    const home = join(root, 'home');
    const repo = createRepo(root, 'https://github.com/acme/invoice.git');
    breakLinkParent(repo);

    const failure = (await open({ cwd: repo, home }))._unsafeUnwrapErr();

    expect(failure).toMatchObject(EVIDENCE_FAILURE);
    expect(existsSync(home)).toBe(false);
  });

  const modeOf = (path: string): number => statSync(path).mode & 0o777;

  it.each([0o000, 0o022, 0o077])(
    'umask が %i でも、新しく作る段はすべて 0700、開始の記録は 0600 にする',
    async (umask) => {
      const root = createTempDir();
      const home = join(root, 'home');
      const repo = createRepo(root, 'https://github.com/acme/invoice.git');
      const previous = process.umask(umask);
      const result = await open({ cwd: repo, home });
      process.umask(previous);

      const store = storeOf(result._unsafeUnwrap());
      const created = [
        '.keel',
        '.keel/qa-runs',
        '.keel/qa-runs/github.com',
        '.keel/qa-runs/github.com/acme',
        '.keel/qa-runs/github.com/acme/invoice',
      ].map((path) => join(home, path));
      expect([...created, store].map(modeOf)).toEqual([0o700, 0o700, 0o700, 0o700, 0o700, 0o700]);
      expect(modeOf(join(store, 'started.json'))).toBe(0o600);
    },
  );

  it('既にある保存先の根の権限は変えず、その下に作る段だけを 0700 にする', async () => {
    const root = createTempDir();
    const mounted = join(root, 'mounted');
    mkdirSync(mounted);
    chmodSync(mounted, 0o755);
    const repo = createRepo(root, 'https://github.com/acme/invoice.git');

    const runDir = (
      await open({ cwd: repo, home: root, env: { KEEL_QA_RUNS_DIR: mounted } })
    )._unsafeUnwrap();

    expect(modeOf(mounted)).toBe(0o755);
    expect(modeOf(join(mounted, 'github.com'))).toBe(0o700);
    expect(modeOf(storeOf(runDir))).toBe(0o700);
  });

  it('git の出力から場所を読めなければ、推測せずに止める', async () => {
    const root = createTempDir();
    const cwd = DirectoryPathSchema.parse(root);
    const failure = (
      await openQaRunDir(
        {
          args: QaRunArgsSchema.parse({ cwd, qaSha: null, spec: null, grep: null }),
          runId: RUN_ID,
          git: { sha: null, dirty: false },
        },
        {
          now: () => 0,
          env: {},
          homeDir: DirectoryPathSchema.parse(join(root, 'home')),
          exec: (params) =>
            okAsync(
              CheckResultSchema.parse({
                status: 'passed',
                ok: true,
                name: params.name,
                durationMs: 1,
                exitCode: 0,
                stdout: '',
                stderr: '',
              }),
            ),
        },
      )
    )._unsafeUnwrapErr();

    expect(failure).toMatchObject(EVIDENCE_FAILURE);
    expect(listTree(root)).toEqual([]);
  });

  it('同じ runId の実体が既にあれば、上書きせずに止める', async () => {
    const root = createTempDir();
    const home = join(root, 'home');
    const repo = createRepo(root, 'https://github.com/acme/invoice.git');
    const store = join(home, '.keel/qa-runs/github.com/acme/invoice', RUN_ID);
    mkdirSync(store, { recursive: true });
    writeFileSync(join(store, 'report.json'), 'kept');

    expect((await open({ cwd: repo, home }))._unsafeUnwrapErr()).toMatchObject(EVIDENCE_FAILURE);
    expect(listTree(store)).toEqual(['report.json']);
    expect(existsSync(join(repo, '.keel/qa-runs', RUN_ID))).toBe(false);
  });
});
