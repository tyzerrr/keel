import type { InternalError, InvalidArgumentError, NotFoundError } from '@keel/runtime';
import { z } from 'zod';
import {
  CheckNameSchema,
  type DirectoryPath,
  DirectoryPathSchema,
  DurationMsSchema,
  type ExecRunner,
  ProcessOutputSchema,
  SkipBasisSchema,
  type SkipReason,
  SkipReasonSchema,
} from './runner.type.ts';

export { type SkipReason, SkipReasonSchema } from './runner.type.ts';

export const ScriptCommandSchema = z.string().min(1).brand<'ScriptCommand'>();

export type ScriptCommand = z.infer<typeof ScriptCommandSchema>;

export const OpenApiFailureKindSchema = z.enum([
  'openapi_script_missing',
  'openapi_command_failed',
  'openapi_invalid_json',
  'openapi_invalid_document',
  'openapi_featuremap_missing',
  'openapi_featuremap_invalid',
  'openapi_featuremap_mismatch',
  'openapi_file_missing',
  'openapi_file_unreadable',
  'openapi_file_drifted',
]);

export type OpenApiFailureKind = z.infer<typeof OpenApiFailureKindSchema>;

const SuccessExitCodeSchema = z.literal(0).brand<'ExitCode'>();

const FailureExitCodeSchema = z.number().int().positive().brand<'ExitCode'>();

const verifyCheckBaseFields = {
  name: CheckNameSchema,
  durationMs: DurationMsSchema,
  stdout: ProcessOutputSchema,
  stderr: ProcessOutputSchema,
};

export const VerifyCheckResultSchema = z
  .discriminatedUnion('status', [
    z
      .object({
        status: z.literal('passed'),
        ok: z.literal(true),
        exitCode: SuccessExitCodeSchema,
        ...verifyCheckBaseFields,
      })
      .strict(),
    z
      .object({
        status: z.literal('skipped'),
        ok: z.literal(true),
        skipped: z.literal(true),
        reason: SkipReasonSchema,
        basis: SkipBasisSchema.optional(),
        exitCode: SuccessExitCodeSchema,
        ...verifyCheckBaseFields,
      })
      .strict(),
    z
      .object({
        status: z.literal('failed'),
        ok: z.literal(false),
        failureKind: OpenApiFailureKindSchema.optional(),
        exitCode: FailureExitCodeSchema,
        ...verifyCheckBaseFields,
      })
      .strict(),
  ])
  .readonly();

export type VerifyCheckResult = z.infer<typeof VerifyCheckResultSchema>;

export type SkippedApplicability = {
  readonly kind: 'skipped';
  readonly reason: SkipReason;
};

export type VerifyCheckApplicability = { readonly kind: 'applicable' } | SkippedApplicability;

export type PeerVersionsApplicability =
  { readonly kind: 'applicable'; readonly runtimeDir: DirectoryPath } | SkippedApplicability;

export const DiagnosticMessageSchema = z.string().min(1).brand<'DiagnosticMessage'>();

export type DiagnosticMessage = z.infer<typeof DiagnosticMessageSchema>;

export const ViteConfigFileNameSchema = z.enum([
  'vite.config.ts',
  'vite.config.mts',
  'vite.config.cts',
  'vite.config.js',
  'vite.config.mjs',
  'vite.config.cjs',
]);

export type ViteConfigFileName = z.infer<typeof ViteConfigFileNameSchema>;

export type ViteConfigInspection =
  { readonly kind: 'valid' } | { readonly kind: 'invalid'; readonly message: DiagnosticMessage };

export const PackageTypeSchema = z.string().brand<'PackageType'>();

export type PackageType = z.infer<typeof PackageTypeSchema>;

export type WebBundleApplicability =
  | {
      readonly kind: 'applicable';
      readonly configFileName: ViteConfigFileName;
      readonly packageType: PackageType | undefined;
    }
  | SkippedApplicability;

export const PackageJsonScriptsSchema = z
  .object({
    scripts: z.record(z.string(), ScriptCommandSchema).readonly().optional(),
  })
  .readonly();

export type PackageJsonScripts = z.infer<typeof PackageJsonScriptsSchema>;

