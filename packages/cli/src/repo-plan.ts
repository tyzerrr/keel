import { createHash } from 'node:crypto';
import {
  ApprovalCountSchema,
  CheckContextSchema,
  type GitHubRepository,
  type GitHubState,
  IntegrationIdSchema,
  type JsonValue,
  type KeelRuleset,
  type KeelRulesetSpec,
  PlainRuleTypeSchema,
  RefPatternSchema,
  type RequiredStatusCheck,
  RulesetContainerSchema,
  type RulesetExtraField,
  RulesetFieldKeySchema,
} from './repo-github.type.ts';
import {
  DesiredSettingsSchema,
  type GitHubPlan,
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
  type RulesetDiff,
  type RulesetExtraPath,
  RulesetExtraPathSchema,
  RulesetFieldSchema,
  type RulesetRemoval,
  type RulesetView,
  type WorkflowTemplate,
} from './repo-plan.type.ts';

const GITHUB_ACTIONS_INTEGRATION_ID = IntegrationIdSchema.parse(15_368);
const KEEL_VERIFY = CheckContextSchema.parse('Keel Verify');
const DEFAULT_BRANCH = RefPatternSchema.parse('~DEFAULT_BRANCH');
const DELETION = PlainRuleTypeSchema.parse('deletion');
const NON_FAST_FORWARD = PlainRuleTypeSchema.parse('non_fast_forward');
const NO_APPROVALS = ApprovalCountSchema.parse(0);
const PULL_REQUEST_PARAMETERS = RulesetContainerSchema.parse('rules[pull_request].parameters');
const STATUS_CHECK_PARAMETERS = RulesetContainerSchema.parse(
  'rules[required_status_checks].parameters',
);

export const REQUIRED_CHECKS: readonly PinnedStatusCheck[] = [
  { context: KEEL_VERIFY, integration_id: GITHUB_ACTIONS_INTEGRATION_ID },
];

export const DESIRED_STATE: RepoDesiredState = {
  settings: DesiredSettingsSchema.parse({}),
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
  githubDefaults: [
    {
      container: PULL_REQUEST_PARAMETERS,
      key: RulesetFieldKeySchema.parse('require_extra_approval_for_unattributed_changes'),
      value: true,
    },
    {
      container: PULL_REQUEST_PARAMETERS,
      key: RulesetFieldKeySchema.parse('required_reviewers'),
      value: [],
    },
    {
      container: STATUS_CHECK_PARAMETERS,
      key: RulesetFieldKeySchema.parse('do_not_enforce_on_create'),
      value: false,
    },
  ],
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

const isSameValue = (left: JsonValue, right: JsonValue): boolean =>
  newCanonicalJson(left) === newCanonicalJson(right);

const newSortedList = <Value extends JsonValue>(values: readonly Value[]): readonly Value[] =>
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
            statusChecks.required_status_checks.map(
              ({ context, integration_id }) =>
                ({ context, integration_id: integration_id ?? null }) satisfies Readonly<
                  Record<keyof RequiredStatusCheck, JsonValue>
                >,
            ),
          ),
    'required_status_checks.strict_required_status_checks_policy':
      statusChecks?.strict_required_status_checks_policy ?? null,
  };
};

const newDiff = <Field extends string>(params: {
  readonly fields: readonly Field[];
  readonly current: Readonly<Record<Field, JsonValue>> | null;
  readonly desired: Readonly<Record<Field, JsonValue>>;
}): readonly { readonly field: Field; readonly from: JsonValue; readonly to: JsonValue }[] =>
  params.fields.flatMap((field) => {
    const from = params.current === null ? null : params.current[field];
    const to = params.desired[field];
    return isSameValue(from, to) ? [] : [{ field, from, to }];
  });

export const newRepoPlanId = (params: {
  readonly repository: GitHubRepository;
  readonly rulesets: readonly KeelRuleset[];
  readonly desired: RepoDesiredState;
}): PlanId => {
  const subject = newCanonicalJson({
    repository: params.repository,
    rulesets: newSortedList(
      params.rulesets.map((ruleset) => ({
        id: ruleset.id,
        view: newRulesetView(ruleset),
        unknownFields: newSortedList(ruleset.unknownFields),
      })),
    ),
    desired: {
      settings: params.desired.settings,
      ruleset: newRulesetView(params.desired.ruleset),
      githubDefaults: newSortedList(params.desired.githubDefaults),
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

const newExtraPath = (path: string): RulesetExtraPath => RulesetExtraPathSchema.parse(path);

const diffUnknownFields = (fields: readonly RulesetExtraField[]): readonly RulesetDiff[] =>
  fields.flatMap(({ container, key, value }) => {
    const known = DESIRED_STATE.githubDefaults.find(
      (candidate) => candidate.container === container && candidate.key === key,
    );
    return known !== undefined && isSameValue(known.value, value)
      ? []
      : [
          {
            field: newExtraPath(`${container}.${key}`),
            from: value,
            to: known?.value ?? null,
          },
        ];
  });

const newItems = (value: JsonValue): readonly JsonValue[] => (Array.isArray(value) ? value : []);

const findRemovedItems = (
  current: readonly JsonValue[],
  desired: readonly JsonValue[],
): readonly JsonValue[] =>
  desired.reduce<readonly JsonValue[]>((rest, item) => {
    const index = rest.findIndex((candidate) => isSameValue(candidate, item));
    return index === -1 ? rest : rest.toSpliced(index, 1);
  }, current);

const findRemovals = (current: RulesetView, desired: RulesetView): readonly RulesetRemoval[] =>
  RulesetFieldSchema.options.flatMap((field) =>
    findRemovedItems(newItems(current[field]), newItems(desired[field])).map((value) => ({
      field,
      value,
    })),
  );

const planRuleset = (ruleset: KeelRuleset | undefined): GitHubPlan => {
  const desired = newRulesetView(DESIRED_STATE.ruleset);
  const current = ruleset === undefined ? null : newRulesetView(ruleset);
  const diff = newDiff({ fields: RulesetFieldSchema.options, current, desired });
  if (ruleset === undefined || current === null) {
    return { target: 'ruleset', action: 'create', diff, removals: [] };
  }
  const fullDiff = [...diff, ...newSortedList(diffUnknownFields(ruleset.unknownFields))];
  return {
    target: 'ruleset',
    action: fullDiff.length === 0 ? 'none' : 'update',
    diff: fullDiff,
    removals: findRemovals(current, desired),
  };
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
      ...findWorkflowIssues(state, workflowTemplates),
      ...findCheckIssues(state),
    ],
  };
};
