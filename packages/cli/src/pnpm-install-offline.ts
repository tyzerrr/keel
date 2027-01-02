import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { newInternalError, validateZodSchema } from '@keel/runtime';
import { err, ok, Result, type ResultAsync } from 'neverthrow';
import { type AbsoluteDirectoryPath, EnvironmentExitCodeSchema } from './exported-tree.type.ts';
import {
  type DependencySpecifiers,
  DependencySpecifiersSchema,
  InstalledProjectsSchema,
  ListedProjectsSchema,
  type OfflineInstallDeps,
  type OfflineInstallError,
  type OfflineInstallParams,
  type ReferenceSource,
  type TreeLocation,
} from './pnpm-install-offline.type.ts';
import { type CheckResult, ExecParamsSchema } from './runner.type.ts';
import { formatUntrustedNames } from './untrusted-text.ts';

const CLEAN_ENV_SCRIPT = [
  'case ":$PATH:" in',
  '*:[!/]*) echo "PATH has an empty or relative entry" >&2; exit 127;;',
  'esac',
  'exec /usr/bin/env -i "PATH=$PATH" "$@"',
].join('\n');

const CONTAINED_SETTINGS: readonly string[] = [
  '--offline',
  '--frozen-store',
  '--config.modules-dir=node_modules',
  '--config.virtual-store-dir=node_modules/.pnpm',
  '--config.enable-global-virtual-store=false',
  '--config.package-import-method=clone-or-copy',
  '--config.lockfile-dir=.',
];

const LIST_ARGS: readonly string[] = [
  'list',
  '--recursive',
  '--depth=-1',
  '--json',
  '--silent',
  '--ignore-pnpmfile',
  '--config.frozen-lockfile=true',
  ...CONTAINED_SETTINGS,
];

const INSTALL_ARGS: readonly string[] = [
  'install',
  '--frozen-lockfile',
  '--trust-lockfile',
  ...CONTAINED_SETTINGS,
];

const ROOT_LOCKFILE = 'pnpm-lock.yaml';

const LOCKFILE_NAME = /^pnpm-lock(?:\..+)?\.yaml$/;

const UNSTORED_PACKAGE =
  /^ {2}'?(@?[^@\r\n]+)@[^\r\n]*[\r\n]+ +resolution: \{[^\r\n]*(?:tarball: (?!["']?https?:\/\/)|type: git[,}])/gm;

const INSTALLED_PROJECTS_FILE = 'node_modules/.pnpm-workspace-state-v1.json';

const PNPM_ERROR_CODE = /\bERR_PNPM_\w+/;

const STORE_ERROR = /^ERR_PNPM_(?:NO_OFFLINE_\w+|FROZEN_STORE_NEEDS_BUILD)$/;

const LOCKFILE_ERROR =
  /^ERR_PNPM_(?:NO_LOCKFILE|OUTDATED_LOCKFILE|FROZEN_LOCKFILE_WITH_OUTDATED_LOCKFILE|BROKEN_LOCKFILE|LOCKFILE_CONFIG_MISMATCH|LOCKFILE_MISSING_DEPENDENCY|PACKAGE_MANAGER_NO_IMPORTER)$/;

const LOCAL_REFERENCE = /^(?:link|file):(.+)$/;

const IMPORTER_KEY = /^(.+):(?: \{\})?$/m;

const IMPORTER_SPECIFIER = /^ {6}(\S.*):\n {8}specifier: (.+)$/gm;

const DIRECTORY_PACKAGE =
  /^ {2}'?(@?[^@\n]+)@.*:\n {4}resolution: \{directory: (.+), type: directory\}$/gm;

const newInstallError = (
  kind: OfflineInstallError['kind'],
  message: string,
  unredactedOutput: string,
): OfflineInstallError => ({ kind, message, unredactedOutput });

const describeCause = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

const parseJson = Result.fromThrowable((text: string): unknown => JSON.parse(text), describeCause);

const readText = Result.fromThrowable(
  (path: string): string => readFileSync(path, 'utf8'),
  describeCause,
);

