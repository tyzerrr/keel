import { describe, expect, expectTypeOf, it } from 'vitest';
import type { ProjectShape } from './project-shape.type.ts';
import {
  CheckRunSchema,
  type GitHubRepository,
  GitHubRepositorySchema,
  type GitHubState,
  type IntegrationId,
  type KeelRuleset,
  KeelRulesetSpecSchema,
  PullRequestRuleSchema,
  RequiredStatusChecksRuleSchema,
  RulesetContainerSchema,
  type RulesetExtraField,
  RulesetFieldKeySchema,
  RulesetIdSchema,
  WorkflowContentSchema,
  WorkflowPathSchema,
} from './repo-github.type.ts';
import { DESIRED_STATE, newRepoPlanId, planRepoSetup, type REQUIRED_CHECKS } from './repo-plan.ts';
import {
  LocalFilePathSchema,
  type LocalFileState,
  type RepoDesiredState,
  type RepoProject,
  RulesetFieldSchema,
} from './repo-plan.type.ts';
import { DirectoryPathSchema } from './runner.type.ts';

const PROJECT: RepoProject = {
  kind: 'project',
  root: DirectoryPathSchema.parse('/work/example-app'),
  apps: new Set(['api']),
  repository: { kind: 'root' },
};

const TEMPLATE = {
  path: WorkflowPathSchema.parse('.github/workflows/keel-verify.yml'),
  content: WorkflowContentSchema.parse('name: Keel Verify\n'),
};

const REPOSITORY = {
  full_name: 'example-org/example-app',
  visibility: 'private',
  default_branch: 'main',
  allow_auto_merge: true,
  delete_branch_on_merge: true,
  allow_merge_commit: true,
  allow_squash_merge: true,
  allow_rebase_merge: true,
};

const PULL_REQUEST = {
  allowed_merge_methods: ['merge'],
  dismiss_stale_reviews_on_push: false,
  require_code_owner_review: false,
  require_last_push_approval: false,
  required_approving_review_count: 0,
  required_review_thread_resolution: false,
};

const STATUS_CHECKS = {
  required_status_checks: [{ context: 'Keel Verify', integration_id: 15_368 }],
  strict_required_status_checks_policy: false,
};

const newRules = (params: { readonly pullRequest?: object; readonly statusChecks?: object }) => [
  { type: 'deletion' },
  { type: 'non_fast_forward' },
  { type: 'pull_request', parameters: { ...PULL_REQUEST, ...params.pullRequest } },
  { type: 'required_status_checks', parameters: { ...STATUS_CHECKS, ...params.statusChecks } },
];

const RULESET = {
  name: 'keel',
  target: 'branch',
  enforcement: 'active',
  bypass_actors: [],
  conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] } },
  rules: newRules({}),
};

const newRepository = (overrides: object = {}): GitHubRepository =>
  GitHubRepositorySchema.parse({ ...REPOSITORY, ...overrides });

const newRuleset = (
  overrides: object = {},
  id = 101,
  unknownFields: readonly RulesetExtraField[] = [],
): KeelRuleset => ({
  ...KeelRulesetSpecSchema.parse({ ...RULESET, ...overrides }),
  id: RulesetIdSchema.parse(id),
  unknownFields,
});

const newUnknownField = (
  container: string,
  key: string,
  value: RulesetExtraField['value'],
): RulesetExtraField => ({
  container: RulesetContainerSchema.parse(container),
  key: RulesetFieldKeySchema.parse(key),
  value,
});

const PULL_REQUEST_PARAMETERS = 'rules[pull_request].parameters';
const STATUS_CHECK_PARAMETERS = 'rules[required_status_checks].parameters';

const GITHUB_DEFAULTS = [
  newUnknownField(PULL_REQUEST_PARAMETERS, 'required_reviewers', []),
  newUnknownField(PULL_REQUEST_PARAMETERS, 'require_extra_approval_for_unattributed_changes', true),
  newUnknownField(STATUS_CHECK_PARAMETERS, 'do_not_enforce_on_create', false),
];

const newCheckRun = (overrides: object = {}) =>
  CheckRunSchema.parse({
    name: 'Keel Verify',
    conclusion: 'success',
    app: { id: 15_368 },
    ...overrides,
  });

