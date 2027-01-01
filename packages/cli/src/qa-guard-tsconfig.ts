import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { Result } from 'neverthrow';
import { ts } from 'ts-morph';
import { JsonObjectSchema } from './lint-config.type.ts';
import type { DirectoryPath } from './runner.type.ts';

const ROOT_ENTRY_PATHS: readonly string[] = ['tsconfig.json', 'jsconfig.json'];

const readConfig = Result.fromThrowable(
  (path: string): unknown => ts.parseConfigFileTextToJson(path, readFileSync(path, 'utf8')).config,
  (cause) => cause,
);

const readProperty = (value: unknown, key: string): unknown => {
  const parsed = JsonObjectSchema.safeParse(value);
  return parsed.success ? parsed.data[key] : undefined;
};

const newList = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : [value]);

const listReferences = (config: unknown): readonly string[] =>
  [
    ...newList(readProperty(config, 'extends')),
    ...newList(readProperty(config, 'references')).map((reference) =>
      readProperty(reference, 'path'),
    ),
  ].flatMap((reference) =>
    typeof reference === 'string' && reference.length > 0 ? [reference] : [],
  );

const newReferencesOfMissingConfig = (): readonly string[] => [];

const listPathsInProject = (cwd: string, path: string): readonly string[] => {
  const projectPath = relative(cwd, path);
  const segments = projectPath.split(sep);
  return isAbsolute(projectPath) || segments[0] === '..' || segments.includes('node_modules')
    ? []
    : [segments.join('/')];
};

const addJsonExtension = (reference: string): string =>
  reference.endsWith('.json') ? reference : `${reference}.json`;

const readPackageTsconfig = (packageDirectory: string): readonly string[] =>
  readConfig(join(packageDirectory, 'package.json')).match((config) => {
    const tsconfig = readProperty(config, 'tsconfig');
    return typeof tsconfig === 'string' && tsconfig.length > 0
      ? [resolve(packageDirectory, tsconfig)]
      : [];
  }, newReferencesOfMissingConfig);

const listPackageCandidates = (directory: string, reference: string): readonly string[] => {
  if (reference.startsWith('.') || isAbsolute(reference)) {
    return [];
  }
  const packageDirectory = join(directory, 'node_modules', reference);
  return [
    join(directory, 'node_modules', addJsonExtension(reference)),
    ...readPackageTsconfig(packageDirectory),
    join(packageDirectory, 'tsconfig.json'),
  ];
};

const readRealPath = Result.fromThrowable(
  (path: string): string => realpathSync(path),
  (cause) => cause,
);

const listRealPathsInProject = (cwd: string, path: string): readonly string[] =>
  Result.combine([readRealPath(cwd), readRealPath(path)]).match(
    ([realCwd, realPath]) => listPathsInProject(realCwd, realPath),
    () => [],
  );

const listResolvedPaths = (
  cwd: string,
  directory: string,
  reference: string,
): readonly string[] => {
  const adjacent = resolve(directory, addJsonExtension(reference));
  const resolved = [adjacent, ...listPackageCandidates(directory, reference)].find((candidate) =>
    existsSync(candidate),
  );
  return [
    ...listPathsInProject(cwd, adjacent),
    ...(resolved === undefined ? [] : listRealPathsInProject(cwd, resolved)),
  ];
};

const listReferencedPaths = (cwd: string, path: string): readonly string[] =>
  readConfig(join(cwd, path))
    .match(listReferences, newReferencesOfMissingConfig)
    .flatMap((reference) => listResolvedPaths(cwd, resolve(cwd, dirname(path)), reference));

const followReferences = (
  cwd: string,
  pending: readonly string[],
  found: readonly string[],
): readonly string[] => {
  const added = [...new Set(pending)].filter((path) => !found.includes(path));
  return added.length === 0
    ? found
    : followReferences(
        cwd,
        added.flatMap((path) => listReferencedPaths(cwd, path)),
        [...found, ...added],
      );
};

export const collectTsconfigPaths = (
  cwd: DirectoryPath,
  suiteEntryPaths: readonly string[],
): readonly string[] => followReferences(cwd, [...ROOT_ENTRY_PATHS, ...suiteEntryPaths], []);
