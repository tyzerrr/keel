import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { newInternalError, validateZodSchema } from '@keel/runtime';
import { err, errAsync, ok, okAsync, Result, ResultAsync } from 'neverthrow';
import type { z } from 'zod';
import { resolveProjectShape } from './project-shape.ts';
import { readGitHubState } from './repo-github.ts';
import { type RepositoryName, RepositoryNameSchema } from './repo-github.type.ts';
import { parseGitHubWriteRequest, writeGitHub } from './repo-github-write.ts';
import type { GitHubWriteError, GitHubWriteRequest } from './repo-github-write.type.ts';
import { planRepoSetup, REQUIRED_CHECKS } from './repo-plan.ts';
import {
  type LocalFilePath,
  type LocalFilePlan,
  type LocalFileState,
  type PlanId,
  type RepoPlan,
  type RepoProject,
} from './repo-plan.type.ts';
import {
  type ApplicableObservation,
  ApplicablePlanSchema,
  type LocalEntryCondition,
  type LocalFile,
  type LocalFileCondition,
  type LocalFileList,
  LocalFileListSchema,
  type RepoSetupCode,
  type RepoSetupContext,
  type RepoSetupDependencies,
  type RepoSetupFailure,
  type RepoSetupFailureExitCode,
  RepoSetupMessageSchema,
  type RepoSetupObservation,
  type RepoSetupOutcome,
  type RepoSetupParams,
  type RepoSetupReport,
} from './repo-setup.type.ts';
import { runExec } from './runner.ts';
import {
  type DirectoryPath,
  type DurationMs,
  DurationMsSchema,
  ExecParamsSchema,
  type ExecRunner,
} from './runner.type.ts';

const GIT_TIMEOUT_MS = 60_000;

const STALE_GITHUB_READ_WAITS: readonly DurationMs[] = [
  DurationMsSchema.parse(1_000),
  DurationMsSchema.parse(2_000),
  DurationMsSchema.parse(4_000),
  DurationMsSchema.parse(8_000),
];

const EXIT_CODES = {
  ruleset_ambiguous: 1,
  workflow_not_on_default_branch: 1,
  required_check_not_succeeded: 1,
  apply_incomplete: 1,
  write_incomplete: 1,
  project_shape: 2,
  plan_changed: 2,
  invalid_options: 2,
  local_path_invalid: 2,
  gh_unavailable: 3,
  gh_unauthenticated: 3,
  permission_denied: 3,
  unverified: 3,
} as const satisfies Readonly<Record<RepoSetupCode, RepoSetupFailureExitCode>>;

const GITHUB_REMOTE =
  /^(?:git@github\.com:|https:\/\/github\.com\/|ssh:\/\/git@github\.com\/)([^/]+\/[^/]+?)(?:\.git)?\/?$/i;

const describeCause = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

const newFailure = (
  code: RepoSetupCode,
  message: string,
  plan: RepoPlan | null = null,
): RepoSetupFailure => ({
  kind: 'RepoSetup',
  code,
  message: RepoSetupMessageSchema.parse(message),
  plan,
});

const resolveProject = (cwd: DirectoryPath): Result<RepoProject, RepoSetupFailure> =>
  resolveProjectShape(cwd)
    .mapErr(({ problems }) => newFailure('project_shape', problems.join('\n')))
    .andThen((shape) => {
      if (shape.kind === 'keel') {
        return err(
          newFailure(
            'project_shape',
            'keel 自身では実行できません。案件のルートで実行してください',
          ),
        );
      }
      const { repository } = shape;
      return repository.kind === 'root'
        ? ok({ ...shape, repository })
        : err(
            newFailure(
              'project_shape',
              '案件が git リポジトリではありません。git init をして、GitHub に置いてから実行してください',
            ),
          );
    });

const parseRemoteUrl = (url: string): Result<RepositoryName, RepoSetupFailure> =>
  validateZodSchema(RepositoryNameSchema, GITHUB_REMOTE.exec(url.trim())?.[1]).mapErr(() =>
    newFailure(
      'invalid_options',
      'origin の URL から github.com のリポジトリ名を読めません。--repo <owner/name> で指定してください',
    ),
  );

