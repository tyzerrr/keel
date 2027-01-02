import { execFileSync } from 'node:child_process';
import {
  cpSync,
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
const WORKSPACE_FILE = 'pnpm-workspace.yaml';
const WORKSPACE_CONTENT = 'packages:\n  - packages/*\n  - apps/*\n';
const NOT_REGULAR_PROBLEM = `${WORKSPACE_FILE}: 通常のファイルではありません。削除して、通常のファイルで作ってください`;

const tempDirs: string[] = [];

const createTempDir = (): string => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'keel-lint-dependency-sources-')));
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
    'package.json': '{ "devDependencies": { "@keel/config": "link:../keel/packages/config" } }',
    '.gitignore': 'node_modules/\ndist/\n',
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

const newManifestProblem = (path: string): string =>
  `${path}: パッケージの設定は package.json だけに書いてください。必要な内容を package.json へ移して、このファイルを削除してください`;

const newHookProblem = (path: string): string =>
  `${path}: pnpm のフックは使えません。このファイルを削除してください`;

const newExtraWorkspaceProblem = (path: string): string =>
  `${path}: pnpm のワークスペースの設定は、ルートの ${WORKSPACE_FILE} の 1 つだけにしてください。このファイルを削除してください`;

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

const FORBIDDEN_FILES = [
  ...[
    'package.json5',
    'package.yaml',
    'package.yml',
    'PACKAGE.JSON5',
    'Package.Yaml',
    'apps/api/package.yaml',
    'packages/shared/src/package.json5',
    'apps/a\nb/package.yml',
  ].map((path) => ({ path, problem: newManifestProblem(path) })),
  ...[
    '.pnpmfile.cjs',
    '.pnpmfile.mjs',
    'pnpmfile.mjs',
    'pnpmfile',
    'Pnpmfile.cjs',
    'apps/web/.pnpmfile.cjs',
    'apps/a\nb/.pnpmfile.cjs',
  ].map((path) => ({ path, problem: newHookProblem(path) })),
  ...[
    'pnpm-workspace.yml',
    'Pnpm-Workspace.yaml',
    'pnpm-workspace.YAML',
    'apps/api/pnpm-workspace.yaml',
    'packages/shared/PNPM-WORKSPACE.yml',
    'apps/a\nb/pnpm-workspace.yaml',
  ].map((path) => ({ path, problem: newExtraWorkspaceProblem(path) })),
];

describe('pnpm が読むファイルの置き場所', () => {
  it.each(FORBIDDEN_FILES.flatMap((file) => [false, true].map((fix) => ({ ...file, fix }))))(
    '$path は失敗し、消さずに直し方を出す（--fix: $fix）',
    async ({ path, problem, fix }) => {
      const cwd = createProject({ [path]: '' });

      const result = await check(cwd, fix);

      expect(result).toMatchObject({ ok: false, exitCode: 1, stdout: '' });
      expect(result?.stderr).toBe(problem);
      expect(readFileSync(join(cwd, path), 'utf8')).toBe('');
    },
  );

  it('ディスクに無くても、Git に入っていれば 1 回だけ報告する', async () => {
    const paths = [
      'docs/package.yaml',
      'docs/.pnpmfile.cjs',
      'docs/pnpm-workspace.yaml',
      'package.json5',
    ];
    const cwd = createProject(Object.fromEntries(paths.map((path) => [path, ''])));
    git(cwd, 'init', '-q');
    git(cwd, 'add', '-A');
    rmSync(join(cwd, 'docs'), { recursive: true });

    expect((await check(cwd))?.stderr.split('\n')).toEqual([
      newManifestProblem('docs/package.yaml'),
      newManifestProblem('package.json5'),
      newHookProblem('docs/.pnpmfile.cjs'),
      newExtraWorkspaceProblem('docs/pnpm-workspace.yaml'),
    ]);
  });

  it('.gitignore に当たって Git の一覧に出なくても、ディスクに在れば報告する', async () => {
    const cwd = createProject({
      '.gitignore': 'node_modules/\npackage.yaml\n',
      'package.yaml': '',
    });
    git(cwd, 'init', '-q');

    expect((await check(cwd))?.stderr).toBe(newManifestProblem('package.yaml'));
  });

  it('名前が似ているだけのファイルと、ルートの設定は通す', async () => {
    const cwd = createProject({
      [WORKSPACE_FILE]: WORKSPACE_CONTENT,
      'apps/api/src/my-package.yaml': '',
      'apps/api/src/package.yaml.ts': 'export {};\n',
      'apps/api/src/package.json5x': '',
      'apps/api/src/my-pnpmfile.cjs': '',
      'apps/api/src/pnpmfiles.ts': 'export {};\n',
      'apps/api/src/my-pnpm-workspace.yaml': '',
      'apps/api/src/pnpm-workspace.yaml.txt': '',
    });

    expect(await check(cwd)).toMatchObject({ ok: true, stderr: '' });
  });
});

