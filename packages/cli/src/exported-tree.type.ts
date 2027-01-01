import { isAbsolute } from 'node:path';
import { z } from 'zod';
import type { GitCommitId, IsolatedRepository } from './git-fetch-isolated.type.ts';
import { type DirectoryPath, DirectoryPathSchema, type ExecRunner } from './runner.type.ts';

export type CommandDeps = {
  readonly exec: ExecRunner;
};

export const EnvironmentExitCodeSchema = z.union([
  z.literal(124),
  z.literal(126),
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
  .object({ directory: DirectoryPathSchema, mark: DirectoryMarkSchema })
  .readonly();

export type ExportedTree = z.infer<typeof ExportedTreeSchema>;

export type TreeExportParams = {
  readonly repository: IsolatedRepository;
  readonly commit: GitCommitId;
  readonly directory: DirectoryPath;
};

export const TreeExportErrorSchema = z
  .object({
    kind: z.enum([
      'DestinationRejected',
      'WorkspaceFailed',
      'GitUnavailable',
      'TreeRejected',
      'LinkRejected',
      'RemovalRejected',
    ]),
    message: z.string(),
  })
  .readonly();

export type TreeExportError = z.infer<typeof TreeExportErrorSchema>;

export const PnpmStoreDirSchema = z
  .string()
  .refine((path) => isAbsolute(path))
  .brand<'PnpmStoreDir'>();

export type PnpmStoreDir = z.infer<typeof PnpmStoreDirSchema>;

export type OfflineInstallParams = {
  readonly directory: DirectoryPath;
  readonly storeDir: PnpmStoreDir;
  readonly homeDir: DirectoryPath;
};

const DependencyMapSchema = z.record(z.string(), z.string()).default({});

export const LocalDependenciesSchema = z
  .object({
    dependencies: DependencyMapSchema,
    devDependencies: DependencyMapSchema,
    optionalDependencies: DependencyMapSchema,
  })
  .transform((manifest) => [
    ...Object.entries(manifest.dependencies),
    ...Object.entries(manifest.devDependencies),
    ...Object.entries(manifest.optionalDependencies),
  ]);

export const OfflineInstallErrorSchema = z
  .object({
    kind: z.enum([
      'PnpmUnavailable',
      'StoreIncomplete',
      'LockfileMismatch',
      'LinkTargetMissing',
      'InstallFailed',
    ]),
    message: z.string(),
    unredactedOutput: z.string(),
  })
  .readonly();

export type OfflineInstallError = z.infer<typeof OfflineInstallErrorSchema>;
