import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { newInternalError, validateZodSchema } from '@keel/runtime';
import { err, errAsync, ok, okAsync, Result, type ResultAsync } from 'neverthrow';
import {
  type GitCommitId,
  GitCommitIdsSchema,
  type IsolatedExecRunner,
  type IsolatedFetchDeps,
  type IsolatedFetchError,
  type IsolatedFetchParams,
  type IsolatedFetchResult,
  type IsolatedRepository,
  IsolatedRepositorySchema,
} from './git-fetch-isolated.type.ts';
import { type CheckResult, ExecParamsSchema, type ExecRunner } from './runner.type.ts';

const REQUIRED_GIT_VERSION: readonly [number, number, number] = [2, 45, 1];

export const UNSUPPORTED_GIT_REASON = `Git ${REQUIRED_GIT_VERSION.join('.')} 以上が要ります。これより古い版は、取り寄せ元のリポジトリの設定に書かれたコマンドを動かすことがあります。Git を新しくしてから、やり直してください`;

const NO_GLOBAL_CONFIG = '/dev/null';

const GITFILE_PATTERN = /^gitdir: ([^]*?)[\r\n]*$/;

const TRAILING_NEWLINES_PATTERN = /[\r\n]+$/;

const GIT_VERSION_PATTERN = /^git version (\d+)\.(\d+)(?:\.(\d+))?/;

const SHA256_ID_LENGTH = 64;

const CLEAN_ENV_SCRIPT = 'exec /usr/bin/env -i "PATH=${PATH:?}" "$@"';

const ENVIRONMENT_EXIT_CODES: ReadonlySet<number> = new Set([124, 127, 130, 137, 143]);

const newFetchError = (kind: IsolatedFetchError['kind'], message: string): IsolatedFetchError => ({
  kind,
  message,
});

const describeCause = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

const newWorkspaceError = (cause: unknown): IsolatedFetchError =>
  newFetchError(
    'WorkspaceFailed',
    `Git の取り寄せに使う一時の場所を操作できません: ${describeCause(cause)}`,
  );

const makeTempRoot = Result.fromThrowable(
  (parentDir: string): string => mkdtempSync(join(realpathSync(parentDir), 'keel-git-')),
  newWorkspaceError,
);

const makeDirectory = Result.fromThrowable((path: string): void => {
  mkdirSync(path);
}, newWorkspaceError);

const removeDirectory = Result.fromThrowable((path: string): void => {
  rmSync(path, { recursive: true, force: true });
}, newWorkspaceError);

export const removeIsolatedRepository = (
  repository: IsolatedRepository,
): Result<void, IsolatedFetchError> => removeDirectory(repository.root);

const newWorkspace = (parentDir: string): Result<IsolatedRepository, IsolatedFetchError> =>
  makeTempRoot(parentDir).andThen((root) => {
    const gitDir = join(root, 'repository.git');
    const homeDir = join(root, 'home');
    return Result.combine([makeDirectory(gitDir), makeDirectory(homeDir)])
      .andThen(() =>
        validateZodSchema(IsolatedRepositorySchema, { root, gitDir, homeDir }).mapErr(
          newWorkspaceError,
        ),
      )
      .orTee(() => removeDirectory(root));
  });

const newIsolatedExecWithConfig =
  (
    exec: ExecRunner,
    repository: IsolatedRepository,
    globalConfigPath: string,
  ): IsolatedExecRunner =>
  ({ name, command, args, cwd, timeoutMs }) =>
    validateZodSchema(ExecParamsSchema, {
      name,
      command: '/bin/sh',
      args: [
        '-c',
        CLEAN_ENV_SCRIPT,
        'sh',
        `HOME=${repository.homeDir}`,
        `XDG_CONFIG_HOME=${repository.homeDir}`,
        `GIT_CONFIG_GLOBAL=${globalConfigPath}`,
        'GIT_CONFIG_NOSYSTEM=1',
        'GIT_ATTR_NOSYSTEM=1',
        command,
        ...args,
      ],
      cwd,
      timeoutMs,
    })
      .mapErr(newInternalError)
      .asyncAndThen(exec);

