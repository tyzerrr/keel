import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import extractDepcruiseConfig from 'dependency-cruiser/config-utl/extract-depcruise-config';
import { ESLint } from 'eslint';
import { describe, expect, it, onTestFinished } from 'vitest';
import { z } from 'zod';
import { newKeelEslintConfig } from '../presets/eslint.config.mjs';
import { newPresetReloadingConfig, setUpCruiser } from './cruiser.ts';

type Files = Readonly<Record<string, string>>;

const SRC_DESTINATION = 'src-imports-only-allowed-places';
const E2E_DESTINATION = 'e2e-imports-only-allowed-places';
const SRC_RESOLVE = 'src-imports-must-resolve';
const E2E_RESOLVE = 'e2e-imports-must-resolve';
const UNCHECKED_NAME = 'no-unchecked-file-name-imports';
const RULES = [SRC_DESTINATION, E2E_DESTINATION, SRC_RESOLVE, E2E_RESOLVE, UNCHECKED_NAME];

const configDir = fileURLToPath(new URL('..', import.meta.url));

const CruiseOutputSchema = z.object({
  summary: z.object({
    violations: z.array(z.object({ from: z.string(), rule: z.object({ name: z.string() }) })),
  }),
});

const cruise = setUpCruiser();

const cruiseAll = async (files: Files, links: Files = {}): Promise<readonly string[]> => {
  const sandbox = mkdtempSync(join(tmpdir(), 'keel-import-destination-'));
  onTestFinished(() => {
    rmSync(sandbox, { recursive: true, force: true });
  });
  const root = join(sandbox, 'repository/project');
  Object.entries({
    '.dependency-cruiser.cjs': newPresetReloadingConfig(),
    'package.json': '{ "name": "fixture" }\n',
    ...files,
  }).forEach(([path, content]) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  });
  Object.entries(links).forEach(([path, target]) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    symlinkSync(resolvePath(root, target), join(root, path), 'dir');
  });
  const targets = ['apps', 'packages', 'e2e'].filter((target) =>
    Object.keys(files).some((path) => path.startsWith(`${target}/`)),
  );
  return CruiseOutputSchema.parse(JSON.parse(await cruise(root, targets)))
    .summary.violations.map(({ from, rule }) => `${from} ${rule.name}`)
    .toSorted();
};

const cruiseProject = async (files: Files, links: Files = {}): Promise<readonly string[]> =>
  (await cruiseAll(files, links)).filter((report) =>
    RULES.some((rule) => report.endsWith(` ${rule}`)),
  );

const IMPORTERS = [
  { directory: 'apps/api/src/domain', destination: SRC_DESTINATION, resolve: SRC_RESOLVE },
  { directory: 'apps/web/src/shared', destination: SRC_DESTINATION, resolve: SRC_RESOLVE },
  { directory: 'packages/shared/src', destination: SRC_DESTINATION, resolve: SRC_RESOLVE },
  { directory: 'e2e/qa', destination: E2E_DESTINATION, resolve: E2E_RESOLVE },
];

const newSpecifier = (directory: string, target: string): string =>
  relative(directory, target).replace(/^(?!\.)/u, './');

const listReports = async (params: {
  readonly directory: string;
  readonly specifiers: readonly string[];
  readonly files?: Files;
  readonly links?: Files;
}): Promise<readonly (readonly [string, readonly string[]])[]> => {
  const importers = params.specifiers.map(
    (specifier, index) => [specifier, `${params.directory}/importer-${String(index)}.ts`] as const,
  );
  const reports = await cruiseProject(
    {
      ...params.files,
      ...Object.fromEntries(
        importers.map(([specifier, path]) => [path, `import '${specifier}';\n`]),
      ),
    },
    params.links,
  );
  return importers.map(([specifier, path]) => [
    specifier,
    reports
      .filter((report) => report.startsWith(`${path} `))
      .map((report) => report.slice(path.length + 1)),
  ]);
};

const reportEach = (
  specifiers: readonly string[],
  rules: readonly string[],
): readonly (readonly [string, readonly string[]])[] =>
  specifiers.map((specifier) => [specifier, rules]);

const newFiles = (paths: readonly string[]): Files =>
  Object.fromEntries(paths.map((path) => [path, 'export const value = 1;\n']));

