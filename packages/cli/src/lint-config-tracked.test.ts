import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { newInternalError, validateZodSchema } from '@keel/runtime';
import { okAsync } from 'neverthrow';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runConfigCheck } from './lint-config.ts';
import { runExec } from './runner.ts';
import {
  type CheckResult,
  CheckResultSchema,
  DirectoryPathSchema,
  type ExecRunner,
} from './runner.type.ts';

const cliPackageDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const configPackageDir = resolve(cliPackageDir, '../config');
const templatesDir = join(configPackageDir, 'templates');
const TEMPLATE_SUFFIX = '.template';

const tempDirs: string[] = [];

const createTempDir = (): string => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'keel-lint-tracked-')));
  tempDirs.push(dir);
  return dir;
};

const writeFiles = (cwd: string, files: Readonly<Record<string, string>>): void => {
  Object.entries(files).forEach(([path, content]) => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), content);
  });
};

const git = (cwd: string, ...args: readonly string[]): string =>
  execFileSync('git', ['-c', 'user.name=a', '-c', 'user.email=a@example.com', ...args], {
    cwd,
    encoding: 'utf8',
  });

const templates = Object.fromEntries(
  readdirSync(templatesDir)
    .filter((name) => name.endsWith(TEMPLATE_SUFFIX))
    .map((name) => [
      name.slice(0, -TEMPLATE_SUFFIX.length),
      readFileSync(join(templatesDir, name), 'utf8'),
    ]),
);

const createProject = (files: Readonly<Record<string, string>> = {}): string => {
  const cwd = createTempDir();
  mkdirSync(join(cwd, 'node_modules', '@keel'), { recursive: true });
  symlinkSync(configPackageDir, join(cwd, 'node_modules', '@keel', 'config'), 'dir');
  writeFiles(cwd, {
    ...templates,
    'package.json': '{ "devDependencies": { "@keel/config": "^0.1.0" } }',
    '.gitignore': 'node_modules/\ndist/\n',
    'apps/api/src/main.ts': 'export {};\n',
    ...files,
  });
  return cwd;
};

const createRepository = (files: Readonly<Record<string, string>> = {}): string => {
  const cwd = createProject(files);
  git(cwd, 'init', '-q');
  git(cwd, 'add', '-A');
  return cwd;
};

const check = async (
  cwd: string,
  { fix = false, exec = runExec }: { readonly fix?: boolean; readonly exec?: ExecRunner } = {},
): Promise<CheckResult | undefined> =>
  (await runConfigCheck({ cwd: DirectoryPathSchema.parse(cwd), fix, exec }))._unsafeUnwrap()[0];

const newStubbedExec =
  (
    option: string,
    result: {
      readonly status: 'passed' | 'failed';
      readonly ok: boolean;
      readonly exitCode: number;
      readonly stdout: string;
      readonly stderr: string;
    },
  ): ExecRunner =>
  (params) =>
    params.args.some((arg) => arg === option)
      ? validateZodSchema(CheckResultSchema, { ...result, name: params.name, durationMs: 1 })
          .mapErr(newInternalError)
          .asyncAndThen((parsed) => okAsync(parsed))
      : runExec(params);

const newFailingExec = (option: string): ExecRunner =>
  newStubbedExec(option, {
    status: 'failed',
    ok: false,
    exitCode: 128,
    stdout: '',
    stderr: 'fatal: 理由',
  });

const newLinkProblem = (path: string): string =>
  `${path}: Git にシンボリックリンクとして入っています。実体のファイル（ディレクトリ）に置き換えて、git add で入れ直してください（ディスクの状態ではなく、Git に入っている種類で決めます）`;

const newIgnoredProblem = (path: string): string =>
  `${path}: .gitignore に当たるファイルが Git に入っています。Git から外す（git rm --cached <パス>）か、.gitignore の行を直してください`;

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

