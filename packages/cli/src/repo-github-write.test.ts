import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newInternalError } from '@keel/runtime';
import { errAsync, ok, okAsync } from 'neverthrow';
import { afterAll, beforeAll, describe, expect, expectTypeOf, it } from 'vitest';
import { parseGitHubWriteRequest, writeGitHub } from './repo-github-write.ts';
import type { GitHubWriteRequest } from './repo-github-write.type.ts';
import { DESIRED_STATE } from './repo-plan.ts';
import {
  CheckResultSchema,
  DirectoryPathSchema,
  type ExecParams,
  type ExecRunner,
} from './runner.type.ts';

type GhReply = {
  readonly exitCode?: number;
  readonly stdout?: string;
  readonly stderr?: string;
};

const TEMP_DIR = join(tmpdir(), `keel-repo-write-test-${randomUUID()}`);

beforeAll(() => {
  mkdirSync(TEMP_DIR, { mode: 0o700 });
});

afterAll(() => {
  rmSync(TEMP_DIR, { recursive: true, force: true });
});

const REPOSITORY = 'example-org/example-app';
const SUCCESS: GhReply = { stdout: JSON.stringify({ id: 101 }) };

const REQUESTS = [
  {
    raw: { kind: 'update_settings', repository: REPOSITORY, fields: ['allow_auto_merge'] },
    method: 'PATCH',
    path: 'repos/example-org/example-app',
    body: { allow_auto_merge: true },
  },
  {
    raw: { kind: 'create_ruleset', repository: REPOSITORY },
    method: 'POST',
    path: 'repos/example-org/example-app/rulesets',
    body: DESIRED_STATE.ruleset,
  },
  {
    raw: { kind: 'replace_ruleset', repository: REPOSITORY, id: 101 },
    method: 'PUT',
    path: 'repos/example-org/example-app/rulesets/101',
    body: DESIRED_STATE.ruleset,
  },
];

const readBodyPath = ({ args }: ExecParams): string =>
  args.find((_, index) => args[index - 1] === '--input') ?? '';

const createGh = (reply: GhReply) => {
  const calls: {
    readonly params: ExecParams;
    readonly bodyPath: string;
    readonly body: unknown;
    readonly mode: number;
  }[] = [];
  const exec: ExecRunner = (params) => {
    const bodyPath = readBodyPath(params);
    calls.push({
      params,
      bodyPath,
      body: JSON.parse(readFileSync(bodyPath, 'utf8')),
      mode: statSync(bodyPath).mode % 0o1000,
    });
    const exitCode = reply.exitCode ?? 0;
    return okAsync(
      CheckResultSchema.parse({
        status: exitCode === 0 ? 'passed' : 'failed',
        ok: exitCode === 0,
        name: params.name,
        durationMs: 1,
        exitCode,
        stdout: reply.stdout ?? '',
        stderr: reply.stderr ?? '',
      }),
    );
  };
  return { calls, exec };
};

const write = async (raw: unknown, exec: ExecRunner) =>
  writeGitHub(
    {
      exec,
      cwd: DirectoryPathSchema.parse('/work/example-app'),
      tempDir: DirectoryPathSchema.parse(TEMP_DIR),
    },
    parseGitHubWriteRequest(raw)._unsafeUnwrap(),
  );

const newHttpFailure = (status: number, message: string): GhReply => ({
  exitCode: 1,
  stdout: JSON.stringify({ message, status: String(status) }),
  stderr: `gh: ${message} (HTTP ${status})`,
});