const readJson = (path: string): unknown => JSON.parse(readFileSync(join(configDir, path), 'utf8'));

const biomeIgnores = z
  .object({ files: z.object({ includes: z.array(z.string()) }) })
  .parse(readJson('presets/biome.json'))
  .files.includes.filter((pattern) => pattern.startsWith('!'))
  .map((pattern) => pattern.slice(1));

const oxlintIgnores = z
  .object({ ignorePatterns: z.array(z.string()) })
  .parse(readJson('templates/oxlint.json.template')).ignorePatterns;

const eslintIgnores = newKeelEslintConfig().flatMap(({ files, ignores = [] }) =>
  files === undefined ? ignores : [],
);

const GENERATED_ROUTE_TREE = 'apps/web/src/routeTree.gen.ts';

const newSamplePath = (pattern: string): string => {
  const path = pattern
    .replace(/\/\*\*$/u, '')
    .replace('*.config.*', 'sample.config.ts')
    .replace(/^apps\/\*/u, 'apps/api')
    .replace(/^packages\/\*/u, 'packages/shared')
    .replace(/^\*\*\/\*/u, 'sample');
  return /[^/]\.\w+$/u.test(path) ? path : `${path}/sample.ts`;
};

const IGNORED_PLACES = {
  biome: biomeIgnores.map(newSamplePath),
  oxlint: oxlintIgnores.map(newSamplePath),
  ESLint: eslintIgnores.map(newSamplePath),
};

const ignoredPlaces = [...new Set(Object.values(IGNORED_PLACES).flat())].filter(
  (path) => path !== GENERATED_ROUTE_TREE && !/(?:^|\/)node_modules\//u.test(path),
);

const SOURCE_PLACE = /^(?:apps|packages)\/[^/]+\/src\//u;

describe('検査の道具が読まない場所の一覧', () => {
  it.each(Object.entries(IGNORED_PLACES))('%s の一覧から場所を取り出せている', (_, places) => {
    expect(places).toEqual(
      expect.arrayContaining([
        'docs/sample.ts',
        'e2e/playwright-report/sample.ts',
        'e2e/test-results/sample.ts',
        'apps/api/dist/sample.ts',
        'packages/shared/dist/sample.ts',
      ]),
    );
    expect(places.filter((path) => path.includes('*'))).toEqual([]);
  });

  it.each(Object.entries(IGNORED_PLACES))(
    '%s が src の中で外すのは、生成物のルートの一覧だけ',
    (_, places) => {
      expect(places.filter((path) => SOURCE_PLACE.test(path))).toEqual([GENERATED_ROUTE_TREE]);
    },
  );

  const DIRECTORY_NAMES = ['docs', '.keel', '.direnv', 'playwright-report', 'test-results'];
  const ROOT_FILE_PATTERNS = ['featuremap.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml'];
  const NAME = String.raw`\.?\w[\w.-]*`;
  const FIXED_PLACE = new RegExp(String.raw`^${NAME}(?:/(?:\*|${NAME}))*/(?:\*\*|${NAME})$`, 'u');
  const SOURCE_ANCESTOR = /^(?:apps|packages)(?:\/[^/]+)?(?:\/\*\*)?$/u;

  it.each([
    ['biome', biomeIgnores, [...DIRECTORY_NAMES, ...ROOT_FILE_PATTERNS, '**/*.md']],
    ['oxlint', oxlintIgnores, []],
    ['ESLint', eslintIgnores, ['*.config.*', 'apps/*/*.config.*', 'packages/*/*.config.*']],
  ])('%s の一覧で、決まった場所の書き方でないものは、確かめたものだけ', (_, patterns, expected) => {
    expect(patterns.filter((pattern) => !FIXED_PLACE.test(pattern))).toEqual(expected);
    expect(patterns.filter((pattern) => SOURCE_ANCESTOR.test(pattern))).toEqual([]);
  });

  const sameNamePaths = ['apps/api/src', 'apps/web/src', 'packages/shared/src', 'e2e', 'e2e/qa']
    .flatMap((directory) => [
      `${directory}/sample.config.ts`,
      ...DIRECTORY_NAMES.map((name) => `${directory}/${name}/sample.ts`),
    ])
    .filter((path) => !ignoredPlaces.includes(path))
    .toSorted();

  it('biome は、src と e2e の中の、ルートの除外と同じ名前の場所を読む', () => {
    const root = mkdtempSync(join(tmpdir(), 'keel-biome-places-'));
    onTestFinished(() => {
      rmSync(root, { recursive: true, force: true });
    });
    Object.entries({
      'biome.json': '{ "root": true, "extends": ["./preset.json"] }\n',
      'preset.json': readFileSync(join(configDir, 'presets/biome.json'), 'utf8'),
      ...Object.fromEntries(
        [...sameNamePaths, 'docs/sample.ts'].map((path) => [path, 'export const   x = 1\n']),
      ),
    }).forEach(([path, content]) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), content);
    });
    const { stderr } = spawnSync(
      join(configDir, '../cli/node_modules/.bin/biome'),
      ['format', '--max-diagnostics=none', 'apps', 'packages', 'e2e', 'docs'],
      { cwd: root, encoding: 'utf8' },
    );

    expect(
      stderr
        .split('\n')
        .flatMap((line) => /^(\S+) format ━/u.exec(line)?.[1] ?? [])
        .toSorted(),
    ).toEqual(sameNamePaths);
  });

  it('ESLint は、src と e2e の中の、ルートの除外と同じ名前の場所を読む', async () => {
    const eslint = new ESLint({
      cwd: '/repo',
      overrideConfigFile: true,
      overrideConfig: newKeelEslintConfig(),
    });
    const ignored = await Promise.all(
      [...sameNamePaths, 'sample.config.ts'].map(async (path) =>
        (await eslint.isPathIgnored(`/repo/${path}`)) ? [path] : [],
      ),
    );

    expect(ignored.flat()).toEqual(['sample.config.ts']);
  });
});