describe('ルートの pnpm-workspace.yaml の種類', () => {
  it.each([false, true])('シンボリックリンクは失敗し、書き換えない（--fix: %s）', async (fix) => {
    const cwd = createProject({ 'settings.txt': WORKSPACE_CONTENT });
    symlinkSync('settings.txt', join(cwd, WORKSPACE_FILE));

    expect(await check(cwd, fix)).toMatchObject({
      ok: false,
      exitCode: 1,
      stdout: '',
      stderr: NOT_REGULAR_PROBLEM,
    });
    expect(readFileSync(join(cwd, 'settings.txt'), 'utf8')).toBe(WORKSPACE_CONTENT);
  });

  it('リンク先の無いシンボリックリンクとディレクトリも失敗する', async () => {
    const dangling = createProject();
    symlinkSync('missing.yaml', join(dangling, WORKSPACE_FILE));
    const directory = createProject({ [`${WORKSPACE_FILE}/note.txt`]: '' });

    expect((await check(dangling))?.stderr).toBe(NOT_REGULAR_PROBLEM);
    expect((await check(directory))?.stderr).toBe(NOT_REGULAR_PROBLEM);
  });

  it('無ければ何もしない', async () => {
    expect(await check(createProject())).toMatchObject({ ok: true, stderr: '' });
  });
});

const API = 'apps/api/package.json';
const SHARED = 'packages/shared/package.json';
const ROOT = 'package.json';
const SECTIONS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];
const VERSION_GUIDANCE =
  'npm レジストリのバージョンの範囲（"^1.2.3"、"1.2.x"、">=1.2.3 <2.0.0" など）で書いてください';
const SOURCE_GUIDANCE = `${VERSION_GUIDANCE}。@keel/ のパッケージは keel のチェックアウトの packages への link:（ルートの package.json なら "link:../keel/packages/cli"）、packages の下の共有パッケージは "workspace:*" も使えます`;

const newSourceProblem = (params: {
  readonly path: string;
  readonly section?: string;
  readonly name: string;
  readonly value: unknown;
}): string =>
  `${params.path}: ${params.section ?? 'dependencies'} の "${params.name}" に ${JSON.stringify(params.value)} は書けません。${SOURCE_GUIDANCE}`;

const SHARED_MANIFEST = JSON.stringify({
  name: '@example/shared',
  exports: { '.': './src/index.ts' },
});

const checkFiles = async (files: Readonly<Record<string, string>>): Promise<readonly string[]> =>
  ((await check(createProject(files)))?.stderr ?? 'チェックがありません')
    .split('\n')
    .filter((line) => line !== '');

const checkManifest = (path: string, manifest: unknown): Promise<readonly string[]> =>
  checkFiles({ [SHARED]: SHARED_MANIFEST, [path]: JSON.stringify(manifest) });

const checkSources = async (
  path: string,
  sources: readonly (readonly [string, unknown])[],
): Promise<readonly string[]> =>
  (
    await Promise.all(
      sources.map(([name, value]) => checkManifest(path, { dependencies: { [name]: value } })),
    )
  ).flat();

const ALLOWED_RANGES = [
  '1.2.3',
  '0.0.0',
  '^1.2.3',
  '~1.2.3',
  '1.2.3-beta.1',
  '^1.2.3-rc-1.0+build.5',
  '1',
  '1.2',
  '1.x',
  '1.X.x',
  '1.2.x',
  '>=1.2.3 <2.0.0',
  '>1.2 <=3',
  '^3.25.0 || ^4.0.0',
  '^3.25.0||^4.0.0',
  '>=1.0.0 <2.0.0 || 3.x',
];