const newState = (overrides: Partial<GitHubState> = {}): GitHubState => ({
  repository: newRepository(),
  rulesets: [newRuleset()],
  workflows: [{ kind: 'present', ...TEMPLATE }],
  checkRuns: [newCheckRun()],
  ...overrides,
});

const newLocalFile = (
  policy: LocalFileState['policy'],
  state: LocalFileState['state'],
): LocalFileState => ({ path: LocalFilePathSchema.parse(`${policy}.txt`), policy, state });

const plan = (state: GitHubState, localFiles: readonly LocalFileState[] = []) =>
  planRepoSetup({ project: PROJECT, state, localFiles, workflowTemplates: [TEMPLATE] });

const blockedCodes = (state: GitHubState) => plan(state).blocked.map(({ code }) => code);

describe('planRepoSetup の GitHub の予定', () => {
  it('望む状態と同じなら、全部 none で、適用を止めるものも無い', () => {
    const report = plan(newState(), [newLocalFile('exact', 'same'), newLocalFile('seed', 'same')]);

    expect(report).toEqual({
      repository: 'example-org/example-app',
      visibility: 'private',
      planId: expect.stringMatching(/^[0-9a-f]{64}$/),
      local: [
        { path: 'exact.txt', action: 'none' },
        { path: 'seed.txt', action: 'none' },
      ],
      github: [
        { target: 'ruleset', action: 'none', diff: [], removals: [] },
        { target: 'repository', action: 'none', diff: [] },
      ],
      blocked: [],
    });
  });

  it('Ruleset が無ければ、作る予定に全部の値を出す', () => {
    const [ruleset] = plan(newState({ rulesets: [] })).github;

    expect(ruleset).toEqual({
      target: 'ruleset',
      action: 'create',
      diff: [
        { field: 'target', from: null, to: 'branch' },
        { field: 'enforcement', from: null, to: 'active' },
        { field: 'conditions.ref_name.include', from: null, to: ['~DEFAULT_BRANCH'] },
        { field: 'conditions.ref_name.exclude', from: null, to: [] },
        { field: 'bypass_actors', from: null, to: [] },
        {
          field: 'rules',
          from: null,
          to: ['deletion', 'non_fast_forward', 'pull_request', 'required_status_checks'],
        },
        { field: 'pull_request.allowed_merge_methods', from: null, to: ['merge'] },
        { field: 'pull_request.dismiss_stale_reviews_on_push', from: null, to: false },
        { field: 'pull_request.require_code_owner_review', from: null, to: false },
        { field: 'pull_request.require_last_push_approval', from: null, to: false },
        { field: 'pull_request.required_approving_review_count', from: null, to: 0 },
        { field: 'pull_request.required_review_thread_resolution', from: null, to: false },
        {
          field: 'required_status_checks.required_status_checks',
          from: null,
          to: [{ context: 'Keel Verify', integration_id: 15_368 }],
        },
        {
          field: 'required_status_checks.strict_required_status_checks_policy',
          from: null,
          to: false,
        },
      ],
      removals: [],
    });
  });

  it.each([
    {
      field: 'target',
      overrides: { target: 'tag' },
      from: 'tag',
      to: 'branch',
    },
    {
      field: 'enforcement',
      overrides: { enforcement: 'disabled' },
      from: 'disabled',
      to: 'active',
    },
    {
      field: 'conditions.ref_name.include',
      overrides: { conditions: { ref_name: { include: ['refs/heads/dev'], exclude: [] } } },
      from: ['refs/heads/dev'],
      to: ['~DEFAULT_BRANCH'],
      removals: [{ field: 'conditions.ref_name.include', value: 'refs/heads/dev' }],
    },
    {
      field: 'conditions.ref_name.exclude',
      overrides: {
        conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: ['refs/heads/main'] } },
      },
      from: ['refs/heads/main'],
      to: [],
      removals: [{ field: 'conditions.ref_name.exclude', value: 'refs/heads/main' }],
    },
    {
      field: 'bypass_actors',
      overrides: {
        bypass_actors: [{ actor_id: 5, actor_type: 'RepositoryRole', bypass_mode: 'always' }],
      },
      from: [{ actor_id: 5, actor_type: 'RepositoryRole', bypass_mode: 'always' }],
      to: [],
      removals: [
        {
          field: 'bypass_actors',
          value: { actor_id: 5, actor_type: 'RepositoryRole', bypass_mode: 'always' },
        },
      ],
    },
    {
      field: 'rules',
      overrides: { rules: newRules({}).filter(({ type }) => type !== 'deletion') },
      from: ['non_fast_forward', 'pull_request', 'required_status_checks'],
      to: ['deletion', 'non_fast_forward', 'pull_request', 'required_status_checks'],
    },
    {
      field: 'pull_request.allowed_merge_methods',
      overrides: {
        rules: newRules({ pullRequest: { allowed_merge_methods: ['squash', 'merge'] } }),
      },
      from: ['merge', 'squash'],
      to: ['merge'],
      removals: [{ field: 'pull_request.allowed_merge_methods', value: 'squash' }],
    },
    {
      field: 'pull_request.allowed_merge_methods',
      overrides: { rules: newRules({ pullRequest: { allowed_merge_methods: undefined } }) },
      from: null,
      to: ['merge'],
    },
    ...[
      'dismiss_stale_reviews_on_push',
      'require_code_owner_review',
      'require_last_push_approval',
      'required_review_thread_resolution',
    ].map((name) => ({
      field: `pull_request.${name}`,
      overrides: { rules: newRules({ pullRequest: { [name]: true } }) },
      from: true,
      to: false,
    })),
    {
      field: 'pull_request.required_approving_review_count',
      overrides: { rules: newRules({ pullRequest: { required_approving_review_count: 1 } }) },
      from: 1,
      to: 0,
    },
    {
      field: 'required_status_checks.required_status_checks',
      overrides: {
        rules: newRules({ statusChecks: { required_status_checks: [{ context: 'Keel Verify' }] } }),
      },
      from: [{ context: 'Keel Verify', integration_id: null }],
      to: [{ context: 'Keel Verify', integration_id: 15_368 }],
      removals: [
        {
          field: 'required_status_checks.required_status_checks',
          value: { context: 'Keel Verify', integration_id: null },
        },
      ],
    },
    {
      field: 'required_status_checks.required_status_checks',
      overrides: {
        rules: newRules({
          statusChecks: {
            required_status_checks: [
              { context: 'Other Check', integration_id: 15_368 },
              { context: 'Keel Verify', integration_id: 15_368 },
            ],
          },
        }),
      },
      from: [
        { context: 'Keel Verify', integration_id: 15_368 },
        { context: 'Other Check', integration_id: 15_368 },
      ],
      to: [{ context: 'Keel Verify', integration_id: 15_368 }],
      removals: [
        {
          field: 'required_status_checks.required_status_checks',
          value: { context: 'Other Check', integration_id: 15_368 },
        },
      ],
    },
    {
      field: 'required_status_checks.strict_required_status_checks_policy',
      overrides: {
        rules: newRules({ statusChecks: { strict_required_status_checks_policy: true } }),
      },
      from: true,
      to: false,
    },
  ])('Ruleset の $field だけが違えば（いま $from）、そこだけを更新の予定に出す', (row) => {
    expect(plan(newState({ rulesets: [newRuleset(row.overrides)] })).github).toEqual([
      {
        target: 'ruleset',
        action: 'update',
        diff: [{ field: row.field, from: row.from, to: row.to }],
        removals: 'removals' in row ? row.removals : [],
      },
      { target: 'repository', action: 'none', diff: [] },
    ]);
  });

  it.each(['allow_merge_commit', 'allow_auto_merge', 'delete_branch_on_merge'])(
    'リポジトリの設定の %s だけが違えば、そこだけを更新の予定に出す',
    (field) => {
      const repository = newRepository({ [field]: false });

      expect(plan(newState({ repository })).github).toEqual([
        { target: 'ruleset', action: 'none', diff: [], removals: [] },
        { target: 'repository', action: 'update', diff: [{ field, from: false, to: true }] },
      ]);
    },
  );

  it.each(['allow_squash_merge', 'allow_rebase_merge'])(
    '表に無い設定 %s は、値が違っても予定に出さない',
    (field) => {
      const repository = newRepository({ [field]: false });

      expect(plan(newState({ repository })).github[1]).toEqual({
        target: 'repository',
        action: 'none',
        diff: [],
      });
    },
  );

  it('keel の Ruleset にある余分な規則と、重なった規則は、消す予定に出す', () => {
    const rules = [...newRules({}), { type: 'required_linear_history' }, { type: 'deletion' }];

    expect(plan(newState({ rulesets: [newRuleset({ rules })] })).github[0]).toEqual({
      target: 'ruleset',
      action: 'update',
      diff: [
        {
          field: 'rules',
          from: [
            'deletion',
            'deletion',
            'non_fast_forward',
            'pull_request',
            'required_linear_history',
            'required_status_checks',
          ],
          to: ['deletion', 'non_fast_forward', 'pull_request', 'required_status_checks'],
        },
      ],
      removals: [
        { field: 'rules', value: 'deletion' },
        { field: 'rules', value: 'required_linear_history' },
      ],
    });
  });

  it('消えるものは、余分な規則・迂回できる人・必須チェックの 1 つにつき 1 行で出す', () => {
    const bypass = { actor_id: 5, actor_type: 'RepositoryRole', bypass_mode: 'always' };
    const otherCheck = { context: 'Other Check', integration_id: 15_368 };
    const rules = [
      ...newRules({
        statusChecks: {
          required_status_checks: [...STATUS_CHECKS.required_status_checks, otherCheck],
        },
      }),
      { type: 'required_signatures' },
      { type: 'required_linear_history' },
    ];
    const rulesets = [newRuleset({ rules, bypass_actors: [bypass] })];

    expect(plan(newState({ rulesets })).github[0]).toMatchObject({
      action: 'update',
      removals: [
        { field: 'bypass_actors', value: bypass },
        { field: 'rules', value: 'required_linear_history' },
        { field: 'rules', value: 'required_signatures' },
        { field: 'required_status_checks.required_status_checks', value: otherCheck },
      ],
    });
  });

  it('足りない規則を足すだけなら、消えるものは無い', () => {
    const rulesets = [newRuleset({ rules: newRules({}).slice(1) })];

    expect(plan(newState({ rulesets })).github[0]).toMatchObject({
      action: 'update',
      removals: [],
    });
  });

  it('GitHub が規則を違う順番で返しても、違いとは見なさない', () => {
    const rulesets = [newRuleset({ rules: newRules({}).toReversed() })];

    expect(plan(newState({ rulesets })).github[0]).toEqual({
      target: 'ruleset',
      action: 'none',
      diff: [],
      removals: [],
    });
  });
});