const readJson = (path: string): Result<unknown, string> => readText(path).andThen(parseJson);

const enterDirectory = (location: TreeLocation, name: string): TreeLocation => {
  if (name === 'node_modules' || (location === 'modules' && name.startsWith('@'))) {
    return 'modules';
  }
  return location === 'project' ? 'project' : 'dependency';
};

const listReferenceSources = (
  directory: string,
  location: TreeLocation = 'project',
): readonly ReferenceSource[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry): readonly ReferenceSource[] => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return listReferenceSources(path, enterDirectory(location, entry.name));
    }
    if (location === 'project' && entry.name === 'package.json') {
      return [{ kind: 'manifest', path }];
    }
    if (location === 'project' && LOCKFILE_NAME.test(entry.name)) {
      return [{ kind: 'lockfile', path }];
    }
    return location === 'modules' ? [{ kind: 'installed', path }] : [];
  });

const readSpecifiers = (manifest: string): Result<DependencySpecifiers, string> =>
  readJson(manifest).andThen((raw) =>
    validateZodSchema(DependencySpecifiersSchema, raw).mapErr((error) => error.message),
  );

const readScalar = (text: string): string =>
  text.startsWith("'") ? text.slice(1, -1).replaceAll("''", "'") : text;

const parseEffectiveSpecifiers = (
  lockfile: string,
): ReadonlyMap<string, ReadonlyMap<string, string>> =>
  new Map(
    lockfile
      .split(/^(?=\S)/m)
      .filter((section) => section.startsWith('importers:'))
      .flatMap((section) => section.split(/^ {2}(?=\S)/m).slice(1))
      .map((importer) => [
        readScalar(IMPORTER_KEY.exec(importer)?.[1] ?? ''),
        new Map(
          [...importer.matchAll(IMPORTER_SPECIFIER)].map(([, name = '', specifier = '']) => [
            readScalar(name),
            readScalar(specifier),
          ]),
        ),
      ]),
  );

const parseDirectoryPackages = (lockfile: string): DependencySpecifiers =>
  [...lockfile.matchAll(DIRECTORY_PACKAGE)].map(([, name = '', directory = '']) => ({
    name,
    specifier: readScalar(directory),
  }));

const isTargetMissing = ({
  packageDir,
  homeDir,
  specifier,
}: {
  readonly packageDir: string;
  readonly homeDir: AbsoluteDirectoryPath;
  readonly specifier: string;
}): boolean => {
  const target = LOCAL_REFERENCE.exec(specifier)?.[1];
  return (
    target !== undefined &&
    !existsSync(
      target.startsWith('~/') ? join(homeDir, target.slice(1)) : resolve(packageDir, target),
    )
  );
};

const listSources = Result.fromThrowable(
  (directory: string) => listReferenceSources(directory),
  describeCause,
);

const readLockfiles = (sources: readonly ReferenceSource[]): Result<readonly string[], string> =>
  Result.combine(
    sources.filter(({ kind }) => kind === 'lockfile').map(({ path }) => readText(path)),
  );

const inspectReferences = (
  { directory, homeDir }: OfflineInstallParams,
  result: CheckResult,
): Result<
  { readonly missing: readonly string[]; readonly unreadable: readonly string[] },
  string