const REJECTED_SOURCES = [
  'file:./vendor/zod',
  'link:./vendor/zod',
  'link:../keel/packages/runtime',
  'workspace:*',
  'portal:./vendor/zod',
  'npm:other@1.2.3',
  'jsr:@scope/zod@1.2.3',
  'catalog:',
  'http://example.invalid/zod.tgz',
  'https://example.invalid/zod',
  'git://example.invalid/zod.git',
  'git+ssh://git@example.invalid/zod.git',
  'github:owner/repo',
  'gitlab:owner/repo',
  'bitbucket:owner/repo',
  'owner/repo',
  'owner/repo#1.2.3',
  './vendor/zod',
  '../zod',
  '/opt/zod',
  '~/zod',
  'zod.tgz',
  'zod.tar.gz',
  '1.2.3-zod.tgz',
  '1.2.3-zod.TGZ',
  '1.2.3-zod.tar',
  '1.2.3+zod.tar.gz',
  '*',
  'x',
  'X',
  'latest',
  'next',
  '',
  ' ',
  ' 1.2.3',
  '1.2.3 ',
  '1.2.3\n',
  '1.2.3\t<2.0.0',
  '1.2.3  <2.0.0',
  '1.2.3\u0000',
  'v1.2.3',
  '=1.2.3',
  '01.2.3',
  '1.02.3',
  '1.x.3',
  '1.2.3.4',
  '1.2.3-',
  '1.2.3-a..b',
  '1.2.3+',
  '1.2.3 ||',
  '|| 1.2.3',
  '1.2.3 - 2.0.0',
  '^ 1.2.3',
  '^^1.2.3',
  '$zod',
  '-',
];

describe('package.json の依存の取得元', () => {
  it('レジストリのバージョンの範囲は通す', async () => {
    expect(
      await checkSources(
        API,
        ALLOWED_RANGES.map((range) => ['zod', range]),
      ),
    ).toEqual([]);
  });

  it.each(REJECTED_SOURCES)('%j は、直し方を添えて断る', async (value) => {
    expect(await checkSources(API, [['zod', value]])).toEqual([
      newSourceProblem({ path: API, name: 'zod', value }),
    ]);
  });

  it.each([[null], [1], [true], [{}], [['1.2.3']]])('文字列ではない %j は断る', async (value) => {
    expect(await checkSources(API, [['zod', value]])).toEqual([
      newSourceProblem({ path: API, name: 'zod', value }),
    ]);
  });

  it.each(SECTIONS)('%s の中も、すべての行を見る', async (section) => {
    const sources = { react: '^19.0.0', zod: 'file:./zod', pg: 'latest' };

    expect(await checkManifest(API, { [section]: sources })).toEqual([
      newSourceProblem({ path: API, section, name: 'zod', value: 'file:./zod' }),
      newSourceProblem({ path: API, section, name: 'pg', value: 'latest' }),
    ]);
  });

  it.each(SECTIONS.flatMap((section) => [null, [], '1.2.3', 1].map((value) => [section, value])))(
    '%s が %j なら断る',
    async (section, value) => {
      expect(await checkManifest(API, { [String(section)]: value })).toEqual([
        `${API}: ${String(section)} は、JSON のオブジェクトで書いてください`,
      ]);
    },
  );

  it.each([
    'apps/web/package.json',
    'e2e/package.json',
    'apps/web/src/fixtures/package.json',
    'tools/package.json',
  ])('%s も見る', async (path) => {
    expect(await checkSources(path, [['zod', 'latest']])).toEqual([
      newSourceProblem({ path, name: 'zod', value: 'latest' }),
    ]);
  });

  it('ルートの package.json も見る', async () => {
    expect(
      await checkManifest(ROOT, {
        devDependencies: { '@keel/config': 'link:../keel/packages/config', zod: 'latest' },
      }),
    ).toEqual([
      newSourceProblem({ path: ROOT, section: 'devDependencies', name: 'zod', value: 'latest' }),
    ]);
  });
});

