import { z } from 'zod';
import type { DirectoryPath, ExecRunner } from './runner.type.ts';

export type JsonValue =
  string | number | boolean | null | readonly JsonValue[] | { readonly [key: string]: JsonValue };

export const JsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(JsonValueSchema).readonly(),
    z.record(JsonValueSchema).readonly(),
  ]),
);

export const RepositoryNameSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9-]*\/(?!\.{1,2}$)[\w.-]+$/)
  .brand<'RepositoryName'>();

export type RepositoryName = z.infer<typeof RepositoryNameSchema>;

export const BranchNameSchema = z.string().min(1).brand<'BranchName'>();

export type BranchName = z.infer<typeof BranchNameSchema>;

export const CommitShaSchema = z
  .string()
  .regex(/^[0-9a-f]{40}$/)
  .brand<'CommitSha'>();

export type CommitSha = z.infer<typeof CommitShaSchema>;

export const WorkflowPathSchema = z
  .string()
  .regex(/^\.github\/workflows\/[\w-][\w.-]*\.ya?ml$/)
  .brand<'WorkflowPath'>();

export type WorkflowPath = z.infer<typeof WorkflowPathSchema>;

export const WorkflowContentSchema = z.string().brand<'WorkflowContent'>();

export type WorkflowContent = z.infer<typeof WorkflowContentSchema>;

export const CheckContextSchema = z.string().min(1).brand<'CheckContext'>();

export type CheckContext = z.infer<typeof CheckContextSchema>;

export const CheckConclusionSchema = z.string().min(1).brand<'CheckConclusion'>();

export type CheckConclusion = z.infer<typeof CheckConclusionSchema>;

export const IntegrationIdSchema = z.number().int().positive().brand<'IntegrationId'>();

export type IntegrationId = z.infer<typeof IntegrationIdSchema>;

export const RulesetIdSchema = z.number().int().positive().safe().brand<'RulesetId'>();

export type RulesetId = z.infer<typeof RulesetIdSchema>;

export const RulesetNameSchema = z.string().min(1).brand<'RulesetName'>();

export type RulesetName = z.infer<typeof RulesetNameSchema>;

export const KeelRulesetNameSchema = z.literal('keel');

export const RefPatternSchema = z.string().min(1).brand<'RefPattern'>();

export type RefPattern = z.infer<typeof RefPatternSchema>;

export const BypassActorIdSchema = z.number().int().brand<'BypassActorId'>();

export const BypassActorTypeSchema = z.string().min(1).brand<'BypassActorType'>();

export const BypassModeSchema = z.string().min(1).brand<'BypassMode'>();

export const ApprovalCountSchema = z.number().int().min(0).brand<'ApprovalCount'>();

export const ByteSizeSchema = z.number().int().min(0).brand<'ByteSize'>();

export const Base64TextSchema = z.string().brand<'Base64Text'>();

export const RepositoryVisibilitySchema = z.enum(['public', 'private', 'internal']);

export type RepositoryVisibility = z.infer<typeof RepositoryVisibilitySchema>;

export const GitHubRepositorySchema = z
  .object({
    full_name: RepositoryNameSchema,
    visibility: RepositoryVisibilitySchema,
    default_branch: BranchNameSchema,
    allow_auto_merge: z.boolean(),
    delete_branch_on_merge: z.boolean(),
    allow_merge_commit: z.boolean(),
    allow_squash_merge: z.boolean(),
    allow_rebase_merge: z.boolean(),
  })
  .readonly();

export type GitHubRepository = z.infer<typeof GitHubRepositorySchema>;

export const GitHubBranchSchema = z
  .object({ commit: z.object({ sha: CommitShaSchema }).readonly() })
  .readonly();

export const RulesetListPagesSchema = z
  .array(z.array(z.object({ id: RulesetIdSchema, name: RulesetNameSchema }).readonly()).readonly())
  .readonly();

export const BypassActorSchema = z
  .object({
    actor_id: BypassActorIdSchema.nullable(),
    actor_type: BypassActorTypeSchema,
    bypass_mode: BypassModeSchema,
  })
  .readonly();

export type BypassActor = z.infer<typeof BypassActorSchema>;

export const RequiredStatusCheckSchema = z
  .object({ context: CheckContextSchema, integration_id: IntegrationIdSchema.nullish() })
  .readonly();

export type RequiredStatusCheck = z.infer<typeof RequiredStatusCheckSchema>;

export const PullRequestRuleSchema = z
  .object({
    type: z.literal('pull_request'),
    parameters: z
      .object({
        allowed_merge_methods: z
          .array(z.enum(['merge', 'squash', 'rebase']))
          .readonly()
          .optional(),
        dismiss_stale_reviews_on_push: z.boolean(),
        require_code_owner_review: z.boolean(),
        require_last_push_approval: z.boolean(),
        required_approving_review_count: ApprovalCountSchema,
        required_review_thread_resolution: z.boolean(),
      })
      .readonly(),
  })
  .readonly();

export const RequiredStatusChecksRuleSchema = z
  .object({
    type: z.literal('required_status_checks'),
    parameters: z
      .object({
        required_status_checks: z.array(RequiredStatusCheckSchema).readonly(),
        strict_required_status_checks_policy: z.boolean(),
      })
      .readonly(),
  })
  .readonly();