describe('planRepoSetup が扱う、読み取りのスキーマに無い項目', () => {
  const planUnknown = (...unknownFields: readonly RulesetExtraField[]) =>
    plan(newState({ rulesets: [newRuleset({}, 101, unknownFields)] })).github[0];

  it('GitHub が自分で足す 3 項目は、決めた値のままなら差に出さない', () => {
    expect(planUnknown(...GITHUB_DEFAULTS)).toEqual({
      target: 'ruleset',
      action: 'none',
      diff: [],
      removals: [],
    });
  });

  it.each([
    {
      container: PULL_REQUEST_PARAMETERS,
      key: 'require_extra_approval_for_unattributed_changes',
      from: false,
      to: true,
    },
    {
      container: PULL_REQUEST_PARAMETERS,
      key: 'required_reviewers',
      from: [{ minimum_approvals: 1 }],
      to: [],
    },
    { container: STATUS_CHECK_PARAMETERS, key: 'do_not_enforce_on_create', from: true, to: false },
  ])('$key が決めた値と違えば、決めた値に戻す差を出す', ({ container, key, from, to }) => {
    const others = GITHUB_DEFAULTS.filter((field) => field.key !== key);

    expect(planUnknown(...others, newUnknownField(container, key, from))).toEqual({
      target: 'ruleset',
      action: 'update',
      diff: [{ field: `${container}.${key}`, from, to }],
      removals: [],
    });
  });

  it.each([
    { container: 'conditions', value: { include: ['1'] } },
    { container: 'conditions.ref_name', value: ['refs/heads/x'] },
    { container: PULL_REQUEST_PARAMETERS, value: true },
    { container: STATUS_CHECK_PARAMETERS, value: 'text' },
    { container: `${STATUS_CHECK_PARAMETERS}.required_status_checks[Keel Verify]`, value: 1 },
    { container: 'rules[deletion]', value: false },
    { container: 'rules[pull_request]', value: null },
  ])('$container の知らない項目は、値 $value でも、消える差を出す', ({ container, value }) => {
    expect(planUnknown(...GITHUB_DEFAULTS, newUnknownField(container, 'brand_new', value))).toEqual(
      {
        target: 'ruleset',
        action: 'update',
        diff: [{ field: `${container}.brand_new`, from: value, to: null }],
        removals: [],
      },
    );
  });

  it('決めた 3 項目と同じ名前でも、別の入れ物にあれば差に出す', () => {
    expect(planUnknown(newUnknownField('conditions', 'required_reviewers', []))).toMatchObject({
      action: 'update',
      diff: [{ field: 'conditions.required_reviewers', from: [], to: null }],
    });
  });

  it('知らない項目の順番だけが違っても、差の行の順は変わらない', () => {
    const fields = [
      newUnknownField('rules[deletion]', 'brand_new', 1),
      newUnknownField('conditions', 'zulu', 1),
      newUnknownField('conditions', 'alpha', 2),
      newUnknownField('conditions', 'alpha', 1),
      newUnknownField(PULL_REQUEST_PARAMETERS, 'required_reviewers', [1]),
    ];
    const planned = planUnknown(...fields);

    expect(planned).toMatchObject({
      diff: [
        { field: 'conditions.alpha', from: 1 },
        { field: 'conditions.alpha', from: 2 },
        { field: 'conditions.zulu', from: 1 },
        { field: 'rules[deletion].brand_new', from: 1 },
        { field: `${PULL_REQUEST_PARAMETERS}.required_reviewers`, from: [1] },
      ],
    });
    expect(planUnknown(...fields.toReversed())).toEqual(planned);
  });

  it('読み取りのスキーマにある規則の項目は、どれも比べる項目に入っている', () => {
    const refName = KeelRulesetSpecSchema.unwrap().shape.conditions.unwrap().shape.ref_name;
    const pullRequest = PullRequestRuleSchema.unwrap().shape.parameters.unwrap().shape;
    const statusChecks = RequiredStatusChecksRuleSchema.unwrap().shape.parameters.unwrap().shape;

    expect(RulesetFieldSchema.options).toEqual(
      expect.arrayContaining([
        ...Object.keys(refName.unwrap().shape).map((key) => `conditions.ref_name.${key}`),
        ...Object.keys(pullRequest).map((key) => `pull_request.${key}`),
        ...Object.keys(statusChecks).map((key) => `required_status_checks.${key}`),
      ]),
    );
  });
});