describe('src と e2e からの import の行き先', () => {
  const installed: Files = {
    'node_modules/zod/package.json': '{ "name": "zod", "main": "index.js" }\n',
    'node_modules/zod/index.js': 'export const z = 1;\n',
    'packages/shared/package.json': '{ "name": "@example/shared", "main": "src/index.ts" }\n',
    'packages/shared/src/index.ts': 'export const schema = 1;\n',
  };

  it.each(IMPORTERS)('$directory から、行ってよい先への import を通す', async ({ directory }) => {
    const ownFiles = [
      `${directory}/sibling.ts`,
      `${directory}/nested/index.ts`,
      `${directory}/dist/value.ts`,
      `${directory}/docs/value.ts`,
      `${directory}/data.json`,
      `${directory}/style.css`,
    ];
    const specifiers = [
      ...ownFiles.map((path) => newSpecifier(directory, path)),
      './sibling',
      './nested',
      './sibling.js',
      './style.css?url',
      newSpecifier(directory, 'packages/shared/src/index.ts'),
      '@example/shared',
      '@example/shared/src/index.ts',
      'zod',
      'node:path',
      'fs',
    ];

    expect(
      await listReports({
        directory,
        specifiers,
        files: { ...installed, ...newFiles(ownFiles) },
        links: { 'node_modules/@example/shared': 'packages/shared' },
      }),
    ).toEqual(reportEach(specifiers, []));
  });

  it('リポジトリの外へのリンクで入っているパッケージへの import を通す', async () => {
    expect(
      await listReports({
        directory: 'apps/web/src',
        specifiers: ['zod'],
        links: { 'node_modules/zod': join(configDir, 'node_modules/zod') },
      }),
    ).toEqual(reportEach(['zod'], []));
  });

  it('生成物のルートの一覧への import を通す', async () => {
    const directory = 'apps/web/src';

    expect(
      await listReports({
        directory,
        specifiers: ['./routeTree.gen.ts'],
        files: newFiles([GENERATED_ROUTE_TREE]),
      }),
    ).toEqual(reportEach(['./routeTree.gen.ts'], []));
  });

  it.each([
    ['apps/web/src', './routeTree.gen.ts'],
    ['apps/web/src/shared', '../routeTree.gen.ts'],
    ['apps/web/src/features/clients', '../../routeTree.gen.ts'],
  ])(
    'ビルドの前で、生成物のルートの一覧がまだ無くても、%s からの %s を通す',
    async (directory, specifier) => {
      expect(await listReports({ directory, specifiers: [specifier] })).toEqual(
        reportEach([specifier], []),
      );
    },
  );

  it.each([
    ['apps/web/src', './routeTree.gen.ts'],
    ['apps/web/src/shared', '../routeTree.gen.ts'],
    ['apps/web/src/features/clients', '../../routeTree.gen.ts'],
  ])(
    'ビルドの前の、%s からの %s は、ほかのどの規則にも当たらない',
    async (directory, specifier) => {
      expect(await cruiseAll({ [`${directory}/importer.ts`]: `import '${specifier}';\n` })).toEqual(
        [],
      );
    },
  );

  it.each(IMPORTERS)(
    '$directory から、リポジトリの外に在るファイルへの import を、名前によらず報告する',
    async ({ directory, destination }) => {
      const places = [
        '../routeTree.gen.ts',
        '../other.ts',
        '../../outside/routeTree.gen.ts',
        '../../outside/other.ts',
      ];
      const specifiers = places.map((path) => newSpecifier(directory, path));

      expect(await listReports({ directory, specifiers, files: newFiles(places) })).toEqual(
        reportEach(specifiers, [destination]),
      );
    },
  );

  it('外に同じ名前のファイルが在っても、まだ無い生成物のルートの一覧への import は通す', async () => {
    const directory = 'apps/web/src/shared';
    const outside = newSpecifier(directory, '../routeTree.gen.ts');

    expect(
      await listReports({
        directory,
        specifiers: ['../routeTree.gen.ts', outside],
        files: newFiles(['../routeTree.gen.ts']),
      }),
    ).toEqual([
      ['../routeTree.gen.ts', []],
      [outside, [SRC_DESTINATION]],
    ]);
  });

  it('生成物のルートの一覧の中の import は対象にしない', async () => {
    expect(
      await cruiseProject({
        ...newFiles(['settings.ts', 'apps/web/src/main.ts']),
        [GENERATED_ROUTE_TREE]: "import '../../../settings.ts';\nimport './missing.ts';\n",
      }),
    ).toEqual([]);
  });

  it('生成先と場所か名前が違うものは、生成物のルートの一覧として扱わない', async () => {
    const others = ['../../../api/src/routeTree.gen.ts', '../../../api/src/routeTree.gen.tsx'];
    const missing = './generated/routeTree.gen.ts';

    expect(
      await listReports({
        directory: 'apps/web/src/shared',
        specifiers: [...others, missing],
        files: newFiles(['apps/api/src/routeTree.gen.ts', 'apps/api/src/routeTree.gen.tsx']),
      }),
    ).toEqual([...reportEach(others, [SRC_DESTINATION]), ...reportEach([missing], [SRC_RESOLVE])]);
    expect(
      await listReports({
        directory: 'packages/shared/src',
        specifiers: ['../../../apps/web/src/routeTree.gen.tsx'],
        files: newFiles(['apps/web/src/routeTree.gen.tsx']),
      }),
    ).toEqual(reportEach(['../../../apps/web/src/routeTree.gen.tsx'], [SRC_DESTINATION]));
  });

  it('生成先に在っても、名前か階層が違うものは、生成物のルートの一覧として扱わない', async () => {
    const places = [
      'apps/web/src/features/routeTree.gen.ts',
      'apps/web/src/ownrouteTree.gen.ts',
      'apps/web/src/routeTree-gen.ts',
      'apps/web/src/routeTree.gen-ts',
    ];
    const directory = 'packages/shared/src';
    const specifiers = places.map((path) => newSpecifier(directory, path));

    expect(await listReports({ directory, specifiers, files: newFiles(places) })).toEqual(
      reportEach(specifiers, [SRC_DESTINATION]),
    );
  });

  it('まだ無いファイルへの import のうち、通すのは、上の階層をたどるだけの routeTree.gen.ts だけ', async () => {
    const specifiers = [
      './generated./routeTree.gen.ts',
      './routeTree-gen.ts',
      './routeTree.gen-ts',
      './routeTree.gen.tsx',
      '/routeTree.gen.ts',
    ];

    expect(await listReports({ directory: 'apps/web/src', specifiers })).toEqual(
      reportEach(specifiers, [SRC_RESOLVE]),
    );
  });

  it.each(IMPORTERS)(
    '$directory から、決まった場所の外への import を報告する',
    async ({ directory, destination }) => {
      const places = [
        'sample.ts',
        'data.json',
        'scripts/sample.ts',
        'new-directory/sample.ts',
        'new-directory/src/sample.ts',
        'apps/api/sample.ts',
        'apps/web/scripts/sample.ts',
        'apps/admin/src/sample.ts',
        'packages/shared/sample.ts',
        'packages/shared/test/src/sample.ts',
        'docs/e2e/sample.ts',
        'docs/node_modules/zod/index.js',
        ...(directory.startsWith('e2e/') ? [] : ['e2e/sample.ts']),
      ];
      const specifiers = places.map((path) => newSpecifier(directory, path));

      expect(await listReports({ directory, specifiers, files: newFiles(places) })).toEqual(
        reportEach(specifiers, [destination]),
      );
    },
  );

  it.each(IMPORTERS)(
    '$directory から、検査の道具が読まない場所への import をすべて報告する',
    async ({ directory, destination }) => {
      const specifiers = ignoredPlaces.map((path) => newSpecifier(directory, path));

      expect(await listReports({ directory, specifiers, files: newFiles(ignoredPlaces) })).toEqual(
        reportEach(specifiers, [destination]),
      );
    },
  );

  it.each(IMPORTERS)(
    '$directory から、ビルドの出力と、生成先以外の routeTree.gen.ts への import を報告する',
    async ({ directory, destination }) => {
      const places = [
        'dist/value.js',
        'apps/api/dist/value.js',
        'apps/web/dist/value.js',
        'packages/shared/dist/value.js',
        'routeTree.gen.ts',
        'docs/routeTree.gen.ts',
        'docs/apps/web/src/routeTree.gen.ts',
        'docs/web/src/routeTree.gen.ts',
        'apps/web/routeTree.gen.ts',
      ];
      const specifiers = places.map((path) => newSpecifier(directory, path));

      expect(await listReports({ directory, specifiers, files: newFiles(places) })).toEqual(
        reportEach(specifiers, [destination]),
      );
    },
  );

  it('ビルドの出力の中のファイルからの import は対象にしない', async () => {
    const reports = await cruiseAll({
      'settings.ts': 'export const settings = 1;\n',
      'apps/web/src/main.ts': 'export const main = 1;\n',
      'apps/web/dist/assets/index.js':
        "import 'lodash';\nimport '../../../../settings.ts';\nimport './missing.js';\n",
      'packages/shared/dist/index.js':
        "import 'lodash';\nimport '../../../apps/web/src/main.ts';\n",
    });

    expect(reports).toEqual([]);
  });

  it.each([
    'dist',
    'apps/web/dist',
    'packages/shared/dist',
    'node_modules/vite',
    'apps/web/node_modules/vite',
    '../outside',
  ])('src の外のファイルが import していても、%s の中はたどらない', async (directory) => {
    expect(
      await cruiseAll({
        'apps/web/vite.config.ts': `import '${newSpecifier('apps/web', `${directory}/value.js`)}';\n`,
        [`${directory}/value.js`]: "import './other.js';\n",
        [`${directory}/other.js`]: "import './value.js';\n",
      }),
    ).toEqual([]);
  });

  it('e2e の node_modules の中はたどらない', async () => {
    expect(
      await cruiseAll({
        'e2e/playwright.config.ts': "import 'zod';\n",
        'e2e/node_modules/zod/package.json': '{ "name": "zod", "main": "index.js" }\n',
        'e2e/node_modules/zod/index.js': "import './other.js';\n",
        'e2e/node_modules/zod/other.js': "import './index.js';\n",
      }),
    ).toEqual([]);
  });

  it.each([
    { directory: 'apps/api/src/domain', scope: 'api', others: ['no-cross-app-imports'] },
    { directory: 'apps/web/src/shared', scope: 'web', others: ['no-cross-app-imports'] },
    {
      directory: 'packages/shared/src',
      scope: 'shared',
      others: ['packages-must-not-import-apps', 'shared-must-not-import-apps'],
    },
    { directory: 'e2e/qa', scope: 'e2e', others: ['e2e-must-not-import-apps'] },
  ])(
    '$directory の、名前に node_modules を含むだけのファイルの中の import も、ほかと同じ規則で報告する',
    async ({ directory, scope, others }) => {
      const destination = scope === 'e2e' ? E2E_DESTINATION : SRC_DESTINATION;
      const paths = [
        'value.ts',
        'node_modules-value.ts',
        'value.node_modules.ts',
        'value-node_modules-value.ts',
        'old_node_modules/value.ts',
        'node_modules-old/value.ts',
      ].map((name) => `${directory}/${name}`);
      const reports = await cruiseAll({
        ...newFiles(['settings.ts', 'apps/admin/src/index.ts']),
        ...Object.fromEntries(
          paths.map((path) => [
            path,
            ['settings.ts', 'apps/admin/src/index.ts']
              .map((target) => `import '${newSpecifier(dirname(path), target)}';\n`)
              .concat("import 'lodash';\n")
              .join(''),
          ]),
        ),
      });

      expect(reports).toEqual(
        paths
          .flatMap((path) =>
            [destination, destination, `${scope}-packages-allowlist-unresolved`, ...others].map(
              (rule) => `${path} ${rule}`,
            ),
          )
          .toSorted(),
      );
    },
  );

  it.each([
    ['apps/api/src/domain', 'api-packages-allowlist'],
    ['apps/web/src', 'web-packages-allowlist'],
    ['packages/shared/src', 'shared-packages-allowlist'],
    ['e2e/qa', 'e2e-packages-allowlist'],
  ])('%s の中の node_modules への import を報告する', async (directory, rule) => {
    expect(
      await cruiseAll({
        [`${directory}/path.ts`]: "import './node_modules/value.ts';\n",
        [`${directory}/name.ts`]: "import 'zod';\n",
        [`${directory}/node_modules/value.ts`]: 'export const value = 1;\n',
        [`${directory}/node_modules/zod/index.js`]: 'export const z = 1;\n',
      }),
    ).toEqual([`${directory}/name.ts ${rule}`, `${directory}/path.ts ${rule}`]);
  });

  it('dist で始まる別の名前のディレクトリは、ビルドの出力として扱わない', async () => {
    expect(
      await cruiseAll({
        'apps/web/src/main.ts': 'export const main = 1;\n',
        'packages/shared/distribution/index.ts': "import '../../../apps/web/src/main.ts';\n",
      }),
    ).toEqual([
      'packages/shared/distribution/index.ts packages-must-not-import-apps',
      'packages/shared/distribution/index.ts shared-must-not-import-apps',
    ]);
  });

  it('名前に .. を含むファイルの中の import も報告する', async () => {
    expect(
      await cruiseProject({
        ...newFiles(['settings.ts']),
        'packages/shared/src/value..index.ts': "import '../../../settings.ts';\n",
      }),
    ).toEqual([`packages/shared/src/value..index.ts ${SRC_DESTINATION}`]);
  });

  it('src の中の dist という名前のディレクトリは、ビルドの出力として扱わない', async () => {
    expect(
      await cruiseProject({
        ...newFiles(['settings.ts']),
        'packages/shared/src/dist/index.ts': "import '../../../../settings.ts';\n",
      }),
    ).toEqual([`packages/shared/src/dist/index.ts ${SRC_DESTINATION}`]);
  });

  it.each([
    ['型だけの import', "import type { value } from '../../../settings.ts';\n"],
    ['再 export', "export { value } from '../../../settings.ts';\n"],
    ['動的 import()', "export const load = () => import('../../../settings.ts');\n"],
    ['require()', "export const settings = require('../../../settings.ts');\n"],
    ['import の型', "export type Settings = import('../../../settings.ts').Settings;\n"],
  ])('import の書き方によらず報告する: %s', async (_label, source) => {
    expect(
      await cruiseProject({
        ...newFiles(['settings.ts']),
        'packages/shared/src/index.ts': source,
      }),
    ).toEqual([`packages/shared/src/index.ts ${SRC_DESTINATION}`]);
  });

  it('src と e2e の外のファイルからの import は対象にしない', async () => {
    expect(
      await cruiseProject({
        ...newFiles(['settings.ts']),
        'apps/web/vite.config.ts': "import '../../settings.ts';\nimport './missing.ts';\n",
      }),
    ).toEqual([]);
  });

  describe('ワークスペースのパッケージの名前での import', () => {
    const files: Files = {
      ...newFiles([
        'packages/shared/src/index.ts',
        'packages/shared/tools/index.ts',
        'apps/admin/src/index.ts',
        'vendor/zod/src/index.ts',
        'vendor/node_modules/neverthrow/index.ts',
        'packages/shared/addon/src/index.ts',
      ]),
      'packages/shared/package.json': '{ "name": "@example/shared", "main": "tools/index.ts" }\n',
    };
    const links = {
      'node_modules/@example/shared': 'packages/shared',
      'node_modules/@example/admin': 'apps/admin',
      'node_modules/zod': 'vendor/zod',
      'node_modules/neverthrow': 'vendor/node_modules/neverthrow',
      'node_modules/@example/addon': 'packages/shared/addon',
    };

    it.each(IMPORTERS)(
      '$directory から、packages の src の外に向くものを報告する',
      async ({ directory, destination }) => {
        const specifiers = [
          '@example/shared',
          '@example/shared/tools/index.ts',
          '@example/admin/src/index.ts',
          'zod/src/index.ts',
          'neverthrow/index.ts',
          '@example/addon/src/index.ts',
          newSpecifier(directory, 'docs/node_modules/zod/index.js'),
        ];

        expect(
          await listReports({
            directory,
            specifiers,
            files: { ...files, ...newFiles(['docs/node_modules/zod/index.js']) },
            links,
          }),
        ).toEqual(reportEach(specifiers, [destination]));
      },
    );

    it('e2e の node_modules の中の、リポジトリの中へのリンクに向くものを報告する', async () => {
      expect(
        await listReports({
          directory: 'e2e/qa',
          specifiers: ['zod/src/index.ts'],
          files,
          links: { 'e2e/node_modules/zod': 'vendor/zod' },
        }),
      ).toEqual(reportEach(['zod/src/index.ts'], [E2E_DESTINATION]));
    });
  });
});

