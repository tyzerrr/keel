import { newInternalError } from '@keel/runtime';
import { errAsync, okAsync } from 'neverthrow';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { parseGhApiRequest, readGitHubState } from './repo-github.ts';
import {
  CheckContextSchema,
  type GhApiRequest,
  RepositoryNameSchema,
  WorkflowPathSchema,
} from './repo-github.type.ts';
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

const SHA = '1111111111111111111111111111111111111111';
const ROOT = 'repos/example-org/example-app';
const BRANCH = `${ROOT}/branches/main`;
const RULESETS = `${ROOT}/rulesets?includes_parents=false&per_page=100`;
const RULESET = `${ROOT}/rulesets/101?includes_parents=false`;
const WORKFLOW = `${ROOT}/contents/.github/workflows/keel-verify.yml?ref=${SHA}`;
const CHECK_RUNS = `${ROOT}/commits/${SHA}/check-runs?check_name=Keel%20Verify&filter=latest&per_page=100`;

const REPOSITORY = {
  id: 7,
  full_name: 'example-org/example-app',
  private: true,
  visibility: 'private',
  default_branch: 'main',
  allow_auto_merge: false,
  delete_branch_on_merge: false,
  allow_merge_commit: true,
  allow_squash_merge: true,
  allow_rebase_merge: true,
};