export const newIsolatedExec = (
  exec: ExecRunner,
  repository: IsolatedRepository,
): IsolatedExecRunner => newIsolatedExecWithConfig(exec, repository, NO_GLOBAL_CONFIG);

const readRealPath = Result.fromThrowable(
  (path: string): string => realpathSync(path),
  (cause) => cause,
);

const readText = Result.fromThrowable(
  (path: string): string => readFileSync(path, 'utf8'),
  (cause) => cause,
);

const listRealPath = (path: string): readonly string[] =>
  readRealPath(path).match(
    (realPath) => [realPath],
    () => [],
  );

const listCommonDirectories = (gitDir: string): readonly string[] =>
  readText(join(gitDir, 'commondir'))
    .andThen((path) => readRealPath(resolve(gitDir, path.replace(TRAILING_NEWLINES_PATTERN, ''))))
    .match(
      (commonDir) =>
        basename(commonDir) === '.git' ? [commonDir, dirname(commonDir)] : [commonDir],
      () => [],
    );

const listGitDirectories = (source: string): readonly string[] =>
  readText(join(source, '.git')).match(
    (content) =>
      listRealPath(resolve(source, GITFILE_PATTERN.exec(content)?.[1] ?? '.git')).flatMap(
        (gitDir) => [gitDir, ...listCommonDirectories(gitDir)],
      ),
    () => listRealPath(join(source, '.git')),
  );

const listTrustedDirectories = (source: string): readonly string[] => [
  ...new Set([
    join(source, '.git'),
    ...listRealPath(source).flatMap((realSource) => [
      realSource,
      ...listGitDirectories(realSource),
    ]),
  ]),
];

const runGit = (
  deps: IsolatedFetchDeps,
  repository: IsolatedRepository,
  args: readonly string[],
  globalConfigPath: string = NO_GLOBAL_CONFIG,
): ResultAsync<CheckResult, IsolatedFetchError> =>
  validateZodSchema(ExecParamsSchema, {
    name: 'git',
    command: 'git',
    args,
    cwd: repository.gitDir,
  })
    .mapErr(newInternalError)
    .asyncAndThen(newIsolatedExecWithConfig(deps.exec, repository, globalConfigPath))
    .mapErr((error) =>
      newFetchError('GitUnavailable', `git を実行できません: ${describeCause(error.cause)}`),
    );

const describeFailure = (
  repository: IsolatedRepository,
  step: string,
  result: CheckResult,
): string =>
  `git ${step} が失敗しました (exit ${result.exitCode}): ${result.stderr.replaceAll(repository.root, '<一時の場所>')}`;

const isSupportedVersion = (version: readonly number[]): boolean => {
  const firstDifference = REQUIRED_GIT_VERSION.map(
    (required, index) => (version[index] ?? 0) - required,
  ).find((difference) => difference !== 0);
  return firstDifference === undefined || firstDifference > 0;
};

const verifyGitVersion = (
  deps: IsolatedFetchDeps,
  repository: IsolatedRepository,
): ResultAsync<void, IsolatedFetchError> =>
  runGit(deps, repository, ['--version']).andThen((result) => {
    if (!result.ok) {
      return errAsync(
        newFetchError('GitUnavailable', describeFailure(repository, '--version', result)),
      );
    }
    const numbers = GIT_VERSION_PATTERN.exec(result.stdout)
      ?.slice(1)
      .map((part = '0') => Number(part));
    return numbers !== undefined && isSupportedVersion(numbers)
      ? okAsync(undefined)
      : errAsync(
          newFetchError(
            'UnsupportedGitVersion',
            `${UNSUPPORTED_GIT_REASON}（今の版: ${result.stdout}）`,
          ),
        );
  });

