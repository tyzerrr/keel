import {
  type InternalError,
  RecordVersionSchema,
  TenantIdSchema,
  UserIdSchema,
} from '@keel/runtime';
import {
  CanaryTokenSchema,
  QaTenantKeySchema,
  SeedCountSchema,
  SeedEntityLabelSchema,
  SeedEntityStateSchema,
  SeedEpochSchema,
  SeedRecordIdSchema,
  SeedScenarioNameSchema,
} from '@keel/runtime/qa-protocol';
import type { ResultAsync } from 'neverthrow';
import { z } from 'zod';
import { ApiPathSchema, RoleNameSchema, SeedScenarioSchema } from './featuremap.type.ts';
import {
  QaCountSchema,
  type QaDeps,
  QaFailureCategorySchema,
  QaFailureExitCodeSchema,
  QaHttpStatusSchema,
  type QaRunDeps,
  QaRunErrorSchema,
  QaUrlSchema,
} from './qa.type.ts';
import { QaGitStateSchema } from './qa-env.type.ts';
import { DirectoryPathSchema } from './runner.type.ts';

export const QA_SEED_SCHEMA_VERSION = 'keel.qa.seed/v1' as const;

export const QA_SEED_VOLATILE_MARKER = '<volatile>' as const;

export const QA_SEED_REDACTED_MARKER = '<redacted>' as const;

export const QA_SEED_MAX_BODY_BYTES = 4_096;

export const QaSeedVolatileMarkerSchema = z.literal(QA_SEED_VOLATILE_MARKER);

export type QaSeedVolatileMarker = z.infer<typeof QaSeedVolatileMarkerSchema>;

export const QaSeedDigestSchema = z
  .string()
  .regex(/^[0-9a-f]{64}$/)
  .brand<'QaSeedDigest'>();

export type QaSeedDigest = z.infer<typeof QaSeedDigestSchema>;

export const QaSeedJsonPathSchema = z.string().min(1).brand<'QaSeedJsonPath'>();

export type QaSeedJsonPath = z.infer<typeof QaSeedJsonPathSchema>;

export const QaSeedJsonKeySchema = z.string().brand<'QaSeedJsonKey'>();

export type QaSeedJsonKey = z.infer<typeof QaSeedJsonKeySchema>;

export const QaSeedContentTypeSchema = z.string().min(1).brand<'QaSeedContentType'>();

export type QaSeedContentType = z.infer<typeof QaSeedContentTypeSchema>;

export const QaSeedErrorCodeTextSchema = z.string().min(1).brand<'QaSeedErrorCodeText'>();

export type QaSeedErrorCodeText = z.infer<typeof QaSeedErrorCodeTextSchema>;

export const QaSeedHttpMethodSchema = z.literal('GET');

export type QaSeedHttpMethod = z.infer<typeof QaSeedHttpMethodSchema>;

export const QaSeedRequestMethodSchema = z.enum(['GET', 'POST']);

export type QaSeedRequestMethod = z.infer<typeof QaSeedRequestMethodSchema>;

export const QaSeedRequestBodyTextSchema = z.string().brand<'QaSeedRequestBodyText'>();

export type QaSeedRequestBodyText = z.infer<typeof QaSeedRequestBodyTextSchema>;

export const QaSeedResponseBodyTextSchema = z.string().brand<'QaSeedResponseBodyText'>();

export type QaSeedResponseBodyText = z.infer<typeof QaSeedResponseBodyTextSchema>;

export const QaSeedHeaderMapSchema = z.record(z.string(), z.string()).readonly();

export type QaSeedHeaderMap = z.infer<typeof QaSeedHeaderMapSchema>;

export type QaSeedJsonPrimitive = string | number | boolean | null;

export type QaSeedJsonValue =
  QaSeedJsonPrimitive | readonly QaSeedJsonValue[] | { readonly [key: string]: QaSeedJsonValue };