describe('writeGitHub', () => {
  it.each(REQUESTS)(
    '$raw.kind は、$method $path へ、決めた本文を送る',
    async ({ raw, method, path, body }) => {
      const { calls, exec } = createGh(SUCCESS);
      const result = await write(raw, exec);

      expect(result).toEqual(ok(undefined));
      expect(calls).toHaveLength(1);
      expect(calls[0]?.params).toMatchObject({
        command: 'gh',
        args: [
          'api',
          '--hostname',
          'github.com',
          '--method',
          method,
          '--input',
          calls[0]?.bodyPath,
          path,
        ],
        passEnv: ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_CONFIG_DIR', 'XDG_CONFIG_HOME'],
      });
      expect(calls[0]?.body).toEqual(body);
    },
  );

  it('Ruleset の本文に、守りの全部を入れる', async () => {
    const { calls, exec } = createGh(SUCCESS);
    await write({ kind: 'replace_ruleset', repository: REPOSITORY, id: 101 }, exec);

    expect(calls[0]?.body).toEqual({
      name: 'keel',
      target: 'branch',
      enforcement: 'active',
      bypass_actors: [],
      conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] } },
      rules: [
        { type: 'deletion' },
        { type: 'non_fast_forward' },
        {
          type: 'pull_request',
          parameters: {
            allowed_merge_methods: ['merge'],
            dismiss_stale_reviews_on_push: false,
            require_code_owner_review: false,
            require_last_push_approval: false,
            required_approving_review_count: 0,
            required_review_thread_resolution: false,
          },
        },
        {
          type: 'required_status_checks',
          parameters: {
            required_status_checks: [{ context: 'Keel Verify', integration_id: 15_368 }],
            strict_required_status_checks_policy: false,
          },
        },
      ],
    });
  });

  it('設定の本文には、渡した項目だけを入れる', async () => {
    const { calls, exec } = createGh(SUCCESS);
    const fields = ['allow_merge_commit', 'delete_branch_on_merge'];
    await write({ kind: 'update_settings', repository: REPOSITORY, fields }, exec);

    expect(calls[0]?.body).toEqual({ allow_merge_commit: true, delete_branch_on_merge: true });
  });

  it('本文のファイルは、作った本人だけが読める', async () => {
    const { calls, exec } = createGh(SUCCESS);
    await write(REQUESTS[1]?.raw, exec);

    expect(calls[0]?.mode).toBe(0o600);
  });

  it.each([
    { title: '成功', reply: SUCCESS },
    { title: 'GitHub が断った', reply: newHttpFailure(422, 'Validation Failed') },
    { title: 'JSON ではない応答', reply: { stdout: 'text' } },
  ])('$titleの後に、本文のファイルもディレクトリも残さない', async ({ reply }) => {
    const { calls, exec } = createGh(reply);
    await write(REQUESTS[1]?.raw, exec);

    expect(calls.map(({ bodyPath }) => bodyPath.startsWith(TEMP_DIR))).toEqual([true]);
    expect(readdirSync(TEMP_DIR)).toEqual([]);
  });
});

describe('writeGitHub の失敗', () => {
  it.each([
    {
      title: 'gh が無い',
      reply: { exitCode: 127, stderr: 'spawn gh ENOENT' },
      code: 'gh_unavailable',
    },
    {
      title: 'gh にログインしていない',
      reply: { exitCode: 4, stderr: 'please run: gh auth login' },
      code: 'gh_unauthenticated',
    },
    {
      title: 'トークンが無効（401）',
      reply: newHttpFailure(401, 'Bad credentials'),
      code: 'gh_unauthenticated',
    },
    {
      title: '権限が足りない（403）',
      reply: newHttpFailure(403, 'Must have admin rights to Repository.'),
      code: 'permission_denied',
    },
    {
      title: '見つからない（404）',
      reply: newHttpFailure(404, 'Not Found'),
      code: 'permission_denied',
    },
    {
      title: '呼び出しの回数の上限（403）',
      reply: newHttpFailure(403, 'API rate limit exceeded'),
      code: 'unverified',
    },
    ...[400, 405, 409, 422].map((status) => ({
      title: `GitHub が断った（${status}）`,
      reply: newHttpFailure(status, 'Validation Failed'),
      code: 'write_rejected',
    })),
    {
      title: 'サーバーの障害（502）',
      reply: newHttpFailure(502, 'Server Error'),
      code: 'unverified',
    },
    {
      title: '時間切れ',
      reply: { exitCode: 124, stderr: 'Process timed out after 60000ms' },
      code: 'unverified',
    },
    { title: 'JSON ではない応答', reply: { stdout: '<html></html>' }, code: 'unverified' },
    { title: '空の応答', reply: { stdout: '' }, code: 'unverified' },
    { title: 'id の無い応答', reply: { stdout: '[]' }, code: 'unverified' },
  ])('$title は $code になる', async ({ reply, code }) => {
    const results = await Promise.all(
      REQUESTS.map(async ({ raw }) => write(raw, createGh(reply).exec)),
    );

    expect(results.map((result) => result._unsafeUnwrapErr())).toEqual(
      REQUESTS.map(() => expect.objectContaining({ kind: 'GitHubWrite', code })),
    );
  });

  it('GitHub が断った理由の末尾を、長さを切って残す', async () => {
    const reply = newHttpFailure(422, `${'x'.repeat(2_000)} Invalid rule`);
    const { message } = (await write(REQUESTS[1]?.raw, createGh(reply).exec))._unsafeUnwrapErr();

    expect(message).toContain('Invalid rule (HTTP 422)');
    expect(message.length).toBeLessThan(700);
  });

  it('子プロセスの実行そのものが失敗したら、成功にせず、ファイルも残さない', async () => {
    const failure = (
      await write(REQUESTS[1]?.raw, () => errAsync(newInternalError(new Error('boom'))))
    )._unsafeUnwrapErr();

    expect(failure.code).toBe('unverified');
    expect(failure.message).toContain('boom');
    expect(readdirSync(TEMP_DIR)).toEqual([]);
  });
});

