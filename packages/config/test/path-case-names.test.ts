import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SOURCE_EXTENSIONS } from '@keel/eslint-plugin';
import extractDepcruiseConfig from 'dependency-cruiser/config-utl/extract-depcruise-config';
import yaml from 'js-yaml';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { keelArchitectureEslintConfig } from '../presets/architecture-eslint.mjs';
import { newKeelEslintConfig } from '../presets/eslint.config.mjs';
import {
  listExtensionsInGlob,
  listNamesInConstants,
  listNamesInGlob,
  listNamesInRegExp,
  listNamesInRuleSource,
  listTextsInConstant,
} from './path-pattern-names.ts';

const configDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cliSourceDir = resolve(configDir, '../cli/src');
const ruleSourceDir = resolve(configDir, '../eslint-plugin/src');

const readText = (path: string): string => readFileSync(path, 'utf8');

const pathCaseSource = readText(join(cliSourceDir, 'lint-config-path-case.ts'));
const projectShapeSource = readText(join(cliSourceDir, 'project-shape.ts'));

const INSPECTED_EXTENSIONS = listTextsInConstant({
  sourceText: pathCaseSource,
  name: 'INSPECTED_EXTENSIONS',
});
const RULED_DIRECTORY_NAMES = listTextsInConstant({
  sourceText: pathCaseSource,
  name: 'RULED_DIRECTORY_NAMES',
});

const PatternSchema = z
  .union([z.string(), z.array(z.string())])
  .default([])
  .transform((value) => [value].flat());

const PathConditionSchema = z.object({ path: PatternSchema, pathNot: PatternSchema });

const DepcruisePresetSchema = z.object({
  forbidden: z.array(
    z.object({ name: z.string(), from: PathConditionSchema, to: PathConditionSchema }),
  ),
  options: z.object({
    exclude: z.object({ path: z.string() }),
    enhancedResolveOptions: z.object({ extensions: z.array(z.string()) }),
  }),
});

const LsLintPresetSchema = z.object({
  ls: z.record(z.string(), z.record(z.string(), z.string())),
  ignore: z.array(z.string()),
});

const readPreset = (name: string): string => readText(join(configDir, 'presets', name));

const depcruise = DepcruisePresetSchema.parse(
  await extractDepcruiseConfig(join(configDir, 'presets/dependency-cruiser.cjs')),
);

const lsLint = LsLintPresetSchema.parse(yaml.load(readPreset('ls-lint.yaml')));

const biome = z
  .object({ files: z.object({ includes: z.array(z.string()) }) })
  .parse(JSON.parse(readPreset('biome.json')));

const oxlintOverrides = z
  .object({ overrides: z.array(z.object({ files: z.array(z.string()) })) })
  .parse(JSON.parse(readPreset('oxlint.json')))
  .overrides.flatMap(({ files }) => files);

const oxlintIgnores = z
  .object({ ignorePatterns: z.array(z.string()) })
  .parse(JSON.parse(readText(join(configDir, 'templates/oxlint.json.template')))).ignorePatterns;

const eslintGlobs = [...newKeelEslintConfig(), ...keelArchitectureEslintConfig].flatMap(
  ({ files = [], ignores = [] }) => [...files.flat(), ...ignores],
);

const isPackageAllowlist = (name: string): boolean => name.includes('-packages-allowlist');

const depcruiseFilePatterns = [
  ...depcruise.forbidden.flatMap(({ from }) => [...from.path, ...from.pathNot]),
  depcruise.options.exclude.path,
];

const depcruiseTargetPatterns = depcruise.forbidden.flatMap(({ name, to }) =>
  isPackageAllowlist(name) ? [] : [...to.path, ...to.pathNot],
);