describe('planRepoSetup の手元のファイルの予定', () => {
  it.each([
    { policy: 'exact', state: 'absent', action: 'create' },
    { policy: 'exact', state: 'different', action: 'update' },
    { policy: 'exact', state: 'same', action: 'none' },
    { policy: 'seed', state: 'absent', action: 'create' },
    { policy: 'seed', state: 'different', action: 'none' },
    { policy: 'seed', state: 'same', action: 'none' },
  ] as const)('$policy のファイルが $state なら $action にする', ({ policy, state, action }) => {
    expect(plan(newState(), [newLocalFile(policy, state)]).local).toEqual([
      { path: `${policy}.txt`, action },
    ]);
  });
});

describe('planRepoSetup の適用を止める理由', () => {
  it('同じ名前の Ruleset が 2 つあれば止め、どちらの変更も予定に出さない', () => {
    const report = plan(
      newState({ rulesets: [newRuleset(), newRuleset({ enforcement: 'disabled' }, 102)] }),
    );

    expect(report.github).toEqual([{ target: 'repository', action: 'none', diff: [] }]);
    expect(report.blocked.map(({ code }) => code)).toEqual(['ruleset_ambiguous']);
    expect(report.blocked[0]?.message).toContain('101, 102');
  });

  it('merge commit が無効でも止めず、有効に戻す予定を出す', () => {
    const report = plan(newState({ repository: newRepository({ allow_merge_commit: false }) }));

    expect(report.blocked).toEqual([]);
    expect(report.github[1]).toEqual({
      target: 'repository',
      action: 'update',
      diff: [{ field: 'allow_merge_commit', from: false, to: true }],
    });
  });

  it.each([
    { title: '無い', workflows: [{ kind: 'absent', path: TEMPLATE.path }] },
    {
      title: 'テンプレートと違う',
      workflows: [
        { ...TEMPLATE, kind: 'present', content: WorkflowContentSchema.parse('name: Other\n') },
      ],
    },
    { title: '読まれていない', workflows: [] },
  ] satisfies readonly {
    readonly title: string;
    readonly workflows: GitHubState['workflows'];
  }[])('既定のブランチの workflow が$titleなら止める', ({ workflows }) => {
    expect(blockedCodes(newState({ workflows }))).toEqual(['workflow_not_on_default_branch']);
  });

  it.each([
    { title: '記録が無い', checkRuns: [] },
    { title: '失敗だけ', checkRuns: [newCheckRun({ conclusion: 'failure' })] },
    { title: '実行中だけ', checkRuns: [newCheckRun({ conclusion: null })] },
    { title: '別の名前の成功だけ', checkRuns: [newCheckRun({ name: 'Verify' })] },
    { title: '別のアプリの成功だけ', checkRuns: [newCheckRun({ app: { id: 1 } })] },
    { title: '出どころの分からない成功だけ', checkRuns: [newCheckRun({ app: null })] },
  ])('Keel Verify の成功が無ければ止める（$title）', ({ checkRuns }) => {
    expect(blockedCodes(newState({ checkRuns }))).toEqual(['required_check_not_succeeded']);
  });

  it('止まっていても、GitHub の予定は出す', () => {
    const report = plan(newState({ rulesets: [], workflows: [], checkRuns: [] }));

    expect(report.github.map(({ action }) => action)).toEqual(['create', 'none']);
    expect(report.blocked.map(({ code }) => code)).toEqual([
      'workflow_not_on_default_branch',
      'required_check_not_succeeded',
    ]);
  });
});

