import { basename, extname } from 'node:path';
import { isSkippedDirectory } from './lint-config-files.ts';
import type { PathListing } from './lint-config.type.ts';

export const INSPECTED_EXTENSIONS: readonly string[] = [
  'ts',
  'tsx',
  'mts',
  'cts',
  'js',
  'jsx',
  'mjs',
  'cjs',
];

export const RULED_DIRECTORY_NAMES: readonly string[] = [
  '.direnv',
  '.git',
  '.keel',
  '__qa',
  'adapter',
  'api',
  'apps',
  'components',
  'db',
  'di',
  'dist',
  'docs',
  'domain',
  'e2e',
  'features',
  'infrastructure',
  'interactors',
  'interfaces',
  'node_modules',
  'packages',
  'pages',
  'playwright-report',
  'presentation',
  'qa',
  'qa-auth',
  'repositories',
  'routes',
  'scripts',
  'seed',
  'seeds',
  'services',
  'shared',
  'src',
  'test-results',
  'usecase',
  'web',
];

const PATH_END = '\0';
const DOTLESS_I_EXCLUDED = /[^\u0131]+/gu;

const foldCase = (text: string): string => text.normalize('NFD').toLowerCase().toUpperCase();

const newSameFileKey = (path: string): string => path.replace(DOTLESS_I_EXCLUDED, foldCase);

const findIntendedName = (name: string, candidates: readonly string[]): string | undefined => {
  const key = newSameFileKey(name);
  const intended = candidates.find((candidate) => newSameFileKey(candidate) === key);
  return intended === name ? undefined : intended;
};

const listDirectories = (path: string): readonly string[] =>
  path
    .split('/')
    .slice(0, -1)
    .map((_, index, names) => names.slice(0, index + 1).join('/'));

const findExtensionProblems = (path: string): readonly (readonly [string, string])[] => {
  const extension = findIntendedName(extname(path).slice(1), INSPECTED_EXTENSIONS);
  return extension === undefined
    ? []
    : [
        [
          path,
          `拡張子は .${extension}（半角の小文字だけ）にしてください。綴りが違うと、keel の規則がこのファイルに当たりません。名前を変えてください（Git に入っているものは git mv で変えます）`,
        ],
      ];
};

const findDirectoryProblems = (path: string): readonly (readonly [string, string])[] => {
  const name = findIntendedName(basename(path), RULED_DIRECTORY_NAMES);
  return name === undefined
    ? []
    : [
        [
          path,
          `ディレクトリ名は ${name}（半角の小文字だけ）にしてください。綴りが違うと、場所で決まる keel の規則がこの下のファイルに当たりません。名前を変えてください（Git に入っているものは git mv で変えます。大文字と小文字を区別しないファイルシステムでは、別の名前を経由して 2 回に分けます）`,
        ],
      ];
};

const findMisspellings = (files: readonly string[]): readonly (readonly [string, string])[] => {
  const inspected = files.filter((path) => !listDirectories(path).some(isSkippedDirectory));
  return [
    ...[...new Set(inspected.flatMap(listDirectories))].flatMap(findDirectoryProblems),
    ...inspected.flatMap(findExtensionProblems),
  ];
};

const listSameFileGroups = (paths: readonly string[]): readonly (readonly string[])[] => {
  const entries = paths.map((path) => ({ path, key: newSameFileKey(path) }));
  const lastIndexes = new Map(entries.map(({ key }, index) => [key, index]));
  const sharedKeys = new Set(
    entries.filter(({ key }, index) => lastIndexes.get(key) !== index).map(({ key }) => key),
  );
  return [...sharedKeys].map((key) =>
    entries.filter((entry) => entry.key === key).map(({ path }) => path),
  );
};

const findCollisions = (files: readonly string[]): readonly (readonly [string, string])[] => {
  const paths = [...new Set(files.flatMap((path) => [...listDirectories(path), path]))];
  return listSameFileGroups(paths)
    .filter((group) => new Set(group.map((path) => basename(path))).size > 1)
    .map((group) => [
      group.toSorted().join(', '),
      '大文字と小文字（または文字の合成の仕方）だけが違うパスです。区別しないファイルシステムでは同じものになり、手元と CI で検査の結果が変わります。1 つだけを残すか、別の名前に変えてください',
    ]);
};

export const findPathCaseProblems = ({ source, files }: PathListing): readonly string[] => {
  const paths = [...new Set<string>(files)];
  return [...findMisspellings(paths), ...(source === 'git' ? findCollisions(paths) : [])]
    .map((problem) => problem.join(PATH_END))
    .toSorted()
    .map((problem) => problem.replace(PATH_END, ': '));
};
