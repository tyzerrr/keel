import { existsSync, globSync, lstatSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { newInternalError, validateZodSchema } from '@keel/runtime';
import { err, ok, Result, type ResultAsync } from 'neverthrow';
import {
  type CommandDeps,
  EnvironmentExitCodeSchema,
  LocalDependenciesSchema,
  type OfflineInstallError,
  type OfflineInstallParams,
} from './exported-tree.type.ts';
import { type CheckResult, type DirectoryPath, ExecParamsSchema } from './runner.type.ts';

const CLEAN_ENV_SCRIPT = 'exec /usr/bin/env -i "PATH=${PATH:?}" "$@"';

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

const readDependencies = (manifestPath: string): readonly (readonly [string, string])[] =>
  Result.fromThrowable(
    (): unknown => JSON.parse(readFileSync(manifestPath, 'utf8')),
    () => undefined,
  )()
    .andThen((raw) => validateZodSchema(LocalDependenciesSchema, raw))
    .match(
      (dependencies) => dependencies,
      () => [],
    );

const isDanglingLink = (path: string): boolean =>
  lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true && !existsSync(path);

const isTargetMissing = (packageDir: string, name: string, specifier: string): boolean => {
  const target = LOCAL_REFERENCE.exec(specifier)?.[1];
  return (
    (target !== undefined && !existsSync(resolve(packageDir, target))) ||
    isDanglingLink(join(packageDir, 'node_modules', name))
  );
};

const listMissingTargets = (directory: DirectoryPath): readonly string[] =>
  globSync('**/package.json', { cwd: directory, exclude: ['**/node_modules'] }).flatMap(
    (manifest) => {
      const manifestPath = join(directory, manifest);
      return readDependencies(manifestPath)
        .filter(([name, specifier]) => isTargetMissing(dirname(manifestPath), name, specifier))
        .map(([name]) => `${manifest} の ${name}`);
    },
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
  directory: DirectoryPath,
  result: CheckResult,
): Result<void, OfflineInstallError> => {
  const output = [result.stdout, result.stderr].filter((text) => text.length > 0).join('\n');
  if (EnvironmentExitCodeSchema.safeParse(result.exitCode).success) {
    return err(
      newInstallError(
        'PnpmUnavailable',
        `pnpm を実行できないか、時間内に終わりませんでした（exit ${result.exitCode}）`,
        output,
      ),
    );
  }
  const missing = listMissingTargets(directory);
  if (missing.length > 0) {
    return err(
      newInstallError(
        'LinkTargetMissing',
        `package.json の link: か file: の参照の先がありません: ${missing.join(', ')}。書き出した場所の隣に、参照の先を置いてください`,
        output,
      ),
    );
  }
  return result.ok ? ok(undefined) : err(classifyFailure(result, output));
};

export const installOffline = (
  { directory, storeDir, homeDir }: OfflineInstallParams,
  deps: CommandDeps,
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
      'install',
      '--frozen-lockfile',
      '--offline',
      '--trust-lockfile',
      '--frozen-store',
      '--store-dir',
      storeDir,
    ],
    cwd: directory,
  })
    .mapErr(newInternalError)
    .asyncAndThen(deps.exec)
    .mapErr(({ cause }) =>
      newInstallError(
        'PnpmUnavailable',
        'pnpm を起動できませんでした',
        cause instanceof Error ? cause.message : String(cause),
      ),
    )
    .andThen((result) => verifyInstalled(directory, result));
