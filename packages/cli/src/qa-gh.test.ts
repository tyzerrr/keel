import { newInternalError } from '@keel/runtime';
import { errAsync, okAsync } from 'neverthrow';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import { describeQaGhIssue, GITHUB_ENV_NAMES, readQaGhJson, runQaGh } from './qa-gh.ts';
import {
  QaGhEndpointSchema,
  type QaGhIssue,
  QaGhIssueCodeSchema,
  type QaGhRequest,
} from './qa-gh.type.ts';
import {
  CheckResultSchema,
  DirectoryPathSchema,
  type ExecParams,
  type ExecRunner,
  TimeoutMsSchema,
} from './runner.type.ts';

const CWD = DirectoryPathSchema.parse('/repo');
const API = 'https://api.github.com/repos/example/app/releases';
const FAKE_TOKEN = 'ghp_FAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE';
const FAKE_HOME = '/Users/example-user';

type Output = {
  readonly exitCode?: number;
  readonly stdout?: string;
  readonly stderr?: string;
};

const createExec = (
  output: Output = {},
): { readonly exec: ExecRunner; readonly calls: ExecParams[] } => {
  const calls: ExecParams[] = [];
  const exitCode = output.exitCode ?? 0;
  return {
    calls,
    exec: (params) => {
      calls.push(params);
      return okAsync(
        CheckResultSchema.parse({
          status: exitCode === 0 ? 'passed' : 'failed',
          ok: exitCode === 0,
          name: params.name,
          durationMs: 1,
          exitCode,
          stdout: output.stdout ?? '',
          stderr: output.stderr ?? '',
        }),
      );
    },
  };
};

const runWith = async (output: Output) =>
  runQaGh({ cwd: CWD, command: 'release view', args: [] }, createExec(output));

const failWith = async (stderr: string, exitCode = 1): Promise<QaGhIssue> =>
  (await runWith({ exitCode, stderr }))._unsafeUnwrapErr();

describe('runQaGh', () => {
  it('ページャを切った gh を、GitHub の環境変数だけを足して呼び、標準出力を返す', async () => {
    const { exec, calls } = createExec({ stdout: 'done' });

    const result = await runQaGh(
      { cwd: CWD, command: 'release view', args: ['v1', '--json', 'assets'] },
      { exec },
    );

    expect(result._unsafeUnwrap()).toBe('done');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      name: 'gh release view',
      command: 'env',
      args: ['GH_PAGER=cat', 'gh', 'release', 'view', 'v1', '--json', 'assets'],
      cwd: CWD,
      timeoutMs: 60_000,
      passEnv: GITHUB_ENV_NAMES,
    });
    expect(GITHUB_ENV_NAMES).toEqual([
      'GH_TOKEN',
      'GITHUB_TOKEN',
      'GH_ENTERPRISE_TOKEN',
      'GITHUB_ENTERPRISE_TOKEN',
      'GH_HOST',
      'GH_CONFIG_DIR',
      'XDG_CONFIG_HOME',
    ]);
  });

  it('制限時間を指定できる', async () => {
    const { exec, calls } = createExec();
    await runQaGh(
      {
        cwd: CWD,
        command: 'release view',
        args: [],
        timeoutMs: TimeoutMsSchema.parse(600_000),
      },
      { exec },
    );
    expect(calls[0]?.timeoutMs).toBe(600_000);
  });

  it('api は、エンドポイント 1 つだけを渡して呼ぶ', async () => {
    const { exec, calls } = createExec();
    const endpoint = QaGhEndpointSchema.parse('repos/example/app/immutable-releases');
    await runQaGh({ cwd: CWD, command: 'api', endpoint }, { exec });

    expect(calls[0]?.args).toEqual(['GH_PAGER=cat', 'gh', 'api', endpoint]);
    expectTypeOf<Extract<QaGhRequest, { command: 'api' }>>().not.toHaveProperty('args');
  });

  it.each([
    'repos/example/app/immutable-releases',
    'repos/example/.github/contents/keel.config.json',
  ])('%j は api のエンドポイントになる', (endpoint) => {
    expect(QaGhEndpointSchema.safeParse(endpoint).success).toBe(true);
  });

  it.each([
    '',
    '-X',
    '--method=DELETE',
    'user',
    '/repos/example/app/releases',
    'repos/example/app',
    'repos/example/app/',
    'repos/example/app/releases?per_page=1',
    'repos/example/app/releases -X DELETE',
    'repos/example/app/releases\n',
    'repos/example/app/../other/releases',
    'repos/example/../releases',
    'repos/example/./releases',
    'repos/example/../other/app/releases',
    'repos/example/app?x=1/releases',
    'repos/example/a b/releases',
    'repos/example/app/{owner}',
    'repos/-X/app/releases',
    'repos/.x/app/releases',
    'repos/_x/app/releases',
    'repos//app/releases',
    'repos/example//releases',
    'repos/example/app//releases',
    'repos/example/app/-X',
    'repos/example/app/.hidden',
    'repos/ex%2Fa/app/releases',
    'repos/ex a/app/releases',
    'repos/example/%2e%2e/releases',
    'repos/example/app/%2e%2e/releases',
    'repos/example/app/releases#x',
    'repos/example/app/releases&x',
    'repos/example/app/releases/',
    'repos/example/app/releases{owner}',
    'repos/example/app/releases ',
    ' repos/example/app/releases',
    'x\nrepos/example/app/releases',
    'repos/example/app/releases\nx',
    'Repos/example/app/releases',
    'https://example.com/repos/example/app/releases',
  ])('%j は api のエンドポイントにならない', (endpoint) => {
    expect(QaGhEndpointSchema.safeParse(endpoint).success).toBe(false);
  });

  it('プロセスを起動できなければ gh_unavailable', async () => {
    const result = await runQaGh(
      { cwd: CWD, command: 'release view', args: [] },
      { exec: () => errAsync(newInternalError('spawn failed')) },
    );
    expect(result._unsafeUnwrapErr()).toEqual({
      code: 'gh_unavailable',
      command: 'release view',
      httpStatus: null,
    });
  });
});

