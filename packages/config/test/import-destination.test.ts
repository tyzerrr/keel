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
const RULES = [SRC_DESTINATION, E2E_DESTINATION, SRC_RESOLVE, E2E_RESOLVE];

const configDir = fileURLToPath(new URL('..', import.meta.url));

const CruiseOutputSchema = z.object({
  summary: z.object({
    violations: z.array(z.object({ from: z.string(), rule: z.object({ name: z.string() }) })),
  }),
});

const cruise = setUpCruiser();

const cruiseAll = async (files: Files, links: Files = {}): Promise<readonly string[]> => {
  const root = mkdtempSync(join(tmpdir(), 'keel-import-destination-'));
  onTestFinished(() => {
    rmSync(root, { recursive: true, force: true });
  });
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

const DIST_PLACE = /^(?:apps|packages)\/[^/]+\/dist\//u;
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
      const places = ignoredPlaces.filter((path) => !DIST_PLACE.test(path));
      const specifiers = places.map((path) => newSpecifier(directory, path));

      expect(places.length).toBeGreaterThan(0);
      expect(await listReports({ directory, specifiers, files: newFiles(places) })).toEqual(
        reportEach(specifiers, [destination]),
      );
    },
  );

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

describe('規則の名前と案内文', () => {
  it.each([
    [SRC_DESTINATION, ['src の外のファイルは import できません', 'src の中へ移してください']],
    [E2E_DESTINATION, ['e2e から import できるのは', 'packages/*/src', 'e2e の中へ移してください']],
    [SRC_RESOLVE, ['解決できない import', '直してください']],
    [E2E_RESOLVE, ['解決できない import', '直してください']],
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
