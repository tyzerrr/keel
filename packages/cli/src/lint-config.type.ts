import { z } from 'zod';

export const ProjectPathSchema = z.string().min(1).brand<'ProjectPath'>();

export type ProjectPath = z.infer<typeof ProjectPathSchema>;

export const FileContentSchema = z.string().brand<'FileContent'>();

export type FileContent = z.infer<typeof FileContentSchema>;

export type PathListing = {
  readonly source: 'git' | 'disk';
  readonly files: readonly ProjectPath[];
};

export const JsonObjectSchema = z.record(z.string(), z.unknown());

export type ConfigTemplate = {
  readonly path: ProjectPath;
  readonly content: FileContent;
};

export const RootPackageJsonSchema = z.object({
  dependencies: z.record(z.string(), z.unknown()).optional(),
  devDependencies: z.record(z.string(), z.unknown()).optional(),
  optionalDependencies: z.record(z.string(), z.unknown()).optional(),
  peerDependencies: z.record(z.string(), z.unknown()).optional(),
});

export const PackageNameSchema = z.object({ name: z.string().optional() });
