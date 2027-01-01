import { z } from 'zod';
import { type DirectoryPath, DirectoryPathSchema, type ExecRunner } from './runner.type.ts';

export const GitCommitIdSchema = z
  .string()
  .regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
  .brand<'GitCommitId'>();

export type GitCommitId = z.infer<typeof GitCommitIdSchema>;

export const GitCommitIdsSchema = z
  .array(GitCommitIdSchema)
  .refine((ids) => new Set(ids.map((id) => id.length)).size === 1)
  .readonly();

export type GitCommitIdsInput = z.input<typeof GitCommitIdsSchema>;

export type IsolatedFetchParams = {
  readonly source: DirectoryPath;
  readonly commits: GitCommitIdsInput;
  readonly parentDir: DirectoryPath;
};

export type IsolatedFetchDeps = {
  readonly exec: ExecRunner;
};

export const IsolatedRepositorySchema = z
  .object({
    root: DirectoryPathSchema,
    gitDir: DirectoryPathSchema,
    homeDir: DirectoryPathSchema,
  })
  .readonly();

export type IsolatedRepository = z.infer<typeof IsolatedRepositorySchema>;

export const IsolatedFetchErrorSchema = z
  .object({
    kind: z.enum([
      'InvalidCommits',
      'WorkspaceFailed',
      'GitUnavailable',
      'UnsupportedGitVersion',
      'FetchRejected',
    ]),
    message: z.string(),
  })
  .readonly();

export type IsolatedFetchError = z.infer<typeof IsolatedFetchErrorSchema>;
