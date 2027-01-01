import { z } from 'zod';
import {
  GitHubReadErrorCodeSchema,
  type GitHubState,
  type RepositoryName,
} from './repo-github.type.ts';
import {
  LocalFilePathSchema,
  type LocalFileState,
  PlanIdSchema,
  RepoIssueCodeSchema,
  type RepoPlan,
  RepoPlanSchema,
  type RepoProject,
  type WorkflowTemplate,
} from './repo-plan.type.ts';
import type { DirectoryPath, DurationMs, ExecRunner } from './runner.type.ts';

export const RepoSetupActionSchema = z
  .discriminatedUnion('kind', [
    z.object({ kind: z.literal('plan') }).strict(),
    z.object({ kind: z.literal('write') }).strict(),
    z.object({ kind: z.literal('apply'), planId: PlanIdSchema }).strict(),
  ])
  .readonly();

export type RepoSetupAction = z.infer<typeof RepoSetupActionSchema>;

export const LocalFileContentSchema = z.string().brand<'LocalFileContent'>();

export type LocalFileContent = z.infer<typeof LocalFileContentSchema>;

export const LocalFileSchema = z
  .object({
    path: LocalFilePathSchema,
    policy: z.enum(['exact', 'seed']),
    content: LocalFileContentSchema,
  })
  .strict()
  .readonly();

export type LocalFile = z.infer<typeof LocalFileSchema>;

export const LocalFileListSchema = z
  .array(LocalFileSchema)
  .readonly()
  .superRefine((files, ctx) => {
    const keys = files.map(({ path }) => path.toLowerCase());
    const repeated = files
      .map(({ path }) => path)
      .filter((path) => keys.filter((key) => key === path.toLowerCase()).length > 1);
    if (repeated.length > 0) {
      ctx.addIssue({
        code: 'custom',
        message: `同じパスが 2 回以上あります（大文字と小文字の違いは区別しません）: ${repeated.join(', ')}`,
      });
    }
  })
  .brand<'LocalFileList'>();

export type LocalFileList = z.infer<typeof LocalFileListSchema>;

export type RepoSetupParams = {
  readonly cwd: DirectoryPath;
  readonly tempDir: DirectoryPath;
  readonly repository?: RepositoryName | undefined;
  readonly action: RepoSetupAction;
  readonly workflowTemplates: readonly [WorkflowTemplate, ...WorkflowTemplate[]];
  readonly otherFiles: readonly LocalFile[];
  readonly exec?: ExecRunner | undefined;
};

export type RepoSetupDependencies = {
  readonly wait: (durationMs: DurationMs) => Promise<void>;
};

export const RepoSetupCodeSchema = z.enum([
  ...RepoIssueCodeSchema.options,
  ...GitHubReadErrorCodeSchema.options,
  'apply_incomplete',
  'write_incomplete',
  'project_shape',
  'plan_changed',
  'invalid_options',
  'local_path_invalid',
]);

export type RepoSetupCode = z.infer<typeof RepoSetupCodeSchema>;

export const RepoSetupMessageSchema = z.string().min(1).brand<'RepoSetupMessage'>();

export type RepoSetupMessage = z.infer<typeof RepoSetupMessageSchema>;

export const RepoSetupModeSchema = z.enum(['plan', 'written', 'applied']);

export type RepoSetupMode = z.infer<typeof RepoSetupModeSchema>;

export const RepoSetupFailureExitCodeSchema = z.union([z.literal(1), z.literal(2), z.literal(3)]);

export type RepoSetupFailureExitCode = z.infer<typeof RepoSetupFailureExitCodeSchema>;

const planFields = RepoPlanSchema.unwrap().shape;

const failureFields = {
  command: z.literal('repo setup'),
  ok: z.literal(false),
  exitCode: RepoSetupFailureExitCodeSchema,
  code: RepoSetupCodeSchema,
  message: RepoSetupMessageSchema,
};

export const RepoSetupReportSchema = z.union([
  z
    .object({
      command: z.literal('repo setup'),
      ok: z.literal(true),
      exitCode: z.literal(0),
      mode: RepoSetupModeSchema,
      ...planFields,
    })
    .strict()
    .readonly(),
  z
    .object({ ...failureFields, ...planFields })
    .strict()
    .readonly(),
  z.object(failureFields).strict().readonly(),
]);

export type RepoSetupReport = z.infer<typeof RepoSetupReportSchema>;

export type RepoSetupFailure = {
  readonly kind: 'RepoSetup';
  readonly code: RepoSetupCode;
  readonly message: RepoSetupMessage;
  readonly plan: RepoPlan | null;
};

export type RepoSetupContext = {
  readonly wait: RepoSetupDependencies['wait'];
  readonly exec: ExecRunner;
  readonly tempDir: DirectoryPath;
  readonly project: RepoProject;
  readonly repository: RepositoryName;
  readonly workflowTemplates: RepoSetupParams['workflowTemplates'];
  readonly files: LocalFileList;
};

export type RepoSetupObservation = {
  readonly state: GitHubState;
  readonly plan: RepoPlan;
};

export const ApplicablePlanSchema = RepoPlanSchema.refine(
  ({ blocked }) => blocked.length === 0,
).brand<'ApplicablePlan'>();

export type ApplicablePlan = z.infer<typeof ApplicablePlanSchema>;

export type ApplicableObservation = {
  readonly state: GitHubState;
  readonly plan: ApplicablePlan;
};

export type RepoSetupOutcome = {
  readonly mode: RepoSetupMode;
  readonly plan: RepoPlan;
};

export type LocalFileCondition = LocalFileState['state'];

export type LocalEntryCondition = 'absent' | 'present';
