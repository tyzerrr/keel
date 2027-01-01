import {
  type Dirent,
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { validateZodSchema } from '@keel/runtime';
import { err, ok, Result } from 'neverthrow';
import {
  type AppName,
  AppNameSchema,
  type KeelProjectConfig,
  KeelProjectConfigSchema,
} from './featuremap.type.ts';
import { isKeelItself } from './lint-config.ts';
import {
  EntryNameSchema,
  type ProjectRepository,
  type ProjectShape,
  type ProjectShapeError,
  type RootEntry,
  type ShapeProblem,
  ShapeProblemSchema,
} from './project-shape.type.ts';
import { type DirectoryPath, DirectoryPathSchema } from './runner.type.ts';

export const SOURCE_EXTENSIONS: readonly string[] = [
  'ts',
  'tsx',
  'mts',
  'cts',
  'js',
  'jsx',
  'mjs',
  'cjs',
];

const PROJECT_CONFIG = 'keel.config.json';
const GIT_ENTRY = '.git';
const APPS_DIR = 'apps';
const PACKAGES_DIR = 'packages';
const E2E_DIR = 'e2e';
const PROJECT_MARKERS = [PROJECT_CONFIG, APPS_DIR, E2E_DIR];
const PROJECT_SOURCE_DIRS = [APPS_DIR, PACKAGES_DIR, E2E_DIR, 'scripts'];
const KEEL_SOURCE_DIRS = [PACKAGES_DIR];
const KEEL_PACKAGES = ['cli', 'config', 'e2e', 'eslint-plugin', 'runtime', 'ui'];
const DEPENDENCY_OR_GIT_DIRS = ['node_modules', GIT_ENTRY];
const ROOT_OUTPUT_DIRS = ['.keel', '.direnv', 'playwright-report', 'test-results'];
const DEPENDENCY_GUIDANCE = '@keel/cli を packages/ に置かず、依存として入れてください';
const LINK_GUIDANCE = 'ディレクトリへのリンクは置けません。実体のディレクトリを置いてください';
const MISSING_APP_GUIDANCE = `ディレクトリがありません。作るか、使うアプリだけを ${PROJECT_CONFIG} の apps に書いてください（例: "apps": ["api"]）`;

const describeCause = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

const readRealPath = Result.fromThrowable((path: string) => realpathSync(path), describeCause);

const readJson = Result.fromThrowable(
  (path: string): unknown => JSON.parse(readFileSync(path, 'utf8')),
  describeCause,
);

const readTargetStats = Result.fromThrowable(
  (path: string) => statSync(path, { throwIfNoEntry: false }),
  describeCause,
);

const isLinkedDirectory = (path: string): boolean =>
  readTargetStats(path).match(
    (stats) => stats?.isDirectory() ?? false,
    () => true,
  );

const newRootEntry = (parent: string, entry: Dirent): RootEntry => {
  const name = EntryNameSchema.parse(entry.name);
  if (entry.isDirectory()) {
    return { name, kind: 'directory' };
  }
  return entry.isSymbolicLink() && isLinkedDirectory(join(parent, entry.name))
    ? { name, kind: 'linked-directory' }
    : { name, kind: 'file' };
};

const listEntries = Result.fromThrowable(
  (path: string): readonly RootEntry[] =>
    readdirSync(path, { withFileTypes: true })
      .map((entry) => newRootEntry(path, entry))
      .toSorted((left, right) => (left.name < right.name ? -1 : 1)),
  describeCause,
);

const isSourceFile = ({ name, kind }: RootEntry): boolean =>
  kind === 'file' && SOURCE_EXTENSIONS.includes(extname(name).slice(1).toLowerCase());

const newShapeProblem = (text: string): ShapeProblem =>
  ShapeProblemSchema.parse(text.replace(/[\s\p{Cc}]+/gu, ' ').trim());

const newShapeError = (
  code: ProjectShapeError['code'],
  [first, ...rest]: readonly [string, ...string[]],
): ProjectShapeError => ({
  kind: 'ProjectShape',
  code,
  problems: [newShapeProblem(first), ...rest.map(newShapeProblem)],
});

const rejectProblems = (
  code: ProjectShapeError['code'],
  [first, ...rest]: readonly string[],
): Result<void, ProjectShapeError> =>
  first === undefined ? ok(undefined) : err(newShapeError(code, [first, ...rest]));

const findSource = (root: DirectoryPath, directory: string): Result<string | undefined, string> =>
  listEntries(join(root, directory)).andThen((entries) => {
    const source = entries.find(isSourceFile);
    if (source !== undefined) {
      return ok(`${directory}/${source.name}`);
    }
    return entries
      .filter(({ name, kind }) => kind === 'directory' && !DEPENDENCY_OR_GIT_DIRS.includes(name))
      .reduce<Result<string | undefined, string>>(
        (found, { name }) =>
          found.andThen((path) =>
            path === undefined ? findSource(root, `${directory}/${name}`) : ok(path),
          ),
        ok(undefined),
      );
  });

const newMisplacedSource = (params: {
  readonly path: string;
  readonly source: string;
  readonly places: readonly string[];
}): string =>
  `${params.path}: ここにソースは置けません (${params.source})。使える場所: ${params.places.join(', ')}`;

const findEntryProblems = (params: {
  readonly root: DirectoryPath;
  readonly path: string;
  readonly kind: 'directory' | 'linked-directory';
  readonly places: readonly string[];
}): readonly string[] => {
  if (params.kind === 'linked-directory') {
    return [`${params.path}: ${LINK_GUIDANCE}`];
  }
  if (params.places.includes(params.path)) {
    return [];
  }
  return findSource(params.root, params.path).match(
    (source) =>
      source === undefined
        ? []
        : [newMisplacedSource({ path: params.path, source, places: params.places })],
    (message) => [`${params.path}: 読み込めません: ${message}`],
  );
};

const findRootProblems = (params: {
  readonly root: DirectoryPath;
  readonly entries: readonly RootEntry[];
  readonly places: readonly string[];
}): readonly string[] =>
  params.entries
    .filter(({ name }) => ![...DEPENDENCY_OR_GIT_DIRS, ...ROOT_OUTPUT_DIRS].includes(name))
    .flatMap(({ name, kind }) =>
      kind === 'file'
        ? []
        : findEntryProblems({ root: params.root, path: name, kind, places: params.places }),
    );

const inspectApps = (params: {
  readonly root: DirectoryPath;
  readonly apps: readonly AppName[];
  readonly entries: readonly RootEntry[];
}): readonly string[] => {
  const places = params.apps.map((app) => `${APPS_DIR}/${app}`);
  return [
    ...params.apps
      .filter((app) => !params.entries.some(({ name, kind }) => name === app && kind !== 'file'))
      .map((app) => `${APPS_DIR}/${app}: ${MISSING_APP_GUIDANCE}`),
    ...params.entries
      .filter(({ name }) => !DEPENDENCY_OR_GIT_DIRS.includes(name))
      .flatMap((entry) => {
        const path = `${APPS_DIR}/${entry.name}`;
        if (entry.kind === 'file') {
          return isSourceFile(entry) ? [newMisplacedSource({ path, source: path, places })] : [];
        }
        return findEntryProblems({ root: params.root, path, kind: entry.kind, places });
      }),
  ];
};

const findAppProblems = (params: {
  readonly root: DirectoryPath;
  readonly rootEntries: readonly RootEntry[];
  readonly apps: readonly AppName[];
}): readonly string[] => {
  const { root, apps } = params;
  const appsEntry = params.rootEntries.find(({ name }) => name === APPS_DIR);
  if (appsEntry?.kind === 'linked-directory') {
    return [];
  }
  return appsEntry?.kind === 'directory'
    ? listEntries(join(root, APPS_DIR)).match(
        (entries) => inspectApps({ root, apps, entries }),
        (message) => [`${APPS_DIR}: 読み込めません: ${message}`],
      )
    : inspectApps({ root, apps, entries: [] });
};

const hasGitAbove = (dir: string): boolean => {
  const parent = dirname(dir);
  return parent !== dir && (existsSync(join(parent, GIT_ENTRY)) || hasGitAbove(parent));
};

const resolveRepository = (
  root: DirectoryPath,
  rootEntries: readonly RootEntry[],
): Result<ProjectRepository, ProjectShapeError> => {
  if (rootEntries.some(({ name }) => name === GIT_ENTRY)) {
    return ok({ kind: 'root' });
  }
  return hasGitAbove(root)
    ? err(
        newShapeError('nested', [
          '案件が git リポジトリの下位にあります。案件はリポジトリの直下に置いてください',
        ]),
      )
    : ok({ kind: 'absent' });
};

const readProjectConfig = (root: DirectoryPath): Result<KeelProjectConfig, ProjectShapeError> =>
  readJson(join(root, PROJECT_CONFIG))
    .andThen((raw) =>
      validateZodSchema(KeelProjectConfigSchema, raw).mapErr(({ message }) => message),
    )
    .mapErr((message) => newShapeError('invalid_config', [`${PROJECT_CONFIG}: ${message}`]));

const resolveProject = (
  root: DirectoryPath,
  rootEntries: readonly RootEntry[],
): Result<ProjectShape, ProjectShapeError> =>
  readProjectConfig(root).andThen((config) =>
    resolveRepository(root, rootEntries).andThen((repository) => {
      const apps = AppNameSchema.options.filter((name) => config.apps?.includes(name) ?? true);
      return rejectProblems('layout', [
        ...findAppProblems({ root, rootEntries, apps }),
        ...findRootProblems({ root, entries: rootEntries, places: PROJECT_SOURCE_DIRS }),
      ]).map((): ProjectShape => ({ kind: 'project', root, apps: new Set(apps), repository }));
    }),
  );

const findForeignPackages = (root: DirectoryPath): readonly string[] =>
  listEntries(join(root, PACKAGES_DIR)).match(
    (entries) =>
      entries
        .filter((entry) =>
          entry.kind === 'file'
            ? isSourceFile(entry)
            : ![...KEEL_PACKAGES, ...DEPENDENCY_OR_GIT_DIRS].includes(entry.name),
        )
        .map(({ name }) => `${PACKAGES_DIR}/${name}`),
    () => [PACKAGES_DIR],
  );

const findContradictions = (
  root: DirectoryPath,
  rootEntries: readonly RootEntry[],
): readonly string[] => {
  const markers = PROJECT_MARKERS.filter((marker) =>
    rootEntries.some(({ name }) => name === marker),
  );
  const foreignPackages = findForeignPackages(root);
  return [
    ...(markers.length === 0 ? [] : [`案件の ${markers.join(', ')}`]),
    ...(foreignPackages.length === 0 ? [] : [`keel のものではない ${foreignPackages.join(', ')}`]),
  ].map(
    (found) => `keel 自身の CLI で実行していますが、${found} があります。${DEPENDENCY_GUIDANCE}`,
  );
};

const resolveKeel = (
  root: DirectoryPath,
  rootEntries: readonly RootEntry[],
): Result<ProjectShape, ProjectShapeError> =>
  rejectProblems('contradictory', findContradictions(root, rootEntries))
    .andThen(() =>
      rejectProblems(
        'layout',
        findRootProblems({ root, entries: rootEntries, places: KEEL_SOURCE_DIRS }),
      ),
    )
    .map((): ProjectShape => ({ kind: 'keel', root }));

const readRoot = (
  cwd: DirectoryPath,
): Result<
  { readonly root: DirectoryPath; readonly entries: readonly RootEntry[] },
  ProjectShapeError
> =>
  readRealPath(cwd)
    .andThen((path) =>
      validateZodSchema(DirectoryPathSchema, path).mapErr(({ message }) => message),
    )
    .andThen((root) => listEntries(root).map((entries) => ({ root, entries })))
    .mapErr((message) => newShapeError('unknown', [`ルートを読み込めません: ${message}`]));

export const resolveProjectShape = (cwd: DirectoryPath): Result<ProjectShape, ProjectShapeError> =>
  readRoot(cwd).andThen(({ root, entries }) => {
    if (isKeelItself(root)) {
      return resolveKeel(root, entries);
    }
    return entries.some(({ name }) => name === PROJECT_CONFIG)
      ? resolveProject(root, entries)
      : err(
          newShapeError('unknown', [
            `${PROJECT_CONFIG} がありません。案件のルートで実行してください`,
          ]),
        );
  });