> =>
  listSources(directory).andThen((sources) =>
    readLockfiles(sources.filter(({ path }) => path === join(directory, ROOT_LOCKFILE))).map(
      (lockfiles) => {
        const lockfile = lockfiles.join('').replaceAll(/\r\n?/g, '\n');
        const importers = parseEffectiveSpecifiers(lockfile);
        const manifests = sources
          .filter(({ kind }) => kind === 'manifest')
          .map(({ path }) => ({
            packageDir: dirname(path),
            name: relative(directory, path),
            read: readSpecifiers(path),
          }));
        const declared = manifests.flatMap(({ packageDir, name, read }) => {
          const effective = importers.get(relative(directory, packageDir) || '.');
          return read.isOk()
            ? read.value
                .map((dependency) => ({
                  name: dependency.name,
                  specifier:
                    effective === undefined
                      ? dependency.specifier
                      : (effective.get(dependency.name) ?? ''),
                }))
                .filter(({ specifier }) => isTargetMissing({ packageDir, homeDir, specifier }))
                .map((dependency) => `${name} の ${dependency.name}`)
            : [];
        });
        const unresolved = result.ok
          ? []
          : parseDirectoryPackages(lockfile)
              .filter(({ specifier }) => !existsSync(resolve(directory, specifier)))
              .map((dependency) => `${ROOT_LOCKFILE} の ${dependency.name}`);
        const installed = sources
          .filter(({ kind, path }) => kind === 'installed' && !existsSync(path))
          .map(({ path }) => relative(directory, path));
        return {
          missing: [...declared, ...unresolved, ...installed],
          unreadable: manifests.filter(({ read }) => read.isErr()).map(({ name }) => name),
        };
      },
    ),
  );

const listUnstoredPackages = (directory: string): Result<readonly string[], string> =>
  listSources(directory)
    .andThen(readLockfiles)
    .map((lockfiles) =>
      lockfiles.flatMap((lockfile) =>
        [...lockfile.matchAll(UNSTORED_PACKAGE)].map(([, name = '']) => name),
      ),
    );

const listOutside = Result.fromThrowable(
  (directory: string, projects: readonly string[]): readonly string[] => {
    const root = realpathSync(directory);
    return projects
      .map((project) => realpathSync(project))
      .filter((project) => project !== root && !project.startsWith(`${root}${sep}`))
      .map((project) => relative(root, project));
  },
  describeCause,
);

const joinOutput = (result: CheckResult): string =>
  [result.stdout, result.stderr].filter((text) => text.length > 0).join('\n');

const classifyFailure = (command: string, result: CheckResult): OfflineInstallError => {
  const output = joinOutput(result);
  const code = PNPM_ERROR_CODE.exec(`${result.stderr}\n${result.stdout}`)?.[0] ?? 'コードなし';
  const detail = `${code}、exit ${result.exitCode}`;
  if (STORE_ERROR.test(code)) {
    return newInstallError(
      'StoreIncomplete',
      `pnpm の保存先に、要るパッケージがそろっていません（${detail}）。元の作業場所で pnpm install をしてから、やり直してください`,
      output,
    );
  }
  return LOCKFILE_ERROR.test(code)
    ? newInstallError(
        'LockfileMismatch',
        `pnpm-lock.yaml が無いか、package.json などと合いません（${detail}）`,
        output,
      )
    : newInstallError('InstallFailed', `pnpm ${command} が失敗しました（${detail}）`, output);
};

const newNotStartedError = (reason: string): OfflineInstallError =>
  newInstallError(
    'Unverifiable',
    '書き出した場所か、pnpm の一覧を読めず、確かめられないので、install を始めていません',
    reason,
  );

const verifySources = (directory: string): Result<void, OfflineInstallError> =>
  listUnstoredPackages(directory)
    .mapErr(newNotStartedError)
    .andThen((names) =>
      names.length === 0
        ? ok(undefined)
        : err(
            newInstallError(
              'UnsupportedSource',
              `保存先だけでは入れられない依存があるので、install を始めていません: ${formatUntrustedNames(names)}。手元の tarball は pnpm が保存先に書き、Git の依存は pnpm が取りに行きます。レジストリの版か、ディレクトリを指す link: か file: に替えてください`,
              '',
            ),
          ),
    );

const verifyProjects = (
  directory: string,
  result: CheckResult,
): Result<void, OfflineInstallError> => {
  if (!result.ok) {
    return err(classifyFailure('list', result));
  }
  return parseJson(result.stdout)
    .andThen((raw) => validateZodSchema(ListedProjectsSchema, raw).mapErr((error) => error.message))
    .andThen((projects) => listOutside(directory, projects))
    .mapErr((reason) => newNotStartedError(`${joinOutput(result)}\n${reason}`))
    .andThen((outside) =>
      outside.length === 0
        ? ok(undefined)
        : err(
            newInstallError(
              'ProjectOutside',
              `ワークスペースに、書き出した場所の外のパッケージがあるので、install を始めていません: ${formatUntrustedNames(outside)}`,
              joinOutput(result),
            ),
          ),
    );
};

