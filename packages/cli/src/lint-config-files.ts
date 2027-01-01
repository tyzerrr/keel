import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { validateZodSchema } from '@keel/runtime';
import { err, ok, Result } from 'neverthrow';
import {
  JsonObjectSchema,
  PackageNameSchema,
  type ProjectPath,
  ProjectPathSchema,
} from './lint-config.type.ts';
import type { DirectoryPath } from './runner.type.ts';

export const KEEL_SCOPE = '@keel/';
const PACKAGE_JSON = 'package.json';
const MANIFEST_NAME = /^package\.json$/iu;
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
const JSON_KEY = /"((?:[^"\\]|\\.)*)"\s*:/gu;
const NAME_KEY = 'name';
const ESCAPED_NAME_KEY_PROBLEM =
  'name のキーをエスケープして書いています。キーは "name" とそのまま書いてください';
const EMBEDDED_CONFIG_KEYS = ['eslintConfig', 'eslintIgnore'];

const describeCause = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

const readEntries = Result.fromThrowable(
  (path: string) => readdirSync(path, { withFileTypes: true }),
  describeCause,
);

const readText = Result.fromThrowable((path: string) => readFileSync(path, 'utf8'), describeCause);

const parseJson = Result.fromThrowable((text: string): unknown => JSON.parse(text), describeCause);

const hasEscapedNameKey = (text: string): boolean =>
  [...text.matchAll(JSON_KEY)].some(
    ([, key = '']) =>
      key.includes('\\') &&
      parseJson(`"${key}"`).match(
        (parsed) => parsed === NAME_KEY,
        () => false,
      ),
  );

export const readManifest = (path: string): Result<unknown, string> =>
  readText(path).andThen((text) =>
    hasEscapedNameKey(text) ? err(ESCAPED_NAME_KEY_PROBLEM) : parseJson(text),
  );

export const isSkippedDirectory = (path: string): boolean =>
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

export const findPackageNameProblems = (path: string, manifest: unknown): readonly string[] =>
  validateZodSchema(PackageNameSchema, manifest).match(
    ({ name }) =>
      name?.startsWith(KEEL_SCOPE) === true
        ? [
            `${path}: name（${name}）は使えません。${KEEL_SCOPE} は keel 自身のパッケージの名前です。案件のパッケージが名乗ると、設定ファイルが読む ${KEEL_SCOPE}… が、node_modules ではなく案件の中のファイルに向くことがあります。name を変えてください`,
          ]
        : [],
    () => [
      `${path}: name を読めません。package.json は JSON のオブジェクトにして、name は文字列で書いてください`,
    ],
  );

const findManifestNameProblems = (path: ProjectPath): readonly string[] =>
  basename(path) === PACKAGE_JSON
    ? []
    : [
        `${path}: ファイル名は ${PACKAGE_JSON}（半角の小文字だけ）にしてください。大文字と小文字を区別しないファイルシステムでは、Node.js がこのファイルを ${PACKAGE_JSON} として読みます`,
      ];

const findManifestProblems = (cwd: DirectoryPath, path: ProjectPath): readonly string[] =>
  readManifest(join(cwd, path))
    .andThen((raw) =>
      validateZodSchema(JsonObjectSchema, raw).mapErr(() => 'JSON のオブジェクトではありません'),
    )
    .match(
      (manifest) => [
        ...EMBEDDED_CONFIG_KEYS.filter((key) => Object.hasOwn(manifest, key)).map(
          (key) => `${path}: ${key} は書けません。${ROOT_ONLY_GUIDANCE}`,
        ),
        ...findPackageNameProblems(path, manifest),
      ],
      (message) => [`${path}: 読み込めません: ${message}`],
    );

export const findExtraConfigs = (params: {
  readonly cwd: DirectoryPath;
  readonly files: readonly ProjectPath[];
  readonly allowed: readonly ProjectPath[];
}): readonly string[] =>
  params.files.flatMap((path) => {
    const name = basename(path);
    if (MANIFEST_NAME.test(name)) {
      return [...findManifestNameProblems(path), ...findManifestProblems(params.cwd, path)];
    }
    return TOOL_CONFIG_NAMES.some((pattern) => pattern.test(name)) && !params.allowed.includes(path)
      ? [`${path}: 余計な設定ファイルです。${ROOT_ONLY_GUIDANCE}`]
      : [];
  });
