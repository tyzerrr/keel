import { newInternalError, validateZodSchema } from '@keel/runtime';
import { err, ok, okAsync, Result, ResultAsync } from 'neverthrow';
import type { z } from 'zod';
import {
  type CheckContext,
  type CheckRun,
  CheckRunPagesSchema,
  type CommitSha,
  type DefaultBranchWorkflow,
  type GhApiPath,
  type GhApiRequest,
  GhApiRequestSchema,
  type GhApiResponse,
  type GhContext,
  GitHubBranchSchema,
  type GitHubFile,
  GitHubFileSchema,
  type GitHubReadError,
  type GitHubReadErrorCode,
  GitHubReadMessageSchema,
  type GitHubRepository,
  GitHubRepositorySchema,
  type GitHubState,
  type JsonValue,
  type KeelRuleset,
  KeelRulesetNameSchema,
  type ParsedValue,
  type RepositoryContext,
  type RepositoryName,
  type RulesetContainer,
  RulesetContainerSchema,
  type RulesetExtraField,
  type RulesetFieldKey,
  RulesetFieldKeySchema,
  type RulesetId,
  RulesetListPagesSchema,
  RulesetReadingSchema,
  type WorkflowContent,
  WorkflowContentSchema,
  type WorkflowPath,
} from './repo-github.type.ts';
import { runExec } from './runner.ts';
import {
  type CheckResult,
  type DirectoryPath,
  ExecParamsSchema,
  type ExecRunner,
} from './runner.type.ts';

const REQUEST_TIMEOUT_MS = 60_000;
const MAX_DETAIL_LENGTH = 500;
const COMMAND_NOT_FOUND_EXIT_CODE = 127;
const AUTHENTICATION_REQUIRED_EXIT_CODE = 4;
export const AUTH_ENV_NAMES: readonly string[] = [
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'GH_CONFIG_DIR',
  'XDG_CONFIG_HOME',
];

const newReadError = (code: GitHubReadErrorCode, message: string): GitHubReadError => ({
  kind: 'GitHubRead',
  code,
  message: GitHubReadMessageSchema.parse(message),
});

const describeCause = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

const parseJson = Result.fromThrowable((text: string): unknown => JSON.parse(text), describeCause);

export const parseGhApiRequest = (raw: unknown): Result<GhApiRequest, GitHubReadError> =>
  validateZodSchema(GhApiRequestSchema, raw).mapErr(() =>
    newReadError('unverified', 'GitHub への読み取り（GET）として扱えない呼び出しです'),
  );

const readHttpStatus = ({ stderr }: CheckResult): string | undefined =>
  /\(HTTP (\d{3})\)/.exec(stderr)?.[1];

const newPermissionError = (path: GhApiPath): GitHubReadError =>
  newReadError(
    'permission_denied',
    `GitHub の ${path} が見つからないか、読む権限がありません。リポジトリ名と、gh のアカウントの権限を確認してください`,
  );

const classifyFailure = (path: GhApiPath, result: CheckResult): GitHubReadError => {
  const status = readHttpStatus(result);
  if (result.exitCode === COMMAND_NOT_FOUND_EXIT_CODE) {
    return newReadError('gh_unavailable', 'gh を実行できません。GitHub CLI を入れてください');
  }
  if (result.exitCode === AUTHENTICATION_REQUIRED_EXIT_CODE || status === '401') {
    return newReadError(
      'gh_unauthenticated',
      'gh が GitHub に認証されていません。gh auth login を実行してください',
    );
  }
  return status === '403' && !/rate limit/i.test(result.stderr)
    ? newPermissionError(path)
    : newReadError(
        'unverified',
        `GitHub の ${path} を読めません (exit ${result.exitCode}): ${result.stderr.slice(-MAX_DETAIL_LENGTH)}`,
      );
};

const newGhArgs = ({ method, path, pages }: GhApiRequest): readonly string[] => [
  'api',
  '--hostname',
  'github.com',
  '--method',
  method,
  ...(pages === 'all' ? ['--paginate', '--slurp'] : []),
  path,
];

const interpretResult = (
  path: GhApiPath,
  result: CheckResult,
): Result<GhApiResponse, GitHubReadError> => {
  if (!result.ok) {
    return readHttpStatus(result) === '404'
      ? ok({ kind: 'not_found' })
      : err(classifyFailure(path, result));
  }
  return parseJson(result.stdout)
    .map((body): GhApiResponse => ({ kind: 'found', body }))
    .mapErr(() => newReadError('unverified', `GitHub の ${path} の応答が JSON ではありません`));
};

