import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { newInternalError, validateZodSchema } from '@keel/runtime';
import { err, ok, Result, type ResultAsync } from 'neverthrow';
import { EnvironmentExitCodeSchema } from './exported-tree.type.ts';
import {
  type DependencySpecifiers,
  DependencySpecifiersSchema,
  InstalledProjectsSchema,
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

const INSTALL_ARGS: readonly string[] = [
  'install',
  '--frozen-lockfile',
  '--offline',
  '--trust-lockfile',
  '--frozen-store',
  '--config.modules-dir=node_modules',
  '--config.virtual-store-dir=node_modules/.pnpm',
  '--config.enable-global-virtual-store=false',
  '--config.package-import-method=clone-or-copy',
];

const INSTALLED_PROJECTS_FILE = 'node_modules/.pnpm-workspace-state-v1.json';

const PNPM_ERROR_CODE = /\bERR_PNPM_\w+/;

const STORE_ERROR = /^ERR_PNPM_(?:NO_OFFLINE_\w+|FROZEN_STORE_NEEDS_BUILD)$/;

const LOCKFILE_ERROR =
  /^ERR_PNPM_(?:NO_LOCKFILE|OUTDATED_LOCKFILE|BROKEN_LOCKFILE|LOCKFILE_CONFIG_MISMATCH|LOCKFILE_MISSING_DEPENDENCY)$/;

const LOCAL_REFERENCE = /^(?:link|file):(.+)$/;

const newInstallError = (
  kind: OfflineInstallError['kind'],
  message: string,
  unredactedOutput: string,
): OfflineInstallError => ({ kind, message, unredactedOutput });

const describeCause = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

const readJson = Result.fromThrowable(
  (path: string): unknown => JSON.parse(readFileSync(path, 'utf8')),
  describeCause,
);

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
    return location === 'modules' ? [{ kind: 'installed', path }] : [];
  });

const readSpecifiers = (manifest: string): Result<DependencySpecifiers, string> =>
  readJson(manifest).andThen((raw) =>
    validateZodSchema(DependencySpecifiersSchema, raw).mapErr((error) => error.message),
  );

const isTargetMissing = (packageDir: string, specifier: string): boolean => {
  const target = LOCAL_REFERENCE.exec(specifier)?.[1];
  return target !== undefined && !existsSync(resolve(packageDir, target));
};

const inspectReferences = Result.fromThrowable(
  (
    directory: string,
  ): { readonly missing: readonly string[]; readonly unreadable: readonly string[] } => {
    const sources = listReferenceSources(directory);
    const manifests = sources
      .filter(({ kind }) => kind === 'manifest')
      .map(({ path }) => ({ path, name: relative(directory, path), read: readSpecifiers(path) }));
    const declared = manifests.flatMap(({ path, name, read }) =>
      read.isOk()
        ? read.value
            .filter(({ specifier }) => isTargetMissing(dirname(path), specifier))
            .map((dependency) => `${name} の ${dependency.name}`)
        : [],
    );
    const installed = sources
      .filter(({ kind, path }) => kind === 'installed' && !existsSync(path))
      .map(({ path }) => relative(directory, path));
    return {
      missing: [...declared, ...installed],
      unreadable: manifests.filter(({ read }) => read.isErr()).map(({ name }) => name),
    };
  },
  describeCause,
);

const listProjectsOutside = (directory: string): Result<readonly string[], string> =>
  readJson(join(directory, INSTALLED_PROJECTS_FILE)).andThen((raw) =>
    validateZodSchema(InstalledProjectsSchema, raw)
      .mapErr((error) => error.message)
      .andThen(
        Result.fromThrowable((projects: readonly string[]): readonly string[] => {
          const root = realpathSync(directory);
          return projects
            .filter((project) => project !== root && !project.startsWith(`${root}${sep}`))
            .map((project) => relative(root, project));
        }, describeCause),
      ),
  );

const classifyFailure = (result: CheckResult, output: string): OfflineInstallError => {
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
        `pnpm-lock.yaml が無いか、package.json と合いません（${detail}）`,
        output,
      )
    : newInstallError('InstallFailed', `pnpm install が失敗しました（${detail}）`, output);
};

const verifyInstalled = (
  directory: string,
  result: CheckResult,
): Result<void, OfflineInstallError> => {
  const output = [result.stdout, result.stderr].filter((text) => text.length > 0).join('\n');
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

  if (EnvironmentExitCodeSchema.safeParse(result.exitCode).success) {
    return reject(
      'PnpmUnavailable',
      `pnpm を実行できないか、時間内に終わりませんでした（exit ${result.exitCode}）。PATH に空か相対パスの区切りがあるときも、動かさずに止めます`,
    );
  }
  return inspectReferences(directory)
    .orElse(rejectUnverifiable)
    .andThen(({ missing, unreadable }) => {
      if (missing.length > 0) {
        return reject(
          'LinkTargetMissing',
          `依存の参照の先がありません: ${formatUntrustedNames(missing)}。link: か file: の先を、書き出した場所から見て同じ位置に置いてください`,
        );
      }
      if (!result.ok) {
        return err(classifyFailure(result, output));
      }
      return unreadable.length === 0
        ? listProjectsOutside(directory).orElse(rejectUnverifiable)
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

export const installOffline = (
  { directory, storeDir, homeDir }: OfflineInstallParams,
  deps: OfflineInstallDeps,
): ResultAsync<void, OfflineInstallError> =>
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
      ...INSTALL_ARGS,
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
    .andThen((result) => verifyInstalled(directory, result));