export const PlainRuleTypeSchema = z
  .string()
  .regex(/^(?!(?:pull_request|required_status_checks)$).+$/)
  .brand<'PlainRuleType'>();

export const PlainRuleSchema = z.object({ type: PlainRuleTypeSchema }).readonly();

export const RulesetRuleSchema = z.union([
  PullRequestRuleSchema,
  RequiredStatusChecksRuleSchema,
  PlainRuleSchema,
]);

export type RulesetRule = z.infer<typeof RulesetRuleSchema>;

const keelRulesetFields = {
  name: KeelRulesetNameSchema,
  target: z.enum(['branch', 'tag', 'push']),
  enforcement: z.enum(['active', 'disabled', 'evaluate']),
  conditions: z
    .object({
      ref_name: z
        .object({
          include: z.array(RefPatternSchema).readonly(),
          exclude: z.array(RefPatternSchema).readonly(),
        })
        .readonly(),
    })
    .readonly(),
  rules: z.array(RulesetRuleSchema).readonly(),
};

export const KeelRulesetSpecSchema = z
  .object({ ...keelRulesetFields, bypass_actors: z.array(BypassActorSchema).readonly() })
  .readonly();

export type KeelRulesetSpec = z.infer<typeof KeelRulesetSpecSchema>;

export const KeelRulesetResponseSchema = z
  .object({
    ...keelRulesetFields,
    id: RulesetIdSchema,
    bypass_actors: z.array(BypassActorSchema).readonly().optional(),
  })
  .readonly();

export const RulesetReadingSchema = z.record(JsonValueSchema).transform((raw, ctx) => {
  const ruleset = KeelRulesetResponseSchema.safeParse(raw);
  if (ruleset.success) {
    return { ruleset: ruleset.data, raw };
  }
  ruleset.error.issues.forEach(ctx.addIssue);
  return z.NEVER;
});

export const RulesetContainerSchema = z.string().min(1).brand<'RulesetContainer'>();

export type RulesetContainer = z.infer<typeof RulesetContainerSchema>;

export const RulesetFieldKeySchema = z.string().brand<'RulesetFieldKey'>();

export type RulesetFieldKey = z.infer<typeof RulesetFieldKeySchema>;

export type RulesetExtraField = {
  readonly container: RulesetContainer;
  readonly key: RulesetFieldKey;
  readonly value: JsonValue;
};

export type KeelRuleset = KeelRulesetSpec & {
  readonly id: RulesetId;
  readonly unknownFields: readonly RulesetExtraField[];
};

export type ParsedValue =
  JsonValue | undefined | readonly ParsedValue[] | { readonly [key: string]: ParsedValue };

export const GitHubFileSchema = z
  .object({
    type: z.literal('file'),
    encoding: z.literal('base64'),
    size: ByteSizeSchema,
    content: Base64TextSchema,
  })
  .readonly();

export type GitHubFile = z.infer<typeof GitHubFileSchema>;

export const CheckRunSchema = z
  .object({
    name: CheckContextSchema,
    conclusion: CheckConclusionSchema.nullable(),
    app: z.object({ id: IntegrationIdSchema }).readonly().nullable(),
  })
  .readonly();

export type CheckRun = z.infer<typeof CheckRunSchema>;

export const CheckRunPagesSchema = z
  .array(z.object({ check_runs: z.array(CheckRunSchema).readonly() }).readonly())
  .readonly();

export type DefaultBranchWorkflow =
  | { readonly kind: 'absent'; readonly path: WorkflowPath }
  | { readonly kind: 'present'; readonly path: WorkflowPath; readonly content: WorkflowContent };

export type GitHubState = {
  readonly repository: GitHubRepository;
  readonly rulesets: readonly KeelRuleset[];
  readonly workflows: readonly DefaultBranchWorkflow[];
  readonly checkRuns: readonly CheckRun[];
};

export const GhApiPathSchema = z
  .string()
  .regex(/^repos\/[A-Za-z0-9-]+(?:\/(?!\.{1,2}(?:[/?]|$))[\w.~%!'()*-]+)+(?:\?[\w.~%!'()*=&-]+)?$/)
  .brand<'GhApiPath'>();

export type GhApiPath = z.infer<typeof GhApiPathSchema>;

export const GhApiRequestSchema = z
  .object({
    method: z.literal('GET'),
    path: GhApiPathSchema,
    pages: z.enum(['single', 'all']),
  })
  .strict()
  .readonly()
  .brand<'GhApiRequest'>();

export type GhApiRequest = z.infer<typeof GhApiRequestSchema>;

export type GhContext = { readonly exec: ExecRunner; readonly cwd: DirectoryPath };

export type RepositoryContext = GhContext & { readonly repository: RepositoryName };

export type GhApiResponse =
  { readonly kind: 'found'; readonly body: unknown } | { readonly kind: 'not_found' };

export const GitHubReadErrorCodeSchema = z.enum([
  'gh_unavailable',
  'gh_unauthenticated',
  'permission_denied',
  'unverified',
]);

export type GitHubReadErrorCode = z.infer<typeof GitHubReadErrorCodeSchema>;

export const GitHubReadMessageSchema = z.string().min(1).brand<'GitHubReadMessage'>();

export type GitHubReadMessage = z.infer<typeof GitHubReadMessageSchema>;

export type GitHubReadError = {
  readonly kind: 'GitHubRead';
  readonly code: GitHubReadErrorCode;
  readonly message: GitHubReadMessage;
};
