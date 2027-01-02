import { isAbsolute } from 'node:path';
import { z } from 'zod';
import type { AbsoluteDirectoryPath } from './exported-tree.type.ts';
import type { ExecRunner } from './runner.type.ts';

export const PnpmStoreDirSchema = z
  .string()
  .refine((path) => isAbsolute(path))
  .brand<'PnpmStoreDir'>();

export type PnpmStoreDir = z.infer<typeof PnpmStoreDirSchema>;

export type OfflineInstallParams = {
  readonly directory: AbsoluteDirectoryPath;
  readonly storeDir: PnpmStoreDir;
  readonly homeDir: AbsoluteDirectoryPath;
};

export type OfflineInstallDeps = {
  readonly exec: ExecRunner;
};

const DependencyMapSchema = z.record(z.string(), z.unknown()).default({});

export const DependencySpecifiersSchema = z
  .object({
    dependencies: DependencyMapSchema,
    devDependencies: DependencyMapSchema,
    optionalDependencies: DependencyMapSchema,
  })
  .transform((manifest) =>
    [manifest.dependencies, manifest.devDependencies, manifest.optionalDependencies]
      .flatMap((dependencies) => Object.entries(dependencies))
      .flatMap(([name, specifier]) => (typeof specifier === 'string' ? [{ name, specifier }] : [])),
  );

export type DependencySpecifiers = z.infer<typeof DependencySpecifiersSchema>;

export const ListedProjectsSchema = z
  .array(z.object({ path: z.string() }))
  .transform((projects) => projects.map(({ path }) => path));

export const InstalledProjectsSchema = z
  .object({ projects: z.record(z.string(), z.unknown()) })
  .transform(({ projects }) => Object.keys(projects));

export const TreeLocationSchema = z.enum(['project', 'modules', 'dependency']);

export type TreeLocation = z.infer<typeof TreeLocationSchema>;

export const ReferenceSourceSchema = z
  .object({ kind: z.enum(['manifest', 'lockfile', 'installed']), path: z.string() })
  .readonly();

export type ReferenceSource = z.infer<typeof ReferenceSourceSchema>;

export const OfflineInstallErrorSchema = z
  .object({
    kind: z.enum([
      'PnpmUnavailable',
      'UnsupportedSource',
      'StoreIncomplete',
      'LockfileMismatch',
      'LinkTargetMissing',
      'ProjectOutside',
      'Unverifiable',
      'InstallFailed',
    ]),
    message: z.string(),
    unredactedOutput: z.string(),
  })
  .readonly();

export type OfflineInstallError = z.infer<typeof OfflineInstallErrorSchema>;
