import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { newInternalError, validateZodSchema } from '@keel/runtime';
import { err, Result, type ResultAsync } from 'neverthrow';
import { AUTH_ENV_NAMES } from './repo-github.ts';
import {
  type GitHubWriteCall,
  type GitHubWriteContext,
  type GitHubWriteError,
  type GitHubWriteErrorCode,
  GitHubWriteMessageSchema,
  type GitHubWritePath,
  GitHubWritePathSchema,
  type GitHubWriteRequest,
  GitHubWriteRequestSchema,
  GitHubWriteResponseSchema,
} from './repo-github-write.type.ts';
import { DESIRED_STATE } from './repo-plan.ts';
import { type CheckResult, type DirectoryPath, ExecParamsSchema } from './runner.type.ts';

const REQUEST_TIMEOUT_MS = 60_000;
const MAX_DETAIL_LENGTH = 500;
const PRIVATE_FILE_MODE = 0o600;
const COMMAND_NOT_FOUND_EXIT_CODE = 127;
const AUTHENTICATION_REQUIRED_EXIT_CODE = 4;
const REJECTED_STATUSES = ['400', '405', '409', '422'];

const newWriteError = (code: GitHubWriteErrorCode, message: string): GitHubWriteError => ({
  kind: 'GitHubWrite',
  code,
  message: GitHubWriteMessageSchema.parse(message),
});

const describeCause = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

export const parseGitHubWriteRequest = (
  raw: unknown,
): Result<GitHubWriteRequest, GitHubWriteError> =>
  validateZodSchema(GitHubWriteRequestSchema, raw).mapErr(() =>
    newWriteError('unverified', 'GitHub への書き込みとして扱えない呼び出しです'),
  );

const newWritePath = (path: string): GitHubWritePath => GitHubWritePathSchema.parse(path);

const newWriteCall = (request: GitHubWriteRequest): GitHubWriteCall => {
  const root = `repos/${request.repository}`;
  switch (request.kind) {
    case 'update_settings':
      return {
        method: 'PATCH',
        path: newWritePath(root),
        body: Object.fromEntries(
          request.fields.map((field) => [field, DESIRED_STATE.settings[field]]),
        ),
      };
    case 'create_ruleset':
      return {
        method: 'POST',
        path: newWritePath(`${root}/rulesets`),
        body: DESIRED_STATE.ruleset,
      };
    case 'replace_ruleset':
      return {
        method: 'PUT',
        path: newWritePath(`${root}/rulesets/${request.id}`),
        body: DESIRED_STATE.ruleset,
      };
  }
};

const newTempFileError = (cause: unknown): GitHubWriteError =>
  newWriteError(
    'unverified',
    `GitHub へ送る内容を一時ファイルに書けません: ${describeCause(cause)}`,
  );

const createBodyDirectory = Result.fromThrowable(
  (tempDir: DirectoryPath): string => mkdtempSync(join(tempDir, 'keel-repo-')),
  newTempFileError,
);

const writeBody = Result.fromThrowable((directory: string, body: object): string => {
  const path = join(directory, 'body.json');
  writeFileSync(path, JSON.stringify(body), { flag: 'wx', mode: PRIVATE_FILE_MODE });
  return path;
}, newTempFileError);

const removeDirectory = Result.fromThrowable(
  (path: string): void => {
    rmSync(path, { recursive: true, force: true });
  },
  (cause) => cause,
);

const classifyFailure = (
  { method, path }: GitHubWriteCall,
  { exitCode, stderr }: CheckResult,
): GitHubWriteError => {
  const status = /\(HTTP (\d{3})\)/.exec(stderr)?.[1] ?? '';
  const detail = stderr.slice(-MAX_DETAIL_LENGTH);
  if (exitCode === COMMAND_NOT_FOUND_EXIT_CODE) {
    return newWriteError('gh_unavailable', 'gh を実行できません。GitHub CLI を入れてください');
  }
  if (exitCode === AUTHENTICATION_REQUIRED_EXIT_CODE || status === '401') {
    return newWriteError(
      'gh_unauthenticated',
      'gh が GitHub に認証されていません。gh auth login を実行してください',
    );
  }
  if (status === '404' || (status === '403' && !/rate limit/i.test(stderr))) {
    return newWriteError(
      'permission_denied',
      `GitHub の ${path} が見つからないか、書く権限がありません。gh のアカウントが、リポジトリの管理者であることを確認してください`,
    );
  }
  return REJECTED_STATUSES.includes(status)
    ? newWriteError('write_rejected', `GitHub が ${method} ${path} を断りました: ${detail}`)
    : newWriteError(
        'unverified',
        `GitHub の ${method} ${path} が終わったか確かめられません (exit ${exitCode}): ${detail}`,
      );
};

const parseJson = Result.fromThrowable((text: string): unknown => JSON.parse(text), describeCause);

const interpretResult = (
  call: GitHubWriteCall,
  result: CheckResult,
): Result<void, GitHubWriteError> =>
  result.ok
    ? parseJson(result.stdout)
        .andThen((body) => validateZodSchema(GitHubWriteResponseSchema, body))
        .map(() => undefined)
        .mapErr(() =>
          newWriteError(
            'unverified',
            `GitHub の ${call.method} ${call.path} の応答を読み取れず、書き込めたか確かめられません`,
          ),
        )
    : err(classifyFailure(call, result));

const requestWrite = (
  { exec, cwd }: GitHubWriteContext,
  params: { readonly call: GitHubWriteCall; readonly bodyPath: string },
): ResultAsync<void, GitHubWriteError> =>
  validateZodSchema(ExecParamsSchema, {
    name: 'gh api',
    command: 'gh',
    args: [
      'api',
      '--hostname',
      'github.com',
      '--method',
      params.call.method,
      '--input',
      params.bodyPath,
      params.call.path,
    ],
    cwd,
    timeoutMs: REQUEST_TIMEOUT_MS,
    passEnv: AUTH_ENV_NAMES,
  })
    .mapErr(newInternalError)
    .asyncAndThen(exec)
    .mapErr(({ cause }) =>
      newWriteError('unverified', `gh api を実行できません: ${describeCause(cause)}`),
    )
    .andThen((result) => interpretResult(params.call, result));

export const writeGitHub = (
  context: GitHubWriteContext,
  request: GitHubWriteRequest,
): ResultAsync<void, GitHubWriteError> => {
  const call = newWriteCall(request);
  return createBodyDirectory(context.tempDir).asyncAndThen((directory) => {
    const removeBody = () => removeDirectory(directory);
    return writeBody(directory, call.body)
      .asyncAndThen((bodyPath) => requestWrite(context, { call, bodyPath }))
      .andTee(removeBody)
      .orTee(removeBody);
  });
};