const readOriginName = (
  exec: ExecRunner,
  cwd: DirectoryPath,
): ResultAsync<RepositoryName, RepoSetupFailure> => {
  const unreadable = newFailure(
    'invalid_options',
    'git の origin を読めません。--repo <owner/name> で指定してください',
  );
  return validateZodSchema(ExecParamsSchema, {
    name: 'git remote',
    command: 'git',
    args: ['remote', 'get-url', 'origin'],
    cwd,
    timeoutMs: GIT_TIMEOUT_MS,
  })
    .mapErr(newInternalError)
    .asyncAndThen(exec)
    .mapErr(() => unreadable)
    .andThen((result) => (result.ok ? parseRemoteUrl(result.stdout) : err(unreadable)));
};

const readStats = Result.fromThrowable(
  (path: string) => lstatSync(path, { throwIfNoEntry: false }),
  describeCause,
);

const readBytes = Result.fromThrowable((path: string) => readFileSync(path), describeCause);

const listPrefixes = (path: LocalFilePath): readonly string[] => {
  const segments = path.split('/');
  return segments.map((_, index) => segments.slice(0, index + 1).join('/'));
};

const newPathFailure = (path: string, problem: string): RepoSetupFailure =>
  newFailure(
    'local_path_invalid',
    `${path} ${problem}。実体のファイルとディレクトリにしてください`,
  );

const inspectEntry = (
  root: DirectoryPath,
  params: { readonly path: string; readonly expected: 'file' | 'directory' },
): Result<LocalEntryCondition, RepoSetupFailure> =>
  readStats(join(root, params.path))
    .mapErr((cause) => newFailure('unverified', `${params.path} を確かめられません: ${cause}`))
    .andThen((stats): Result<LocalEntryCondition, RepoSetupFailure> => {
      if (stats === undefined) {
        return ok('absent');
      }
      if (stats.isSymbolicLink()) {
        return err(newPathFailure(params.path, 'がシンボリックリンクなので、書けません'));
      }
      return (params.expected === 'file' ? stats.isFile() : stats.isDirectory())
        ? ok('present')
        : err(newPathFailure(params.path, 'に、種類の違うものがあります'));
    });

const inspectFile = (
  root: DirectoryPath,
  { path, content }: LocalFile,
): Result<LocalFileCondition, RepoSetupFailure> =>
  listPrefixes(path)
    .reduce<Result<LocalEntryCondition, RepoSetupFailure>>(
      (found, prefix) =>
        found.andThen(
          (state): Result<LocalEntryCondition, RepoSetupFailure> =>
            state === 'absent'
              ? ok('absent')
              : inspectEntry(root, {
                  path: prefix,
                  expected: prefix === path ? 'file' : 'directory',
                }),
        ),
      ok('present'),
    )
    .andThen(
      (state): Result<LocalFileCondition, RepoSetupFailure> =>
        state === 'absent'
          ? ok('absent')
          : readBytes(join(root, path))
              .map(
                (bytes): LocalFileCondition =>
                  bytes.equals(Buffer.from(content)) ? 'same' : 'different',
              )
              .mapErr((cause) => newFailure('unverified', `${path} を読めません: ${cause}`)),
    );

const inspectFiles = ({
  project,
  files,
}: RepoSetupContext): Result<LocalFileState[], RepoSetupFailure> =>
  Result.combine(
    files.map((file) =>
      inspectFile(project.root, file).map((state) => ({
        path: file.path,
        policy: file.policy,
        state,
      })),
    ),
  );

const observe = (context: RepoSetupContext): ResultAsync<RepoSetupObservation, RepoSetupFailure> =>
  readGitHubState({
    exec: context.exec,
    cwd: context.project.root,
    repository: context.repository,
    workflowPaths: context.workflowTemplates.map(({ path }) => path),
    checkNames: REQUIRED_CHECKS.map((check) => check.context),
  })
    .mapErr(({ code, message }) => newFailure(code, message))
    .andThen((state) =>
      inspectFiles(context).map((localFiles) => ({
        state,
        plan: planRepoSetup({
          project: context.project,
          state,
          localFiles,
          workflowTemplates: context.workflowTemplates,
        }),
      })),
    );

const writeFile = Result.fromThrowable(
  (path: string, params: { readonly content: string; readonly flag: 'w' | 'wx' }): void => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, params.content, { flag: params.flag });
  },
  describeCause,
);