describe('@keel/ のパッケージの link:', () => {
  const KEEL_PACKAGES = ['cli', 'config', 'e2e', 'eslint-plugin', 'runtime', 'ui'];
  const PLACES = [
    { path: ROOT, prefix: '../' },
    { path: 'e2e/package.json', prefix: '../../' },
    { path: API, prefix: '../../../' },
  ];

  it.each(PLACES)(
    '$path から、隣の keel の packages を指すものは通す',
    async ({ path, prefix }) => {
      expect(
        await checkManifest(path, {
          devDependencies: {
            '@keel/config': '^0.1.0',
            ...Object.fromEntries(
              KEEL_PACKAGES.map((name) => [`@keel/${name}`, `link:${prefix}keel/packages/${name}`]),
            ),
          },
        }),
      ).toEqual([]);
    },
  );

  it('./ から始めても、行き先が同じなら通す', async () => {
    expect(
      await checkSources(API, [['@keel/runtime', 'link:./../../../keel/packages/runtime']]),
    ).toEqual([]);
  });

  it.each([
    ['@keel/runtime', 'link:../../../keel/packages/ui'],
    ['@keel/runtime', 'link:../keel/packages/runtime'],
    ['@keel/runtime', 'link:../../../../keel/packages/runtime'],
    ['@keel/runtime', 'link:../../../keel/packages/runtime/'],
    ['@keel/runtime', 'link:../../../keel/packages/runtime/dist'],
    ['@keel/runtime', 'link:../../../other/packages/runtime'],
    ['@keel/runtime', 'link:../../packages/shared'],
    ['@keel/runtime', 'link:./vendor/runtime'],
    ['@keel/runtime', 'link:/../../../keel/packages/runtime'],
    ['@keel/runtime', 'link:~/../../../../keel/packages/runtime'],
    ['@keel/runtime', 'link:vendor/../../../../keel/packages/runtime'],
    ['@keel/runtime', 'link: ../../../keel/packages/runtime'],
    ['@keel/runtime', 'link:../../../keel/packages/runtime '],
    ['@keel/runtime', ' link:../../../keel/packages/runtime'],
    ['@keel/runtime', 'link:./a b/../../../../keel/packages/runtime'],
    ['@keel/runtime', 'link:./a\\b/../../../../keel/packages/runtime'],
    ['@keel/runtime', 'link:./%2e/../../../../keel/packages/runtime'],
    ['@keel/runtime', 'link:./a\u0001/../../../../keel/packages/runtime'],
    ['@keel/runtime', 'file:../../../keel/packages/runtime'],
    ['@keel/runtime', 'LINK:../../../keel/packages/runtime'],
    ['@keel/runtime', 'workspace:*'],
    ['@keel/other', 'link:../../../keel/packages/other'],
    ['@keel/runtime-extra', 'link:../../../keel/packages/runtime'],
    ['@keel/runtime/sub', 'link:../../../keel/packages/runtime/sub'],
    ['@keel/../ui', 'link:../../../keel/packages/../ui'],
    ['runtime', 'link:../../../keel/packages/runtime'],
  ])('%s の %j は断る', async (name, value) => {
    expect(await checkSources(API, [[name, value]])).toEqual([
      newSourceProblem({ path: API, name, value }),
    ]);
  });
});

describe('共有パッケージの workspace:', () => {
  it.each([
    'workspace:*',
    'workspace:^',
    'workspace:~',
    'workspace:1.2.3',
    'workspace:^1.2.3',
    'workspace:~1.2.3-rc.1+build.1',
  ])('packages の下のパッケージなら %s を通す', async (value) => {
    expect(await checkSources(API, [['@example/shared', value]])).toEqual([]);
  });

  it.each([
    'workspace:',
    'workspace:../shared',
    'workspace:@example/other@*',
    'workspace:>=1.2.3',
    'workspace:1.2',
    'workspace:* ',
    'link:../../packages/shared',
  ])('packages の下のパッケージでも %j は断る', async (value) => {
    expect(await checkSources(API, [['@example/shared', value]])).toEqual([
      newSourceProblem({ path: API, name: '@example/shared', value }),
    ]);
  });

  it('packages の直下に無い名前は断る', async () => {
    const value = 'workspace:*';

    expect(
      await checkFiles({
        'apps/web/package.json': '{ "name": "@example/web" }',
        'packages/shared/src/inner/package.json': '{ "name": "@example/inner" }',
        'packages/broken/package.json': '{ "name": 1, "exports": { ".": "./src/index.ts" } }',
        [API]: JSON.stringify({
          dependencies: { '@example/web': value, '@example/inner': value, 1: value },
        }),
      }),
    ).toEqual([
      'packages/broken/package.json: name を読めません。package.json は JSON のオブジェクトにして、name は文字列で書いてください',
      newSourceProblem({ path: API, name: '1', value }),
      newSourceProblem({ path: API, name: '@example/web', value }),
      newSourceProblem({ path: API, name: '@example/inner', value }),
    ]);
  });

  it('packages の下で @keel/ を名乗っても、workspace: は通らない', async () => {
    const problems = await checkFiles({
      'packages/ui/package.json': '{ "name": "@keel/ui", "exports": { ".": "./src/index.ts" } }',
      [API]: '{ "dependencies": { "@keel/ui": "workspace:*" } }',
    });

    expect(problems).toContain(
      newSourceProblem({ path: API, name: '@keel/ui', value: 'workspace:*' }),
    );
  });
});

