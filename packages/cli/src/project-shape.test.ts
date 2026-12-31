import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveProjectShape, SOURCE_EXTENSIONS } from './project-shape.ts';
import { DirectoryPathSchema } from './runner.type.ts';

const cliPackageDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const keelRootDir = resolve(cliPackageDir, '../..');

const BOTH_APPS = {
  'apps/api/src/main.ts': 'export {};\n',
  'apps/web/src/main.tsx': 'export {};\n',
};
const API_ONLY = { 'apps/api/src/main.ts': 'export {};\n' };
const MISSING_APP_GUIDANCE =
  'ディレクトリがありません。作るか、使うアプリだけを keel.config.json の apps に書いてください（例: "apps": ["api"]）';
const ROOT_PLACES = '使える場所: apps, packages, e2e, scripts';
const DEPENDENCY_GUIDANCE = '@keel/cli を packages/ に置かず、依存として入れてください';

const tempDirs: string[] = [];

const createTempDir = (): string => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'keel-shape-')));
  tempDirs.push(dir);
  return dir;
};

const writeFiles = (cwd: string, files: Readonly<Record<string, string>>): void => {
  Object.entries(files).forEach(([path, content]) => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), content);
  });
};

const createProject = (params: {
  readonly files?: Readonly<Record<string, string>>;
  readonly config?: string;
}): string => {
  const cwd = createTempDir();
  mkdirSync(join(cwd, '.git'));
  writeFiles(cwd, { 'keel.config.json': params.config ?? '{}', ...(params.files ?? BOTH_APPS) });
  return cwd;
};

const resolveShape = (cwd: string): ReturnType<typeof resolveProjectShape> =>
  resolveProjectShape(DirectoryPathSchema.parse(cwd));

const resolveShapeWhileRestricted = (params: {
  readonly cwd: string;
  readonly path: string;
  readonly mode: number;
}): ReturnType<typeof resolveProjectShape> => {
  chmodSync(params.path, params.mode);
  const shape = resolveShape(params.cwd);
  chmodSync(params.path, 0o700);
  return shape;
};

const layoutProblems = (cwd: string): readonly string[] => {
  const error = resolveShape(cwd)._unsafeUnwrapErr();
  expect(error).toMatchObject({ kind: 'ProjectShape', code: 'layout' });
  return error.problems;
};

const createRootWithCopiedCli = (files: Readonly<Record<string, string>>): string => {
  const cwd = createTempDir();
  const copiedCli = join(cwd, 'packages', 'cli');
  cpSync(join(cliPackageDir, 'src'), join(copiedCli, 'src'), {
    recursive: true,
    filter: (path) => !path.endsWith('.test.ts'),
  });
  writeFiles(cwd, { 'packages/cli/package.json': '{ "type": "module" }', ...files });
  symlinkSync(join(cliPackageDir, 'node_modules'), join(copiedCli, 'node_modules'), 'dir');
  return cwd;
};

const resolveShapeWithCopiedCli = (cwd: string): unknown => {
  const entry = pathToFileURL(join(cwd, 'packages', 'cli', 'src', 'project-shape.ts')).href;
  const script = [
    `import { resolveProjectShape } from ${JSON.stringify(entry)};`,
    'const result = resolveProjectShape(process.argv[1]);',
    'console.log(JSON.stringify(result.match((shape) => shape, (error) => error)));',
  ].join('\n');
  const { stdout, stderr } = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', script, cwd],
    { encoding: 'utf8' },
  );
  expect(stderr).toBe('');
  return JSON.parse(stdout);
};