const runFetchStep = (
  deps: IsolatedFetchDeps,
  repository: IsolatedRepository,
  step: { readonly name: string; readonly kind: IsolatedFetchError['kind'] },
  args: readonly string[],
  globalConfigPath: string = NO_GLOBAL_CONFIG,
): ResultAsync<CheckResult, IsolatedFetchError> =>
  runGit(deps, repository, args, globalConfigPath).andThen((result) =>
    result.ok
      ? okAsync(result)
      : errAsync(
          newFetchError(
            ENVIRONMENT_EXIT_CODES.has(result.exitCode) ? 'GitUnavailable' : step.kind,
            describeFailure(repository, step.name, result),
          ),
        ),
  );

const writeSafeConfig = (
  deps: IsolatedFetchDeps,
  repository: IsolatedRepository,
  source: string,
): ResultAsync<string, IsolatedFetchError> => {
  const path = join(repository.homeDir, 'fetch-safe.gitconfig');
  return listTrustedDirectories(source).reduce<ResultAsync<string, IsolatedFetchError>>(
    (written, directory) =>
      written.andThen(() =>
        runFetchStep(deps, repository, { name: 'config', kind: 'WorkspaceFailed' }, [
          'config',
          '--file',
          path,
          '--add',
          'safe.directory',
          directory,
        ]).map(() => path),
      ),
    okAsync(path),
  );
};

const fetchInto = (
  deps: IsolatedFetchDeps,
  repository: IsolatedRepository,
  source: string,
  commits: readonly GitCommitId[],
): ResultAsync<void, IsolatedFetchError> =>
  runFetchStep(deps, repository, { name: 'init', kind: 'WorkspaceFailed' }, [
    'init',
    '--quiet',
    '--bare',
    '--template=',
    `--object-format=${commits[0]?.length === SHA256_ID_LENGTH ? 'sha256' : 'sha1'}`,
  ])
    .andThen(() => writeSafeConfig(deps, repository, source))
    .andThen((safeConfigPath) =>
      runFetchStep(
        deps,
        repository,
        { name: 'fetch', kind: 'FetchRejected' },
        [
          '-c',
          'protocol.version=2',
          '-c',
          'fetch.fsckObjects=true',
          'fetch',
          '--quiet',
          '--no-auto-maintenance',
          '--update-shallow',
          pathToFileURL(source).href,
          ...commits,
        ],
        safeConfigPath,
      ).andThen(() => removeDirectory(safeConfigPath)),
    )
    .andThen(() =>
      runFetchStep(deps, repository, { name: 'rev-list', kind: 'FetchRejected' }, [
        'rev-list',
        '--no-walk=unsorted',
        ...commits,
      ]),
    )
    .andThen((result) =>
      result.stdout === commits.join('\n')
        ? ok(undefined)
        : err(
            newFetchError(
              'FetchRejected',
              `取り寄せたリポジトリに、指定したコミットがそろいません: ${commits.join(', ')}`,
            ),
          ),
    );

export const fetchCommitsIsolated = (
  params: IsolatedFetchParams,
  deps: IsolatedFetchDeps,
): ResultAsync<IsolatedFetchResult, IsolatedFetchError> =>
  validateZodSchema(GitCommitIdsSchema, params.commits)
    .mapErr(() =>
      newFetchError(
        'InvalidCommits',
        '取り寄せるコミットは、40 桁（SHA-256 のリポジトリでは 64 桁）の 16 進数の ID で、1 つ以上指定してください',
      ),
    )
    .andThen((commits) =>
      newWorkspace(params.parentDir).map((repository) => ({ repository, commits })),
    )
    .asyncAndThen(({ repository, commits }) =>
      verifyGitVersion(deps, repository)
        .andThen(() => fetchInto(deps, repository, params.source, [...new Set(commits)]))
        .map(() => ({ repository, commits }))
        .orTee(() => removeIsolatedRepository(repository)),
    );