describe('依存の差し替え', () => {
  const PLACES = [
    { label: 'overrides', wrap: (value: unknown) => ({ overrides: value }) },
    { label: 'resolutions', wrap: (value: unknown) => ({ resolutions: value }) },
    { label: 'pnpm.overrides', wrap: (value: unknown) => ({ pnpm: { overrides: value } }) },
  ];

  it.each(PLACES)('$label のバージョンの範囲は、入れ子でも通す', async ({ wrap }) => {
    const value = {
      zod: '^3.25.0',
      'hono@4>zod': '3.25.0',
      pg: { '.': '8.x', 'pg-pool': '3.0.0' },
    };

    expect(await checkManifest(API, wrap(value))).toEqual([]);
  });

  it.each(PLACES.flatMap((place) => [null, [], '1.2.3', 1].map((value) => ({ ...place, value }))))(
    '$label が $value なら断る',
    async ({ label, wrap, value }) => {
      expect(await checkManifest(API, wrap(value))).toEqual([
        `${API}: ${label} は、JSON のオブジェクトで書いてください`,
      ]);
    },
  );

  it.each(
    PLACES.flatMap((place) =>
      [
        'file:./zod',
        'link:./zod',
        'workspace:*',
        'npm:other@1.2.3',
        'git+https://example.invalid/zod.git',
        'https://example.invalid/zod.tgz',
        '$zod',
        '-',
        '*',
        '',
        null,
        1,
        ['1.2.3'],
      ].map((value) => ({ ...place, value })),
    ),
  )('$label の値 $value は断る', async ({ label, wrap, value }) => {
    const problem = `${API}: ${label} の "zod" に ${JSON.stringify(value)} は書けません。${VERSION_GUIDANCE}`;

    expect(await checkManifest(API, wrap({ zod: value }))).toEqual([problem]);
    expect(await checkManifest(API, wrap({ hono: { zod: value } }))).toEqual([problem]);
  });

  it.each(
    PLACES.flatMap((place) =>
      [
        '@keel/config',
        '@keel/config@^0.1.0',
        'hono>@keel/runtime',
        'hono@4>@keel/runtime@1',
        '**/@keel/ui',
        'hono/@keel/runtime',
        '@Keel/config',
      ].map((selector) => ({ ...place, selector })),
    ),
  )('$label で $selector は差し替えられない', async ({ label, wrap, selector }) => {
    const problem = `${API}: ${label} の "${selector}" は使えません。@keel/ のパッケージは差し替えられないので、この行を削除してください`;

    expect(await checkManifest(API, wrap({ [selector]: '1.2.3' }))).toEqual([problem]);
    expect(await checkManifest(API, wrap({ hono: { [selector]: '1.2.3' } }))).toEqual([problem]);
    expect(await checkManifest(API, wrap({ [selector]: { zod: '1.2.3' } }))).toEqual([problem]);
  });
});

describe('使えない依存の項目', () => {
  it.each(
    [
      'bundleDependencies',
      'bundledDependencies',
      'patchedDependencies',
      'packageExtensions',
    ].flatMap((key) => [{}, [], null, false].map((value) => [key, value])),
  )('%s は、値が %j でも断る', async (key, value) => {
    expect(await checkManifest(API, { [String(key)]: value })).toEqual([
      `${API}: ${String(key)} は使えません。この項目を削除してください`,
    ]);
  });

  it.each(['patchedDependencies', 'packageExtensions'])('pnpm.%s は断る', async (key) => {
    expect(await checkManifest(API, { pnpm: { [key]: null } })).toEqual([
      `${API}: pnpm.${key} は使えません。この項目を削除してください`,
    ]);
  });
});

describe('依存の項目のキーの書き方', () => {
  const KEYS = [
    ...SECTIONS,
    'overrides',
    'resolutions',
    'bundleDependencies',
    'bundledDependencies',
    'patchedDependencies',
    'packageExtensions',
    'pnpm',
  ];
  const newRepeatProblem = (place: string, name: string): string =>
    `${API}: ${place}"${name}" を 2 回以上書いています。1 回だけにしてください`;
  const newEscapeProblem = (place: string, name: string): string =>
    `${API}: ${place}"${name}" のキーをエスケープして書いています。エスケープせずにそのまま書いてください`;
  const escape = (key: string): string =>
    `\\u${key.charCodeAt(0).toString(16).padStart(4, '0')}${key.slice(1)}`;

  it.each(KEYS)('%s を 2 回書いたら、中身によらず断る', async (key) => {
    expect(await checkFiles({ [API]: `{ "${key}": { "a": "latest" }, "${key}": {} }` })).toEqual([
      newRepeatProblem('', key),
    ]);
  });

  it.each(KEYS)('%s をエスケープして書いたら断る', async (key) => {
    expect(await checkFiles({ [API]: `{ "${escape(key)}": {} }` })).toEqual([
      newEscapeProblem('', key),
    ]);
  });

  it.each(KEYS)('%s の中の、2 回書いたキーとエスケープしたキーを断る', async (key) => {
    const inner = '"zod": "latest", "zod": "1.2.3", "\\u0070g": "8.0.0"';

    expect(await checkFiles({ [API]: `{ "${key}": { ${inner} } }` })).toEqual([
      newRepeatProblem(`${key} の中の `, 'zod'),
      newEscapeProblem(`${key} の中の `, 'pg'),
    ]);
  });

  it('入れ子と配列の中のキーも見る', async () => {
    expect(
      await checkFiles({
        [API]:
          '{ "pnpm": { "overrides": { "zod": "latest", "zod": "1.2.3" }, "a": [{ "b": 1, "b": 2 }] } }',
      }),
    ).toEqual([newRepeatProblem('pnpm の中の ', 'zod'), newRepeatProblem('pnpm の中の ', 'b')]);
  });

  it('別の場所の同じ名前、値の中の \\ と、関係のないキーは断らない', async () => {
    expect(
      await checkFiles({
        [API]:
          '{ "dependencies": { "zod": "1.2.3" }, "devDependencies": { "zod": "1.2.3", "pg": "\\u0038.0.0" }, "scripts": { "a": "", "a": "" }, "descripti\\u006fn": "" }',
      }),
    ).toEqual([]);
  });
});

