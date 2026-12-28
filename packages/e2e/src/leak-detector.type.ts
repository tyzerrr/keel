import { CanaryTokenSchema, ErrorCodeSchema, TenantIdSchema } from '@keel/runtime';
import { SeedRecordIdSchema } from '@keel/runtime/qa-protocol';
import { z } from 'zod';

export const LeakFindingKindSchema = z.enum([
  'foreign_canary',
  'foreign_entity_id',
  'internal_error_leak',
  'invalid_error_body',
  'non_generic_500',
]);

export type LeakFindingKind = z.infer<typeof LeakFindingKindSchema>;

export const LeakFindingSchema = z
  .object({
    kind: LeakFindingKindSchema,
    method: z.string().min(1),
    url: z.string().min(1),
    status: z.number().int().min(100).max(999),
    message: z.string().min(1),
  })
  .strict()
  .readonly();

export type LeakFinding = z.infer<typeof LeakFindingSchema>;

export const LeakTenantProfileSchema = z
  .object({
    tenantId: TenantIdSchema,
    canary: CanaryTokenSchema,
    entityIds: z.array(SeedRecordIdSchema).readonly(),
  })
  .strict()
  .readonly();

export type LeakTenantProfile = z.infer<typeof LeakTenantProfileSchema>;

export const LeakDetectorContextSchema = z
  .object({
    tenants: z.array(LeakTenantProfileSchema).readonly(),
  })
  .strict()
  .readonly();

export type LeakDetectorContext = z.infer<typeof LeakDetectorContextSchema>;

export const LeakInspectionInputSchema = z
  .object({
    method: z.string().min(1),
    url: z.string().min(1),
    status: z.number().int().min(100).max(999),
    bodyText: z.string(),
    actorTenantId: TenantIdSchema.nullable().optional(),
    context: LeakDetectorContextSchema.optional(),
  })
  .strict()
  .readonly();

export type LeakInspectionInput = z.infer<typeof LeakInspectionInputSchema>;

export const StrictApiFieldErrorSchema = z
  .object({
    field: z.string(),
    message: z.string(),
  })
  .strict()
  .readonly();

export const StrictApiErrorBodySchema = z
  .object({
    error: z
      .object({
        code: ErrorCodeSchema,
        message: z.string().min(1),
        fieldErrors: z.array(StrictApiFieldErrorSchema).readonly(),
        retryable: z.boolean(),
      })
      .strict()
      .readonly(),
  })
  .strict()
  .readonly();

export type StrictApiErrorBody = z.infer<typeof StrictApiErrorBodySchema>;

export const LooseApiErrorBodySchema = z
  .object({
    error: z
      .object({
        code: z.string().optional(),
        message: z.string().optional(),
      })
      .readonly(),
  })
  .readonly();

const SeedTenantEntrySchema = z
  .object({
    tenantId: TenantIdSchema,
    canary: CanaryTokenSchema,
  })
  .readonly();

const SeedEntityEntrySchema = z
  .object({
    id: SeedRecordIdSchema,
  })
  .readonly();

export const SeedManifestLeakSourceSchema = z
  .object({
    tenants: z.record(SeedTenantEntrySchema),
    entities: z.record(z.record(z.record(SeedEntityEntrySchema))).optional(),
  })
  .readonly();