export const QaSeedJsonValueSchema: z.ZodType<QaSeedJsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(QaSeedJsonValueSchema).readonly(),
    z.record(z.string(), QaSeedJsonValueSchema).readonly(),
  ]),
);

export const QaSeedTargetSchema = z
  .object({
    method: QaSeedHttpMethodSchema,
    path: ApiPathSchema,
  })
  .strict()
  .readonly();

export type QaSeedTarget = z.infer<typeof QaSeedTargetSchema>;

export const QaSeedFeatureMapMetaSchema = z
  .object({
    schemaVersion: z.literal(1),
    sha256: QaSeedDigestSchema,
    scenarios: z.array(SeedScenarioSchema).readonly(),
    roles: z.array(RoleNameSchema).readonly(),
    targets: z.array(QaSeedTargetSchema).readonly(),
  })
  .strict()
  .readonly();

export type QaSeedFeatureMapMeta = z.infer<typeof QaSeedFeatureMapMetaSchema>;

export const QaSeedManifestTenantSchema = z
  .object({
    tenantId: z.union([TenantIdSchema, QaSeedVolatileMarkerSchema]),
    canary: z.union([CanaryTokenSchema, QaSeedVolatileMarkerSchema]),
    users: z.record(z.string(), z.union([UserIdSchema, QaSeedVolatileMarkerSchema])).readonly(),
  })
  .strict()
  .readonly();

export type QaSeedManifestTenant = z.infer<typeof QaSeedManifestTenantSchema>;

export const QaSeedManifestEntityRefSchema = z
  .object({
    id: z.union([SeedRecordIdSchema, QaSeedVolatileMarkerSchema]),
    state: z.union([SeedEntityStateSchema, QaSeedVolatileMarkerSchema]),
    version: z.union([RecordVersionSchema, QaSeedVolatileMarkerSchema]),
    label: z.union([SeedEntityLabelSchema, QaSeedVolatileMarkerSchema]),
  })
  .strict()
  .readonly();

export type QaSeedManifestEntityRef = z.infer<typeof QaSeedManifestEntityRefSchema>;

export const QaSeedManifestEntityCountsSchema = z
  .object({
    active: z.union([SeedCountSchema, QaSeedVolatileMarkerSchema]),
    softDeleted: z.union([SeedCountSchema, QaSeedVolatileMarkerSchema]),
  })
  .strict()
  .readonly();

export type QaSeedManifestEntityCounts = z.infer<typeof QaSeedManifestEntityCountsSchema>;

const QaSeedManifestTenantEntitiesSchema = z
  .record(z.string(), z.record(z.string(), QaSeedManifestEntityRefSchema).readonly())
  .readonly();

const QaSeedManifestTenantCountsSchema = z
  .record(z.string(), QaSeedManifestEntityCountsSchema)
  .readonly();

export const QaSeedManifestSchema = z
  .object({
    scenario: SeedScenarioNameSchema,
    epoch: z.union([SeedEpochSchema, QaSeedVolatileMarkerSchema]),
    tenants: z
      .object({
        'tenant-a': QaSeedManifestTenantSchema,
        'tenant-b': QaSeedManifestTenantSchema,
      })
      .strict()
      .readonly(),
    counts: z
      .object({
        'tenant-a': QaSeedManifestTenantCountsSchema,
        'tenant-b': QaSeedManifestTenantCountsSchema,
      })
      .strict()
      .readonly(),
    entities: z
      .object({
        'tenant-a': QaSeedManifestTenantEntitiesSchema,
        'tenant-b': QaSeedManifestTenantEntitiesSchema,
      })
      .strict()
      .readonly(),
  })
  .strict()
  .readonly();

export type QaSeedManifest = z.infer<typeof QaSeedManifestSchema>;

export const QaSeedManifestMapSchema = z
  .record(SeedScenarioSchema, QaSeedManifestSchema)
  .readonly();

export type QaSeedManifestMap = z.infer<typeof QaSeedManifestMapSchema>;