export const VerifyOptionsSchema = z
  .object({
    cwd: DirectoryPathSchema,
  })
  .readonly();

export const VerifyReportSchema = z
  .object({
    command: z.literal('verify'),
    ok: z.boolean(),
    checks: z.array(VerifyCheckResultSchema).readonly(),
  })
  .strict()
  .readonly()
  .refine((report) => report.ok === report.checks.every((check) => check.ok), {
    message: 'VerifyReport の ok は全チェックの成否と一致している必要があります',
    path: ['ok'],
  });

export type VerifyOptions = z.infer<typeof VerifyOptionsSchema>;

export type VerifyReport = z.infer<typeof VerifyReportSchema>;

const FlakeLockNodeSchema = z.object({}).readonly();

export const FlakeLockSchema = z
  .object({
    version: z.number().int().positive().safe(),
    root: z.string().min(1),
    nodes: z.record(z.string(), FlakeLockNodeSchema).readonly(),
  })
  .readonly()
  .refine((lock) => Object.hasOwn(lock.nodes, lock.root), {
    message: 'flake.lock の nodes に root ノードが存在しません',
    path: ['root'],
  });

export type FlakeLock = z.infer<typeof FlakeLockSchema>;

export const PackageNameSchema = z.string().min(1).brand<'PackageName'>();

export type PackageName = z.infer<typeof PackageNameSchema>;

export const PackageVersionSchema = z.string().min(1).brand<'PackageVersion'>();

export type PackageVersion = z.infer<typeof PackageVersionSchema>;

export const PackageJsonVersionSchema = z
  .object({
    version: PackageVersionSchema,
  })
  .readonly();

export type PackageJsonVersion = z.infer<typeof PackageJsonVersionSchema>;

export const PackageJsonPeerDependenciesSchema = z
  .object({
    peerDependencies: z.record(PackageNameSchema, z.string()).readonly().optional(),
  })
  .readonly();

export type PackageJsonPeerDependencies = z.infer<typeof PackageJsonPeerDependenciesSchema>;

export const PackageJsonDependenciesSchema = z
  .object({
    type: PackageTypeSchema.optional(),
    dependencies: z.record(PackageNameSchema, z.string()).readonly().optional(),
    devDependencies: z.record(PackageNameSchema, z.string()).readonly().optional(),
    peerDependencies: z.record(PackageNameSchema, z.string()).readonly().optional(),
  })
  .readonly();

export type PackageJsonDependencies = z.infer<typeof PackageJsonDependenciesSchema>;

export const OpenApiEndpointSchema = z
  .object({
    method: z.string().min(1),
    path: z.string().min(1),
  })
  .readonly();

export type OpenApiEndpoint = z.infer<typeof OpenApiEndpointSchema>;

const OpenApiOperationSchema = z.record(z.string(), z.unknown()).readonly();

export const OpenApiPathItemSchema = z
  .object({
    get: OpenApiOperationSchema.optional(),
    post: OpenApiOperationSchema.optional(),
    put: OpenApiOperationSchema.optional(),
    patch: OpenApiOperationSchema.optional(),
    delete: OpenApiOperationSchema.optional(),
    options: OpenApiOperationSchema.optional(),
    head: OpenApiOperationSchema.optional(),
    trace: OpenApiOperationSchema.optional(),
  })
  .readonly();

export type OpenApiPathItem = z.infer<typeof OpenApiPathItemSchema>;

export const OpenApiDocumentSchema = z
  .object({
    paths: z.record(z.string().min(1), OpenApiPathItemSchema).readonly(),
  })
  .readonly();

export type OpenApiDocument = z.infer<typeof OpenApiDocumentSchema>;

export const OpenApiAccessSchema = z.union([
  z.literal('public'),
  z.array(z.string().min(1)).min(1).readonly(),
]);

export type OpenApiAccess = z.infer<typeof OpenApiAccessSchema>;

export type VerifyDeps = {
  readonly exec?: ExecRunner;
};

export type PackageScriptsError = InternalError | InvalidArgumentError | NotFoundError;

export type VerifyError = InvalidArgumentError | InternalError;