describe('gh の失敗の種類', () => {
  it.each([
    ['gh が無い', 127, 'env: gh: No such file or directory', 'gh_unavailable', null],
    ['時間切れ', 124, 'Process timed out after 60000ms', 'gh_timed_out', null],
    [
      '未ログイン（終了コード 4）',
      4,
      'To get started with GitHub CLI, please run:  gh auth login',
      'gh_unauthenticated',
      null,
    ],
    [
      '認証切れ',
      1,
      `HTTP 401: Bad credentials (${API}/tags/v1)\nTry authenticating with:  gh auth login -h github.com`,
      'gh_unauthenticated',
      401,
    ],
    [
      '回数の制限（403）',
      1,
      `HTTP 403: API rate limit exceeded for user ID 1. (${API}/tags/v1)`,
      'gh_rate_limited',
      403,
    ],
    [
      '短い時間の制限（403）',
      1,
      `HTTP 403: You have exceeded a secondary rate limit. (${API})`,
      'gh_rate_limited',
      403,
    ],
    ['回数の制限（429）', 1, `HTTP 429: Too Many Requests (${API})`, 'gh_rate_limited', 429],
    [
      '回数の制限（GraphQL）',
      1,
      'GraphQL: API rate limit already exceeded for user ID 1.',
      'gh_rate_limited',
      null,
    ],
    [
      '権限不足（403）',
      1,
      `HTTP 403: Resource not accessible by personal access token (${API})`,
      'gh_permission_denied',
      403,
    ],
    [
      '権限不足（GraphQL）',
      1,
      'GraphQL: Resource not accessible by personal access token (repository.release)',
      'gh_permission_denied',
      null,
    ],
    [
      '必要なスコープが無い',
      1,
      '! Failed to create release, "workflow" scope may be required.\nTo request it, run:\ngh auth refresh -h github.com -s workflow',
      'gh_permission_denied',
      null,
    ],
    ['Release が無い', 1, 'release not found', 'gh_not_found', null],
    [
      'Release が無い（前の行に警告がある）',
      1,
      'warning: x\nrelease not found',
      'gh_not_found',
      null,
    ],
    ['時間切れの前に 404 が出ていた', 124, `HTTP 404: Not Found (${API})`, 'gh_timed_out', 404],
    ['未ログインで 403 が出ていた', 4, `HTTP 403: Forbidden (${API})`, 'gh_unauthenticated', 403],
    ['回数の制限（大文字で始まる）', 1, 'HTTP 403: Rate limit exceeded', 'gh_rate_limited', 403],
    [
      'つながらない（接続の確認の案内だけ）',
      1,
      'check your internet connection or https://githubstatus.com',
      'gh_unreachable',
      null,
    ],
    ['見つからない（404）', 1, `HTTP 404: Not Found (${API})`, 'gh_not_found', 404],
    ['見つからない（gh api の書き方）', 1, 'gh: Not Found (HTTP 404)', 'gh_not_found', 404],
    [
      'リポジトリが無い',
      1,
      "GraphQL: Could not resolve to a Repository with the name 'example/app'. (repository)",
      'gh_not_found',
      null,
    ],
    [
      'つながらない',
      1,
      `Get "${API}/tags/v1": proxyconnect tcp: dial tcp 127.0.0.1:9: connect: connection refused`,
      'gh_unreachable',
      null,
    ],
    [
      'つながらない（gh の案内）',
      1,
      'error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com',
      'gh_unreachable',
      null,
    ],
    [
      '求めた項目を知らない古い gh',
      1,
      'Unknown JSON field: "isImmutable"\nAvailable fields:\n  apiUrl',
      'gh_output_invalid',
      null,
    ],
    ['権限不足（403 だけ）', 1, `HTTP 403: Forbidden (${API})`, 'gh_permission_denied', 403],
    [
      'つながらない（接続の失敗の文だけ）',
      1,
      'error connecting to api.github.com',
      'gh_unreachable',
      null,
    ],
    ['別の文の中の release not found', 1, 'HTTP 500: release not found in cache', 'gh_failed', 500],
    ['行の途中の Unknown JSON field', 1, 'error: Unknown JSON field: "x"', 'gh_failed', null],
    ['範囲の外の HTTP の番号', 1, 'HTTP 999: unknown', 'gh_failed', null],
    ['行の途中の release not found', 1, 'error: release not found', 'gh_failed', null],
    ['release not found で始まる別の文', 1, 'release not found in cache', 'gh_failed', null],
    ['100 より小さい HTTP の番号', 1, 'HTTP 099: unknown', 'gh_failed', null],
    ['いちばん小さい HTTP の番号', 1, 'HTTP 100: unknown', 'gh_failed', 100],
    ['いちばん大きい HTTP の番号', 1, 'HTTP 599: unknown', 'gh_failed', 599],
    ['599 より大きい HTTP の番号', 1, 'HTTP 600: unknown', 'gh_failed', null],
    [
      '求めた項目を知らない（前の行に警告がある）',
      1,
      'warning: x\nUnknown JSON field: "isImmutable"',
      'gh_output_invalid',
      null,
    ],
    ['そのほか', 1, `HTTP 422: Validation Failed (${API})`, 'gh_failed', 422],
    ['説明の無い失敗', 1, '', 'gh_failed', null],
  ])('%s', async (_name, exitCode, stderr, code, httpStatus) => {
    expect(await failWith(stderr, exitCode)).toEqual({ code, command: 'release view', httpStatus });
  });

  it.each([
    ...[401, 403, 404, 429].flatMap((status) => [`XHTTP ${status}: x`, `HTTP ${status}0: x`]),
    'HTTP 0404: x',
    'redial tcp: x',
    'dial tcpx: x',
  ])('語の途中の %j は、種類の手がかりにしない', async (stderr) => {
    expect(await failWith(stderr)).toMatchObject({ code: 'gh_failed', httpStatus: null });
  });

  it.each([
    'unknown json field: "x"',
    'http 401: x',
    'http 403: x',
    'http 404: x',
    'resource not accessible',
    'Scope may be required',
    'Release not found',
    'could not resolve to a repository',
    'Dial tcp: x',
    'Error connecting to api.github.com',
    'Check your internet connection',
  ])('大文字と小文字が違う %j は、種類の手がかりにしない', async (stderr) => {
    expect(await failWith(stderr)).toMatchObject({ code: 'gh_failed', httpStatus: null });
  });

  it.each([
    'Unknown field: "x"',
    'Unknown JSON value: "x"',
    ' Unknown JSON field: "x"',
    'ratelimit',
    'rate  limit',
    'request limit',
    'not accessible',
    'Resource not found',
    'may be required',
    'scope is required',
    'tag not found',
    'not found',
    ' release not found',
    'release not found ',
    'release not found.',
    'release  not found',
    'Could not resolve host: api.github.com',
    'Could not resolve to a User',
    'dial udp: x',
    'error connecting',
    'connecting to api.github.com',
    'your internet connection',
    'check your connection',
    ...[401, 403, 404, 429].flatMap((status) => [
      `HTTP${status}: x`,
      `HTTPS ${status}: x`,
      `HTTP  ${status}: x`,
      `HTTP/${status}: x`,
      `status ${status}`,
    ]),
  ])('似ているだけの %j は、種類の手がかりにしない', async (stderr) => {
    expect(await failWith(stderr)).toMatchObject({ code: 'gh_failed', httpStatus: null });
  });

  it.each([400, 402, 405, 409, 410, 428, 430, 500, 503])(
    'HTTP %i は、近い番号の種類に含めない',
    async (status) => {
      expect(await failWith(`HTTP ${status}: x`)).toMatchObject({
        code: 'gh_failed',
        httpStatus: status,
      });
    },
  );

  it.each([2, 3, 5, 125, 126, 128, 130])(
    '終了コード %i だけでは、種類を決めない',
    async (exitCode) => {
      expect((await failWith('', exitCode)).code).toBe('gh_failed');
    },
  );

  it.each([
    ['Unknown JSON field: "rate limit"', 'gh_output_invalid'],
    ['HTTP 401: API rate limit exceeded', 'gh_rate_limited'],
    ['HTTP 401: Resource not accessible', 'gh_unauthenticated'],
    ['HTTP 404: Resource not accessible', 'gh_permission_denied'],
    ['HTTP 404: error connecting to api.github.com', 'gh_not_found'],
  ])('2 つの種類に当たる %j は、先に見る種類にする', async (stderr, code) => {
    expect((await failWith(stderr)).code).toBe(code);
  });
});

