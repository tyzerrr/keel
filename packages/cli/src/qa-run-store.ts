import { createHash } from 'node:crypto';
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { type InvalidArgumentError, newInternalError, validateZodSchema } from '@keel/runtime';
import { err, ok, Result, type ResultAsync } from 'neverthrow';
import type { QaFailure, QaRunId } from './qa.type.ts';
import { newQaFailure } from './qa-guard.ts';
import {
  QaGitCommonDirSchema,
  type QaGitLocation,
  QaGitLocationSchema,
  QaProjectPathSchema,
  type QaRemoteListing,
  QaRemoteListingSchema,
  type QaRepoKey,
  QaRepoKeySchema,
  type QaRepoSource,
  type QaRunDirRequest,
  type QaRunStart,
  type QaRunStoreDeps,
  type QaStartedAt,
  QaStartedAtSchema,
} from './qa-run-store.type.ts';
import {
  type CheckResult,
  type DirectoryPath,
  DirectoryPathSchema,
  ExecParamsSchema,
} from './runner.type.ts';

const PREFERRED_REMOTE = 'origin';
const FETCH_REMOTE_PATTERN = /^([^\t]+)\t(.+) \(fetch\)(?: \[[^\]]*\])?$/;
const SCP_LIKE_URL_PATTERN = /^(?:[^@:/]+@)?([^@:/]+):(.+)$/;
const REPO_URL_PROTOCOLS: ReadonlySet<string> = new Set(['https:', 'http:', 'ssh:', 'git:']);
const REMOTE_ADDRESS_PATTERN = /^[A-Za-z0-9._/-]+$/;
const REMOTE_KEY_SEGMENTS = 3;
const PRIVATE_DIRECTORY_MODE = 0o700;
const PRIVATE_FILE_MODE = 0o600;
const LOCAL_NAME_MAX_LENGTH = 100;
const LOCAL_HASH_LENGTH = 8;
const UNNAMED_REPO = 'repo';
const ROOT_PROJECT_PATH = QaProjectPathSchema.parse('.');

const readRemoteAddress = (url: string): string | null => {
  if (url.includes('://')) {
    const parsed = URL.parse(url);
    return parsed !== null && REPO_URL_PROTOCOLS.has(parsed.protocol)
      ? `${parsed.hostname}/${parsed.pathname}`
      : null;
  }
  const [, host, path] = SCP_LIKE_URL_PATTERN.exec(url) ?? [];
  return host === undefined || path === undefined ? null : `${host}/${path}`;
};

const readRemoteRepoKey = (url: string): QaRepoKey | null => {
  const address = readRemoteAddress(url);
  if (address === null || !REMOTE_ADDRESS_PATTERN.test(address)) {
    return null;
  }
  const candidate = address
    .toLowerCase()
    .replace(/\/+$/, '')
    .replace(/\.git$/, '')
    .replace(/\/+/, '/');
  const parsed = QaRepoKeySchema.safeParse(candidate);
  return parsed.success && candidate.split('/').length === REMOTE_KEY_SEGMENTS ? parsed.data : null;
};

const pickRemoteUrl = (remoteListing: string): string | null => {
  const remotes = remoteListing.split('\n').flatMap((line) => {
    const [, name, url] = FETCH_REMOTE_PATTERN.exec(line) ?? [];
    return name === undefined || url === undefined ? [] : [{ name, url }];
  });
  const preferred = remotes.find((remote) => remote.name === PREFERRED_REMOTE);
  return (preferred ?? (remotes.length === 1 ? remotes[0] : undefined))?.url ?? null;
};