const writeLocalFile = (
  { project, files }: Pick<RepoSetupContext, 'project' | 'files'>,
  { path, action }: LocalFilePlan,
): Result<void, string> =>
  files
    .filter((file) => file.path === path && action !== 'none')
    .reduce<Result<void, string>>(
      (written, { content }) =>
        written.andThen(() =>
          writeFile(join(project.root, path), { content, flag: action === 'create' ? 'wx' : 'w' }),
        ),
      ok(undefined),
    )
    .mapErr((cause) => `${path} を書けません: ${cause}`);

export const writeLocalFiles = (
  context: Pick<RepoSetupContext, 'project' | 'files'>,
  plan: RepoPlan,
): Result<RepoPlan, RepoSetupFailure> =>
  plan.local
    .reduce<Result<void, string>>(
      (written, file) => written.andThen(() => writeLocalFile(context, file)),
      ok(undefined),
    )
    .map(() => plan)
    .mapErr((message) => newFailure('write_incomplete', message, plan));

const requireApplicable = (
  { state, plan }: RepoSetupObservation,
  planId: PlanId,
): Result<ApplicableObservation, RepoSetupFailure> => {
  if (plan.planId !== planId) {
    return err(
      newFailure(
        'plan_changed',
        'GitHub の設定か keel の望む状態が、予定を出した後で変わりました。何も書いていません。keel repo setup で予定を出し直してください',
        plan,
      ),
    );
  }
  const applicable = ApplicablePlanSchema.safeParse(plan);
  return applicable.success
    ? ok({ state, plan: applicable.data })
    : err(
        newFailure(
          plan.blocked[0]?.code ?? 'unverified',
          `適用できない理由が ${plan.blocked.length} 件あるので、GitHub には何も書いていません: ${plan.blocked.map(({ message }) => message).join(' ')}`,
          plan,
        ),
      );
};

const newWriteRequests = ({
  state,
  plan,
}: ApplicableObservation): Result<GitHubWriteRequest[], GitHubWriteError> => {
  const { repository } = plan;
  const settings = plan.github.flatMap((item) =>
    item.target === 'repository' && item.action === 'update'
      ? [{ kind: 'update_settings', repository, fields: item.diff.map(({ field }) => field) }]
      : [],
  );
  const rulesets = plan.github.flatMap((item) => {
    if (item.target !== 'ruleset' || item.action === 'none') {
      return [];
    }
    return item.action === 'create'
      ? [{ kind: 'create_ruleset', repository }]
      : state.rulesets.map(({ id }) => ({ kind: 'replace_ruleset', repository, id }));
  });
  return Result.combine([...settings, ...rulesets].map(parseGitHubWriteRequest));
};

const writeInOrder = (
  { exec, project, tempDir }: RepoSetupContext,
  requests: readonly GitHubWriteRequest[],
): ResultAsync<void, GitHubWriteError> =>
  requests.reduce<ResultAsync<void, GitHubWriteError>>(
    (written, request) =>
      written.andThen(() => writeGitHub({ exec, cwd: project.root, tempDir }, request)),
    okAsync(undefined),
  );

const isConverged = ({ github }: RepoPlan): boolean =>
  github.some(({ target }) => target === 'ruleset') &&
  github.every(({ action }) => action === 'none');

const newStoppedFailure = (
  context: RepoSetupContext,
  { message }: GitHubWriteError,
): ResultAsync<never, RepoSetupFailure> => {
  const stopped = `GitHub への書き込みが途中で止まりました: ${message}`;
  return observe(context)
    .mapErr((failure) =>
      newFailure('apply_incomplete', `${stopped}（その後の状態も読めません: ${failure.message}）`),
    )
    .andThen(({ plan }) => err(newFailure('apply_incomplete', stopped, plan)));
};

export const waitForTimer: RepoSetupDependencies['wait'] = async (durationMs) =>
  new Promise((resolvePromise) => {
    setTimeout(resolvePromise, durationMs);
  });

const newUnconfirmedFailure = (cause: string): RepoSetupFailure =>
  newFailure('apply_incomplete', `GitHub へ書いた後の状態を確かめられません: ${cause}`);

