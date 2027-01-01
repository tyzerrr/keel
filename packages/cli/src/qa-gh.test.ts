import { newInternalError } from '@keel/runtime';
import { errAsync, okAsync } from 'neverthrow';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import { describeQaGhIssue, GITHUB_ENV_NAMES, readQaGhJson, runQaGh } from './qa-gh.ts';
import {
  QaGhCommandSchema,
  type QaGhEndpoint,
  QaGhEndpointSchema,
  type QaGhIssue,
  QaGhIssueCodeSchema,
  type QaGhRequest,
  type QaHttpStatus,
  QaHttpStatusSchema,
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

describe('gh のコマンドと失敗の種類', () => {
  it('使えるコマンドは、読むだけの 3 つと、Release への書き込みの 2 つだけ', () => {
    expect(QaGhCommandSchema.options).toEqual([
      'api',
      'repo view',
      'release view',
      'release create',
      'release upload',
    ]);
  });

  it('失敗の種類は、案内のある 9 つだけ', () => {
    expect(QaGhIssueCodeSchema.options).toEqual([
      'gh_unavailable',
      'gh_timed_out',
      'gh_unreachable',
      'gh_unauthenticated',
      'gh_rate_limited',
      'gh_permission_denied',
      'gh_not_found',
      'gh_failed',
      'gh_output_invalid',
    ]);
  });

  it('HTTP の番号は、100 から 599 までの整数だけ', () => {
    const accepted = [99, 100, 404.5, 599, 600].filter(
      (value) => QaHttpStatusSchema.safeParse(value).success,
    );
    expect(accepted).toEqual([100, 599]);
  });

  it('検証していない文字列や数を、エンドポイントや HTTP の番号として渡せない', () => {
    expectTypeOf<string>().not.toExtend<QaGhEndpoint>();
    expectTypeOf<number>().not.toExtend<QaHttpStatus>();
  });
});

describe('runQaGh', () => {
  it('ページャを切った gh を、GitHub の環境変数だけを足して呼び、標準出力を返す', async () => {
    const { exec, calls } = createExec({ stdout: 'done' });

    const result = await runQaGh(
      { cwd: CWD, command: 'release view', args: ['v1', '--json', 'assets'] },
      { exec },
    );

    expect(result._unsafeUnwrap()).toBe('done');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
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

  it.each(['repo view', 'release view', 'release create', 'release upload'] as const)(
    '%s を 2 語の引数にし、残りの引数を変えずに渡す',
    async (command) => {
      const { exec, calls } = createExec({ exitCode: 1 });
      const args = [' a b ', '', '--json', 'x,y', '--json'];
      const result = await runQaGh({ cwd: CWD, command, args }, { exec });

      expect(calls.map((call) => [call.name, ...call.args])).toEqual([
        [`gh ${command}`, 'GH_PAGER=cat', 'gh', ...command.split(' '), ...args],
      ]);
      expect(result._unsafeUnwrapErr().command).toBe(command);
    },
  );

  it('終了コードが 0 なら、標準エラー出力に何があっても成功とし、標準出力をそのまま返す', async () => {
    const result = await runWith({ stdout: ' a\n\nb ', stderr: 'HTTP 401: x\nrelease not found' });
    expect(result._unsafeUnwrap()).toBe(' a\n\nb ');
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
    'repos/0/_/0',
    'repos/a.b_c-/.../a../b--/c__/d/e/f/g/h',
    `repos/example/app${'/a'.repeat(100)}`,
    `repos/${'a'.repeat(300)}/${'b'.repeat(300)}/${'c'.repeat(300)}`,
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
    'repo/example/app/releases',
    'xrepos/example/app/releases',
    'reposx/example/app/releases',
    'orgs/example/app/releases',
    'repos',
    'repos/',
    'repos/example',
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

  const DIGITS = '0123456789';
  const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

  it.each([
    ['持ち主の先頭', '', 'repos/', 'xample/app/releases'],
    ['持ち主の途中', '._-/', 'repos/ex', 'mple/app/releases'],
    ['持ち主の終わり', '._-', 'repos/exampl', '/app/releases'],
    ['リポジトリ名の先頭', '._-', 'repos/example/', 'pp/releases'],
    ['リポジトリ名の途中', '._-/', 'repos/example/a', 'p/releases'],
    ['リポジトリ名の終わり', '._-', 'repos/example/ap', '/releases'],
    ['パスの先頭', '_', 'repos/example/app/', 'eleases'],
    ['パスの途中', '._-/', 'repos/example/app/rel', 'ases'],
    ['パスの終わり', '._-', 'repos/example/app/release', ''],
    ['2 つ目のパスの先頭', '_', 'repos/example/app/releases/', 'ags'],
    ['2 つ目のパスの途中', '._-/', 'repos/example/app/releases/t', 'gs'],
    ['2 つ目のパスの終わり', '._-', 'repos/example/app/releases/tag', ''],
  ])('%s に使える記号は %j だけ', (_name, symbols, before, after) => {
    const chars = [
      ...Array.from({ length: 0x300 }, (_, code) => String.fromCharCode(code)),
      ...'\u2024\u2028\u2029\u2215\u212a\uff0e\uff0f\uff41',
    ];
    const accepted = chars.filter(
      (char) => QaGhEndpointSchema.safeParse(`${before}${char}${after}`).success,
    );
    expect(accepted.toSorted()).toEqual([...DIGITS, ...LETTERS, ...symbols].toSorted());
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

  it.each([
    ['', 'gh_failed', null],
    ['HTTP 404: x', 'gh_not_found', 404],
  ])(
    '終了コードで種類が決まるのは 4・124・127 だけで、ほかは文面 %j で決める',
    async (stderr, code, httpStatus) => {
      const exitCodes = Array.from({ length: 300 }, (_, index) => index + 1);
      const byExitCode = new Map([
        [4, 'gh_unauthenticated'],
        [124, 'gh_timed_out'],
        [127, 'gh_unavailable'],
      ]);
      const issues = await Promise.all(exitCodes.map((exitCode) => failWith(stderr, exitCode)));
      expect(issues).toEqual(
        exitCodes.map((exitCode) => ({
          code: byExitCode.get(exitCode) ?? code,
          command: 'release view',
          httpStatus,
        })),
      );
    },
  );

  it('HTTP の番号は 100 から 599 までをそのまま返し、種類が決まるのは 401・403・404・429 だけ', async () => {
    const statuses = Array.from({ length: 1000 }, (_, status) => status);
    const byStatus = new Map([
      [401, 'gh_unauthenticated'],
      [403, 'gh_permission_denied'],
      [404, 'gh_not_found'],
      [429, 'gh_rate_limited'],
    ]);
    const issues = await Promise.all(
      statuses.map((status) => failWith(`HTTP ${String(status).padStart(3, '0')}: x`)),
    );
    expect(issues).toEqual(
      statuses.map((status) => ({
        code: byStatus.get(status) ?? 'gh_failed',
        command: 'release view',
        httpStatus: status >= 100 && status <= 599 ? status : null,
      })),
    );
  });

  it('HTTP の番号が 2 つあれば、先に書いてあるほうを返す', async () => {
    expect((await failWith('HTTP 422: x\nHTTP 500: y')).httpStatus).toBe(422);
    expect((await failWith('HTTP 500: x (HTTP 422)')).httpStatus).toBe(500);
  });

  it.each(['4', '42', '4220', '4xx', '4-2', '4 2', '1e2', '0x1'])(
    '3 桁の数字でない %j は HTTP の番号と読まず、後ろの番号を探す',
    async (value) => {
      expect((await failWith(`HTTP ${value}: x`)).httpStatus).toBeNull();
      expect((await failWith(`HTTP ${value}: x\nHTTP 422: y`)).httpStatus).toBe(422);
    },
  );

  const CLUES = [
    ['Unknown JSON field: "x"', 'gh_output_invalid'],
    ['API rate limit exceeded', 'gh_rate_limited'],
    ['HTTP 429: x', 'gh_rate_limited'],
    ['HTTP 401: x', 'gh_unauthenticated'],
    ['HTTP 403: x', 'gh_permission_denied'],
    ['Resource not accessible by integration', 'gh_permission_denied'],
    ['scope may be required', 'gh_permission_denied'],
    ['release not found', 'gh_not_found'],
    ['HTTP 404: x', 'gh_not_found'],
    ['Could not resolve to a Repository', 'gh_not_found'],
    ['dial tcp: x', 'gh_unreachable'],
    ['error connecting to api.github.com', 'gh_unreachable'],
    ['check your internet connection', 'gh_unreachable'],
  ] as const;

  it.each(CLUES)('%j は、長い出力のどの行にあっても %s と読む', async (clue, code) => {
    const noise = Array.from({ length: 500 }, (_, index) => `notice ${index}`).join('\n');
    const issues = await Promise.all(
      [`${noise}\n${clue}`, `${noise}\n${clue}\n${noise}`, `${clue}\n${noise}`].map((stderr) =>
        failWith(stderr),
      ),
    );
    expect(issues.map((issue) => issue.code)).toEqual([code, code, code]);
  });

  it('2 つの手がかりがあれば、書いてある順番によらず、先に見る種類にする', async () => {
    const pairs = CLUES.flatMap(([first, code], index) =>
      CLUES.slice(index).flatMap(([second]) => [
        { stderr: `${first}\n${second}`, code },
        { stderr: `${second}\n${first}`, code },
      ]),
    );
    const issues = await Promise.all(pairs.map(({ stderr }) => failWith(stderr)));
    expect(issues.map(({ code }, index) => ({ stderr: pairs[index]?.stderr, code }))).toEqual(
      pairs,
    );
  });

  it.each(CLUES)('失敗したときの標準出力の %j は、種類の手がかりにしない', async (stdout) => {
    expect((await runWith({ exitCode: 1, stdout }))._unsafeUnwrapErr()).toEqual({
      code: 'gh_failed',
      command: 'release view',
      httpStatus: null,
    });
  });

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

  it('整形や前後の空白のある JSON も読み、スキーマが返した値を返す', async () => {
    const result = await readQaGhJson(
      {
        cwd: CWD,
        command: 'repo view',
        args: [],
        schema: z.object({ visibility: z.string().toLowerCase(), size: z.number().default(3) }),
      },
      createExec({
        stdout: '\n{\n  "visibility": "PRIVATE",\n  "other": 1\n}\n',
        stderr: 'warning',
      }),
    );
    expect(result._unsafeUnwrap()).toEqual({ visibility: 'private', size: 3 });
  });

  it('標準出力が読めなければ、標準エラー出力に JSON があっても読まない', async () => {
    const result = await readWith({ stdout: '', stderr: '{"visibility":"PRIVATE"}' });
    expect(result._unsafeUnwrapErr().code).toBe('gh_output_invalid');
  });

  it('失敗したときは、標準出力の JSON が読めても成功にしない', async () => {
    const result = await readWith({
      exitCode: 1,
      stdout: '{"visibility":"PRIVATE"}',
      stderr: 'HTTP 404: x',
    });
    expect(result._unsafeUnwrapErr()).toEqual({
      code: 'gh_not_found',
      command: 'repo view',
      httpStatus: 404,
    });
  });

  it.each([
    '',
    'not json',
    '{}',
    '{"visibility":1}',
    'null',
    '[{"visibility":"PRIVATE"}]',
    'notice\n{"visibility":"PRIVATE"}',
    '{"visibility":"PRIVATE"}\nnotice',
    '{"visibility":"PUBLIC"}\n{"visibility":"PRIVATE"}',
    '{"visibility":"PRIVATE"',
    '\u00a0{"visibility":"PRIVATE"}',
  ])('読めない出力 %j は gh_output_invalid', async (stdout) => {
    expect((await readWith({ stdout }))._unsafeUnwrapErr()).toEqual({
      code: 'gh_output_invalid',
      command: 'repo view',
      httpStatus: null,
    });
  });

  it('何でも受けるスキーマでも、空の出力は失敗にし、null は null のまま渡す', async () => {
    const readAny = async (stdout: string) =>
      readQaGhJson(
        { cwd: CWD, command: 'repo view', args: [], schema: z.unknown() },
        createExec({ stdout }),
      );
    expect((await readAny(''))._unsafeUnwrapErr().code).toBe('gh_output_invalid');
    expect((await readAny('null'))._unsafeUnwrap()).toBeNull();
  });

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
    ['gh_unavailable', 'gh を実行できません。GitHub CLI を入れてください'],
    ['gh_timed_out', '時間内に終わりませんでした。もう一度実行してください'],
    ['gh_unreachable', 'GitHub につながりません。ネットワークを確認してください'],
    ['gh_unauthenticated', '認証されていません。gh auth status で確認し、ログインし直してください'],
    ['gh_rate_limited', 'GitHub の回数の制限に達しました。時間をおいて実行してください'],
    ['gh_permission_denied', '権限が足りません。トークンの権限を確認してください'],
    ['gh_not_found', '対象が見つからないか、見る権限か書く権限がありません'],
    ['gh_failed', '失敗しました。同じコマンドを手で実行して、理由を確認してください'],
    ['gh_output_invalid', '出力を解釈できません。gh の版を確認してください'],
  ] as const)('%s の文面は「%s」', (code, guidance) => {
    expect(describeQaGhIssue({ code, command: 'api', httpStatus: null })).toBe(
      `gh api: ${guidance}`,
    );
  });

  it('コマンド・案内・HTTP の番号を、この順で書く', () => {
    const httpStatus = QaHttpStatusSchema.parse(422);
    expect(describeQaGhIssue({ code: 'gh_unreachable', command: 'api', httpStatus: null })).toBe(
      'gh api: GitHub につながりません。ネットワークを確認してください',
    );
    expect(describeQaGhIssue({ code: 'gh_unreachable', command: 'api', httpStatus })).toBe(
      'gh api: GitHub につながりません。ネットワークを確認してください（HTTP 422）',
    );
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