const newLocalRepoKey = (identityDir: DirectoryPath): QaRepoKey => {
  const path = resolve(identityDir);
  const directoryName = basename(path) === '.git' ? basename(dirname(path)) : basename(path);
  const name = directoryName
    .toLowerCase()
    .replace(/\.git$/, '')
    .replace(/[^a-z0-9._-]+/g, '-')
    .slice(0, LOCAL_NAME_MAX_LENGTH)
    .replace(/^-+|-+$/g, '');
  const hash = createHash('sha256').update(path).digest('hex').slice(0, LOCAL_HASH_LENGTH);
  return QaRepoKeySchema.parse(`local/${name.length > 0 ? name : UNNAMED_REPO}-${hash}`);
};

export const resolveQaRepoKey = ({ remoteListing, identityDir }: QaRepoSource): QaRepoKey => {
  const url = pickRemoteUrl(remoteListing);
  return (url === null ? null : readRemoteRepoKey(url)) ?? newLocalRepoKey(identityDir);
};

export const parseQaGitLocation = (output: string): Result<QaGitLocation, InvalidArgumentError> => {
  const [commonDir = '', prefix = ''] = output.split('\n');
  const projectPath = prefix.replace(/\/$/, '');
  return validateZodSchema(QaGitLocationSchema, {
    commonDir,
    projectPath: projectPath.length === 0 ? ROOT_PROJECT_PATH : projectPath,
  });
};

const newDirectoryPath = (path: string): DirectoryPath => DirectoryPathSchema.parse(path);

const rootFailure = (message: string): QaFailure =>
  newQaFailure({ category: 'usage_error', code: 'config_invalid', phase: 'PREFLIGHT', message });

export const resolveQaRunsRoot = (params: {
  readonly configured: string | undefined;
  readonly homeDir: DirectoryPath;
}): Result<DirectoryPath, QaFailure> => {
  const { configured, homeDir } = params;
  if (configured !== undefined && configured.length > 0) {
    return isAbsolute(configured)
      ? ok(newDirectoryPath(configured))
      : err(rootFailure(`KEEL_QA_RUNS_DIR は絶対パスで指定してください: ${configured}`));
  }
  return isAbsolute(homeDir)
    ? ok(newDirectoryPath(join(homeDir, '.keel', 'qa-runs')))
    : err(
        rootFailure(
          'ホームディレクトリを絶対パスで特定できません。KEEL_QA_RUNS_DIR に QA の実行記録の保存先を絶対パスで指定してください',
        ),
      );
};

export const newQaRunStorePath = (params: {
  readonly root: DirectoryPath;
  readonly repoKey: QaRepoKey;
  readonly runId: QaRunId;
}): DirectoryPath => newDirectoryPath(join(params.root, params.repoKey, params.runId));

export const newQaStartedAt = (now: number): QaStartedAt =>
  QaStartedAtSchema.parse(new Date(now).toISOString());

export const newQaRunStart = (fields: Omit<QaRunStart, 'schema'>): QaRunStart => ({
  schema: 'keel.qa.start/v1',
  ...fields,
});

const createRunDirectory = Result.fromThrowable(
  (path: string): void => {
    mkdirSync(dirname(path), { recursive: true, mode: PRIVATE_DIRECTORY_MODE });
    mkdirSync(path, { mode: PRIVATE_DIRECTORY_MODE });
  },
  (cause) => cause,
);

const createLinkParent = Result.fromThrowable(
  (link: string): void => {
    mkdirSync(dirname(link), { recursive: true });
  },
  (cause) => cause,
);

const linkRunDirectory = Result.fromThrowable(
  (store: string, link: string): void => {
    symlinkSync(store, link, 'dir');
  },
  (cause) => cause,
);

const writeNewText = Result.fromThrowable(
  (path: string, content: string): void => {
    writeFileSync(path, content, { encoding: 'utf8', flag: 'wx', mode: PRIVATE_FILE_MODE });
  },
  (cause) => cause,
);

const readRealPath = Result.fromThrowable(
  (path: string): string => realpathSync(path),
  (cause) => cause,
);