const requestGitHub = (
  { exec, cwd }: GhContext,
  request: GhApiRequest,
): ResultAsync<GhApiResponse, GitHubReadError> =>
  validateZodSchema(ExecParamsSchema, {
    name: 'gh api',
    command: 'gh',
    args: newGhArgs(request),
    cwd,
    timeoutMs: REQUEST_TIMEOUT_MS,
    passEnv: AUTH_ENV_NAMES,
  })
    .mapErr(newInternalError)
    .asyncAndThen(exec)
    .mapErr(({ cause }) =>
      newReadError('unverified', `gh api を実行できません: ${describeCause(cause)}`),
    )
    .andThen((result) => interpretResult(request.path, result));

const parseBody = <Schema extends z.ZodTypeAny>(params: {
  readonly schema: Schema;
  readonly path: GhApiPath;
  readonly body: unknown;
}): Result<z.output<Schema>, GitHubReadError> => {
  const parsed = params.schema.safeParse(params.body);
  if (parsed.success) {
    return ok(parsed.data);
  }
  const problems = parsed.error.issues
    .slice(0, 3)
    .map(({ path, message }) => `${path.join('.')}: ${message}`);
  return err(
    newReadError(
      'unverified',
      `GitHub の ${params.path} の応答を読み取れません（${problems.join(', ')}）`,
    ),
  );
};

const readOptional = <Schema extends z.ZodTypeAny>(
  context: GhContext,
  params: {
    readonly path: string;
    readonly pages?: GhApiRequest['pages'];
    readonly schema: Schema;
  },
): ResultAsync<
  | { readonly kind: 'found'; readonly value: z.output<Schema> }
  | { readonly kind: 'not_found'; readonly path: GhApiPath },
  GitHubReadError
> =>
  parseGhApiRequest({
    method: 'GET',
    path: params.path,
    pages: params.pages ?? 'single',
  }).asyncAndThen((request) =>
    requestGitHub(context, request).andThen((response) =>
      response.kind === 'found'
        ? parseBody({ schema: params.schema, path: request.path, body: response.body }).map(
            (value) => ({ kind: 'found' as const, value }),
          )
        : ok({ kind: 'not_found' as const, path: request.path }),
    ),
  );

const readRequired = <Schema extends z.ZodTypeAny>(
  context: GhContext,
  params: {
    readonly path: string;
    readonly pages?: GhApiRequest['pages'];
    readonly schema: Schema;
  },
): ResultAsync<z.output<Schema>, GitHubReadError> =>
  readOptional(context, params).andThen((response) =>
    response.kind === 'found' ? ok(response.value) : err(newPermissionError(response.path)),
  );

const readRepository = (
  context: RepositoryContext,
): ResultAsync<GitHubRepository, GitHubReadError> =>
  readRequired(context, {
    path: `repos/${context.repository}`,
    schema: GitHubRepositorySchema,
  }).andThen((repository) =>
    repository.full_name.toLowerCase() === context.repository.toLowerCase()
      ? ok(repository)
      : err(
          newReadError(
            'unverified',
            `${context.repository} は ${repository.full_name} に変わっています。いまの名前を指定してください`,
          ),
        ),
  );

const encodePathPart = Result.fromThrowable(
  (value: string): string => encodeURIComponent(value),
  () =>
    newReadError(
      'unverified',
      'GitHub へ渡す名前を URL に入れられません（文字の並びが壊れています）',
    ),
);

const readHeadSha = (
  context: GhContext,
  repository: GitHubRepository,
): ResultAsync<CommitSha, GitHubReadError> =>
  encodePathPart(repository.default_branch)
    .asyncAndThen((branch) =>
      readRequired(context, {
        path: `repos/${repository.full_name}/branches/${branch}`,
        schema: GitHubBranchSchema,
      }),
    )
    .map(({ commit }) => commit.sha);

const readElementName = (element: JsonValue, index: string): string => {
  const fields = new Map(Object.entries(element ?? {}));
  const name = fields.get('type') ?? fields.get('context');
  return typeof name === 'string' ? name : index;
};

const newContainer = (path: string): RulesetContainer => RulesetContainerSchema.parse(path);

const newFieldKey = (key: string): RulesetFieldKey => RulesetFieldKeySchema.parse(key);

const findUnknownFields = (params: {
  readonly container: RulesetContainer;
  readonly raw: JsonValue | undefined;
  readonly parsed: ParsedValue;
}): readonly RulesetExtraField[] => {
  const { container, raw } = params;
  if (raw === null || typeof raw !== 'object') {
    return [];
  }
  const parsedFields = new Map(Object.entries(params.parsed ?? {}));
  return Object.entries(raw).flatMap(([key, value]) => {
    if (!parsedFields.has(key)) {
      return [{ container, key: newFieldKey(key), value }];
    }
    const path = Array.isArray(raw)
      ? `${container}[${readElementName(value, key)}]`
      : `${container}.${key}`;
    return findUnknownFields({
      container: newContainer(path),
      raw: value,
      parsed: parsedFields.get(key),
    });
  });
};