describe('src と e2e からの、解決できない import', () => {
  it.each(IMPORTERS)('$directory からのものを報告する', async ({ directory, resolve }) => {
    const specifiers = ['./missing.ts', './missing', '../missing.ts', '/missing.ts'];

    expect(await listReports({ directory, specifiers })).toEqual(reportEach(specifiers, [resolve]));
  });

  it.each(IMPORTERS)(
    '$directory からの、アプリの名前での解決できない import を報告する',
    async ({ directory, resolve }) => {
      const specifiers = ['@example/admin', '@example/admin/missing', './missing.ts'];
      const otherPackage = '@example/admin-tools';

      expect(
        await listReports({
          directory,
          specifiers: [...specifiers, otherPackage],
          files: {
            ...newFiles(['apps/admin/src/index.ts']),
            'apps/admin/package.json':
              '{ "name": "@example/admin", "exports": { ".": "./src/index.ts" } }\n',
          },
          links: { 'node_modules/@example/admin': 'apps/admin' },
        }),
      ).toEqual([...reportEach(specifiers, [resolve]), ...reportEach([otherPackage], [])]);
    },
  );

  it('一覧にあるパッケージが入っていないだけなら、この規則では報告しない', async () => {
    const specifiers = ['zod', '@keel/runtime/http-error'];

    expect(await listReports({ directory: 'apps/web/src', specifiers })).toEqual(
      reportEach(specifiers, []),
    );
  });
});