describe('writeGitHub の一時ファイル', () => {
  it('一時ファイルを作れなければ、gh を呼ばずに失敗する', async () => {
    const { calls, exec } = createGh(SUCCESS);
    const failure = (
      await writeGitHub(
        {
          exec,
          cwd: DirectoryPathSchema.parse('/work/example-app'),
          tempDir: DirectoryPathSchema.parse(join(TEMP_DIR, 'missing')),
        },
        parseGitHubWriteRequest(REQUESTS[1]?.raw)._unsafeUnwrap(),
      )
    )._unsafeUnwrapErr();

    expect(failure.code).toBe('unverified');
    expect(calls).toEqual([]);
  });
});

describe('parseGitHubWriteRequest', () => {
  it.each([
    { title: '消す呼び出し', raw: { kind: 'delete_ruleset', repository: REPOSITORY, id: 101 } },
    { title: 'メソッドの指定', raw: { ...REQUESTS[1]?.raw, method: 'DELETE' } },
    { title: 'パスの指定', raw: { ...REQUESTS[1]?.raw, path: 'repos/example-org/other-app' } },
    { title: '本文の指定', raw: { ...REQUESTS[2]?.raw, body: { rules: [] } } },
    { title: '検査を飛ばす指定', raw: { ...REQUESTS[1]?.raw, force: true } },
    { title: '表に無い設定', raw: { ...REQUESTS[0]?.raw, fields: ['allow_squash_merge'] } },
    { title: '項目の無い設定', raw: { ...REQUESTS[0]?.raw, fields: [] } },
    { title: '親へ出るリポジトリ名', raw: { ...REQUESTS[1]?.raw, repository: 'example-org/..' } },
    { title: 'パスを足したリポジトリ名', raw: { ...REQUESTS[1]?.raw, repository: 'a/b/hooks' } },
    { title: '数ではない id', raw: { ...REQUESTS[2]?.raw, id: '101/../../hooks' } },
    { title: '桁の多すぎる id', raw: { ...REQUESTS[2]?.raw, id: 1e21 } },
  ])('$titleを拒む', ({ raw }) => {
    expect(parseGitHubWriteRequest(raw)._unsafeUnwrapErr()).toMatchObject({
      kind: 'GitHubWrite',
      code: 'unverified',
    });
  });

  it('設定の変更・Ruleset の作成・Ruleset の置き換えの 3 つしか、型で表せない', () => {
    expectTypeOf<GitHubWriteRequest['kind']>().toEqualTypeOf<
      'update_settings' | 'create_ruleset' | 'replace_ruleset'
    >();
  });

  it('表に無い設定は、型でも渡せない', () => {
    type Settings = Extract<GitHubWriteRequest, { readonly kind: 'update_settings' }>;

    expectTypeOf<Settings['fields'][number]>().toEqualTypeOf<
      'allow_merge_commit' | 'allow_auto_merge' | 'delete_branch_on_merge'
    >();
  });
});