afterEach(() => {
  tempDirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

describe('案件と判定する形', () => {
  it('宣言が無ければ、api と web の両方を使う案件として返す', () => {
    const cwd = createProject({});

    expect(resolveShape(cwd)._unsafeUnwrap()).toEqual({
      kind: 'project',
      root: cwd,
      apps: new Set(['api', 'web']),
      repository: { kind: 'root' },
    });
  });

  it('x21: api だけを宣言した案件は、apps/web が無くても通る', () => {
    const cwd = createProject({ config: '{ "apps": ["api"] }', files: API_ONLY });

    expect(resolveShape(cwd)._unsafeUnwrap()).toMatchObject({ apps: new Set(['api']) });
  });

  it('リンクで渡しても、実体のパスをルートとして返す', () => {
    const cwd = createProject({});
    const link = join(createTempDir(), 'project');
    symlinkSync(cwd, link, 'dir');

    expect(resolveShape(link)._unsafeUnwrap()).toMatchObject({ kind: 'project', root: cwd });
  });

  it('.git がファイルの作業ツリーも、リポジトリの直下とみなす', () => {
    const cwd = createProject({});
    rmSync(join(cwd, '.git'), { recursive: true });
    writeFileSync(join(cwd, '.git'), 'gitdir: /somewhere/else\n');

    expect(resolveShape(cwd)._unsafeUnwrap()).toMatchObject({ repository: { kind: 'root' } });
  });

  it('.git がどこにも無ければ、リポジトリが無いことを添えて成功にする', () => {
    const cwd = createProject({});
    rmSync(join(cwd, '.git'), { recursive: true });

    expect(resolveShape(cwd)._unsafeUnwrap()).toMatchObject({
      kind: 'project',
      repository: { kind: 'absent' },
    });
  });

  it.each([
    ['scripts/ のソース', 'scripts/qa-env/main.mjs'],
    ['packages/ のソース', 'packages/shared/src/a.ts'],
    ['e2e/ のソース', 'e2e/tests/a.spec.ts'],
    ['ルート直下の設定ファイル', 'eslint.config.mjs'],
    ['許可外のディレクトリの .css', 'services/billing/a.css'],
    ['許可外のディレクトリの .html', 'assets/a.html'],
    ['許可外のディレクトリの .sql', 'services/billing/a.sql'],
    ['許可外のディレクトリの .sh', '.github/a.sh'],
    ['許可外のディレクトリの .tf', 'infra/main.tf'],
    ['docs/ のソース以外', 'docs/blueprint.md'],
    ['名前の途中だけが拡張子に見えるファイル', 'docs/a.ts.md'],
    ['依存のディレクトリの中のソース', 'node_modules/x/index.js'],
    ['許可外のディレクトリの node_modules の中のソース', 'infra/node_modules/x/index.js'],
    ['.keel の中のソース', '.keel/runs/a.ts'],
    ['.direnv の中のソース', '.direnv/a.js'],
    ['playwright-report の中のソース', 'playwright-report/trace/a.js'],
    ['test-results の中のソース', 'test-results/a.ts'],
    ['宣言していない名前の、ソースの無いディレクトリ', 'apps/backend/README.md'],
  ])('%s では止めない', (_label, path) => {
    const cwd = createProject({ files: { ...BOTH_APPS, [path]: '' } });

    expect(resolveShape(cwd)._unsafeUnwrap()).toMatchObject({ kind: 'project' });
  });
});

describe('ソースの置き場所の誤り', () => {
  it.each([
    ['w4', 'services/billing/src/a.ts', 'services'],
    ['v17', 'docs/hidden/BadName.ts', 'docs'],
    ['ルートの src', 'src/a.ts', 'src'],
    ['隠しディレクトリ', '.tools/a.js', '.tools'],
    ['深い階層の生成物と同じ名前', 'infra/.keel/a.ts', 'infra'],
  ])('%s: 許可外のディレクトリにソース %s があると止める', (_label, path, directory) => {
    const cwd = createProject({ files: { ...BOTH_APPS, [path]: '' } });

    expect(layoutProblems(cwd)).toEqual([
      `${directory}: ここにソースは置けません (${path})。${ROOT_PLACES}`,
    ]);
  });

  it('ソースの拡張子は ESLint プラグインの一覧と同じで、どれでも止める', () => {
    const plugin = readFileSync(join(keelRootDir, 'packages/eslint-plugin/src/index.ts'), 'utf8');
    const listOf = (name: string): readonly string[] =>
      [
        ...(
          new RegExp(`export const ${name} = \\[([^\\]]*)\\]`, 'u').exec(plugin)?.[1] ?? ''
        ).matchAll(/'(\w+)'/gu),
      ].flatMap(([, extension]) => extension ?? []);

    expect(plugin).toContain(
      'export const SOURCE_EXTENSIONS = [...TS_SOURCE_EXTENSIONS, ...JS_SOURCE_EXTENSIONS] as const;',
    );
    expect(SOURCE_EXTENSIONS).toEqual([
      ...listOf('TS_SOURCE_EXTENSIONS'),
      ...listOf('JS_SOURCE_EXTENSIONS'),
    ]);
  });

  it.each(['ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs', 'TS'])(
    '拡張子 .%s のファイルをソースとして数える',
    (extension) => {
      const path = `services/a.${extension}`;
      const cwd = createProject({ files: { ...BOTH_APPS, [path]: '' } });

      expect(layoutProblems(cwd)).toEqual([
        `services: ここにソースは置けません (${path})。${ROOT_PLACES}`,
      ]);
    },
  );

  it('最初に見つかったファイルを 1 つだけ添え、ディレクトリごとに 1 行で並べる', () => {
    const cwd = createProject({
      files: { ...BOTH_APPS, 'tools/b.ts': '', 'services/z/a.ts': '', 'services/b/c.ts': '' },
    });

    expect(layoutProblems(cwd)).toEqual([
      `services: ここにソースは置けません (services/b/c.ts)。${ROOT_PLACES}`,
      `tools: ここにソースは置けません (tools/b.ts)。${ROOT_PLACES}`,
    ]);
  });

  it.each(['shared', 'packages'])(
    'x23: ルート直下の %s がディレクトリへのリンクなら、中をたどらずに止める',
    (name) => {
      const target = createTempDir();
      writeFiles(target, { 'a.ts': '' });
      const cwd = createProject({});
      symlinkSync(target, join(cwd, name), 'dir');

      expect(layoutProblems(cwd)).toEqual([
        `${name}: ディレクトリへのリンクは置けません。実体のディレクトリを置いてください`,
      ]);
    },
  );

  it('ルート直下の、ファイルへのリンクと切れたリンクでは止めない', () => {
    const cwd = createProject({ files: { ...BOTH_APPS, 'AGENTS.md': '' } });
    symlinkSync('AGENTS.md', join(cwd, 'CLAUDE.md'));
    symlinkSync('missing', join(cwd, 'broken'));

    expect(resolveShape(cwd)._unsafeUnwrap()).toMatchObject({ kind: 'project' });
  });

  it('ルート直下の循環するリンクは、ディレクトリへのリンクとして止める', () => {
    const cwd = createProject({});
    symlinkSync('loop', join(cwd, 'loop'));

    expect(layoutProblems(cwd)).toEqual([
      'loop: ディレクトリへのリンクは置けません。実体のディレクトリを置いてください',
    ]);
  });

  it('ルート直下の、権限が無く先を確かめられないリンクは、ディレクトリへのリンクとして止める', () => {
    const locked = createTempDir();
    mkdirSync(join(locked, 'inner'));
    const cwd = createProject({});
    symlinkSync(join(locked, 'inner'), join(cwd, 'secrets'));

    const shape = resolveShapeWhileRestricted({ cwd, path: locked, mode: 0o000 });

    expect(shape._unsafeUnwrapErr()).toEqual({
      kind: 'ProjectShape',
      code: 'layout',
      problems: ['secrets: ディレクトリへのリンクは置けません。実体のディレクトリを置いてください'],
    });
  });

  it('許可外のディレクトリの中の循環するリンクは、たどらず、止めない', () => {
    const cwd = createProject({ files: { ...BOTH_APPS, 'docs/a.md': '' } });
    symlinkSync('loop', join(cwd, 'docs', 'loop'));

    expect(resolveShape(cwd)._unsafeUnwrap()).toMatchObject({ kind: 'project' });
  });

  it('許可外のディレクトリを読めなければ、読み込めないことを添えて止める', () => {
    const cwd = createProject({ files: { ...BOTH_APPS, 'services/a.md': '' } });

    const shape = resolveShapeWhileRestricted({ cwd, path: join(cwd, 'services'), mode: 0o300 });

    expect(shape._unsafeUnwrapErr()).toEqual({
      kind: 'ProjectShape',
      code: 'layout',
      problems: [expect.stringMatching(/^services: 読み込めません: .*EACCES/u)],
    });
  });

  it('依存のディレクトリはリンクでも止めない', () => {
    const cwd = createProject({});
    symlinkSync(createTempDir(), join(cwd, 'node_modules'), 'dir');

    expect(resolveShape(cwd)._unsafeUnwrap()).toMatchObject({ kind: 'project' });
  });
});

describe('apps の宣言と実物の食い違い', () => {
  it('w5・v5b: 別の名前のアプリは、無い apps/api・apps/web と合わせて止める', () => {
    const cwd = createProject({
      files: { 'apps/backend/src/a.ts': '', 'apps/frontend/src/a.tsx': '' },
    });

    expect(layoutProblems(cwd)).toEqual([
      `apps/api: ${MISSING_APP_GUIDANCE}`,
      `apps/web: ${MISSING_APP_GUIDANCE}`,
      'apps/backend: ここにソースは置けません (apps/backend/src/a.ts)。使える場所: apps/api, apps/web',
      'apps/frontend: ここにソースは置けません (apps/frontend/src/a.tsx)。使える場所: apps/api, apps/web',
    ]);
  });

  it.each([
    ['v21: 宣言なしで apps/web が無い', '{}', API_ONLY, 'web'],
    ['宣言した apps/web が無い', '{ "apps": ["web"] }', {}, 'web'],
    ['apps/api がファイル', '{ "apps": ["api"] }', { 'apps/api': '' }, 'api'],
    ['大文字の apps/API', '{ "apps": ["api"] }', { 'apps/API/README.md': '' }, 'api'],
  ])('%s と止める', (_label, config, files, name) => {
    expect(layoutProblems(createProject({ config, files }))).toEqual([
      `apps/${name}: ${MISSING_APP_GUIDANCE}`,
    ]);
  });

  it('宣言していない apps/web にソースがあると止める', () => {
    const cwd = createProject({ config: '{ "apps": ["api"] }' });

    expect(layoutProblems(cwd)).toEqual([
      'apps/web: ここにソースは置けません (apps/web/src/main.tsx)。使える場所: apps/api',
    ]);
  });

  it('apps の直下に置いたソースのファイルも止める', () => {
    const cwd = createProject({ files: { ...BOTH_APPS, 'apps/shared.ts': '' } });

    expect(layoutProblems(cwd)).toEqual([
      'apps/shared.ts: ここにソースは置けません (apps/shared.ts)。使える場所: apps/api, apps/web',
    ]);
  });

  it('apps/api がディレクトリへのリンクなら止める', () => {
    const cwd = createProject({ files: { 'apps/web/src/main.tsx': '' } });
    symlinkSync(createTempDir(), join(cwd, 'apps', 'api'), 'dir');

    expect(layoutProblems(cwd)).toEqual([
      'apps/api: ディレクトリへのリンクは置けません。実体のディレクトリを置いてください',
    ]);
  });

  it('apps の直下の循環するリンクは、ディレクトリへのリンクとして止める', () => {
    const cwd = createProject({});
    symlinkSync('loop', join(cwd, 'apps', 'loop'));

    expect(layoutProblems(cwd)).toEqual([
      'apps/loop: ディレクトリへのリンクは置けません。実体のディレクトリを置いてください',
    ]);
  });

  it('apps を読めなければ、読み込めないことを添えて止める', () => {
    const cwd = createProject({});

    const shape = resolveShapeWhileRestricted({ cwd, path: join(cwd, 'apps'), mode: 0o300 });

    expect(shape._unsafeUnwrapErr()).toEqual({
      kind: 'ProjectShape',
      code: 'layout',
      problems: [expect.stringMatching(/^apps: 読み込めません: .*EACCES/u)],
    });
  });
});

describe('案件と判定できない場所', () => {
  it('w20b: keel.config.json が無ければ、案件のルートで実行するよう案内する', () => {
    const cwd = createTempDir();
    writeFiles(cwd, { 'package.json': '{}', 'src/a.ts': '' });

    expect(resolveShape(cwd)._unsafeUnwrapErr()).toEqual({
      kind: 'ProjectShape',
      code: 'unknown',
      problems: ['keel.config.json がありません。案件のルートで実行してください'],
    });
  });

  it('存在しない場所では、例外を投げずに unknown を返す', () => {
    const error = resolveShape(join(createTempDir(), 'missing'))._unsafeUnwrapErr();

    expect(error.code).toBe('unknown');
    expect(error.problems).toEqual([expect.stringMatching(/^ルートを読み込めません: .*ENOENT/u)]);
  });

  it.each([
    ['JSON として壊れている', '{\n  "roles": [\n'],
    ['知らないアプリを宣言した', '{ "apps": ["backend"] }'],
    ['知らないキーを持つ', '{ "app": ["api"] }'],
  ])('%s keel.config.json は invalid_config として 1 行で返す', (_label, config) => {
    const error = resolveShape(createProject({ config }))._unsafeUnwrapErr();

    expect(error.code).toBe('invalid_config');
    expect(error.problems).toEqual([expect.stringMatching(/^keel\.config\.json: [^\n]+$/u)]);
  });

  it.each([
    ['ディレクトリ', (path: string) => mkdirSync(path)],
    ['ファイル', (path: string) => writeFileSync(path, 'gitdir: /somewhere/else\n')],
  ])('上の階層に%sの .git がある、下位の案件は nested で断る', (_label, createGitEntry) => {
    const repository = createTempDir();
    createGitEntry(join(repository, '.git'));
    const cwd = join(repository, 'products', 'billing');
    writeFiles(cwd, { 'keel.config.json': '{}', ...BOTH_APPS });

    expect(resolveShape(cwd)._unsafeUnwrapErr()).toEqual({
      kind: 'ProjectShape',
      code: 'nested',
      problems: ['案件が git リポジトリの下位にあります。案件はリポジトリの直下に置いてください'],
    });
  });
});

describe('keel 自身', () => {
  it('この CLI を含む keel のリポジトリは keel と判定する', () => {
    expect(resolveShape(keelRootDir)._unsafeUnwrap()).toEqual({
      kind: 'keel',
      root: realpathSync(keelRootDir),
    });
  });

  it('CLI の写しだけを packages に持つルートは、keel と同じ形なので keel と判定する', () => {
    const cwd = createRootWithCopiedCli({ 'docs/a.md': '' });

    expect(resolveShapeWithCopiedCli(cwd)).toEqual({ kind: 'keel', root: cwd });
  });

  it('w1: CLI を packages/cli に写した案件は、案件の印と知らないパッケージを挙げて断る', () => {
    const cwd = createRootWithCopiedCli({
      'keel.config.json': '{}',
      'e2e/a.spec.ts': '',
      'packages/shared/src/a.ts': '',
      ...BOTH_APPS,
    });

    expect(resolveShapeWithCopiedCli(cwd)).toEqual({
      kind: 'ProjectShape',
      code: 'contradictory',
      problems: [
        `keel 自身の CLI で実行していますが、案件の keel.config.json, apps, e2e があります。${DEPENDENCY_GUIDANCE}`,
        `keel 自身の CLI で実行していますが、keel のものではない packages/shared があります。${DEPENDENCY_GUIDANCE}`,
      ],
    });
  });

  it.each([
    ['keel.config.json', 'keel.config.json', '案件の keel.config.json'],
    ['apps', 'apps/README.md', '案件の apps'],
    ['e2e', 'e2e/README.md', '案件の e2e'],
    ['知らないパッケージ', 'packages/billing/README.md', 'keel のものではない packages/billing'],
    ['packages 直下のソース', 'packages/a.ts', 'keel のものではない packages/a.ts'],
  ])('CLI の写しがあり、%s だけが加わったルートも断る', (_label, path, found) => {
    const cwd = createRootWithCopiedCli({ [path]: '{}' });

    expect(resolveShapeWithCopiedCli(cwd)).toEqual({
      kind: 'ProjectShape',
      code: 'contradictory',
      problems: [`keel 自身の CLI で実行していますが、${found} があります。${DEPENDENCY_GUIDANCE}`],
    });
  });

  it('keel 自身でソースを置けるのは packages だけにする', () => {
    const cwd = createRootWithCopiedCli({ 'scripts/a.mjs': '' });

    expect(resolveShapeWithCopiedCli(cwd)).toEqual({
      kind: 'ProjectShape',
      code: 'layout',
      problems: ['scripts: ここにソースは置けません (scripts/a.mjs)。使える場所: packages'],
    });
  });
});