const listInstalledOutside = (directory: string): Result<readonly string[], string> =>
  readJson(join(directory, INSTALLED_PROJECTS_FILE))
    .andThen((raw) =>
      validateZodSchema(InstalledProjectsSchema, raw).mapErr((error) => error.message),
    )
    .andThen((projects) => listOutside(directory, projects));

const verifyInstalled = (
  params: OfflineInstallParams,
  result: CheckResult,
): Result<void, OfflineInstallError> => {
  const output = joinOutput(result);
  const reject = (
    kind: OfflineInstallError['kind'],
    message: string,
  ): Result<never, OfflineInstallError> => err(newInstallError(kind, message, output));
  const rejectUnverifiable = (reason: string): Result<never, OfflineInstallError> =>
    err(
      newInstallError(
        'Unverifiable',
        'install は終わりましたが、pnpm の記録か、書き出した場所を読めないので、確かめられません',
        `${output}\n${reason}`,
      ),
    );

  return inspectReferences(params, result)
    .orElse(rejectUnverifiable)
    .andThen(({ missing, unreadable }) => {
      if (missing.length > 0) {
        return reject(
          'LinkTargetMissing',
          `依存の参照の先がありません: ${formatUntrustedNames(missing)}。link: か file: の先を、書き出した場所から見て同じ位置に置いてください`,
        );
      }
      if (!result.ok) {
        return err(classifyFailure('install', result));
      }
      return unreadable.length === 0
        ? listInstalledOutside(params.directory).orElse(rejectUnverifiable)
        : reject(
            'Unverifiable',
            `依存を読めない package.json があり、参照の先を確かめられません: ${formatUntrustedNames(unreadable)}`,
          );
    })
    .andThen((outside) =>
      outside.length === 0
        ? ok(undefined)
        : reject(
            'ProjectOutside',
            `ワークスペースに、書き出した場所の外のパッケージがあり、そこにも書き込みました: ${formatUntrustedNames(outside)}`,
          ),
    );
};

const runPnpm = (
  { directory, storeDir, homeDir }: OfflineInstallParams,
  deps: OfflineInstallDeps,
  args: readonly string[],
): ResultAsync<CheckResult, OfflineInstallError> =>
  validateZodSchema(ExecParamsSchema, {
    name: 'pnpm',
    command: '/bin/sh',
    args: [
      '-c',
      CLEAN_ENV_SCRIPT,
      'sh',
      `HOME=${homeDir}`,
      `TMPDIR=${homeDir}`,
      'CI=1',
      'pnpm',
      ...args,
      '--store-dir',
      storeDir,
    ],
    cwd: directory,
  })
    .mapErr(newInternalError)
    .asyncAndThen(deps.exec)
    .mapErr(({ cause }) =>
      newInstallError('PnpmUnavailable', 'pnpm を起動できませんでした', describeCause(cause)),
    )
    .andThen((result) =>
      EnvironmentExitCodeSchema.safeParse(result.exitCode).success
        ? err(
            newInstallError(
              'PnpmUnavailable',
              `pnpm を実行できないか、時間内に終わりませんでした（exit ${result.exitCode}）。PATH に空か相対パスの区切りがあるときも、動かさずに止めます`,
              joinOutput(result),
            ),
          )
        : ok(result),
    );

export const installOffline = (
  params: OfflineInstallParams,
  deps: OfflineInstallDeps,
): ResultAsync<void, OfflineInstallError> =>
  verifySources(params.directory)
    .asyncAndThen(() => runPnpm(params, deps, LIST_ARGS))
    .andThen((result) => verifyProjects(params.directory, result))
    .andThen(() => runPnpm(params, deps, INSTALL_ARGS))
    .andThen((result) => verifyInstalled(params, result));
