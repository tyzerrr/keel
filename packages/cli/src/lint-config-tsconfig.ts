import { readFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { validateZodSchema } from '@keel/runtime';
import { Result } from 'neverthrow';
import { JsonObjectSchema, type ProjectPath } from './lint-config.type.ts';
import type { DirectoryPath } from './runner.type.ts';

const API_TSCONFIG = 'apps/api/tsconfig.json';

export const TSCONFIG_ALLOWLIST = {
  topLevelKeys: ['extends', 'compilerOptions', 'include'],
  compilerOptions: [
    { key: 'jsx', value: 'react-jsx' },
    {
      key: 'paths',
      value: {
        'drizzle-orm': ['./node_modules/drizzle-orm'],
        'drizzle-orm/*': ['./node_modules/drizzle-orm/*'],
      },
      onlyIn: API_TSCONFIG,
    },
  ],
};

const BASE_TSCONFIG = 'tsconfig.base.json';
const TSCONFIG_NAME = /^tsconfig.*\.json$/isu;
const WORKSPACE_TSCONFIG = /^(?:apps|packages)\/[^/]+\/[^/]+$/u;
const E2E_TSCONFIG = /^e2e\/[^/]+$/u;
const SOURCE_DIR = 'src';
const E2E_INCLUDE = ['**/*.ts'];
const ROOT_SOURCE_FILE = /^\w[\w.-]*\.[cm]?tsx?$/u;
const PATHS_GUIDANCE = `${API_TSCONFIG} の drizzle-orm の決まった 2 行だけを書けます（link: で入れた @keel/runtime との二重解決を避ける一時的な回避策で、配布方式の切り替えで消す予定です）`;

const describeCause = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

const readJson = Result.fromThrowable(
  (path: string): unknown => JSON.parse(readFileSync(path, 'utf8')),
  describeCause,
);

const findExtendsProblems = (path: ProjectPath, value: unknown): readonly string[] => {
  const expected = relative(dirname(path), BASE_TSCONFIG);
  return value === expected ? [] : [`extends は "${expected}" だけにしてください`];
};

const describeOptionProblem = (
  path: ProjectPath,
  key: string,
  value: unknown,
): readonly string[] => {
  const allowed = TSCONFIG_ALLOWLIST.compilerOptions.find((option) => option.key === key);
  if (allowed === undefined) {
    return [
      `compilerOptions.${key} は書けません。削除してください。型チェックの設定はプリセットが決めます`,
    ];
  }
  const isAllowedPlace = allowed.onlyIn === undefined || allowed.onlyIn === path;
  if (isAllowedPlace && isDeepStrictEqual(value, allowed.value)) {
    return [];
  }
  return [
    `compilerOptions.${key} は ${key === 'paths' ? PATHS_GUIDANCE : `${JSON.stringify(allowed.value)} だけを書けます`}`,
  ];
};

const findCompilerOptionProblems = (path: ProjectPath, value: unknown): readonly string[] =>
  value === undefined
    ? []
    : validateZodSchema(JsonObjectSchema, value).match(
        (options) =>
          Object.entries(options).flatMap(([key, option]) =>
            describeOptionProblem(path, key, option),
          ),
        () => ['compilerOptions はオブジェクトで書いてください'],
      );

const isWorkspaceInclude = (value: unknown): boolean =>
  Array.isArray(value) &&
  value.includes(SOURCE_DIR) &&
  value.every(
    (entry: unknown) =>
      entry === SOURCE_DIR || (typeof entry === 'string' && ROOT_SOURCE_FILE.test(entry)),
  );

const findIncludeProblems = (path: ProjectPath, value: unknown): readonly string[] => {
  if (value === undefined) {
    return [];
  }
  if (E2E_TSCONFIG.test(path)) {
    return isDeepStrictEqual(value, E2E_INCLUDE)
      ? []
      : [`include は ${JSON.stringify(E2E_INCLUDE)} だけにするか、削除してください`];
  }
  return isWorkspaceInclude(value)
    ? []
    : [
        `include は "${SOURCE_DIR}" と、同じディレクトリの TypeScript ファイルの名前だけを並べるか、削除してください`,
      ];
};

const findContentProblems = (
  path: ProjectPath,
  config: Readonly<Record<string, unknown>>,
): readonly string[] => [
  ...Object.keys(config)
    .filter((key) => !TSCONFIG_ALLOWLIST.topLevelKeys.includes(key))
    .map((key) => `${key} は書けません。削除してください`),
  ...findExtendsProblems(path, config['extends']),
  ...findCompilerOptionProblems(path, config['compilerOptions']),
  ...findIncludeProblems(path, config['include']),
];

const isTsconfigName = (path: ProjectPath): boolean =>
  path !== BASE_TSCONFIG && TSCONFIG_NAME.test(basename(path));

const isTsconfigPlace = (path: ProjectPath): boolean =>
  WORKSPACE_TSCONFIG.test(path) || E2E_TSCONFIG.test(path);

export const isProjectTsconfig = (path: ProjectPath): boolean =>
  isTsconfigName(path) && isTsconfigPlace(path);

const findTsconfigProblems = (cwd: DirectoryPath, path: ProjectPath): readonly string[] =>
  isTsconfigPlace(path)
    ? readJson(join(cwd, path))
        .andThen((raw) => validateZodSchema(JsonObjectSchema, raw))
        .match(
          (config) => findContentProblems(path, config),
          () => ['読み込めません。コメントのない JSON のオブジェクトで書いてください'],
        )
    : ['この場所に tsconfig は置けません。apps/* と packages/* の直下、e2e の直下だけに置きます'];

export const findLooseTsconfigs = (params: {
  readonly cwd: DirectoryPath;
  readonly files: readonly ProjectPath[];
}): readonly string[] =>
  params.files
    .filter(isTsconfigName)
    .flatMap((path) =>
      findTsconfigProblems(params.cwd, path).map((problem) => `${path}: ${problem}`),
    );