export const QaSeedObservationBodySchema = z
  .discriminatedUnion('kind', [
    z
      .object({
        kind: z.literal('list'),
        itemCount: z.union([QaCountSchema, QaSeedVolatileMarkerSchema]),
        pagination: z.union([
          z.record(z.string(), QaSeedJsonValueSchema).readonly().nullable(),
          QaSeedVolatileMarkerSchema,
        ]),
        firstItemKeys: z.union([
          z.array(QaSeedJsonKeySchema).readonly(),
          QaSeedVolatileMarkerSchema,
        ]),
      })
      .strict(),
    z
      .object({
        kind: z.literal('json'),
        truncated: z.literal(false),
        value: QaSeedJsonValueSchema,
      })
      .strict(),
    z
      .object({
        kind: z.literal('truncated'),
        truncated: z.literal(true),
        keys: z.union([z.array(QaSeedJsonKeySchema).readonly(), QaSeedVolatileMarkerSchema]),
      })
      .strict(),
    z
      .object({
        kind: z.literal('empty'),
      })
      .strict(),
    z
      .object({
        kind: z.literal('non_json'),
        contentType: z.union([QaSeedContentTypeSchema, QaSeedVolatileMarkerSchema]).nullable(),
      })
      .strict(),
    z
      .object({
        kind: z.literal('error'),
        code: QaSeedErrorCodeTextSchema.nullable(),
      })
      .strict(),
  ])
  .readonly();

export type QaSeedObservationBody = z.infer<typeof QaSeedObservationBodySchema>;

export const QaSeedPassObservationBodySchema = z
  .discriminatedUnion('kind', [
    z
      .object({
        kind: z.literal('list'),
        itemCount: z.union([QaCountSchema, QaSeedVolatileMarkerSchema]),
        pagination: z.union([
          z.record(z.string(), QaSeedJsonValueSchema).readonly().nullable(),
          QaSeedVolatileMarkerSchema,
        ]),
        firstItemKeys: z.union([
          z.array(QaSeedJsonKeySchema).readonly(),
          QaSeedVolatileMarkerSchema,
        ]),
      })
      .strict(),
    z
      .object({
        kind: z.literal('json'),
        value: QaSeedJsonValueSchema,
      })
      .strict(),
    z
      .object({
        kind: z.literal('empty'),
      })
      .strict(),
    z
      .object({
        kind: z.literal('non_json'),
        contentType: z.union([QaSeedContentTypeSchema, QaSeedVolatileMarkerSchema]).nullable(),
      })
      .strict(),
    z
      .object({
        kind: z.literal('error'),
        code: QaSeedErrorCodeTextSchema.nullable(),
      })
      .strict(),
  ])
  .readonly();

export type QaSeedPassObservationBody = z.infer<typeof QaSeedPassObservationBodySchema>;

export type QaSeedPassListBody = Extract<QaSeedPassObservationBody, { readonly kind: 'list' }>;

export const QaSeedPassObservationSchema = z
  .object({
    scenario: SeedScenarioSchema,
    tenant: QaTenantKeySchema,
    role: RoleNameSchema,
    method: QaSeedHttpMethodSchema,
    path: ApiPathSchema,
    status: QaHttpStatusSchema,
    body: QaSeedPassObservationBodySchema,
  })
  .strict()
  .readonly();

export type QaSeedPassObservation = z.infer<typeof QaSeedPassObservationSchema>;

export const QaSeedObservationSchema = z
  .object({
    scenario: SeedScenarioSchema,
    tenant: QaTenantKeySchema,
    role: RoleNameSchema,
    method: QaSeedHttpMethodSchema,
    path: ApiPathSchema,
    status: QaHttpStatusSchema,
    body: QaSeedObservationBodySchema,
  })
  .strict()
  .readonly();

export type QaSeedObservation = z.infer<typeof QaSeedObservationSchema>;

const qaSeedReportHeadFields = {
  schema: z.literal(QA_SEED_SCHEMA_VERSION),
  command: z.literal('keel qa seed'),
};

