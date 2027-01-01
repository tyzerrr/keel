import { existsSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { err, ok, Result } from 'neverthrow';
import { ts } from 'ts-morph';
import { JsonObjectSchema } from './lint-config.type.ts';
import type { DirectoryPath } from './runner.type.ts';

const ROOT_ENTRY_PATHS: readonly string[] = ['tsconfig.json', 'jsconfig.json'];

const MAX_LINK_HOPS = 40;

export const MAX_LINKED_TSCONFIGS = 1000;

const readConfig = Result.fromThrowable(
  (path: string): unknown => ts.parseConfigFileTextToJson(path, readFileSync(path, 'utf8')).config,
  (cause) => cause,
);

const readPackageJson = Result.fromThrowable(
  (path: string): unknown => JSON.parse(readFileSync(path, 'utf8')),
  (cause) => cause,
);

const readProperty = (value: unknown, key: string): unknown => {
  const parsed = JsonObjectSchema.safeParse(value);
  return parsed.success ? parsed.data[key] : undefined;
};

const newList = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : [value]);

const listExtends = (config: unknown): readonly unknown[] => {
  const value = readProperty(config, 'extends');
  return value === '' ? [] : newList(value);
};

const listReferences = (config: unknown): readonly string[] =>
  [
    ...listExtends(config),
    ...newList(readProperty(config, 'references')).map((reference) =>
      readProperty(reference, 'path'),
    ),
  ].flatMap((reference) => (typeof reference === 'string' ? [reference] : []));

const newReferencesOfMissingConfig = (): readonly string[] => [];

const readRealPath = Result.fromThrowable(
  (path: string): string => realpathSync(path),
  (cause) => cause,
);

const readLinkTarget = Result.fromThrowable(
  (path: string): string => resolve(realpathSync(dirname(path)), readlinkSync(path)),
  (cause) => cause,
);

const readNearestRealPath = (path: string, hops = 0): string =>
  readRealPath(path).match(
    (realPath) => realPath,
    () =>
      readLinkTarget(path).match(
        (target) => (hops < MAX_LINK_HOPS ? readNearestRealPath(target, hops + 1) : path),
        () => join(readNearestRealPath(dirname(path), hops), basename(path)),
      ),
  );

const listPathsInProject = (root: string, path: string): readonly string[] => {
  const projectPath = relative(root, path);
  const segments = projectPath.split(sep);
  return isAbsolute(projectPath) || segments[0] === '..' || segments.includes('node_modules')
    ? []
    : [segments.join('/')];
};

const listProtectedPaths = (root: string, path: string): readonly string[] =>
  [path, readNearestRealPath(path)].flatMap((candidate) => listPathsInProject(root, candidate));

const addJsonExtension = (reference: string): string =>
  reference.endsWith('.json') ? reference : `${reference}.json`;

const readPackageTsconfig = (packageDirectory: string): readonly string[] =>
  readPackageJson(join(packageDirectory, 'package.json')).match((config) => {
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

const isBeyondLinkLimit = (path: string): boolean =>
  !existsSync(path) && existsSync(readNearestRealPath(path));

const listCandidatesUpToFound = (directory: string, reference: string): readonly string[] => {
  const candidates = [
    resolve(directory, addJsonExtension(reference)),
    ...listPackageCandidates(directory, reference),
  ].filter((candidate) => !isBeyondLinkLimit(candidate));
  const foundIndex = candidates.findIndex((candidate) => existsSync(candidate));
  return foundIndex === -1 ? candidates : candidates.slice(0, foundIndex + 1);
};

const listReferencedPaths = (path: string): readonly string[] =>
  readConfig(path)
    .match(listReferences, newReferencesOfMissingConfig)
    .flatMap((reference) => listCandidatesUpToFound(dirname(path), reference));

const isReadThroughLink = (path: string): boolean =>
  existsSync(path) && readNearestRealPath(path) !== path;

const listReportedPaths = (root: string, path: string): readonly string[] =>
  listProtectedPaths(root, path).slice(-1);

const followReferences = (
  root: string,
  pending: readonly string[],
  found: ReadonlySet<string>,
  linked: readonly string[],
): Result<ReadonlySet<string>, readonly string[]> => {
  const added = [...new Set(pending)].filter((path) => !found.has(path));
  const linkedSoFar = [...linked, ...added.filter(isReadThroughLink)];
  if (linkedSoFar.length > MAX_LINKED_TSCONFIGS) {
    return err([...new Set(linkedSoFar.flatMap((path) => listReportedPaths(root, path)))]);
  }
  return added.length === 0
    ? ok(found)
    : followReferences(
        root,
        added
          .flatMap(listReferencedPaths)
          .filter((path) => listProtectedPaths(root, path).length > 0),
        new Set([...found, ...added]),
        linkedSoFar,
      );
};

export const collectTsconfigPaths = (
  cwd: DirectoryPath,
  suiteEntryPaths: readonly string[],
): Result<readonly string[], readonly string[]> => {
  const root = readNearestRealPath(cwd);
  const entryPaths = [...ROOT_ENTRY_PATHS, ...suiteEntryPaths];
  return followReferences(
    root,
    entryPaths.map((path) => join(root, path)),
    new Set(),
    [],
  ).map((readPaths) => [
    ...new Set([
      ...entryPaths,
      ...[...readPaths].flatMap((path) => listProtectedPaths(root, path)),
    ]),
  ]);
};