describe('oxlint が既定で読まない名前のファイルへの import', () => {
  const SKIPPED_NAMES = [
    'value.min.ts',
    'value-min.ts',
    'value_min.ts',
    'value.min.part.ts',
    'value.min.tsx',
    'value.min.mts',
    'value.min.cts',
    'value.min.js',
    'value.min.jsx',
    'value.min.mjs',
    'value.min.cjs',
    'value.min..ts',
    'value-min..ts',
    'value_min..ts',
    'value.min...ts',
    'value.min.part.tsx',
    'value.min.part.mts',
    'value.min.part.cts',
    'value.min.part.js',
    'value.min.part.jsx',
    'value.min.part.mjs',
    'value.min.part.cjs',
  ];
  const CHECKED_NAMES = [
    'min.ts',
    'admin.ts',
    'value.minimum.ts',
    'value-minimum.ts',
    'value..ts',
    'value.min.d/index.ts',
  ];

  it('oxlint が読む名前と読まない名前の区別が、入っている版と一致する', () => {
    const root = mkdtempSync(join(tmpdir(), 'keel-oxlint-names-'));
    onTestFinished(() => {
      rmSync(root, { recursive: true, force: true });
    });
    [...SKIPPED_NAMES, ...CHECKED_NAMES].forEach((name) => {
      mkdirSync(dirname(join(root, name)), { recursive: true });
      writeFileSync(join(root, name), 'debugger;\n');
    });
    writeFileSync(join(root, 'oxlint.json'), '{ "rules": { "no-debugger": "error" } }\n');
    const { stdout } = spawnSync(
      join(configDir, 'node_modules/.bin/oxlint'),
      ['-c', 'oxlint.json', '--no-ignore=vcs,cli', '-f', 'unix', '.'],
      { cwd: root, encoding: 'utf8' },
    );

    expect(
      stdout
        .split('\n')
        .flatMap((line) => /^([^:]+):\d+:/u.exec(line)?.[1] ?? [])
        .toSorted(),
    ).toEqual(CHECKED_NAMES.toSorted());
  });

  it.each(IMPORTERS)('$directory からのものだけを報告する', async ({ directory }) => {
    const newSpecifiers = (names: readonly string[]): readonly string[] =>
      names.map((name) => `./${name}`);

    expect(
      await listReports({
        directory,
        specifiers: newSpecifiers([...SKIPPED_NAMES, ...CHECKED_NAMES]),
        files: newFiles([...SKIPPED_NAMES, ...CHECKED_NAMES].map((name) => `${directory}/${name}`)),
      }),
    ).toEqual([
      ...reportEach(newSpecifiers(SKIPPED_NAMES), [UNCHECKED_NAME]),
      ...reportEach(newSpecifiers(CHECKED_NAMES), []),
    ]);
  });

  it('スクリプトでないファイルは、名前によらず報告しない', async () => {
    const names = [
      'value.min.json',
      'value.min.css',
      'value.min.ejs',
      'value.min.js.map',
      'value.min.to',
      'value.min.part.to',
    ];
    const specifiers = names.map((name) => `./${name}`);

    expect(
      await listReports({
        directory: 'apps/web/src',
        specifiers,
        files: newFiles(names.map((name) => `apps/web/src/${name}`)),
      }),
    ).toEqual(reportEach(specifiers, []));
  });

  it('packages の src の中のものは名前での import でも報告し、外部のパッケージの中のものは通す', async () => {
    const specifiers = ['@example/shared/src/value.min.ts', 'zod/value.min.js'];

    expect(
      await listReports({
        directory: 'apps/web/src',
        specifiers,
        files: newFiles(['packages/shared/src/value.min.ts', 'node_modules/zod/value.min.js']),
        links: { 'node_modules/@example/shared': 'packages/shared' },
      }),
    ).toEqual([
      [specifiers[0], [UNCHECKED_NAME]],
      [specifiers[1], []],
    ]);
  });
});