describe('readQaGhJson', () => {
  const schema = z.object({ visibility: z.string() });
  const readWith = async (output: Output) =>
    readQaGhJson({ cwd: CWD, command: 'repo view', args: [], schema }, createExec(output));

  it('検証した値を返す', async () => {
    expect((await readWith({ stdout: '{"visibility":"PRIVATE"}' }))._unsafeUnwrap()).toEqual({
      visibility: 'PRIVATE',
    });
  });

  it.each(['', 'not json', '{}', '{"visibility":1}'])(
    '読めない出力 %j は gh_output_invalid',
    async (stdout) => {
      expect((await readWith({ stdout }))._unsafeUnwrapErr()).toEqual({
        code: 'gh_output_invalid',
        command: 'repo view',
        httpStatus: null,
      });
    },
  );

  it('gh の失敗は、そのまま返す', async () => {
    expect((await readWith({ exitCode: 4 }))._unsafeUnwrapErr().code).toBe('gh_unauthenticated');
  });
});

describe('失敗の文面', () => {
  it('どの種類にも、違う文面がある', () => {
    const messages = QaGhIssueCodeSchema.options.map((code) =>
      describeQaGhIssue({ code, command: 'release upload', httpStatus: null }),
    );
    expect(new Set(messages).size).toBe(QaGhIssueCodeSchema.options.length);
    messages.forEach((message) => {
      expect(message).toContain('gh release upload');
    });
  });

  it.each([
    ['gh_unavailable', 'GitHub CLI を入れて'],
    ['gh_timed_out', '時間内に終わりません'],
    ['gh_unreachable', 'ネットワークを確認'],
    ['gh_unauthenticated', 'ログインし直して'],
    ['gh_rate_limited', '時間をおいて'],
    ['gh_permission_denied', 'トークンの権限を確認'],
    ['gh_not_found', '対象が見つからない'],
    ['gh_failed', '同じコマンドを手で実行'],
    ['gh_output_invalid', '出力を解釈できません'],
  ] as const)('%s の文面は「%s」と案内する', (code, guidance) => {
    expect(describeQaGhIssue({ code, command: 'api', httpStatus: null })).toContain(guidance);
  });

  it('HTTP の番号があれば書く', async () => {
    expect(describeQaGhIssue(await failWith(`HTTP 422: Validation Failed (${API})`))).toContain(
      'HTTP 422',
    );
  });

  it('gh の出力にあるトークン・ホームのパス・URL を、失敗の値にも文面にも残さない', async () => {
    const issue = await failWith(
      `HTTP 500: ${FAKE_TOKEN} ${FAKE_HOME}/.config/gh (https://x:${FAKE_TOKEN}@example.com)`,
    );
    const text = `${JSON.stringify(issue)}${describeQaGhIssue(issue)}`;
    [FAKE_TOKEN, FAKE_HOME, 'example.com'].forEach((secret) => {
      expect(text).not.toContain(secret);
    });
    expect(issue.code).toBe('gh_failed');
  });
});