const evidenceFailure = (cause: unknown): QaFailure =>
  newQaFailure({
    category: 'infra_error',
    code: 'evidence_dir_unavailable',
    phase: 'PREFLIGHT',
    message: `QA の実行記録の保存先を用意できません（worktree の中には代わりを作りません。別の場所に置くには KEEL_QA_RUNS_DIR に絶対パスを指定してください）: ${cause instanceof Error ? cause.message : String(cause)}`,
  });

const runGit = (
  cwd: DirectoryPath,
  deps: QaRunStoreDeps,
  params: { readonly name: string; readonly args: readonly string[] },
): ResultAsync<CheckResult, QaFailure> =>
  validateZodSchema(ExecParamsSchema, {
    name: params.name,
    command: 'git',
    args: ['--no-pager', ...params.args],
    cwd,
  })
    .mapErr(newInternalError)
    .asyncAndThen(deps.exec)
    .mapErr((error) => evidenceFailure(error.cause));

const newOutsideGitLocation = (cwd: DirectoryPath): QaGitLocation => ({
  commonDir: QaGitCommonDirSchema.parse(cwd),
  projectPath: ROOT_PROJECT_PATH,
});

const readGitLocation = (
  cwd: DirectoryPath,
  deps: QaRunStoreDeps,
): ResultAsync<QaGitLocation, QaFailure> =>
  runGit(cwd, deps, {
    name: 'git-common-dir',
    args: ['rev-parse', '--git-common-dir', '--show-prefix'],
  }).andThen((result) =>
    result.ok
      ? parseQaGitLocation(result.stdout).mapErr((error) => evidenceFailure(error.message))
      : ok(newOutsideGitLocation(cwd)),
  );

const newRemoteListing = (result: CheckResult): QaRemoteListing =>
  QaRemoteListingSchema.parse(result.ok ? result.stdout : '');

const readRepoKey = (
  cwd: DirectoryPath,
  location: QaGitLocation,
  deps: QaRunStoreDeps,
): ResultAsync<QaRepoKey, QaFailure> =>
  runGit(cwd, deps, { name: 'git-remote', args: ['remote', '-v'] }).andThen((remotes) =>
    readRealPath(resolve(cwd, location.commonDir))
      .mapErr(evidenceFailure)
      .map((identityDir) =>
        resolveQaRepoKey({
          remoteListing: newRemoteListing(remotes),
          identityDir: newDirectoryPath(identityDir),
        }),
      ),
  );

const createQaRunStore = (params: {
  readonly store: DirectoryPath;
  readonly link: DirectoryPath;
  readonly start: QaRunStart;
}): Result<DirectoryPath, QaFailure> =>
  createLinkParent(params.link)
    .andThen(() => createRunDirectory(params.store))
    .andThen(() => linkRunDirectory(params.store, params.link))
    .andThen(() =>
      writeNewText(
        join(params.store, 'started.json'),
        `${JSON.stringify(params.start, null, 2)}\n`,
      ),
    )
    .map(() => params.link)
    .mapErr(evidenceFailure);

export const openQaRunDir = (
  { args, runId, git }: QaRunDirRequest,
  deps: QaRunStoreDeps,
): ResultAsync<DirectoryPath, QaFailure> =>
  resolveQaRunsRoot({
    configured: deps.env.KEEL_QA_RUNS_DIR,
    homeDir: deps.homeDir,
  }).asyncAndThen((root) =>
    readGitLocation(args.cwd, deps).andThen((location) =>
      readRepoKey(args.cwd, location, deps).andThen((repoKey) =>
        createQaRunStore({
          store: newQaRunStorePath({ root, repoKey, runId }),
          link: newDirectoryPath(join(args.cwd, '.keel', 'qa-runs', runId)),
          start: newQaRunStart({
            runId,
            startedAt: newQaStartedAt(deps.now()),
            headSha: git.sha,
            dirty: git.dirty,
            qaSha: args.qaSha,
            spec: args.spec,
            grep: args.grep,
            projectPath: location.projectPath,
          }),
        }),
      ),
    ),
  );
