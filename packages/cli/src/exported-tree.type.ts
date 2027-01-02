import { isAbsolute } from 'node:path';
import { z } from 'zod';
import type { GitCommitId, IsolatedRepository } from './git-fetch-isolated.type.ts';
import { type DirectoryPath, DirectoryPathSchema, type ExecRunner } from './runner.type.ts';

export const AbsoluteDirectoryPathSchema = DirectoryPathSchema.refine((path) =>
  isAbsolute(path),
).brand<'AbsoluteDirectoryPath'>();

export type AbsoluteDirectoryPath = z.infer<typeof AbsoluteDirectoryPathSchema>;

export const EnvironmentExitCodeSchema = z.union([
  z.literal(124),
  z.literal(127),
  z.literal(130),
  z.literal(137),
  z.literal(143),
]);

export const DirectoryMarkSchema = z
  .string()
  .regex(/^\d+:\d+:\d+$/)
  .brand<'DirectoryMark'>();

export type DirectoryMark = z.infer<typeof DirectoryMarkSchema>;

export const ExportedTreeSchema = z
  .object({ directory: AbsoluteDirectoryPathSchema, mark: DirectoryMarkSchema })
  .readonly();

export type ExportedTree = z.infer<typeof ExportedTreeSchema>;

export type TreeExportParams = {
  readonly repository: IsolatedRepository;
  readonly commit: GitCommitId;
  readonly directory: DirectoryPath;
};

export const TreeEntrySchema = z
  .object({
    mode: z
      .string()
      .regex(/^[0-7]{6}$/)
      .brand<'TreeEntryMode'>(),
    objectId: z
      .string()
      .regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
      .brand<'GitObjectId'>(),
    path: z.string().min(1).brand<'TreeEntryPath'>(),
  })
  .readonly();

export type TreeEntry = z.infer<typeof TreeEntrySchema>;

export const TreeEntriesSchema = z.array(TreeEntrySchema).readonly();

export type ExpectedLinks = ReadonlyMap<string, TreeEntry['objectId']>;

export const UserIdSchema = z.number().int().min(0).brand<'UserId'>();

export type UserId = z.infer<typeof UserIdSchema>;

export type TreeExportDeps = {
  readonly exec: ExecRunner;
  readonly currentUserId: UserId;
};

export const TreeExportErrorSchema = z
  .object({
    kind: z.enum([
      'DestinationRejected',
      'WorkspaceFailed',
      'GitUnavailable',
      'TreeRejected',
      'LinkRejected',
    ]),
    message: z.string(),
  })
  .readonly();

export type TreeExportError = z.infer<typeof TreeExportErrorSchema>;

export const TreeWorkspaceErrorSchema = z
  .object({ kind: z.literal('WorkspaceFailed'), message: z.string() })
  .readonly();

export type TreeWorkspaceError = z.infer<typeof TreeWorkspaceErrorSchema>;

export const TreeRemovalErrorSchema = z
  .object({ kind: z.enum(['WorkspaceFailed', 'RemovalRejected']), message: z.string() })
  .readonly();

export type TreeRemovalError = z.infer<typeof TreeRemovalErrorSchema>;
