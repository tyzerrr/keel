import { existsSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type InternalError, newInternalError, validateZodSchema } from '@keel/runtime';
import { err, ok, okAsync, Result, type ResultAsync } from 'neverthrow';
import { type PathListing, type ProjectPath, ProjectPathSchema } from './lint-config.type.ts';
import { parseExecParams, SPAWN_FAILURE_EXIT_CODE } from './runner.ts';
import type { CheckResult, DirectoryPath, ExecRunner } from './runner.type.ts';

const GIT_ENTRY = '.git';
const LIST_ARGS = ['ls-files', '-z', '--cached', '--others', '--exclude-standard'];

const readRealPath = Result.fromThrowable(
  (path: string) => realpathSync(path),
  (cause) => (cause instanceof Error ? cause.message : String(cause)),
);

const isInsideRepository = (directory: string): boolean => {
  const parent = dirname(directory);
  return (
    existsSync(join(directory, GIT_ENTRY)) || (parent !== directory && isInsideRepository(parent))
  );
};

const isNestedRepository = (entry: string): boolean => entry.endsWith('/');

const parseGitPaths = (entries: readonly string[]): Result<readonly ProjectPath[], string> =>
  Result.combine(
    entries
      .filter((entry) => !isNestedRepository(entry))
      .map((path) => validateZodSchema(ProjectPathSchema, path).mapErr(({ message }) => message)),
  );

const newDiskListing = (files: readonly ProjectPath[]): PathListing => ({ source: 'disk', files });

const describeListingFailure = ({ exitCode, stderr }: CheckResult): string =>
  exitCode === SPAWN_FAILURE_EXIT_CODE
    ? `Git のリポジトリの中ですが、git コマンドを起動できません${stderr === '' ? '' : `（${stderr}）`}。パスの綴りは Git に入っている一覧で確かめるので、開発環境に git を入れてください`
    : `git ${LIST_ARGS.join(' ')} が失敗したため、パスの綴りを確かめられません（終了コード ${exitCode}）: ${stderr}`;

const readGitListing = (
  check: CheckResult,
  diskFiles: readonly ProjectPath[],
): Result<PathListing, string> => {
  if (!check.ok) {
    return err(describeListingFailure(check));
  }
  const entries = check.stdout.split('\0').filter((entry) => entry !== '');
  return entries.length === 0
    ? ok(newDiskListing(diskFiles))
    : parseGitPaths(entries).map((files): PathListing => ({ source: 'git', files }));
};

export const listPathSpellings = (params: {
  readonly cwd: DirectoryPath;
  readonly diskFiles: readonly ProjectPath[];
  readonly exec: ExecRunner;
}): ResultAsync<Result<PathListing, string>, InternalError> =>
  readRealPath(params.cwd)
    .map(isInsideRepository)
    .match(
      (inside) =>
        inside
          ? parseExecParams({ name: 'config', command: 'git', args: LIST_ARGS, cwd: params.cwd })
              .mapErr(newInternalError)
              .asyncAndThen(params.exec)
              .map((check) => readGitListing(check, params.diskFiles))
          : okAsync(ok(newDiskListing(params.diskFiles))),
      (message) => okAsync(err(`${params.cwd}: 読み込めません: ${message}`)),
    );