const ruleSources = readdirSync(ruleSourceDir, { recursive: true, encoding: 'utf8' })
  .filter((path) => path.endsWith('.ts') && !/\.test\.ts$|^testing\//u.test(path))
  .map((path) => readText(join(ruleSourceDir, path)));

const DIRECTORY_NAMES_BY_SOURCE: Readonly<Record<string, readonly string[]>> = {
  ESLint: eslintGlobs.flatMap(listNamesInGlob),
  'ESLint の独自ルール': ruleSources.flatMap(listNamesInRuleSource),
  oxlint: [...oxlintOverrides, ...oxlintIgnores].flatMap(listNamesInGlob),
  'dependency-cruiser の from と exclude': depcruiseFilePatterns.flatMap(listNamesInRegExp),
  'dependency-cruiser の to': depcruiseTargetPatterns.flatMap(listNamesInRegExp),
  'ls-lint': [...Object.keys(lsLint.ls), ...lsLint.ignore].flatMap(listNamesInGlob),
  biome: biome.files.includes.flatMap(listNamesInGlob),
  'project-shape': listNamesInConstants(projectShapeSource, ['SOURCE_EXTENSIONS', 'KEEL_PACKAGES']),
  'keel lint の対象': listNamesInConstants(readText(join(cliSourceDir, 'lint.ts')), [
    'PROJECT_SHAPE_CHECK',
  ]),
};

const MODULE_SPECIFIER_SOURCES: readonly string[] = [
  'ESLint の独自ルール',
  'dependency-cruiser の to',
];

const MODULE_PATH_NAMES = [
  '@electric-sql',
  '@hono',
  '@keel',
  '@tanstack',
  'archive',
  'drizzle-orm',
  'eslint-plugin',
  'hono',
  'http',
  'index',
  'pg',
  'pg-core',
  'pg-pool',
  'pglite',
  'postgres',
  'qa-protocol',
  'runtime',
  'table',
  'testing',
  'timers',
  'ui',
  'zod',
  'zod-openapi',
];

const EXTENSIONS_BY_SOURCE: Readonly<Record<string, readonly string[]>> = {
  ESLint: eslintGlobs.flatMap(listExtensionsInGlob),
  oxlint: oxlintOverrides.flatMap(listExtensionsInGlob),
  'dependency-cruiser': depcruise.options.enhancedResolveOptions.extensions.map((extension) =>
    extension.slice(1),
  ),
  'ls-lint': Object.values(lsLint.ls)
    .flatMap((rules) => Object.keys(rules))
    .filter((key) => key !== '.dir')
    .map((key) => key.slice(key.lastIndexOf('.') + 1)),
};

const allNames = new Set(Object.values(DIRECTORY_NAMES_BY_SOURCE).flat());

const moduleSourceNames = new Set(
  Object.entries(DIRECTORY_NAMES_BY_SOURCE)
    .filter(([source]) => MODULE_SPECIFIER_SOURCES.includes(source))
    .flatMap(([, names]) => names),
);

describe('模様からの名前の取り出し', () => {
  it.each([
    [
      '^apps/api/src/(domain|usecase/(a|b))/',
      ['apps', 'api', 'src', 'domain', 'usecase', 'a', 'b'],
    ],
    ['^e2e/(?!node_modules/)', ['e2e', 'node_modules']],
    ['(?:^|\\/)seeds?(?:\\/|\\.[cm]?ts$)', ['seed', 'seeds']],
    ['^apps/[^/]+/src/.+/__qa/', ['apps', 'src', '__qa']],
    ['^apps/$1/(main|app)\\.ts$', ['apps']],
  ])('正規表現 %s', (pattern, names) => {
    expect(new Set(listNamesInRegExp(pattern))).toEqual(new Set(names));
  });

  it.each([
    ['apps/*/src/**/*.{ts,tsx}', ['apps', 'src'], ['ts', 'tsx']],
    ['!apps/*/dist', ['apps', 'dist'], []],
    ['.keel/**', ['.keel'], []],
    ['!.direnv', ['.direnv'], []],
    ['apps/web/src/routeTree.gen.ts', ['apps', 'web', 'src'], ['ts']],
    ['apps/*/src/{jobs,workers}/**/*.ts', ['apps', 'src', 'jobs', 'workers'], ['ts']],
    ['apps/{api,web}/{src,test}/*.{ts,tsx}', ['apps', 'api', 'src', 'test', 'web'], ['ts', 'tsx']],
  ])('glob %s', (glob, names, extensions) => {
    expect(listNamesInGlob(glob)).toEqual(names);
    expect(listExtensionsInGlob(glob)).toEqual(extensions);
  });

  it.each([
    [
      '文字列だけの配列は、その文字列',
      "export const NAMES: readonly string[] = ['a', 'b'];",
      ['a', 'b'],
    ],
    ['無ければ、無いという文', "const OTHERS = ['a'];", ['NAMES がありません']],
    [
      '配列リテラルでなければ、その式',
      "const NAMES = Object.freeze(['a']);",
      ["Object.freeze(['a'])"],
    ],
    [
      '文字列リテラルでない要素は、その要素の式',
      "const NAMES = ['a', ...OTHERS, OTHER, `b`];",
      ['a', '...OTHERS', 'OTHER', '`b`'],
    ],
  ])('定数の取り出し: %s を返す', (_, sourceText, texts) => {
    expect(listTextsInConstant({ sourceText, name: 'NAMES' })).toEqual(texts);
  });
});

describe('綴りを検査するディレクトリ名の一覧', () => {
  it.each(Object.entries(DIRECTORY_NAMES_BY_SOURCE))(
    '%s の模様に出てくる固定の名前が、すべて一覧に入っている',
    (source, names) => {
      const excluded = MODULE_SPECIFIER_SOURCES.includes(source) ? MODULE_PATH_NAMES : [];

      expect(names).toContain('apps');
      expect(
        [...new Set(names)].filter(
          (name) => !RULED_DIRECTORY_NAMES.includes(name) && !excluded.includes(name),
        ),
      ).toEqual([]);
    },
  );

  it('どの模様にも出てこない名前は、一覧に残っていない', () => {
    expect(RULED_DIRECTORY_NAMES.filter((name) => !allNames.has(name))).toEqual([]);
  });

  it('一覧に入れないモジュールの名前は、モジュールの指定が混じる模様に出てくるものだけで、一覧と重ならない', () => {
    expect(
      MODULE_PATH_NAMES.filter(
        (name) => !moduleSourceNames.has(name) || RULED_DIRECTORY_NAMES.includes(name),
      ),
    ).toEqual([]);
  });
});

describe('綴りを検査する拡張子の一覧', () => {
  it('project-shape と ESLint の独自ルールのソースの拡張子と一致する', () => {
    expect(INSPECTED_EXTENSIONS).toEqual(
      listTextsInConstant({ sourceText: projectShapeSource, name: 'SOURCE_EXTENSIONS' }),
    );
    expect(INSPECTED_EXTENSIONS).toEqual([...SOURCE_EXTENSIONS]);
  });

  it.each(Object.entries(EXTENSIONS_BY_SOURCE))(
    '%s がファイルを選ぶ拡張子が、すべて一覧に入っている',
    (_, extensions) => {
      expect(extensions).toContain('ts');
      expect(extensions.filter((name) => !INSPECTED_EXTENSIONS.includes(name))).toEqual([]);
    },
  );
});
