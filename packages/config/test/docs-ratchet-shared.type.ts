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

export const WorkspaceModuleExportEntrySchema = z
  .object({
    specifier: z.string(),
    sourceFile: z.string().nullable(),
    exportedNames: z.array(z.string()).readonly(),
  })
  .strict();

export type WorkspaceModuleExportEntry = z.infer<typeof WorkspaceModuleExportEntrySchema>;

export const WorkspaceModuleExportsCollectionSchema = z
  .object({
    modules: z.array(WorkspaceModuleExportEntrySchema).readonly(),
    errors: z.array(z.string()).readonly(),
  })
  .strict();

export type WorkspaceModuleExportsCollection = z.infer<
  typeof WorkspaceModuleExportsCollectionSchema
>;

export const WorkspacePublicMembersCollectionSchema = z
  .object({
    members: z.array(z.string()).readonly(),
    errors: z.array(z.string()).readonly(),
  })
  .strict();

export type WorkspacePublicMembersCollection = z.infer<
  typeof WorkspacePublicMembersCollectionSchema
>;

export const TemplateReplacementSourceSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('string-literal-type-alias'),
      filePath: z.string(),
      typeName: z.string(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('delimited-string-const'),
      filePath: z.string(),
      constName: z.string(),
      separator: z.string(),
    })
    .strict(),
]);

export type TemplateReplacementSource = z.infer<typeof TemplateReplacementSourceSchema>;

export const TemplateReplacementResolutionSchema = z.discriminatedUnion('ok', [
  z
    .object({
      ok: z.literal(true),
      names: z.array(z.string()).readonly(),
    })
    .strict(),
  z
    .object({
      ok: z.literal(false),
      error: z.string(),
    })
    .strict(),
]);

export type TemplateReplacementResolution = z.infer<typeof TemplateReplacementResolutionSchema>;
