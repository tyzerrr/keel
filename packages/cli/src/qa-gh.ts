import { validateZodSchema } from '@keel/runtime';
import { err, ok, Result, type ResultAsync } from 'neverthrow';
import type { z } from 'zod';
import {
  type QaGhDeps,
  type QaGhIssue,
  type QaGhIssueCode,
  type QaGhRequest,
  type QaHttpStatus,
  QaHttpStatusSchema,
} from './qa-gh.type.ts';
import {
  type CheckResult,
  type ExecParamsInput,
  ExecParamsSchema,
  TimeoutMsSchema,
} from './runner.type.ts';

const DEFAULT_TIMEOUT_MS = TimeoutMsSchema.parse(60_000);

export const GITHUB_ENV_NAMES: readonly string[] = [
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'GH_ENTERPRISE_TOKEN',
  'GITHUB_ENTERPRISE_TOKEN',
  'GH_HOST',
  'GH_CONFIG_DIR',
  'XDG_CONFIG_HOME',
];

const CODE_BY_EXIT_CODE: ReadonlyMap<number, QaGhIssueCode> = new Map([
  [4, 'gh_unauthenticated'],
  [124, 'gh_timed_out'],
  [127, 'gh_unavailable'],
]);

const CODE_BY_TEXT: readonly (readonly [pattern: RegExp, code: QaGhIssueCode])[] = [
  [/^Unknown JSON field/m, 'gh_output_invalid'],
  [/rate limit|\bHTTP 429\b/i, 'gh_rate_limited'],
  [/\bHTTP 401\b/, 'gh_unauthenticated'],
  [/\bHTTP 403\b|Resource not accessible|scope may be required/, 'gh_permission_denied'],
  [/^release not found$|\bHTTP 404\b|Could not resolve to a Repository/m, 'gh_not_found'],
  [/\bdial tcp\b|error connecting to|check your internet connection/, 'gh_unreachable'],
];

const HTTP_STATUS_PATTERN = /\bHTTP (\d{3})\b/;

const GUIDANCE = {
  gh_unavailable: 'gh を実行できません。GitHub CLI を入れてください',
  gh_timed_out: '時間内に終わりませんでした。もう一度実行してください',
  gh_unreachable: 'GitHub につながりません。ネットワークを確認してください',
  gh_unauthenticated: '認証されていません。gh auth status で確認し、ログインし直してください',
  gh_rate_limited: 'GitHub の回数の制限に達しました。時間をおいて実行してください',
  gh_permission_denied: '権限が足りません。トークンの権限を確認してください',
  gh_not_found: '対象が見つからないか、見る権限か書く権限がありません',
  gh_failed: '失敗しました。同じコマンドを手で実行して、理由を確認してください',
  gh_output_invalid: '出力を解釈できません。gh の版を確認してください',
} as const satisfies Readonly<Record<QaGhIssueCode, string>>;

const readHttpStatus = (stderr: string): QaHttpStatus | null => {
  const parsed = QaHttpStatusSchema.safeParse(Number(HTTP_STATUS_PATTERN.exec(stderr)?.[1]));
  return parsed.success ? parsed.data : null;
};

const newIssue = (
  { command }: QaGhRequest,
  code: QaGhIssueCode,
  httpStatus: QaHttpStatus | null = null,
): QaGhIssue => ({ code, command, httpStatus });

const classifyFailure = (request: QaGhRequest, { exitCode, stderr }: CheckResult): QaGhIssue =>
  newIssue(
    request,
    CODE_BY_EXIT_CODE.get(exitCode) ??
      CODE_BY_TEXT.find(([pattern]) => pattern.test(stderr))?.[1] ??
      'gh_failed',
    readHttpStatus(stderr),
  );

const listArgs = (request: QaGhRequest): ExecParamsInput['args'] =>
  request.command === 'api' ? [request.endpoint] : request.args;

export const runQaGh = (request: QaGhRequest, { exec }: QaGhDeps): ResultAsync<string, QaGhIssue> =>
  validateZodSchema(ExecParamsSchema, {
    name: `gh ${request.command}`,
    command: 'env',
    args: ['GH_PAGER=cat', 'gh', ...request.command.split(' '), ...listArgs(request)],
    cwd: request.cwd,
    timeoutMs: request.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    passEnv: GITHUB_ENV_NAMES,
  })
    .mapErr(() => newIssue(request, 'gh_unavailable'))
    .asyncAndThen((params) => exec(params).mapErr(() => newIssue(request, 'gh_unavailable')))
    .andThen((result) => (result.ok ? ok(result.stdout) : err(classifyFailure(request, result))));

const parseJsonText = Result.fromThrowable(
  (text: string): unknown => JSON.parse(text),
  () => 'invalid_json' as const,
);

export const readQaGhJson = <T>(
  request: QaGhRequest & { readonly schema: z.ZodType<T, z.ZodTypeDef, unknown> },
  deps: QaGhDeps,
): ResultAsync<T, QaGhIssue> =>
  runQaGh(request, deps).andThen((text) =>
    parseJsonText(text)
      .andThen((raw) => validateZodSchema(request.schema, raw))
      .mapErr(() => newIssue(request, 'gh_output_invalid')),
  );

export const describeQaGhIssue = ({ code, command, httpStatus }: QaGhIssue): string =>
  `gh ${command}: ${GUIDANCE[code]}${httpStatus === null ? '' : `（HTTP ${httpStatus}）`}`;