const confirmApplied = (
  context: RepoSetupContext,
  waits: readonly DurationMs[] = STALE_GITHUB_READ_WAITS,
): ResultAsync<RepoPlan, RepoSetupFailure> =>
  observe(context)
    .mapErr(({ message }) => newUnconfirmedFailure(message))
    .andThen(({ plan }): ResultAsync<RepoPlan, RepoSetupFailure> => {
      if (isConverged(plan)) {
        return okAsync(plan);
      }
      const [nextWait, ...restWaits] = waits;
      return nextWait === undefined
        ? errAsync(
            newFailure(
              'apply_incomplete',
              `GitHub へ書いた後に ${STALE_GITHUB_READ_WAITS.length + 1} 回読み直しましたが、望む状態との差が残っています。GitHub の答えが書き込みに追いついていないだけのこともあるので、少し待ってから keel repo setup で予定を出して確かめてください`,
              plan,
            ),
          )
        : ResultAsync.fromThrowable(
            context.wait,
            describeCause,
          )(nextWait)
            .mapErr(newUnconfirmedFailure)
            .andThen(() => confirmApplied(context, restWaits));
    });

const applyRequests = (
  context: RepoSetupContext,
  observation: ApplicableObservation,
): ResultAsync<RepoPlan, RepoSetupFailure> =>
  newWriteRequests(observation)
    .asyncAndThen((requests) => writeInOrder(context, requests).map(() => requests.length))
    .orElse((error) => newStoppedFailure(context, error))
    .andThen((count) => (count === 0 ? okAsync(observation.plan) : confirmApplied(context)));

const runAction = (
  context: RepoSetupContext,
  action: RepoSetupParams['action'],
): ResultAsync<RepoSetupOutcome, RepoSetupFailure> =>
  observe(context).andThen((observation): ResultAsync<RepoSetupOutcome, RepoSetupFailure> => {
    const { plan } = observation;
    switch (action.kind) {
      case 'plan':
        return okAsync({ mode: 'plan', plan });
      case 'write':
        return writeLocalFiles(context, plan).asyncMap(async () => ({ mode: 'written', plan }));
      case 'apply':
        return requireApplicable(observation, action.planId)
          .asyncAndThen((applicable) => applyRequests(context, applicable))
          .map((applied) => ({ mode: 'applied', plan: applied }));
    }
  });

const newFailureReport = ({ code, message, plan }: RepoSetupFailure): RepoSetupReport => ({
  command: 'repo setup',
  ok: false,
  exitCode: EXIT_CODES[code],
  code,
  message,
  ...plan,
});

const describeListIssue = ({ code, path, message }: z.ZodIssue): string =>
  code === 'custom' ? message : `要素 ${path.join('.')} が決めた形に合いません（${message}）`;

const parseLocalFiles = ({
  workflowTemplates,
  otherFiles,
}: Pick<RepoSetupParams, 'workflowTemplates' | 'otherFiles'>): Result<
  LocalFileList,
  RepoSetupFailure
> => {
  const files = LocalFileListSchema.safeParse([
    ...workflowTemplates.map(({ path, content }) => ({ path, policy: 'exact', content })),
    ...otherFiles,
  ]);
  return files.success
    ? ok(files.data)
    : err(
        newFailure(
          'invalid_options',
          `手元に置くファイルの一覧を使えません: ${files.error.issues.map(describeListIssue).join(' ')}`,
        ),
      );
};

export const runRepoSetup = (
  {
    cwd,
    tempDir,
    repository,
    action,
    workflowTemplates,
    otherFiles,
    exec = runExec,
  }: RepoSetupParams,
  { wait }: RepoSetupDependencies = { wait: waitForTimer },
): ResultAsync<RepoSetupReport, never> =>
  parseLocalFiles({ workflowTemplates, otherFiles })
    .andThen((files) => resolveProject(cwd).map((project) => ({ project, files })))
    .asyncAndThen(({ project, files }) =>
      (repository === undefined ? readOriginName(exec, project.root) : okAsync(repository)).map(
        (name): RepoSetupContext => ({
          exec,
          wait,
          tempDir,
          project,
          repository: name,
          workflowTemplates,
          files,
        }),
      ),
    )
    .andThen((context) => runAction(context, action))
    .map(
      ({ mode, plan }): RepoSetupReport => ({
        command: 'repo setup',
        ok: true,
        exitCode: 0,
        mode,
        ...plan,
      }),
    )
    .orElse((failure) => ok(newFailureReport(failure)));