describe('Git に入っているシンボリックリンク', () => {
  it('ファイルへのリンクとディレクトリへのリンクを、1 つのパスに 1 行ずつ、直し方を添えて断る', async () => {
    const cwd = createProject({ 'shared-files/value.ts': 'export {};\n' });
    symlinkSync('../../../shared-files', join(cwd, 'apps/api/src/linked'), 'dir');
    symlinkSync('package.json', join(cwd, 'リンク "1".json'));
    git(cwd, 'init', '-q');
    git(cwd, 'add', '-A');

    expect(await check(cwd)).toMatchObject({
      status: 'failed',
      ok: false,
      exitCode: 1,
      stderr: [newLinkProblem('apps/api/src/linked'), newLinkProblem('リンク "1".json')].join('\n'),
    });
  });

  it('ディスクの状態ではなく、Git に入っている種類で決める', async () => {
    const cwd = createRepository();
    const blob = git(cwd, 'hash-object', '-w', '--stdin').trim();
    git(cwd, 'update-index', '--add', '--cacheinfo', `120000,${blob},apps/api/src/only-index`);
    symlinkSync('main.ts', join(cwd, 'apps/api/src/untracked.ts'));

    expect((await check(cwd))?.stderr).toBe(newLinkProblem('apps/api/src/only-index'));
  });

  const createRepositoryWithReplacedLinks = (): string => {
    const cwd = createProject({ 'shared-files/value.ts': 'export {};\n' });
    symlinkSync('../../../shared-files', join(cwd, 'apps/api/src/linked'), 'dir');
    symlinkSync('main.ts', join(cwd, 'apps/api/src/linked.ts'));
    git(cwd, 'init', '-q');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'init');
    rmSync(join(cwd, 'apps/api/src/linked'));
    rmSync(join(cwd, 'apps/api/src/linked.ts'));
    writeFiles(cwd, {
      'apps/api/src/linked/value.ts': 'export {};\n',
      'apps/api/src/linked.ts': 'export {};\n',
    });
    return cwd;
  };

  it('ディスクだけを実体に置き換えても失敗し、git add で入れ直すことを伝える', async () => {
    const result = await check(createRepositoryWithReplacedLinks());

    expect(result).toMatchObject({
      status: 'failed',
      exitCode: 1,
      stderr: ['apps/api/src/linked', 'apps/api/src/linked.ts'].map(newLinkProblem).join('\n'),
    });
    expect(result?.stderr).toContain('git add');
  });

  it('実体に置き換えて git add で入れ直せば通る', async () => {
    const cwd = createRepositoryWithReplacedLinks();
    git(cwd, 'add', '-A');

    expect(await check(cwd)).toMatchObject({ status: 'passed', ok: true, stderr: '' });
  });

  it('マージの途中で同じパスが複数の段にあっても、1 行だけ出す', async () => {
    const cwd = createRepository();
    const blob = git(cwd, 'hash-object', '-w', '--stdin').trim();
    execFileSync('git', ['update-index', '--index-info'], {
      cwd,
      input: [1, 2, 3].map((stage) => `120000 ${blob} ${String(stage)}\tmerging\n`).join(''),
    });

    expect((await check(cwd))?.stderr).toBe(newLinkProblem('merging'));
  });

  it('改行の入ったパスも断る', async () => {
    const cwd = createRepository();
    const blob = git(cwd, 'hash-object', '-w', '--stdin').trim();
    git(cwd, 'update-index', '--add', '--cacheinfo', `120000,${blob},apps/a\nb`);

    expect((await check(cwd))?.stderr).toBe(newLinkProblem('apps/a\nb'));
  });

  it('実行できるファイルとサブモジュールは断らない', async () => {
    const cwd = createRepository();
    const blob = git(cwd, 'hash-object', '-w', '--stdin').trim();
    git(cwd, 'update-index', '--add', '--cacheinfo', `100755,${blob},scripts/run.sh`);
    git(cwd, 'update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},vendor`);

    expect(await check(cwd)).toMatchObject({ status: 'passed', ok: true, stderr: '' });
  });

  it('Git のリポジトリでなければ、判定しない', async () => {
    const cwd = createProject();
    symlinkSync('main.ts', join(cwd, 'apps/api/src/linked.ts'));

    expect(await check(cwd)).toMatchObject({ status: 'passed', ok: true, stderr: '' });
  });

  it('一覧を取れなければ、何が失敗したかを添えて終了コード 2 で失敗する', async () => {
    expect(await check(createRepository(), { exec: newFailingExec('--stage') })).toMatchObject({
      status: 'failed',
      ok: false,
      exitCode: 2,
      stderr: expect.stringContaining(
        'git ls-files -z --stage が失敗したため、シンボリックリンクを確かめられません（終了コード 128）: fatal: 理由',
      ),
    });
  });

  it.each([
    { title: '読めない項目だけ', stdout: '読めない行\0' },
    { title: '読める項目の後ろ', stdout: `100644 ${'1'.repeat(40)} 0\ta.ts\0読めない行\0` },
  ])('一覧に読めない項目があれば、終了コード 2 で失敗する（$title）', async ({ stdout }) => {
    const exec = newStubbedExec('--stage', {
      status: 'passed',
      ok: true,
      exitCode: 0,
      stdout,
      stderr: '',
    });

    expect(await check(createRepository(), { exec })).toMatchObject({
      status: 'failed',
      ok: false,
      exitCode: 2,
      stderr: expect.stringContaining(
        'git ls-files -z --stage の出力を読めないため、シンボリックリンクを確かめられません: "読めない行"',
      ),
    });
  });
});