export const QaSeedReportSchema = z
  .discriminatedUnion('ok', [
    z
      .object({
        ...qaSeedReportHeadFields,
        ok: z.literal(true),
        exitCode: z.literal(0),
        category: z.literal('ok'),
        git: QaGitStateSchema,
        featureMap: QaSeedFeatureMapMetaSchema,
        manifests: QaSeedManifestMapSchema,
        observations: z.array(QaSeedObservationSchema).readonly(),
        volatiles: z.array(QaSeedJsonPathSchema).readonly(),
        error: z.null(),
      })
      .strict(),
    z
      .object({
        ...qaSeedReportHeadFields,
        ok: z.literal(false),
        exitCode: QaFailureExitCodeSchema,
        category: QaFailureCategorySchema,
        git: QaGitStateSchema,
        featureMap: QaSeedFeatureMapMetaSchema.nullable(),
        manifests: QaSeedManifestMapSchema,
        observations: z.array(QaSeedObservationSchema).readonly(),
        volatiles: z.array(QaSeedJsonPathSchema).readonly(),
        error: QaRunErrorSchema,
      })
      .strict(),
  ])
  .readonly();

export type QaSeedReport = z.infer<typeof QaSeedReportSchema>;

export const QaSeedStepSchema = z
  .object({
    scenario: SeedScenarioSchema,
    tenant: QaTenantKeySchema,
    role: RoleNameSchema,
    method: QaSeedHttpMethodSchema,
    path: ApiPathSchema,
  })
  .strict()
  .readonly();

export type QaSeedStep = z.infer<typeof QaSeedStepSchema>;

export const QaSeedPlanSchema = z
  .object({
    featureMap: QaSeedFeatureMapMetaSchema,
    steps: z.array(QaSeedStepSchema).readonly(),
  })
  .strict()
  .readonly();

export type QaSeedPlan = z.infer<typeof QaSeedPlanSchema>;

export const QaSeedPassResultSchema = z
  .object({
    manifests: QaSeedManifestMapSchema,
    observations: z.array(QaSeedPassObservationSchema).readonly(),
  })
  .strict()
  .readonly();

export type QaSeedPassResult = z.infer<typeof QaSeedPassResultSchema>;

export const QaSeedReconciledSchema = z
  .object({
    manifests: QaSeedManifestMapSchema,
    observations: z.array(QaSeedObservationSchema).readonly(),
    volatiles: z.array(QaSeedJsonPathSchema).readonly(),
  })
  .strict()
  .readonly();

export type QaSeedReconciled = z.infer<typeof QaSeedReconciledSchema>;

export const QaSeedHttpRequestSchema = z
  .object({
    method: QaSeedRequestMethodSchema,
    url: QaUrlSchema,
    headers: QaSeedHeaderMapSchema,
    body: QaSeedRequestBodyTextSchema.optional(),
  })
  .strict()
  .readonly();

export type QaSeedHttpRequest = z.infer<typeof QaSeedHttpRequestSchema>;

export const QaSeedHttpResponseSchema = z
  .object({
    status: QaHttpStatusSchema,
    contentType: z.string().nullable().optional(),
    bodyText: QaSeedResponseBodyTextSchema,
  })
  .strict()
  .readonly();

export type QaSeedHttpResponse = z.infer<typeof QaSeedHttpResponseSchema>;

export type QaSeedHttpFetch = (
  request: QaSeedHttpRequest,
) => ResultAsync<QaSeedHttpResponse, InternalError>;

export const QaSeedOptionsSchema = z
  .object({
    cwd: DirectoryPathSchema,
  })
  .strict()
  .readonly();

export type QaSeedOptionsInput = z.input<typeof QaSeedOptionsSchema>;

export type QaSeedOptions = z.infer<typeof QaSeedOptionsSchema>;

export type QaSeedDeps = QaDeps & {
  readonly httpFetch?: QaSeedHttpFetch;
};

export type QaSeedRunDeps = QaRunDeps & {
  readonly httpFetch?: QaSeedHttpFetch;
};
