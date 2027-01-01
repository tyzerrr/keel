import { createHash } from 'node:crypto';
import {
  ApprovalCountSchema,
  CheckContextSchema,
  type GitHubRepository,
  type GitHubState,
  IntegrationIdSchema,
  type KeelRuleset,
  type KeelRulesetSpec,
  PlainRuleTypeSchema,
  RefPatternSchema,
} from './repo-github.type.ts';
import {
  type FieldDiff,
  type GitHubPlan,
  type JsonValue,
  type LocalFilePlan,
  type LocalFileState,
  type PinnedStatusCheck,
  type PlanId,
  PlanIdSchema,
  type RepoDesiredState,
  type RepoIssue,
  type RepoIssueCode,
  RepoIssueMessageSchema,
  type RepoPlan,
  type RepoProject,
  RepositorySettingFieldSchema,
  RulesetFieldSchema,
  type RulesetView,
  type WorkflowTemplate,
} from './repo-plan.type.ts';

const GITHUB_ACTIONS_INTEGRATION_ID = IntegrationIdSchema.parse(15_368);
const KEEL_VERIFY = CheckContextSchema.parse('Keel Verify');
const DEFAULT_BRANCH = RefPatternSchema.parse('~DEFAULT_BRANCH');
const DELETION = PlainRuleTypeSchema.parse('deletion');
const NON_FAST_FORWARD = PlainRuleTypeSchema.parse('non_fast_forward');
const NO_APPROVALS = ApprovalCountSchema.parse(0);

export const REQUIRED_CHECKS: readonly PinnedStatusCheck[] = [
  { context: KEEL_VERIFY, integration_id: GITHUB_ACTIONS_INTEGRATION_ID },
];

export const DESIRED_STATE: RepoDesiredState = {
  settings: { allow_auto_merge: true, delete_branch_on_merge: true },
  ruleset: {
    name: 'keel',
    target: 'branch',
    enforcement: 'active',
    bypass_actors: [],
    conditions: { ref_name: { include: [DEFAULT_BRANCH], exclude: [] } },
    rules: [
      { type: DELETION },
      { type: NON_FAST_FORWARD },
      {
        type: 'pull_request',
        parameters: {
          allowed_merge_methods: ['merge'],
          dismiss_stale_reviews_on_push: false,
          require_code_owner_review: false,
          require_last_push_approval: false,
          required_approving_review_count: NO_APPROVALS,
          required_review_thread_resolution: false,
        },
      },
      {
        type: 'required_status_checks',
        parameters: {
          required_status_checks: REQUIRED_CHECKS,
          strict_required_status_checks_policy: false,
        },
      },
    ],
  },
};

const newCanonicalJson = (value: JsonValue): string => {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  return Array.isArray(value)
    ? `[${value.map(newCanonicalJson).join(',')}]`
    : `{${Object.entries(value)
        .map(([key, item]) => `${JSON.stringify(key)}:${newCanonicalJson(item)}`)
        .toSorted()
        .join(',')}}`;
};

const newSortedList = (values: readonly JsonValue[]): readonly JsonValue[] =>
  values
    .map((value) => ({ value, key: newCanonicalJson(value) }))
    .toSorted((left, right) => (left.key === right.key ? 0 : left.key < right.key ? -1 : 1))
    .map(({ value }) => value);

const newRulesetView = (ruleset: KeelRulesetSpec): RulesetView => {
  const { include, exclude } = ruleset.conditions.ref_name;
  const [pullRequest] = ruleset.rules.flatMap((rule) =>
    'parameters' in rule && rule.type === 'pull_request' ? [rule.parameters] : [],
  );
  const [statusChecks] = ruleset.rules.flatMap((rule) =>
    'parameters' in rule && rule.type === 'required_status_checks' ? [rule.parameters] : [],
  );
  return {
    target: ruleset.target,
    enforcement: ruleset.enforcement,
    'conditions.ref_name.include': newSortedList(include),
    'conditions.ref_name.exclude': newSortedList(exclude),
    bypass_actors: newSortedList(ruleset.bypass_actors),
    rules: newSortedList(ruleset.rules.map(({ type }) => type)),
    'pull_request.allowed_merge_methods':
      pullRequest?.allowed_merge_methods === undefined
        ? null
        : newSortedList(pullRequest.allowed_merge_methods),
    'pull_request.dismiss_stale_reviews_on_push':
      pullRequest?.dismiss_stale_reviews_on_push ?? null,
    'pull_request.require_code_owner_review': pullRequest?.require_code_owner_review ?? null,
    'pull_request.require_last_push_approval': pullRequest?.require_last_push_approval ?? null,
    'pull_request.required_approving_review_count':
      pullRequest?.required_approving_review_count ?? null,
    'pull_request.required_review_thread_resolution':
      pullRequest?.required_review_thread_resolution ?? null,
    'required_status_checks.required_status_checks':
      statusChecks === undefined
        ? null
        : newSortedList(
            statusChecks.required_status_checks.map(({ context, integration_id }) => ({
              context,
              integration_id: integration_id ?? null,
            })),
          ),
    'required_status_checks.strict_required_status_checks_policy':
      statusChecks?.strict_required_status_checks_policy ?? null,
  };
};