const RULESET_DETAIL = {
  id: 101,
  name: 'keel',
  target: 'branch',
  source_type: 'Repository',
  source: 'example-org/example-app',
  enforcement: 'active',
  bypass_actors: [{ actor_id: 5, actor_type: 'RepositoryRole', bypass_mode: 'always' }],
  conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] } },
  rules: [
    { type: 'deletion' },
    {
      type: 'pull_request',
      parameters: {
        allowed_merge_methods: ['merge', 'squash'],
        dismiss_stale_reviews_on_push: false,
        require_code_owner_review: false,
        require_last_push_approval: false,
        required_approving_review_count: 1,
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
};

const newFile = (content: string) => ({
  type: 'file',
  encoding: 'base64',
  size: Buffer.byteLength(content),
  content: Buffer.from(content).toString('base64'),
});

const newCheckRun = (conclusion: string | null) => ({
  id: 9,
  name: 'Keel Verify',
  status: conclusion === null ? 'in_progress' : 'completed',
  conclusion,
  app: { id: 15_368, slug: 'github-actions' },
});

const newJsonReply = (body: unknown): GhReply => ({ stdout: JSON.stringify(body) });

const newHttpFailure = (status: number, message: string): GhReply => ({
  exitCode: 1,
  stdout: JSON.stringify({ message, status: String(status) }),
  stderr: `gh: ${message} (HTTP ${status})`,
});

const NOT_FOUND = newHttpFailure(404, 'Not Found');

const DEFAULT_REPLIES: Readonly<Record<string, GhReply>> = {
  [ROOT]: newJsonReply(REPOSITORY),
  [BRANCH]: newJsonReply({ name: 'main', commit: { sha: SHA } }),
  [RULESETS]: newJsonReply([[]]),
  [WORKFLOW]: NOT_FOUND,
  [CHECK_RUNS]: newJsonReply([{ total_count: 0, check_runs: [] }]),
};

const createGh = (replies: Readonly<Record<string, GhReply>> = {}) => {
  const calls: ExecParams[] = [];
  const table = new Map(Object.entries({ ...DEFAULT_REPLIES, ...replies }));
  const exec: ExecRunner = (params) => {
    calls.push(params);
    const path = params.args.at(-1) ?? '';
    const reply = table.get(path);
    if (reply === undefined) {
      throw new Error(`想定していない呼び出し: ${path}`);
    }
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

const readState = (
  exec: ExecRunner,
  repository = 'example-org/example-app',
  checkName = 'Keel Verify',
) =>
  readGitHubState({
    exec,
    cwd: DirectoryPathSchema.parse('/work/example-app'),
    repository: RepositoryNameSchema.parse(repository),
    workflowPaths: [WorkflowPathSchema.parse('.github/workflows/keel-verify.yml')],
    checkNames: [CheckContextSchema.parse(checkName)],
  });

const readWith = async (replies: Readonly<Record<string, GhReply>>) =>
  readState(createGh(replies).exec);

const readFailure = async (replies: Readonly<Record<string, GhReply>>) =>
  (await readWith(replies)).match(
    () => ({ code: 'ok', message: '' }),
    ({ code, message }) => ({ code, message }),
  );

describe('readGitHubState', () => {
  it('Ruleset・workflow・チェックの記録が無いリポジトリを、空の状態として読む', async () => {
    const state = (await readWith({}))._unsafeUnwrap();

    expect(state).toEqual({
      repository: {
        full_name: 'example-org/example-app',
        visibility: 'private',
        default_branch: 'main',
        allow_auto_merge: false,
        delete_branch_on_merge: false,
        allow_merge_commit: true,
        allow_squash_merge: true,
        allow_rebase_merge: true,
      },
      rulesets: [],
      workflows: [{ kind: 'absent', path: '.github/workflows/keel-verify.yml' }],
      checkRuns: [],
    });
  });

  it('keel の Ruleset・既定のブランチ上の workflow・チェックの結果を読む', async () => {
    const state = (
      await readWith({
        [RULESETS]: newJsonReply([[{ id: 101, name: 'keel' }]]),
        [RULESET]: newJsonReply(RULESET_DETAIL),
        [WORKFLOW]: newJsonReply(newFile('name: 検証\n')),
        [CHECK_RUNS]: newJsonReply([{ total_count: 1, check_runs: [newCheckRun('success')] }]),
      })
    )._unsafeUnwrap();

    const { source: _source, source_type: _sourceType, ...expectedRuleset } = RULESET_DETAIL;
    expect(state.rulesets).toEqual([{ ...expectedRuleset, unknownFields: [] }]);
    expect(state.workflows).toEqual([
      { kind: 'present', path: '.github/workflows/keel-verify.yml', content: 'name: 検証\n' },
    ]);
    expect(state.checkRuns).toEqual([
      { name: 'Keel Verify', conclusion: 'success', app: { id: 15_368 } },
    ]);
  });

  it('gh には GET だけを、github.com 宛てに、決めた引数で渡す', async () => {
    const { calls, exec } = createGh({
      [RULESETS]: newJsonReply([[{ id: 101, name: 'keel' }]]),
      [RULESET]: newJsonReply(RULESET_DETAIL),
    });
    (await readState(exec))._unsafeUnwrap();

    const single = ['api', '--hostname', 'github.com', '--method', 'GET'];
    const all = [...single, '--paginate', '--slurp'];
    expect(new Set(calls.map(({ command }) => command))).toEqual(new Set(['gh']));
    expect(calls.map(({ args }) => args).toSorted()).toEqual(
      [
        [...single, ROOT],
        [...single, BRANCH],
        [...all, RULESETS],
        [...single, RULESET],
        [...single, WORKFLOW],
        [...all, CHECK_RUNS],
      ].toSorted(),
    );
  });

  it('認証に使う環境変数だけを gh へ渡す', async () => {
    const { calls, exec } = createGh();
    (await readState(exec))._unsafeUnwrap();

    expect(calls[0]?.passEnv).toEqual([
      'GH_TOKEN',
      'GITHUB_TOKEN',
      'GH_CONFIG_DIR',
      'XDG_CONFIG_HOME',
    ]);
  });

  it('一覧の 2 ページ目にある Ruleset とチェックも読む', async () => {
    const state = (
      await readWith({
        [RULESETS]: newJsonReply([[{ id: 100, name: 'other' }], [{ id: 101, name: 'keel' }]]),
        [RULESET]: newJsonReply(RULESET_DETAIL),
        [CHECK_RUNS]: newJsonReply([
          { total_count: 2, check_runs: [newCheckRun('failure')] },
          { total_count: 2, check_runs: [newCheckRun('success')] },
        ]),
      })
    )._unsafeUnwrap();

    expect(state.rulesets.map(({ id }) => id)).toEqual([101]);
    expect(state.checkRuns.map(({ conclusion }) => conclusion)).toEqual(['failure', 'success']);
  });

  it('同じ名前 keel の Ruleset が 2 つあれば、2 つとも返す', async () => {
    const state = (
      await readWith({
        [RULESETS]: newJsonReply([
          [
            { id: 101, name: 'keel' },
            { id: 102, name: 'keel' },
          ],
        ]),
        [RULESET]: newJsonReply(RULESET_DETAIL),
        [`${ROOT}/rulesets/102?includes_parents=false`]: newJsonReply({
          ...RULESET_DETAIL,
          id: 102,
        }),
      })
    )._unsafeUnwrap();

    expect(state.rulesets.map(({ id }) => id)).toEqual([101, 102]);
  });

  it('ほかの名前の Ruleset は、中身を読まず、結果にも出さない', async () => {
    const { calls, exec } = createGh({
      [RULESETS]: newJsonReply([
        [
          { id: 201, name: 'Keel' },
          { id: 202, name: 'release-tags' },
        ],
      ]),
    });
    const state = (await readState(exec))._unsafeUnwrap();

    expect(state.rulesets).toEqual([]);
    expect(calls.filter(({ args }) => args.at(-1)?.includes('/rulesets/'))).toEqual([]);
  });

  it('知らない種類の規則も、種類の名前を残して読む', async () => {
    const state = (
      await readWith({
        [RULESETS]: newJsonReply([[{ id: 101, name: 'keel' }]]),
        [RULESET]: newJsonReply({
          ...RULESET_DETAIL,
          rules: [{ type: 'required_signatures' }, { type: 'brand_new', parameters: { a: 1 } }],
        }),
      })
    )._unsafeUnwrap();

    expect(state.rulesets[0]?.rules).toEqual([
      { type: 'required_signatures' },
      { type: 'brand_new' },
    ]);
  });

  it('スラッシュを含む既定のブランチは、1 つのパス要素として渡す', async () => {
    const { calls, exec } = createGh({
      [ROOT]: newJsonReply({ ...REPOSITORY, default_branch: 'release/v1' }),
      [`${ROOT}/branches/release%2Fv1`]: newJsonReply({ commit: { sha: SHA } }),
    });
    (await readState(exec))._unsafeUnwrap();

    expect(calls.map(({ args }) => args.at(-1))).toContain(`${ROOT}/branches/release%2Fv1`);
  });

  it('大文字と小文字だけが違うリポジトリ名は、GitHub の表記にそろえて読む', async () => {
    const state = (
      await readState(
        createGh({ 'repos/Example-Org/example-app': newJsonReply(REPOSITORY) }).exec,
        'Example-Org/example-app',
      )
    )._unsafeUnwrap();

    expect(state.repository.full_name).toBe('example-org/example-app');
  });
});

describe('readGitHubState が読む、スキーマに無い項目', () => {
  const CHECK = { context: 'Keel Verify', integration_id: 15_368 };
  const [DELETION, PULL_REQUEST, STATUS_CHECKS] = RULESET_DETAIL.rules;

  const readUnknownFields = async (overrides: object) => {
    const state = (
      await readWith({
        [RULESETS]: newJsonReply([[{ id: 101, name: 'keel' }]]),
        [RULESET]: newJsonReply({ ...RULESET_DETAIL, ...overrides }),
      })
    )._unsafeUnwrap();
    return state.rulesets.flatMap(({ unknownFields }) => unknownFields);
  };

  it('GitHub が自分で足す 3 項目を、値ごと残す', async () => {
    const rules = [
      DELETION,
      {
        ...PULL_REQUEST,
        parameters: {
          ...PULL_REQUEST?.parameters,
          required_reviewers: [],
          require_extra_approval_for_unattributed_changes: true,
        },
      },
      {
        ...STATUS_CHECKS,
        parameters: { ...STATUS_CHECKS?.parameters, do_not_enforce_on_create: false },
      },
    ];

    expect(await readUnknownFields({ rules })).toEqual([
      {
        container: 'rules[pull_request].parameters',
        key: 'required_reviewers',
        value: [],
      },
      {
        container: 'rules[pull_request].parameters',
        key: 'require_extra_approval_for_unattributed_changes',
        value: true,
      },
      {
        container: 'rules[required_status_checks].parameters',
        key: 'do_not_enforce_on_create',
        value: false,
      },
    ]);
  });

  const EXTRA = { brand_new: { nested: [1, null, 'a'] } };

  it.each([
    {
      container: 'conditions',
      overrides: { conditions: { ...RULESET_DETAIL.conditions, ...EXTRA } },
    },
    {
      container: 'conditions.ref_name',
      overrides: { conditions: { ref_name: { ...RULESET_DETAIL.conditions.ref_name, ...EXTRA } } },
    },
    {
      container: 'rules[pull_request].parameters',
      overrides: {
        rules: [{ ...PULL_REQUEST, parameters: { ...PULL_REQUEST?.parameters, ...EXTRA } }],
      },
    },
    {
      container: 'rules[required_status_checks].parameters',
      overrides: {
        rules: [{ ...STATUS_CHECKS, parameters: { ...STATUS_CHECKS?.parameters, ...EXTRA } }],
      },
    },
    {
      container: 'rules[required_status_checks].parameters.required_status_checks[Keel Verify]',
      overrides: {
        rules: [
          {
            ...STATUS_CHECKS,
            parameters: {
              ...STATUS_CHECKS?.parameters,
              required_status_checks: [{ ...CHECK, ...EXTRA }],
            },
          },
        ],
      },
    },
    { container: 'rules[deletion]', overrides: { rules: [{ ...DELETION, ...EXTRA }] } },
    { container: 'rules[pull_request]', overrides: { rules: [{ ...PULL_REQUEST, ...EXTRA }] } },
  ])('$container の知らない項目を、捨てずに残す', async ({ container, overrides }) => {
    expect(await readUnknownFields(overrides)).toEqual([
      { container, key: 'brand_new', value: { nested: [1, null, 'a'] } },
    ]);
  });

  it.each([{ parameters: EXTRA }, { parameters: null }, { parameters: 'text' }])(
    '中身を知らない規則の $parameters は、parameters ごと残す',
    async ({ parameters }) => {
      expect(await readUnknownFields({ rules: [{ ...DELETION, parameters }] })).toEqual([
        { container: 'rules[deletion]', key: 'parameters', value: parameters },
      ]);
    },
  );

  it('規則の順番が変わっても、入れ物の名前は変わらない', async () => {
    const rules = [{ ...DELETION, ...EXTRA }, PULL_REQUEST];

    expect(await readUnknownFields({ rules: rules.toReversed() })).toEqual(
      await readUnknownFields({ rules }),
    );
  });
});

describe('readGitHubState の失敗', () => {
  it.each([
    {
      title: 'gh が無い',
      reply: { exitCode: 127, stderr: 'spawn gh ENOENT' },
      code: 'gh_unavailable',
    },
    {
      title: 'gh にログインしていない',
      reply: { exitCode: 4, stderr: 'To get started with GitHub CLI, please run:  gh auth login' },
      code: 'gh_unauthenticated',
    },
    {
      title: 'トークンが無効',
      reply: newHttpFailure(401, 'Bad credentials'),
      code: 'gh_unauthenticated',
    },
    {
      title: '権限が足りない（403）',
      reply: newHttpFailure(403, 'Resource not accessible by personal access token'),
      code: 'permission_denied',
    },
    { title: '見つからない（404）', reply: NOT_FOUND, code: 'permission_denied' },
    {
      title: '呼び出しの回数の上限（403）',
      reply: newHttpFailure(403, 'API rate limit exceeded for user ID 1.'),
      code: 'unverified',
    },
    { title: 'サーバーの障害', reply: newHttpFailure(502, 'Server Error'), code: 'unverified' },
    {
      title: '接続できない',
      reply: { exitCode: 1, stderr: 'error connecting to api.github.com' },
      code: 'unverified',
    },
    {
      title: '時間切れ',
      reply: { exitCode: 124, stderr: 'Process timed out after 60000ms' },
      code: 'unverified',
    },
    { title: 'JSON ではない応答', reply: { stdout: '<html></html>' }, code: 'unverified' },
    { title: '空の応答', reply: { stdout: '' }, code: 'unverified' },
  ])('$title は、Ruleset が 0 件とは別の失敗 $code になる', async ({ reply, code }) => {
    expect((await readFailure({ [RULESETS]: reply })).code).toBe(code);
    expect((await readFailure({ [ROOT]: reply })).code).toBe(code);
    expect((await readFailure({ [CHECK_RUNS]: reply })).code).toBe(code);
  });

  it('既定のブランチを読めないときは、workflow が無いことにしない', async () => {
    expect((await readFailure({ [BRANCH]: NOT_FOUND })).code).toBe('permission_denied');
  });

  it('workflow を読む権限が無いときは、workflow が無いことにしない', async () => {
    const reply = newHttpFailure(403, 'Resource not accessible by integration');
    expect((await readFailure({ [WORKFLOW]: reply })).code).toBe('permission_denied');
  });

  it.each(Object.keys(REPOSITORY).filter((key) => !['id', 'private'].includes(key)))(
    'リポジトリの応答に %s が無ければ、項目の名前を付けて失敗する',
    async (key) => {
      const body = Object.fromEntries(Object.entries(REPOSITORY).filter(([name]) => name !== key));
      const failure = await readFailure({ [ROOT]: newJsonReply(body) });

      expect(failure.code).toBe('unverified');
      expect(failure.message).toContain(key);
    },
  );

  const readRulesetFailure = async (body: unknown) =>
    readFailure({
      [RULESETS]: newJsonReply([[{ id: 101, name: 'keel' }]]),
      [RULESET]: newJsonReply(body),
    });

  it.each([
    ['name', 'name: Invalid literal value, expected "keel"'],
    ['target', 'target: Required'],
    ['enforcement', 'enforcement: Required'],
    ['conditions', 'conditions: Required'],
    ['rules', 'rules: Required'],
  ])('Ruleset の応答に %s が無ければ、項目の名前を付けて失敗する', async (key, problem) => {
    const body = Object.fromEntries(
      Object.entries(RULESET_DETAIL).filter(([name]) => name !== key),
    );
    const failure = await readRulesetFailure(body);

    expect(failure.code).toBe('unverified');
    expect(failure.message).toBe(`GitHub の ${RULESET} の応答を読み取れません（${problem}）`);
  });

  it.each([
    {
      title: '項目が 2 つ無い',
      body: { ...RULESET_DETAIL, conditions: undefined, rules: undefined },
      problems: 'conditions: Required, rules: Required',
    },
    {
      title: '奥の項目の型が違う',
      body: { ...RULESET_DETAIL, conditions: { ref_name: { include: '~ALL', exclude: [] } } },
      problems: 'conditions.ref_name.include: Expected array, received string',
    },
    {
      title: '奥の項目が無い',
      body: { ...RULESET_DETAIL, conditions: { ref_name: { include: [] } } },
      problems: 'conditions.ref_name.exclude: Required',
    },
    { title: 'null', body: null, problems: ': Expected object, received null' },
    { title: '配列', body: [RULESET_DETAIL], problems: ': Expected object, received array' },
  ])(
    'Ruleset の応答が形に合わなければ、応答の中の場所を 1 回ずつ付けて失敗する（$title）',
    async ({ body, problems }) => {
      expect(await readRulesetFailure(body)).toEqual({
        code: 'unverified',
        message: `GitHub の ${RULESET} の応答を読み取れません（${problems}）`,
      });
    },
  );

  it('迂回できる人が応答に無ければ、0 人とせず、権限の不足として失敗する', async () => {
    const { bypass_actors: _bypassActors, ...body } = RULESET_DETAIL;
    const failure = await readFailure({
      [RULESETS]: newJsonReply([[{ id: 101, name: 'keel' }]]),
      [RULESET]: newJsonReply(body),
    });

    expect(failure.code).toBe('permission_denied');
    expect(failure.message).toContain('bypass_actors');
  });

  it.each([
    { title: '中身の無い pull_request', rule: { type: 'pull_request' } },
    {
      title: '型の違う必須チェック',
      rule: {
        type: 'required_status_checks',
        parameters: {
          required_status_checks: 'Keel Verify',
          strict_required_status_checks_policy: false,
        },
      },
    },
  ])('$title を、知らない種類の規則として読み飛ばさない', async ({ rule }) => {
    const failure = await readFailure({
      [RULESETS]: newJsonReply([[{ id: 101, name: 'keel' }]]),
      [RULESET]: newJsonReply({ ...RULESET_DETAIL, rules: [rule] }),
    });

    expect(failure.code).toBe('unverified');
  });

  it.each([
    { title: 'ディレクトリの一覧', body: [newFile('a')] },
    { title: '中身を省いた大きなファイル', body: { ...newFile('a'), encoding: 'none' } },
    { title: '大きさと中身が合わないファイル', body: { ...newFile('abc'), size: 4 } },
  ])('workflow の応答が$titleなら失敗する', async ({ body }) => {
    expect((await readFailure({ [WORKFLOW]: newJsonReply(body) })).code).toBe('unverified');
  });

  it('別のリポジトリの応答が返ったら、改名とみなして失敗し、新しい名前の側は読まない', async () => {
    const { calls, exec } = createGh({
      [ROOT]: newJsonReply({ ...REPOSITORY, full_name: 'example-org/renamed-app' }),
    });
    const failure = (await readState(exec))._unsafeUnwrapErr();

    expect(failure).toEqual({
      kind: 'GitHubRead',
      code: 'unverified',
      message:
        'example-org/example-app は example-org/renamed-app に変わっています。いまの名前を指定してください',
    });
    expect(calls.map(({ args }) => args.at(-1))).toEqual([ROOT]);
  });

  it('既定のブランチの名前を URL に入れられなければ、例外にせず失敗を返す', async () => {
    const { exec } = createGh({
      [ROOT]: newJsonReply({ ...REPOSITORY, default_branch: '\uD800' }),
    });

    expect((await readState(exec))._unsafeUnwrapErr()).toEqual({
      kind: 'GitHubRead',
      code: 'unverified',
      message: 'GitHub へ渡す名前を URL に入れられません（文字の並びが壊れています）',
    });
  });

  it('チェックの名前を URL に入れられなければ、例外にせず失敗を返す', async () => {
    const { exec } = createGh();

    expect((await readState(exec, 'example-org/example-app', '\uD800'))._unsafeUnwrapErr()).toEqual(
      {
        kind: 'GitHubRead',
        code: 'unverified',
        message: 'GitHub へ渡す名前を URL に入れられません（文字の並びが壊れています）',
      },
    );
  });

  it('子プロセスの実行そのものが失敗したら unverified にする', async () => {
    const failure = (
      await readState(() => errAsync(newInternalError(new Error('boom'))))
    )._unsafeUnwrapErr();

    expect(failure).toMatchObject({ kind: 'GitHubRead', code: 'unverified' });
    expect(failure.message).toContain('boom');
  });
});

describe('parseGhApiRequest', () => {
  it('GET の読み取りを受け付ける', () => {
    expect(
      parseGhApiRequest({ method: 'GET', path: RULESETS, pages: 'all' })._unsafeUnwrap(),
    ).toEqual({ method: 'GET', path: RULESETS, pages: 'all' });
  });

  it.each(['POST', 'PUT', 'PATCH', 'DELETE', 'get', undefined])('メソッド %s を拒む', (method) => {
    expect(parseGhApiRequest({ method, path: ROOT, pages: 'single' })._unsafeUnwrapErr().code).toBe(
      'unverified',
    );
  });

  it.each([
    'graphql',
    '--method=DELETE',
    '-XDELETE',
    '/repos/example-org/example-app',
    'https://api.github.com/repos/example-org/example-app',
    'repos/{owner}/{repo}',
    'repos/example-org/example-app/../other-app',
    'repos/example-org/..',
    `${ROOT} --input body.json`,
  ])('リポジトリの読み取りではない宛先 %s を拒む', (path) => {
    expect(
      parseGhApiRequest({ method: 'GET', path, pages: 'single' })._unsafeUnwrapErr().code,
    ).toBe('unverified');
  });

  it('GET 以外のメソッドは、型でも表せない', () => {
    expectTypeOf<GhApiRequest['method']>().toEqualTypeOf<'GET'>();
  });
});
