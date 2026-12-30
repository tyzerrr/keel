import { z } from 'zod';

export const TargetDocCollectionSchema = z
  .object({
    paths: z.array(z.string()).readonly(),
    emptyPatterns: z.array(z.string()).readonly(),
  })
  .strict();

export type TargetDocCollection = z.infer<typeof TargetDocCollectionSchema>;

export const DocumentKeelReferenceSchema = z
  .object({
    file: z.string(),
    line: z.number().int().positive(),
    token: z.string(),
    name: z.string(),
  })
  .strict();

export type DocumentKeelReference = z.infer<typeof DocumentKeelReferenceSchema>;

export const WorkspacePackageInfoSchema = z
  .object({
    name: z.string(),
    exportsKeys: z.array(z.string()).readonly(),
  })
  .strict();

export type WorkspacePackageInfo = z.infer<typeof WorkspacePackageInfoSchema>;

export const WorkspacePackagesCollectionSchema = z
  .object({
    packages: z.array(WorkspacePackageInfoSchema).readonly(),
    errors: z.array(z.string()).readonly(),
  })
  .strict();

export type WorkspacePackagesCollection = z.infer<typeof WorkspacePackagesCollectionSchema>;

export const DocumentTextSchema = z
  .object({
    file: z.string(),
    content: z.string(),
  })
  .strict();

export type DocumentText = z.infer<typeof DocumentTextSchema>;
