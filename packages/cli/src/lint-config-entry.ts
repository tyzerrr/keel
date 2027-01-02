import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { validateZodSchema } from '@keel/runtime';
import { Result } from 'neverthrow';
import { readManifest } from './lint-config-files.ts';
import { JsonObjectSchema, type ProjectPath } from './lint-config.type.ts';
import type { DirectoryPath } from './runner.type.ts';

const CHECKED_MANIFEST =
  /^(?:|(?:apps|packages)\/[^/]+\/(?:src\/(?:.+\/)?)?|e2e\/(?:.+\/)?)package\.json$/su;
const ENTRY_KEYS = [
  'main',
  'module',
  'browser',
  'jsnext:main',
  'jsnext',
  'types',
  'typings',
  'typesVersions',
  'exports',
  'imports',
];
const PATTERN_KEYS = ['exports', 'imports'];
const ROOT_MANIFEST = 'package.json';
const PACKAGE_MANIFEST = /^packages\/[^/]+\/package\.json$/u;
const JSON_STRING = /("(?:[^"\\]|\\.)*")(\s*:)?/gu;
const SOURCE_FILE = /^\.\/src(?:\/(?!\.{1,2}(?:\/|$))[\w.@$+-]+)+$/u;

const isAbsent = (value: unknown): boolean =>
  value === null || value === undefined || value === false;

const listTargets = (value: unknown): readonly unknown[] => {
  if (isAbsent(value)) {
    return [];
  }
  return typeof value === 'object' && value !== null
    ? Object.values(value).flatMap(listTargets)
    : [value];
};

const isSourceFile = (target: unknown): boolean =>
  typeof target === 'string' && SOURCE_FILE.test(target);

const listPatternNames = (value: unknown): readonly string[] => {
  if (typeof value !== 'object' || value === null) {
    return [];
  }
  const entries: readonly (readonly [string, unknown])[] = Object.entries(value);
  return entries.flatMap(([name, target]) => [
    ...(name.includes('*') && listTargets(target).length > 0 ? [name] : []),
    ...listPatternNames(target),
  ]);
};

const readText = Result.fromThrowable(
  (path: string) => readFileSync(path, 'utf8'),
  (cause) => String(cause),
);

const parseWithNumberedKeys = (text: string): unknown =>
  JSON.parse(
    text.replace(
      JSON_STRING,
      (matched: string, spelling: string, colon: string | undefined, offset: number) =>
        colon === undefined
          ? matched
          : `${JSON.stringify(`${String(offset)}:${spelling}`)}${colon}`,
    ),
  );

const listWrittenKeys = (
  value: unknown,
): readonly {
  readonly name: string;
  readonly spelling: string;
  readonly value: unknown;
}[] => {
  if (typeof value !== 'object' || value === null) {
    return [];
  }
  const entries: readonly (readonly [string, unknown])[] = Object.entries(value);
  return entries.map(([numbered, member]) => {
    const spelling = numbered.slice(numbered.indexOf(':') + 1);
    return { name: String(JSON.parse(spelling)), spelling, value: member };
  });
};

const listRepeatedNames = (value: unknown): readonly string[] => {
  if (Array.isArray(value)) {
    return value.flatMap(listRepeatedNames);
  }
  const keys = listWrittenKeys(value);
  const lastIndexes = new Map(keys.map(({ name }, index) => [name, index]));
  return keys.flatMap(({ name, value: member }, index) => [
    ...(lastIndexes.get(name) === index ? [] : [name]),
    ...listRepeatedNames(member),
  ]);
};

const findKeyProblems = (path: ProjectPath, text: string): readonly string[] => {
  const topLevelKeys = listWrittenKeys(parseWithNumberedKeys(text));
  return ENTRY_KEYS.flatMap((entry) => {
    const keys = topLevelKeys.filter(({ name }) => name === entry);
    return [
      ...(keys.some(({ spelling }) => spelling !== `"${entry}"`)
        ? [
            `${path}: ${entry} のキーをエスケープして書いています。キーは "${entry}" とそのまま書いてください`,
          ]
        : []),
      ...(keys.length > 1
        ? [`${path}: ${entry} を 2 回以上書いています。1 回だけにしてください`]
        : []),
      ...[...new Set(keys.flatMap(({ value }) => listRepeatedNames(value)))].map(
        (name) =>
          `${path}: ${entry} の中に、${JSON.stringify(name)} を 2 回以上書いています。1 回だけにしてください`,
      ),
    ];
  });
};

const findExportsProblems = (
  path: ProjectPath,
  manifest: Readonly<Record<string, unknown>>,
): readonly string[] => {
  if (path === ROOT_MANIFEST && Object.hasOwn(manifest, 'exports')) {
    return [
      `${path}: ルートの package.json には exports を書けません。exports の行を消してください`,
    ];
  }
  return PACKAGE_MANIFEST.test(path) && isAbsent(manifest['exports'])
    ? [
        `${path}: exports が書かれていません。packages の下のパッケージには、"exports": { ".": "./src/index.ts" } のように exports を書いてください（null・false は、書いていないのと同じです）`,
      ]
    : [];
};

const findTargetProblems = (
  path: ProjectPath,
  manifest: Readonly<Record<string, unknown>>,
): readonly string[] => [
  ...ENTRY_KEYS.flatMap((key) =>
    listTargets(manifest[key])
      .filter((target) => !isSourceFile(target))
      .map(
        (target) =>
          `${path}: ${key} の ${JSON.stringify(target)} は、src の中のファイルを指す書き方になっていません。"./src/index.ts" のように ./src/ から始め、名前には半角の英数字と . _ - @ $ + だけを使ってください（* は使えません。入口は 1 つずつ書いてください）`,
      ),
  ),
  ...PATTERN_KEYS.flatMap((key) =>
    listPatternNames(manifest[key]).map(
      (name) =>
        `${path}: ${key} の ${JSON.stringify(name)} は、名前に * を含むので使えません。* を使わずに、入口を 1 つずつ書いてください（行き先が null の行は、そのまま書けます）`,
    ),
  ),
];

const findValueProblems = (
  path: ProjectPath,
  manifest: Readonly<Record<string, unknown>>,
): readonly string[] => [
  ...findTargetProblems(
    path,
    path === ROOT_MANIFEST ? { ...manifest, exports: undefined } : manifest,
  ),
  ...findExportsProblems(path, manifest),
];

const findManifestProblems = (cwd: DirectoryPath, path: ProjectPath): readonly string[] =>
  Result.combine([
    readManifest(join(cwd, path)).andThen((raw) =>
      validateZodSchema(JsonObjectSchema, raw).mapErr(({ message }) => message),
    ),
    readText(join(cwd, path)),
  ]).match(
    ([manifest, text]) => {
      const keyProblems = findKeyProblems(path, text);
      return keyProblems.length > 0 ? keyProblems : findValueProblems(path, manifest);
    },
    () => [],
  );

export const findEntryProblems = (params: {
  readonly cwd: DirectoryPath;
  readonly files: readonly ProjectPath[];
}): readonly string[] =>
  params.files
    .filter((path) => CHECKED_MANIFEST.test(path))
    .flatMap((path) => findManifestProblems(params.cwd, path));