const newDiff = <Field extends string>(params: {
  readonly fields: readonly Field[];
  readonly current: Readonly<Record<Field, JsonValue>> | null;
  readonly desired: Readonly<Record<Field, JsonValue>>;
}): readonly FieldDiff<Field>[] =>
  params.fields.flatMap((field) => {
    const from = params.current === null ? null : params.current[field];
    const to = params.desired[field];
    return newCanonicalJson(from) === newCanonicalJson(to) ? [] : [{ field, from, to }];
  });

export const newRepoPlanId = (params: {
  readonly repository: GitHubRepository;
  readonly rulesets: readonly KeelRuleset[];
  readonly desired: RepoDesiredState;
}): PlanId => {
  const subject = newCanonicalJson({
    repository: params.repository,
    rulesets: newSortedList(
      params.rulesets.map((ruleset) => ({ id: ruleset.id, view: newRulesetView(ruleset) })),
    ),
    desired: {
      settings: params.desired.settings,
      ruleset: newRulesetView(params.desired.ruleset),
    },
  });
  return PlanIdSchema.parse(createHash('sha256').update(subject).digest('hex'));
};

const LOCAL_FILE_ACTIONS = {
  exact: { absent: 'create', same: 'none', different: 'update' },
  seed: { absent: 'create', same: 'none', different: 'none' },
} as const satisfies Readonly<
  Record<
    LocalFileState['policy'],
    Readonly<Record<LocalFileState['state'], LocalFilePlan['action']>>
  >
>;

const planLocalFile = ({ path, policy, state }: LocalFileState): LocalFilePlan => ({
  path,
  action: LOCAL_FILE_ACTIONS[policy][state],
});

const planRuleset = (current: KeelRuleset | undefined): GitHubPlan => {
  const diff = newDiff({
    fields: RulesetFieldSchema.options,
    current: current === undefined ? null : newRulesetView(current),
    desired: newRulesetView(DESIRED_STATE.ruleset),
  });
  if (current === undefined) {
    return { target: 'ruleset', action: 'create', diff };
  }
  return { target: 'ruleset', action: diff.length === 0 ? 'none' : 'update', diff };
};

const planSettings = (repository: GitHubRepository): GitHubPlan => {
  const diff = newDiff({
    fields: RepositorySettingFieldSchema.options,
    current: repository,
    desired: DESIRED_STATE.settings,
  });
  return { target: 'repository', action: diff.length === 0 ? 'none' : 'update', diff };
};

const newIssue = (code: RepoIssueCode, message: string): RepoIssue => ({
  code,
  message: RepoIssueMessageSchema.parse(message),
});

const findRulesetIssues = (rulesets: readonly KeelRuleset[]): readonly RepoIssue[] =>
  rulesets.length < 2
    ? []
    : [
        newIssue(
          'ruleset_ambiguous',
          `keel という名前の Ruleset が ${rulesets.length} つあります（id: ${rulesets.map(({ id }) => id).join(', ')}）。使わない方を消すか、名前を変えてください`,
        ),
      ];

const findMergeMethodIssues = (repository: GitHubRepository): readonly RepoIssue[] =>
  repository.allow_merge_commit
    ? []
    : [
        newIssue(
          'merge_commit_disabled',
          'リポジトリの設定で merge commit が無効です。このまま適用すると、どの PR もマージできなくなります。allow_merge_commit を有効にしてください',
        ),
      ];

const findWorkflowIssues = (
  state: GitHubState,
  templates: readonly WorkflowTemplate[],
): readonly RepoIssue[] =>
  templates.flatMap(({ path, content }) => {
    const workflow = state.workflows.find((candidate) => candidate.path === path);
    if (workflow?.kind === 'present' && workflow.content === content) {
      return [];
    }
    const problem = workflow?.kind === 'present' ? 'テンプレートと違います' : 'まだ入っていません';
    return [
      newIssue(
        'workflow_not_on_default_branch',
        `${state.repository.default_branch} の ${path} が${problem}。keel repo setup --write で書いたファイルを、PR でマージしてください`,
      ),
    ];
  });

const findCheckIssues = ({ checkRuns, repository }: GitHubState): readonly RepoIssue[] =>
  REQUIRED_CHECKS.filter(
    ({ context, integration_id }) =>
      !checkRuns.some(
        ({ name, conclusion, app }) =>
          name === context && conclusion === 'success' && app?.id === integration_id,
      ),
  ).map(({ context }) =>
    newIssue(
      'required_check_not_succeeded',
      `${repository.default_branch} の先端で、GitHub Actions の ${context} が成功した記録がありません。成功してから、もう一度実行してください`,
    ),
  );

export const planRepoSetup = ({
  state,
  localFiles,
  workflowTemplates,
}: {
  readonly project: RepoProject;
  readonly state: GitHubState;
  readonly localFiles: readonly LocalFileState[];
  readonly workflowTemplates: readonly [WorkflowTemplate, ...WorkflowTemplate[]];
}): RepoPlan => {
  const { repository, rulesets } = state;
  return {
    repository: repository.full_name,
    visibility: repository.visibility,
    planId: newRepoPlanId({ repository, rulesets, desired: DESIRED_STATE }),
    local: localFiles.map(planLocalFile),
    github: [...(rulesets.length < 2 ? [planRuleset(rulesets[0])] : []), planSettings(repository)],
    blocked: [
      ...findRulesetIssues(rulesets),
      ...findMergeMethodIssues(repository),
      ...findWorkflowIssues(state, workflowTemplates),
      ...findCheckIssues(state),
    ],
  };
};