describe('規則の名前と案内文', () => {
  it.each([
    [SRC_DESTINATION, ['src の外のファイルは import できません', 'src の中へ移してください']],
    [E2E_DESTINATION, ['e2e から import できるのは', 'packages/*/src', 'e2e の中へ移してください']],
    [SRC_RESOLVE, ['解決できない import', '直してください']],
    [E2E_RESOLVE, ['解決できない import', '直してください']],
    [UNCHECKED_NAME, ['検査の道具が読みません', '名前を変えてください']],
  ])('%s は、止める理由と直し方を伝える', async (name, texts) => {
    const config = await extractDepcruiseConfig(join(configDir, 'presets/dependency-cruiser.cjs'));
    const rule = config.forbidden?.find((candidate) => candidate.name === name);

    expect(rule?.severity).toBe('error');
    texts.forEach((text) => {
      expect(rule?.comment).toContain(text);
    });
  });
});

describe('行き先の規則の対象', () => {
  it.each([SRC_DESTINATION, E2E_DESTINATION])('%s は、import の種類で絞らない', async (name) => {
    const config = await extractDepcruiseConfig(join(configDir, 'presets/dependency-cruiser.cjs'));
    const { to } = z
      .object({ to: z.record(z.string(), z.unknown()) })
      .parse(config.forbidden?.find((candidate) => candidate.name === name));

    expect(Object.keys(to).toSorted()).toEqual([
      'couldNotResolve',
      'dependencyTypesNot',
      'pathNot',
    ]);
    expect(to).toMatchObject({ couldNotResolve: false, dependencyTypesNot: ['core'] });
  });
});
