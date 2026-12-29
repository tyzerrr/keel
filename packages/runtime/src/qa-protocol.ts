import { z } from 'zod';
import { TenantIdSchema, UserIdSchema } from './auth-context.type.ts';
import {
  CanaryTokenSchema,
  SeedEntityCountsSchema,
  SeedEntityRefSchema,
  SeedEpochSchema,
  SeedScenarioNameSchema,
} from './qa-protocol.type.ts';

export {
  CanaryTokenSchema,
  KeelQaResetRequestSchema,
  QA_KEEL_ENVS,
  QA_NOW_COOKIE,
  QA_NOW_HEADER,
  QA_NOW_SOURCE,
  QA_RESET_PATH,
  QA_ROLE_COOKIE,
  QA_ROLE_HEADER,
  QA_ROLE_SOURCE,
  QA_RUN_ID_HEADER,
  QA_TENANT_COOKIE,
  QA_TENANT_HEADER,
  QA_TENANT_SOURCE,
  QA_USER_COOKIE,
  QA_USER_HEADER,
  QA_USER_SOURCE,
  QaTenantKeySchema,
  SeedCountSchema,
  SeedEntityCountsSchema,
  SeedEntityLabelSchema,
  SeedEntityRefSchema,
  SeedEntityStateSchema,
  SeedEpochSchema,
  SeedRecordIdSchema,
  SeedScenarioNameSchema,
  type CanaryToken,
  type KeelQaResetRequest,
  type QaInputSource,
  type QaKeelEnv,
  type QaTenantKey,
  type SeedCount,
  type SeedEntitiesMap,
  type SeedEntityCounts,
  type SeedEntityCountsMap,
  type SeedEntityLabel,
  type SeedEntityRef,
  type SeedEntityState,
  type SeedEpoch,
  type SeedManifest,
  type SeedScenarioName,
  type SeedTenant,
  type SeedTenantCounts,
  type SeedTenantEntities,
  type SeedTenants,
} from './qa-protocol.type.ts';

const SeedTenantSchema = z
  .object({
    tenantId: TenantIdSchema,
    canary: CanaryTokenSchema,
    users: z.record(UserIdSchema).readonly(),
  })
  .strict()
  .readonly();

const SeedEntityCollectionsSchema = z.record(z.record(SeedEntityRefSchema).readonly()).readonly();

const SeedEntityCountsMapSchema = z.record(SeedEntityCountsSchema).readonly();

export const KeelQaResetResponseSchema = z
  .object({
    schemaVersion: z.literal(1, {
      errorMap: () => ({ message: 'シードマニフェストの schemaVersion は 1 を指定してください' }),
    }),
    scenario: SeedScenarioNameSchema,
    epoch: SeedEpochSchema,
    tenants: z
      .object({ 'tenant-a': SeedTenantSchema, 'tenant-b': SeedTenantSchema })
      .strict()
      .readonly(),
    entities: z
      .object({
        'tenant-a': SeedEntityCollectionsSchema,
        'tenant-b': SeedEntityCollectionsSchema,
      })
      .strict()
      .readonly(),
    counts: z
      .object({
        'tenant-a': SeedEntityCountsMapSchema,
        'tenant-b': SeedEntityCountsMapSchema,
      })
      .strict()
      .readonly(),
  })
  .strict()
  .readonly();