describe('newRepoPlanId', () => {
  const newId = (params: {
    readonly repository?: GitHubRepository;
    readonly rulesets?: readonly KeelRuleset[];
    readonly desired?: RepoDesiredState;
  }) =>
    newRepoPlanId({
      repository: params.repository ?? newRepository(),
      rulesets: params.rulesets ?? [newRuleset()],
      desired: params.desired ?? DESIRED_STATE,
    });

  const RULESET_CHANGES: readonly object[] = [
    { target: 'tag' },
    { enforcement: 'evaluate' },
    { bypass_actors: [{ actor_id: null, actor_type: 'DeployKey', bypass_mode: 'always' }] },
    { conditions: { ref_name: { include: ['~ALL'], exclude: [] } } },
    { conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: ['refs/heads/x'] } } },
    { rules: newRules({}).slice(1) },
    { rules: newRules({ pullRequest: { allowed_merge_methods: ['merge', 'rebase'] } }) },
    { rules: newRules({ pullRequest: { dismiss_stale_reviews_on_push: true } }) },
    { rules: newRules({ pullRequest: { require_code_owner_review: true } }) },
    { rules: newRules({ pullRequest: { require_last_push_approval: true } }) },
    { rules: newRules({ pullRequest: { required_approving_review_count: 2 } }) },
    { rules: newRules({ pullRequest: { required_review_thread_resolution: true } }) },
    { rules: newRules({ statusChecks: { required_status_checks: [] } }) },
    { rules: newRules({ statusChecks: { strict_required_status_checks_policy: true } }) },
  ];

  it('同じ入力なら、同じ値になる', () => {
    expect(newId({})).toBe(newId({}));
    expect(plan(newState()).planId).toBe(newId({}));
  });

  it.each([
    { full_name: 'example-org/other-app' },
    { visibility: 'public' },
    { default_branch: 'develop' },
    { allow_auto_merge: false },
    { delete_branch_on_merge: false },
    { allow_merge_commit: false },
    { allow_squash_merge: false },
    { allow_rebase_merge: false },
  ])('リポジトリのいまの値が %o に変われば、違う値になる', (overrides) => {
    expect(newId({ repository: newRepository(overrides) })).not.toBe(newId({}));
  });

  it.each(RULESET_CHANGES)('Ruleset のいまの値が %o に変われば、違う値になる', (overrides) => {
    expect(newId({ rulesets: [newRuleset(overrides)] })).not.toBe(newId({}));
  });

  it('知らない項目の有無と値が変われば、違う値になる', () => {
    const ids = [
      [],
      [newUnknownField('conditions', 'brand_new', 1)],
      [newUnknownField('conditions', 'brand_new', 2)],
      [newUnknownField('conditions.ref_name', 'brand_new', 1)],
      GITHUB_DEFAULTS,
    ].map((unknownFields) => newId({ rulesets: [newRuleset({}, 101, unknownFields)] }));

    expect(new Set(ids).size).toBe(5);
  });

  it('知らない項目の順番だけが違っても、同じ値になる', () => {
    expect(newId({ rulesets: [newRuleset({}, 101, GITHUB_DEFAULTS.toReversed())] })).toBe(
      newId({ rulesets: [newRuleset({}, 101, GITHUB_DEFAULTS)] }),
    );
  });

  it('消えるものの有無が変われば、違う値になる', () => {
    const ids = [
      newRules({}),
      [...newRules({}), { type: 'required_signatures' }],
      [...newRules({}), { type: 'required_signatures' }, { type: 'required_linear_history' }],
    ].map((rules) => newId({ rulesets: [newRuleset({ rules })] }));

    expect(new Set(ids).size).toBe(3);
  });

  it('比べない項目の決めた値が変われば、違う値になる', () => {
    expect(newId({ desired: { ...DESIRED_STATE, githubDefaults: [] } })).not.toBe(newId({}));
  });

  it('Ruleset が無い・別の id・2 つあるときは、どれも違う値になる', () => {
    const ids = [
      newId({}),
      newId({ rulesets: [] }),
      newId({ rulesets: [newRuleset({}, 102)] }),
      newId({ rulesets: [newRuleset(), newRuleset({}, 102)] }),
    ];

    expect(new Set(ids).size).toBe(4);
  });

  it.each(RULESET_CHANGES)('Ruleset の望む値が %o に変われば、違う値になる', (overrides) => {
    const ruleset = KeelRulesetSpecSchema.parse({ ...RULESET, ...overrides });

    expect(newId({ desired: { ...DESIRED_STATE, ruleset } })).not.toBe(newId({}));
  });

  it.each(['allow_merge_commit', 'allow_auto_merge', 'delete_branch_on_merge'])(
    'リポジトリの設定の望む値 %s が変われば、違う値になる',
    (field) => {
      const settings = { ...DESIRED_STATE.settings, [field]: false };

      expect(newId({ desired: { ...DESIRED_STATE, settings } })).not.toBe(newId({}));
    },
  );

  it('キーと一覧の順番だけが違っても、同じ値になる', () => {
    const { full_name, visibility, ...rest } = newRepository();
    const ruleset = newRuleset({ rules: newRules({}).toReversed() });
    const { name, target, ...restOfRuleset } = ruleset;

    expect(
      newId({
        repository: { ...rest, visibility, full_name },
        rulesets: [{ ...restOfRuleset, target, name }],
        desired: {
          githubDefaults: DESIRED_STATE.githubDefaults.toReversed(),
          ruleset: DESIRED_STATE.ruleset,
          settings: DESIRED_STATE.settings,
        },
      }),
    ).toBe(newId({}));
  });

  it('適用の前提と手元のファイルだけが変わっても、同じ値になる', () => {
    const state = newState({ workflows: [], checkRuns: [] });

    expect(plan(state, [newLocalFile('exact', 'absent')]).planId).toBe(newId({}));
  });
});

describe('REQUIRED_CHECKS', () => {
  it('必須チェックは、出どころを必ず持つ', () => {
    expectTypeOf<
      (typeof REQUIRED_CHECKS)[number]['integration_id']
    >().toEqualTypeOf<IntegrationId>();
  });
});

describe('planRepoSetup が受け取る案件の形', () => {
  it('keel 自身と、git リポジトリの無い案件は、型で渡せない', () => {
    type Keel = Extract<ProjectShape, { readonly kind: 'keel' }>;
    type WithoutRepository = Omit<RepoProject, 'repository'> & {
      readonly repository: { readonly kind: 'absent' };
    };
    type Accepted = Parameters<typeof planRepoSetup>[0]['project'];

    expectTypeOf<Keel>().not.toExtend<Accepted>();
    expectTypeOf<WithoutRepository>().not.toExtend<Accepted>();
    expectTypeOf<RepoProject>().toExtend<Accepted>();
    expectTypeOf<Accepted>().toEqualTypeOf<RepoProject>();
  });

  it('keel 以外の名前の Ruleset は、型で渡せない', () => {
    expectTypeOf<GitHubState['rulesets'][number]['name']>().toEqualTypeOf<'keel'>();
  });
});