describe('Git に入っているのに .gitignore に当たるファイル', () => {
  const trackIgnored = (cwd: string, paths: readonly string[]): void => {
    writeFiles(cwd, Object.fromEntries(paths.map((path) => [path, ''])));
    git(cwd, 'add', '-f', ...paths);
  };

  it('1 つのパスに 1 行ずつ、直し方を添えて断る', async () => {
    const cwd = createRepository();
    trackIgnored(cwd, ['packages/shared/dist/値 "1".js', 'apps/web/dist/index.js']);

    expect(await check(cwd)).toMatchObject({
      status: 'failed',
      ok: false,
      exitCode: 1,
      stderr: ['apps/web/dist/index.js', 'packages/shared/dist/値 "1".js']
        .map(newIgnoredProblem)
        .join('\n'),
    });
  });

  it('下位のディレクトリの .gitignore にも従う', async () => {
    const cwd = createRepository({ 'apps/api/.gitignore': 'local.ts\n' });
    trackIgnored(cwd, ['apps/api/src/local.ts', 'apps/web/src/local.ts']);

    expect((await check(cwd))?.stderr).toBe(newIgnoredProblem('apps/api/src/local.ts'));
  });

  it('.gitignore の否定の行で外したファイルは断らない', async () => {
    const cwd = createRepository({ 'apps/api/.gitignore': '*.log\n!keep.log\n' });
    trackIgnored(cwd, ['apps/api/keep.log', 'apps/api/drop.log']);

    expect((await check(cwd))?.stderr).toBe(newIgnoredProblem('apps/api/drop.log'));
  });

  it('リポジトリの下位にある案件では、上の .gitignore にも従い、案件の中のパスだけを、案件からの相対パスで出す', async () => {
    const root = createTempDir();
    const cwd = join(root, 'project');
    renameSync(createProject({ '.gitignore': 'node_modules/\n' }), cwd);
    writeFiles(root, { '.gitignore': 'dist/\n' });
    git(root, 'init', '-q');
    git(root, 'add', '-A');
    trackIgnored(root, ['dist/outside.js', 'project/apps/web/dist/index.js']);

    expect((await check(cwd))?.stderr).toBe(newIgnoredProblem('apps/web/dist/index.js'));
  });

  it('Git に入っていないファイルなら、.gitignore に当たっても断らない', async () => {
    const cwd = createRepository();
    writeFiles(cwd, { 'apps/web/dist/index.js': '', 'dist/index.js': '' });

    expect(await check(cwd)).toMatchObject({ status: 'passed', ok: true, stderr: '' });
  });

  it('利用者のグローバルの無視の設定にだけ当たるファイルは断らない', async () => {
    const home = createTempDir();
    writeFiles(home, {
      gitignore: 'main.ts\n',
      gitconfig: `[core]\n\texcludesFile = ${join(home, 'gitignore')}\n`,
      '.config/git/ignore': 'main.ts\n',
    });
    const cwd = createRepository();
    vi.stubEnv('HOME', home);
    writeFileSync(join(home, '.gitconfig'), readFileSync(join(home, 'gitconfig'), 'utf8'));
    git(cwd, 'config', 'core.excludesFile', join(home, 'gitignore'));

    expect(git(cwd, 'ls-files', '-ci', '--exclude-standard')).toBe('apps/api/src/main.ts\n');
    expect(await check(cwd)).toMatchObject({ status: 'passed', ok: true, stderr: '' });
  });

  it('.git/info/exclude にだけ当たるファイルは断らない', async () => {
    const cwd = createRepository();
    writeFiles(cwd, { '.git/info/exclude': 'main.ts\n' });

    expect(git(cwd, 'ls-files', '-ci', '--exclude-standard')).toBe('apps/api/src/main.ts\n');
    expect(await check(cwd)).toMatchObject({ status: 'passed', ok: true, stderr: '' });
  });

  it.each(['true', 'false'])(
    '手元の core.ignoreCase が %s でも、大文字と小文字を区別して決める',
    async (ignoreCase) => {
      const cwd = createRepository({ '.gitignore': 'node_modules/\nMAIN.ts\n' });
      git(cwd, 'config', 'core.ignoreCase', ignoreCase);
      git(cwd, 'add', '-f', 'apps/api/src/main.ts');

      expect(await check(cwd)).toMatchObject({ status: 'passed', ok: true, stderr: '' });
    },
  );

  it('一覧を取れなければ、何が失敗したかを添えて終了コード 2 で失敗する', async () => {
    expect(await check(createRepository(), { exec: newFailingExec('--ignored') })).toMatchObject({
      status: 'failed',
      ok: false,
      exitCode: 2,
      stderr:
        'git -c core.ignoreCase=false ls-files -z --stage --cached --ignored --exclude-per-directory=.gitignore が失敗したため、.gitignore に当たるファイルを確かめられません（終了コード 128）: fatal: 理由',
    });
  });
});

