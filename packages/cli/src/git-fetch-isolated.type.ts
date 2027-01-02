import { z } from 'zod';
import {
  type DirectoryPath,
  DirectoryPathSchema,
  type ExecParams,
  type ExecRunner,
} from './runner.type.ts';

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

export type IsolatedExecParams = Omit<ExecParams, 'passEnv'>;

export type IsolatedExecRunner = (params: IsolatedExecParams) => ReturnType<ExecRunner>;

export const IsolatedRepositorySchema = z
  .object({
    root: DirectoryPathSchema,
    gitDir: DirectoryPathSchema,
    homeDir: DirectoryPathSchema,
  })
  .readonly();

export type IsolatedRepository = z.infer<typeof IsolatedRepositorySchema>;

export type IsolatedFetchResult = {
  readonly repository: IsolatedRepository;
  readonly commits: readonly GitCommitId[];
};

export const GitTreeEntrySchema = z
  .object({ mode: z.string(), id: z.string(), path: z.string() })
  .readonly();

export type GitTreeEntry = z.infer<typeof GitTreeEntrySchema>;

export const GitSnapshotSchema = z
  .object({
    entries: z.array(GitTreeEntrySchema).readonly(),
    packageJson: z.string().nullable(),
  })
  .readonly();

export type GitSnapshot = z.infer<typeof GitSnapshotSchema>;

export type GitTreeSnapshot = Pick<GitSnapshot, 'entries'>;

export type GitTreePair = {
  readonly frozen: GitTreeSnapshot;
  readonly head: GitTreeSnapshot;
};

export type GitSnapshotPair = {
  readonly frozen: GitSnapshot;
  readonly head: GitSnapshot;
  readonly changed: readonly GitTreeEntry['path'][];
};

export type GitSnapshotListingArgs<TLocalRevision> =
  | readonly ['ls-tree', '-r', '-z', GitCommitId | TLocalRevision]
  | readonly [
      'diff-tree',
      '-r',
      '-z',
      '--no-renames',
      '--name-only',
      '--line-prefix=/',
      GitCommitId,
      GitCommitId,
    ];

export type GitSnapshotFailure<TFailure> = {
  readonly failure: TFailure;
  readonly isHistorySuspect: boolean;
};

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
