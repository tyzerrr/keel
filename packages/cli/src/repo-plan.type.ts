import { z } from 'zod';
import type { ProjectRepository, ProjectShape } from './project-shape.type.ts';
import {
  type CheckContext,
  type IntegrationId,
  type JsonValue,
  JsonValueSchema,
  type KeelRulesetSpec,
  RepositoryNameSchema,
  RepositoryVisibilitySchema,
  type RulesetExtraField,
  type WorkflowContent,
  type WorkflowPath,
} from './repo-github.type.ts';

export type RepoProject = Extract<ProjectShape, { readonly kind: 'project' }> & {
  readonly repository: Extract<ProjectRepository, { readonly kind: 'root' }>;
};

export const PlanIdSchema = z
  .string()
  .regex(/^[0-9a-f]{64}$/)
  .brand<'PlanId'>();

export type PlanId = z.infer<typeof PlanIdSchema>;

export const LocalFilePathSchema = z
  .string()
  .regex(/^(?!(?:[^/]*\/)*(?:\.{1,2}|\.git)(?:\/|$))[^/\\\0]+(?:\/[^/\\\0]+)*$/i)
  .brand<'LocalFilePath'>();

export type LocalFilePath = z.infer<typeof LocalFilePathSchema>;

export type LocalFileState = {
  readonly path: LocalFilePath;
  readonly policy: 'exact' | 'seed';
  readonly state: 'absent' | 'same' | 'different';
};

export type WorkflowTemplate = {
  readonly path: WorkflowPath;
  readonly content: WorkflowContent;
};

export const RulesetFieldSchema = z.enum([
  'target',
  'enforcement',
  'conditions.ref_name.include',
  'conditions.ref_name.exclude',
  'bypass_actors',
  'rules',
  'pull_request.allowed_merge_methods',
  'pull_request.dismiss_stale_reviews_on_push',
  'pull_request.require_code_owner_review',
  'pull_request.require_last_push_approval',
  'pull_request.required_approving_review_count',
  'pull_request.required_review_thread_resolution',
  'required_status_checks.required_status_checks',
  'required_status_checks.strict_required_status_checks_policy',
]);

export type RulesetField = z.infer<typeof RulesetFieldSchema>;

export type RulesetView = Readonly<Record<RulesetField, JsonValue>>;

export const RulesetExtraPathSchema = z.string().min(1).brand<'RulesetExtraPath'>();

export type RulesetExtraPath = z.infer<typeof RulesetExtraPathSchema>;

export const DesiredSettingsSchema = z
  .object({
    allow_merge_commit: z.boolean().default(true),
    allow_auto_merge: z.boolean().default(true),
    delete_branch_on_merge: z.boolean().default(true),
  })
  .strict();

export type DesiredSettings = Readonly<z.infer<typeof DesiredSettingsSchema>>;

export const RepositorySettingFieldSchema = DesiredSettingsSchema.keyof();

export type RepositorySettingField = z.infer<typeof RepositorySettingFieldSchema>;

export type PinnedStatusCheck = {
  readonly context: CheckContext;
  readonly integration_id: IntegrationId;
};

export type RepoDesiredState = {
  readonly settings: DesiredSettings;
  readonly ruleset: KeelRulesetSpec;
  readonly githubDefaults: readonly RulesetExtraField[];
};

const diffValues = { from: JsonValueSchema, to: JsonValueSchema };

export const RulesetDiffSchema = z
  .object({ field: z.union([RulesetFieldSchema, RulesetExtraPathSchema]), ...diffValues })
  .strict()
  .readonly();

export type RulesetDiff = z.infer<typeof RulesetDiffSchema>;

export const RepositoryDiffSchema = z
  .object({ field: RepositorySettingFieldSchema, ...diffValues })
  .strict()
  .readonly();

export type RepositoryDiff = z.infer<typeof RepositoryDiffSchema>;

export const RulesetRemovalSchema = z
  .object({ field: RulesetFieldSchema, value: JsonValueSchema })
  .strict()
  .readonly();

export type RulesetRemoval = z.infer<typeof RulesetRemovalSchema>;

export const LocalFilePlanSchema = z
  .object({ path: LocalFilePathSchema, action: z.enum(['none', 'create', 'update']) })
  .strict()
  .readonly();

export type LocalFilePlan = z.infer<typeof LocalFilePlanSchema>;

export const GitHubPlanSchema = z
  .discriminatedUnion('target', [
    z
      .object({
        target: z.literal('ruleset'),
        action: z.enum(['none', 'create', 'update']),
        diff: z.array(RulesetDiffSchema).readonly(),
        removals: z.array(RulesetRemovalSchema).readonly(),
      })
      .strict(),
    z
      .object({
        target: z.literal('repository'),
        action: z.enum(['none', 'update']),
        diff: z.array(RepositoryDiffSchema).readonly(),
      })
      .strict(),
  ])
  .readonly();

export type GitHubPlan = z.infer<typeof GitHubPlanSchema>;

export const RepoIssueCodeSchema = z.enum([
  'ruleset_ambiguous',
  'workflow_not_on_default_branch',
  'required_check_not_succeeded',
]);

export type RepoIssueCode = z.infer<typeof RepoIssueCodeSchema>;

export const RepoIssueMessageSchema = z.string().min(1).brand<'RepoIssueMessage'>();

export type RepoIssueMessage = z.infer<typeof RepoIssueMessageSchema>;

export const RepoIssueSchema = z
  .object({ code: RepoIssueCodeSchema, message: RepoIssueMessageSchema })
  .strict()
  .readonly();

export type RepoIssue = z.infer<typeof RepoIssueSchema>;

export const RepoPlanSchema = z
  .object({
    repository: RepositoryNameSchema,
    visibility: RepositoryVisibilitySchema,
    planId: PlanIdSchema,
    local: z.array(LocalFilePlanSchema).readonly(),
    github: z.array(GitHubPlanSchema).readonly(),
    blocked: z.array(RepoIssueSchema).readonly(),
  })
  .strict()
  .readonly();

export type RepoPlan = z.infer<typeof RepoPlanSchema>;