describe('Git に入っているファイルの検査の組み合わせ', () => {
  const createMixedRepository = (): string => {
    const cwd = createProject({ 'apps/api/src/bad.TS': '', 'apps/web/biome.json': '{}' });
    symlinkSync('main.ts', join(cwd, 'apps/api/src/linked.ts'));
    git(cwd, 'init', '-q');
    writeFiles(cwd, { 'dist/index.js': '' });
    git(cwd, 'add', '-A');
    git(cwd, 'add', '-f', 'dist/index.js');
    return cwd;
  };
  const listPaths = (result: CheckResult | undefined): readonly string[] =>
    (result?.stderr ?? '').split('\n').map((line) => line.split(': ')[0] ?? '');

  it.each([{ fix: false }, { fix: true }])(
    'fix が $fix でも、綴り・リンク・無視を 1 回でまとめて、この順に出し、どれも書き換えない',
    async ({ fix }) => {
      const cwd = createMixedRepository();
      const before = git(cwd, 'status', '--porcelain');

      const result = await check(cwd, { fix });

      expect(result).toMatchObject({ status: 'failed', exitCode: 1, stdout: '' });
      expect(listPaths(result)).toEqual([
        'apps/web/biome.json',
        'apps/api/src/bad.TS',
        'apps/api/src/linked.ts',
        'dist/index.js',
      ]);
      expect(git(cwd, 'status', '--porcelain')).toBe(before);
    },
  );

  it('無視の一覧だけを取れなくても、綴りとリンクの問題は出す', async () => {
    const result = await check(createMixedRepository(), { exec: newFailingExec('--ignored') });

    expect(result?.exitCode).toBe(2);
    expect(listPaths(result).slice(0, 3)).toEqual([
      'apps/web/biome.json',
      'apps/api/src/bad.TS',
      'apps/api/src/linked.ts',
    ]);
    expect(listPaths(result)).toHaveLength(4);
  });

  it('リンクの一覧だけを取れなくても、綴りと無視の問題は出す', async () => {
    const exec: ExecRunner = (params) =>
      params.args.some((arg) => arg === '--ignored')
        ? runExec(params)
        : newFailingExec('--stage')(params);

    const result = await check(createMixedRepository(), { exec });

    expect(result?.exitCode).toBe(2);
    expect(listPaths(result)).toEqual([
      'apps/web/biome.json',
      'apps/api/src/bad.TS',
      expect.stringContaining('git ls-files -z --stage が失敗したため'),
      'dist/index.js',
    ]);
  });
});

describe('テンプレートどおりの案件', () => {
  it('コミットした Git のリポジトリで、config が通り、1 行も出ない', async () => {
    const cwd = createRepository();
    git(cwd, 'commit', '-q', '-m', 'init');

    expect(git(cwd, 'status', '--porcelain')).toBe('');
    expect(await check(cwd)).toMatchObject({ status: 'passed', ok: true, stdout: '', stderr: '' });
  });
});