const checkWorkspace = (content: string): Promise<readonly string[]> =>
  checkFiles({ [WORKSPACE_FILE]: content });

const newYamlProblem = (message: string): string => `${WORKSPACE_FILE}: ${message}`;

const newUnreadableProblem = (line: number): string =>
  newYamlProblem(
    `${String(line)} 行目は、ここでは使えない書き方です。packages と onlyBuiltDependencies の下は「  - 値」、allowBuilds と overrides の下は「  名前: 値」の形で、1 行に 1 つずつ書いてください`,
  );

const FORBIDDEN_TEXT_PROBLEM = newYamlProblem(
  '使えない文字（BOM・タブ・NUL などの制御文字）が入っています。BOM なしの UTF-8 で、字下げは半角の空白、改行は LF にしてください',
);

const newUnknownKeyProblem = (key: string): string =>
  newYamlProblem(
    `${key} は使えません。書けるのは packages・allowBuilds・onlyBuiltDependencies・overrides だけです。この項目を削除してください`,
  );

const newEmptyProblem = (key: string): string =>
  newYamlProblem(`${key} の中身がありません。中身を書くか、この項目を削除してください`);

const newPackagesProblem = (value: string): string =>
  newYamlProblem(
    `packages に "${value}" は書けません。書けるのは packages/*・apps/*・e2e だけです`,
  );

const newPackageNameProblem = (key: string, name: string): string =>
  newYamlProblem(
    `${key} の "${name}" は、パッケージの名前ではありません。バージョンなどを付けずに、名前だけを書いてください`,
  );

const newBooleanProblem = (name: string): string =>
  newYamlProblem(`allowBuilds の "${name}" には、true か false を引用符なしで書いてください`);

const newYamlRepeatProblem = (place: string, name: string): string =>
  newYamlProblem(`${place}"${name}" を 2 回以上書いています。1 回だけにしてください`);

const WORKSPACE_KEYS = ['packages', 'allowBuilds', 'onlyBuiltDependencies', 'overrides'];