const readRuleset = (
  context: RepositoryContext,
  id: RulesetId,
): ResultAsync<KeelRuleset, GitHubReadError> =>
  readRequired(context, {
    path: `repos/${context.repository}/rulesets/${id}?includes_parents=false`,
    schema: RulesetReadingSchema,
  }).andThen(({ raw, ruleset: { bypass_actors, ...ruleset } }) =>
    bypass_actors === undefined
      ? err(
          newReadError(
            'permission_denied',
            'Ruleset keel を迂回できる人（bypass_actors）が応答にありません。Ruleset を編集できるアカウントで実行してください',
          ),
        )
      : ok({
          ...ruleset,
          bypass_actors,
          unknownFields: [
            ...findUnknownFields({
              container: newContainer('conditions'),
              raw: raw.conditions,
              parsed: ruleset.conditions,
            }),
            ...findUnknownFields({
              container: newContainer('rules'),
              raw: raw.rules,
              parsed: ruleset.rules,
            }),
          ],
        }),
  );

const readKeelRulesets = (
  context: RepositoryContext,
): ResultAsync<readonly KeelRuleset[], GitHubReadError> =>
  readRequired(context, {
    path: `repos/${context.repository}/rulesets?includes_parents=false&per_page=100`,
    pages: 'all',
    schema: RulesetListPagesSchema,
  }).andThen((pages) =>
    ResultAsync.combine(
      pages
        .flat()
        .filter(({ name }) => KeelRulesetNameSchema.safeParse(name).success)
        .map(({ id }) => readRuleset(context, id)),
    ),
  );

const newWorkflowContent = (bytes: Buffer): WorkflowContent =>
  WorkflowContentSchema.parse(bytes.toString('utf8'));

const decodeFile = (
  path: WorkflowPath,
  { content, size }: GitHubFile,
): Result<WorkflowContent, GitHubReadError> => {
  const bytes = Buffer.from(content, 'base64');
  return bytes.byteLength === size
    ? ok(newWorkflowContent(bytes))
    : err(newReadError('unverified', `GitHub の ${path} の中身が、大きさと合いません`));
};

const readWorkflow = (
  context: RepositoryContext,
  params: { readonly path: WorkflowPath; readonly sha: CommitSha },
): ResultAsync<DefaultBranchWorkflow, GitHubReadError> =>
  readOptional(context, {
    path: `repos/${context.repository}/contents/${params.path}?ref=${params.sha}`,
    schema: GitHubFileSchema,
  }).andThen(
    (response): Result<DefaultBranchWorkflow, GitHubReadError> =>
      response.kind === 'found'
        ? decodeFile(params.path, response.value).map((content) => ({
            kind: 'present',
            path: params.path,
            content,
          }))
        : ok({ kind: 'absent', path: params.path }),
  );

const readCheckRuns = (
  context: RepositoryContext,
  params: { readonly name: CheckContext; readonly sha: CommitSha },
): ResultAsync<readonly CheckRun[], GitHubReadError> =>
  encodePathPart(params.name)
    .asyncAndThen((name) =>
      readRequired(context, {
        path: `repos/${context.repository}/commits/${params.sha}/check-runs?check_name=${name}&filter=latest&per_page=100`,
        pages: 'all',
        schema: CheckRunPagesSchema,
      }),
    )
    .map((pages) => pages.flatMap(({ check_runs }) => check_runs));

export const readGitHubState = ({
  exec = runExec,
  cwd,
  repository: requestedRepository,
  workflowPaths,
  checkNames,
}: {
  readonly exec?: ExecRunner;
  readonly cwd: DirectoryPath;
  readonly repository: RepositoryName;
  readonly workflowPaths: readonly WorkflowPath[];
  readonly checkNames: readonly CheckContext[];
}): ResultAsync<GitHubState, GitHubReadError> =>
  readRepository({ exec, cwd, repository: requestedRepository }).andThen((repository) => {
    const context = { exec, cwd, repository: repository.full_name };
    return readHeadSha(context, repository).andThen((sha) =>
      ResultAsync.combine([
        okAsync(repository),
        readKeelRulesets(context),
        ResultAsync.combine(workflowPaths.map((path) => readWorkflow(context, { path, sha }))),
        ResultAsync.combine(checkNames.map((name) => readCheckRuns(context, { name, sha }))),
      ]).map(([, rulesets, workflows, checkRuns]) => ({
        repository,
        rulesets,
        workflows,
        checkRuns: checkRuns.flat(),
      })),
    );
  });
