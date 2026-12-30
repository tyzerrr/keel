import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { validateZodSchema } from '@keel/runtime';
import { ok, Result } from 'neverthrow';
import { JsonObjectSchema, type ProjectPath, ProjectPathSchema } from './lint-config.type.ts';
import type { DirectoryPath } from './runner.type.ts';

const PACKAGE_JSON = 'package.json';
const ROOT_ONLY_GUIDANCE = '削除してください。設定はルートの決まったファイルだけに置きます';
const DEPENDENCY_OR_GIT_DIR = /(?:^|\/)(?:node_modules|\.git)$/u;
const OUTPUT_DIR =
  /^(?:docs|\.keel|\.direnv|(?:e2e\/)?(?:playwright-report|test-results)|(?:apps|packages)\/[^/]+\/dist)$/u;
const TOOL_CONFIG_NAMES = [
  /^eslint\.config\.[cm]?[jt]s$/iu,
  /^\.eslintrc(?:\.(?:[cm]?js|json|ya?ml))?$/iu,
  /^\.eslintignore$/iu,
  /^eslint-suppressions\.json$/iu,
  /^(?:oxlint\.json|\.oxlintrc\.jsonc?|oxlint\.config\.[cm]?[jt]s)$/iu,
  /^\.?biome\.jsonc?$/iu,
  /^\.dependency-cruiser\.(?:[cm]?js|json)$/iu,
  /^\.dependency-cruiser-known-violations\.json$/iu,
  /^\.?ls-lint\.ya?ml$/iu,
];
const EMBEDDED_CONFIG_KEYS = ['eslintConfig', 'eslintIgnore'];

const describeCause = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

const readEntries = Result.fromThrowable(
  (path: string) => readdirSync(path, { withFileTypes: true }),
  describeCause,
);

const readJson = Result.fromThrowable(
  (path: string): unknown => JSON.parse(readFileSync(path, 'utf8')),
  describeCause,
);

const isSkippedDirectory = (path: string): boolean =>
  DEPENDENCY_OR_GIT_DIR.test(path) || OUTPUT_DIR.test(path);

const listFilesUnder = (params: {
  readonly cwd: DirectoryPath;
  readonly directory: string;
}): Result<readonly string[], string> =>
  readEntries(join(params.cwd, params.directory))
    .mapErr((message) => `${params.directory || '.'}: 読み込めません: ${message}`)
    .andThen((entries) =>
      Result.combine(
        entries.map((entry): Result<readonly string[], string> => {
          const path = params.directory === '' ? entry.name : `${params.directory}/${entry.name}`;
          if (!entry.isDirectory()) {
            return ok([path]);
          }
          return isSkippedDirectory(path)
            ? ok([])
            : listFilesUnder({ cwd: params.cwd, directory: path });
        }),
      ),
    )
    .map((paths) => paths.flat());

export const listProjectFiles = (cwd: DirectoryPath): Result<readonly ProjectPath[], string> =>
  listFilesUnder({ cwd, directory: '' }).andThen((paths) =>
    Result.combine(
      paths
        .toSorted()
        .map((path) => validateZodSchema(ProjectPathSchema, path).mapErr(({ message }) => message)),
    ),
  );

const findEmbeddedConfigs = (cwd: DirectoryPath, path: ProjectPath): readonly string[] =>
  readJson(join(cwd, path))
    .andThen((raw) =>
      validateZodSchema(JsonObjectSchema, raw).mapErr(() => 'JSON のオブジェクトではありません'),
    )
    .match(
      (manifest) =>
        EMBEDDED_CONFIG_KEYS.filter((key) => Object.hasOwn(manifest, key)).map(
          (key) => `${path}: ${key} は書けません。${ROOT_ONLY_GUIDANCE}`,
        ),
      (message) => [`${path}: 読み込めません: ${message}`],
    );

export const findExtraConfigs = (params: {
  readonly cwd: DirectoryPath;
  readonly files: readonly ProjectPath[];
  readonly allowed: readonly ProjectPath[];
}): readonly string[] =>
  params.files.flatMap((path) => {
    const name = basename(path);
    if (name === PACKAGE_JSON) {
      return findEmbeddedConfigs(params.cwd, path);
    }
    return TOOL_CONFIG_NAMES.some((pattern) => pattern.test(name)) && !params.allowed.includes(path)
      ? [`${path}: 余計な設定ファイルです。${ROOT_ONLY_GUIDANCE}`]
      : [];
  });