describe('pnpm-workspace.yaml の中身', () => {
  it.each([
    [
      '案件で使っている形',
      "packages:\n  - packages/*\n  - apps/*\n\nallowBuilds:\n  '@biomejs/biome': true\n  esbuild: true\n",
    ],
    [
      '全部の項目',
      "packages:\n  - 'packages/*'\n  - \"apps/*\"\n  - e2e\nallowBuilds:\n  esbuild: false\nonlyBuiltDependencies:\n  - esbuild\n  - '@biomejs/biome'\noverrides:\n  zod: 3.25.0\n  pg: ^8.0.0\n  'hono@4>zod': '>=3.25.0 <4.0.0'\n  react: '19'\n  hono>zod: ~3.25.0\n",
    ],
    [
      'コメントと行末の空白',
      '# 説明\npackages: # 一覧\n  # 共有\n  - packages/*  \n  - apps/* # アプリ\n   \n',
    ],
    ['CRLF の改行', 'packages:\r\n  - packages/*\r\n'],
    ['末尾に改行が無い形', 'packages:\n  - packages/*'],
    ['空のファイル', ''],
  ])('%s は通す', async (_label, content) => {
    expect(await checkWorkspace(content)).toEqual([]);
  });

  it.each([
    ['BOM', '\uFEFFpackages:\n  - packages/*\n'],
    ['途中の BOM', 'packages:\n  - packages/*\uFEFF\n'],
    ['NUL', 'packages:\n  - packages/*\u0000\n'],
    ['単独の CR', 'packages:\n  - packages/* #\r  - vendor/*\n'],
    ['タブ', 'packages:\n\t- packages/*\n'],
    ['NEL', '# \u0085packages:\n'],
    ['行区切り文字', '# \u2028packages:\n'],
    ['段落区切り文字', '# \u2029packages:\n'],
  ])('%s が入っていたら断る', async (_label, content) => {
    expect(await checkWorkspace(content)).toEqual([FORBIDDEN_TEXT_PROBLEM]);
  });

  it.each([
    'catalog',
    'catalogs',
    'patchedDependencies',
    'packageExtensions',
    'pnpmfile',
    'globalPnpmfile',
    'configDependencies',
    'lockfileDir',
    'modulesDir',
    'virtualStoreDir',
    'storeDir',
    'Packages',
    'constructor',
  ])('トップレベルの %s は断る', async (key) => {
    expect(await checkWorkspace(`packages:\n  - packages/*\n${key}:\n  zod: 1.2.3\n`)).toEqual([
      newUnknownKeyProblem(key),
    ]);
  });

  it.each([
    ['値を同じ行に書いたキー', 'storeDir: ./store'],
    ['フロー表記の配列', "packages: ['vendor/*']"],
    ['フロー表記のオブジェクト', 'overrides: {}'],
    ['JSON の書き方', '{ "packages": ["vendor/*"] }'],
    ['引用符つきのキー', '"packages":'],
    ['キーの後の空白', 'packages :'],
    ['字下げしたキー', ' packages:'],
    ['文書の区切り', '---'],
    ['文書の終わり', '...'],
    ['ディレクティブ', '%YAML 1.2'],
    ['マージのキー', '<<: *base'],
    ['複雑なキー', '? packages'],
    ['ノーブレークスペース', '\u00a0'],
  ])('%s は、行番号を添えて断る', async (_label, line) => {
    expect(await checkWorkspace(`${line}\npackages:\n  - packages/*\n`)).toEqual([
      newUnreadableProblem(1),
    ]);
    expect(await checkWorkspace(`packages:\n  - packages/*\n${line}\n`)).toEqual([
      newUnreadableProblem(3),
    ]);
  });

  it.each([
    ['アンカー', '  - &a packages/*'],
    ['エイリアス', '  - *a'],
    ['タグ', '  - !!str packages/*'],
    ['フロー表記', '  - [packages/*]'],
    ['入れ子のオブジェクト', '  - a: packages/*'],
    ['入れ子の配列', '  - - packages/*'],
    ['複数行の値', '  - |'],
    ['折り返した値', '    packages/*'],
    ['閉じていない引用符', "  - 'packages/*"],
    ['種類の違う引用符', `  - 'packages/*"`],
    ['エスケープ', '  - "packages/\\x2a"'],
    ['重ねた引用符', "  - 'packages/*'''"],
    ['空の値', '  -'],
    ['空の文字列', "  - ''"],
    ['ハイフンの後の空白が無い', '  -packages/*'],
    ['字下げが無い', '- packages/*'],
    ['字下げが 4 つ', '    - packages/*'],
    ['値の後ろのノーブレークスペース', '  - packages/*\u00a0'],
    ['オブジェクト', '  zod: 1.2.3'],
  ])('配列の下の%sは断る', async (_label, line) => {
    expect(await checkWorkspace(`packages:\n  - apps/*\n${line}\n`)).toEqual([
      newUnreadableProblem(3),
    ]);
    expect(await checkWorkspace(`onlyBuiltDependencies:\n  - esbuild\n${line}\n`)).toEqual([
      newUnreadableProblem(3),
    ]);
  });

  it.each([
    ['アンカー', '  zod: &a 1.2.3'],
    ['エイリアス', '  zod: *a'],
    ['タグ', '  zod: !!str 1.2.3'],
    ['フロー表記', '  zod: { a: 1.2.3 }'],
    ['入れ子', '  zod:'],
    ['引用符の無い @', '  @x/zod: 1.2.3'],
    ['引用符の無い >', '  zod: >=1.2.3'],
    ['エスケープ', '  "z\\x6fd": 1.2.3'],
    ['コロンの後の空白が無い', '  zod:1.2.3'],
    ['字下げが無い', '- zod: 1.2.3'],
    ['字下げが 4 つ', '    zod: 1.2.3'],
    ['配列', '  - zod'],
    ['値の後に続く文字', '  zod: 1.2.3 ^2.0.0'],
    ['マージのキー', '  <<: 1.2.3'],
  ])('オブジェクトの下の%sは断る', async (_label, line) => {
    expect(await checkWorkspace(`overrides:\n  pg: 1.2.3\n${line}\n`)).toEqual([
      newUnreadableProblem(3),
    ]);
    expect(await checkWorkspace(`allowBuilds:\n  esbuild: true\n${line}\n`)).toEqual([
      newUnreadableProblem(3),
    ]);
  });

  it.each(WORKSPACE_KEYS)('%s の中身が無ければ断る', async (key) => {
    expect(await checkWorkspace(`${key}:\n`)).toEqual([newEmptyProblem(key)]);
  });

  it('同じキーを 2 回書いたら、トップレベルでも中でも断る', async () => {
    expect(
      await checkWorkspace(
        "packages:\n  - packages/*\nallowBuilds:\n  esbuild: true\n  'esbuild': false\npackages:\n  - apps/*\noverrides:\n  zod: 1.2.3\n  zod: 1.2.4\n  zod: 1.2.5\n",
      ),
    ).toEqual([
      newYamlRepeatProblem('allowBuilds の中の ', 'esbuild'),
      newYamlRepeatProblem('overrides の中の ', 'zod'),
      newYamlRepeatProblem('', 'packages'),
    ]);
  });
});

