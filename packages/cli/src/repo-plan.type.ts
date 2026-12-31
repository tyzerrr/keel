import { z } from 'zod';
import type { ProjectRepository, ProjectShape } from './project-shape.type.ts';
import type {
  CheckContext,
  GitHubRepository,
  IntegrationId,
  KeelRulesetSpec,
  RepositoryName,
  RepositoryVisibility,
  WorkflowContent,
  WorkflowPath,
} from './repo-github.type.ts';

export type JsonValue =
  string | number | boolean | null | readonly JsonValue[] | { readonly [key: string]: JsonValue };

export type RepoProject = Extract<ProjectShape, { readonly kind: 'project' }> & {
  readonly repository: Extract<ProjectRepository, { readonly kind: 'root' }>;
};

export const PlanIdSchema = z
  .string()
  .regex(/^[0-9a-f]{64}$/)
  .brand<'PlanId'>();

export type PlanId = z.infer<typeof PlanIdSchema>;

export const LocalFilePathSchema = z.string().min(1).brand<'LocalFilePath'>();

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

export const RepositorySettingFieldSchema = z.enum(['allow_auto_merge', 'delete_branch_on_merge']);

export type RepositorySettingField = z.infer<typeof RepositorySettingFieldSchema>;

export type PinnedStatusCheck = {
  readonly context: CheckContext;
  readonly integration_id: IntegrationId;
};

export type RepoDesiredState = {
  readonly settings: Pick<GitHubRepository, RepositorySettingField>;
  readonly ruleset: KeelRulesetSpec;
};

export type FieldDiff<Field extends string> = {
  readonly field: Field;
  readonly from: JsonValue;
  readonly to: JsonValue;
};

export type LocalFilePlan = {
  readonly path: LocalFilePath;
  readonly action: 'none' | 'create' | 'update';
};

export type GitHubPlan =
  | {
      readonly target: 'ruleset';
      readonly action: 'none' | 'create' | 'update';
      readonly diff: readonly FieldDiff<RulesetField>[];
    }
  | {
      readonly target: 'repository';
      readonly action: 'none' | 'update';
      readonly diff: readonly FieldDiff<RepositorySettingField>[];
    };

export const RepoIssueCodeSchema = z.enum([
  'ruleset_ambiguous',
  'merge_commit_disabled',
  'workflow_not_on_default_branch',
  'required_check_not_succeeded',
]);

export type RepoIssueCode = z.infer<typeof RepoIssueCodeSchema>;

export const RepoIssueMessageSchema = z.string().min(1).brand<'RepoIssueMessage'>();

export type RepoIssueMessage = z.infer<typeof RepoIssueMessageSchema>;

export type RepoIssue = {
  readonly code: RepoIssueCode;
  readonly message: RepoIssueMessage;
};

export type RepoPlan = {
  readonly repository: RepositoryName;
  readonly visibility: RepositoryVisibility;
  readonly planId: PlanId;
  readonly local: readonly LocalFilePlan[];
  readonly github: readonly GitHubPlan[];
  readonly blocked: readonly RepoIssue[];
};