describe('pnpm-workspace.yaml の packages', () => {
  it.each([
    'vendor/*',
    '../*',
    '.',
    '*',
    '**',
    '!apps/web',
    'packages/**',
    'packages/shared',
    'packages/*/',
    './packages/*',
    'Packages/*',
    'apps/*/src',
    'e2e/*',
  ])('%s は断る', async (value) => {
    expect(await checkWorkspace(`packages:\n  - packages/*\n  - '${value}'\n`)).toEqual([
      newPackagesProblem(value),
    ]);
  });

  it('引用符の無い書き方でも断る', async () => {
    expect(await checkWorkspace('packages:\n  - vendor/*\n')).toEqual([
      newPackagesProblem('vendor/*'),
    ]);
  });
});

describe('pnpm-workspace.yaml のビルドの許可', () => {
  it.each(["'true'", '"false"', 'yes', 'True', '1', '~', 'truex', 'xtrue'])(
    'allowBuilds の値 %s は断る',
    async (value) => {
      expect(await checkWorkspace(`allowBuilds:\n  esbuild: ${value}\n`)).toEqual([
        newBooleanProblem('esbuild'),
      ]);
    },
  );

  it.each(['esbuild@0.25.0', 'file:x', '@x', '@x/y/z', './x', 'a b', '@/x', 'X', '*', ''])(
    'パッケージの名前ではない "%s" は断る',
    async (name) => {
      const problems = (key: string, line: number): readonly string[] =>
        name === '' ? [newUnreadableProblem(line)] : [newPackageNameProblem(key, name)];

      expect(await checkWorkspace(`allowBuilds:\n  '${name}': true\n`)).toEqual(
        problems('allowBuilds', 2),
      );
      expect(await checkWorkspace(`onlyBuiltDependencies:\n  - '${name}'\n`)).toEqual(
        problems('onlyBuiltDependencies', 2),
      );
    },
  );
});

describe('pnpm-workspace.yaml の overrides', () => {
  it.each([
    'file:./zod',
    'link:./zod',
    'workspace:*',
    'npm:other@1.2.3',
    'https://example.invalid/zod.tgz',
    'catalog:',
    '$zod',
    '-',
    '*',
    'latest',
    '1.2.3-zod.tgz',
  ])('値 %s は断る', async (value) => {
    expect(await checkWorkspace(`overrides:\n  zod: '${value}'\n`)).toEqual([
      newYamlProblem(`overrides の "zod" に "${value}" は書けません。${VERSION_GUIDANCE}`),
    ]);
  });

  it.each(['@keel/config', '@keel/config@1', 'hono>@keel/runtime', '**/@keel/ui'])(
    '%s は差し替えられない',
    async (selector) => {
      expect(await checkWorkspace(`overrides:\n  '${selector}': 1.2.3\n`)).toEqual([
        newYamlProblem(
          `overrides の "${selector}" は使えません。@keel/ のパッケージは差し替えられないので、この行を削除してください`,
        ),
      ]);
    },
  );

  it.each(['3', '3.10'])('引用符の無い数値 %s は、囲み方を添えて断る', async (value) => {
    expect(await checkWorkspace(`overrides:\n  zod: ${value}\n`)).toEqual([
      newYamlProblem(
        `overrides の "zod" の ${value} は数値として読まれます。'${value}' のように引用符で囲んでください`,
      ),
    ]);
    expect(await checkWorkspace(`overrides:\n  zod: '${value}'\n`)).toEqual([]);
  });
});
