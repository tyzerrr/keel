import { z } from 'zod';
import type { TenantId, UserId } from './auth-context.type.ts';
import type { KeelEnvValue } from './keel-env.type.ts';

export const QA_KEEL_ENVS = ['local', 'qa', 'fuzz'] as const satisfies readonly KeelEnvValue[];

export type QaKeelEnv = (typeof QA_KEEL_ENVS)[number];

export const QA_RUN_ID_HEADER = 'x-keel-qa-run-id';

export const QA_TENANT_HEADER = 'x-keel-tenant-id';

export const QA_TENANT_COOKIE = 'keel_qa_tenant';

export const QA_TENANT_SOURCE = {
  headerName: QA_TENANT_HEADER,
  cookieName: QA_TENANT_COOKIE,
} as const;

export const QA_ROLE_HEADER = 'x-keel-role';

export const QA_ROLE_COOKIE = 'keel_qa_role';

export const QA_ROLE_SOURCE = {
  headerName: QA_ROLE_HEADER,
  cookieName: QA_ROLE_COOKIE,
} as const;

export const QA_USER_HEADER = 'x-keel-user-id';

export const QA_USER_COOKIE = 'keel_qa_user';

export const QA_USER_SOURCE = {
  headerName: QA_USER_HEADER,
  cookieName: QA_USER_COOKIE,
} as const;

export const QA_NOW_HEADER = 'x-keel-qa-now';

export const QA_NOW_COOKIE = 'keel_qa_now';

export const QA_NOW_SOURCE = {
  headerName: QA_NOW_HEADER,
  cookieName: QA_NOW_COOKIE,
} as const;

export type QaInputSource =
  typeof QA_TENANT_SOURCE | typeof QA_ROLE_SOURCE | typeof QA_USER_SOURCE | typeof QA_NOW_SOURCE;

export const QA_RESET_PATH = '/__qa/reset';

const INVALID_RECORD_ID = 'レコード ID は UUID 形式で指定してください';
const INVALID_RECORD_VERSION = 'バージョンは1以上の整数で指定してください';
const INVALID_CANARY_TOKEN = 'カナリアトークンは8文字以上の半角英小文字・数字で指定してください';
const INVALID_SEED_ENTITY_LABEL = 'シードデータのラベルは1文字以上で指定してください';
const INVALID_SEED_COUNT = 'シードデータの件数は0以上の整数で指定してください';
const INVALID_SEED_EPOCH = 'シードの基準時刻はタイムゾーン付きの ISO 8601 形式で指定してください';
const INVALID_SEED_SCENARIO_NAME = 'シナリオ名は1文字以上で指定してください';

const SeedRecordIdSchema = z
  .string({ invalid_type_error: INVALID_RECORD_ID })
  .uuid(INVALID_RECORD_ID)
  .brand<'RecordId'>()
  .brand<'TableRecordId'>();

const SeedRecordVersionSchema = z
  .number({ invalid_type_error: INVALID_RECORD_VERSION })
  .int(INVALID_RECORD_VERSION)
  .min(1, INVALID_RECORD_VERSION)
  .safe(INVALID_RECORD_VERSION)
  .brand<'RecordVersion'>();

export const KeelQaResetRequestSchema = z
  .object({
    scenario: z.string().min(1, INVALID_SEED_SCENARIO_NAME).default('default'),
  })
  .strict()
  .readonly();

export type KeelQaResetRequest = z.infer<typeof KeelQaResetRequestSchema>;

export const QaTenantKeySchema = z.enum(['tenant-a', 'tenant-b']);

export type QaTenantKey = z.infer<typeof QaTenantKeySchema>;

export const CanaryTokenSchema = z
  .string({ required_error: INVALID_CANARY_TOKEN, invalid_type_error: INVALID_CANARY_TOKEN })
  .regex(/^[a-z0-9]{8,}$/, INVALID_CANARY_TOKEN)
  .brand<'CanaryToken'>();

export type CanaryToken = z.infer<typeof CanaryTokenSchema>;

export const SeedEntityStateSchema = z.enum(['active', 'softDeleted']);

export type SeedEntityState = z.infer<typeof SeedEntityStateSchema>;

export const SeedEntityLabelSchema = z
  .string({
    required_error: INVALID_SEED_ENTITY_LABEL,
    invalid_type_error: INVALID_SEED_ENTITY_LABEL,
  })
  .min(1, INVALID_SEED_ENTITY_LABEL)
  .brand<'SeedEntityLabel'>();

export type SeedEntityLabel = z.infer<typeof SeedEntityLabelSchema>;

export const SeedCountSchema = z
  .number({ required_error: INVALID_SEED_COUNT, invalid_type_error: INVALID_SEED_COUNT })
  .int(INVALID_SEED_COUNT)
  .min(0, INVALID_SEED_COUNT)
  .safe(INVALID_SEED_COUNT)
  .brand<'SeedCount'>();

export type SeedCount = z.infer<typeof SeedCountSchema>;

export const SeedEpochSchema = z
  .string({ required_error: INVALID_SEED_EPOCH, invalid_type_error: INVALID_SEED_EPOCH })
  .datetime({ offset: true, message: INVALID_SEED_EPOCH })
  .brand<'SeedEpoch'>();

export type SeedEpoch = z.infer<typeof SeedEpochSchema>;

export const SeedScenarioNameSchema = z
  .string({
    required_error: INVALID_SEED_SCENARIO_NAME,
    invalid_type_error: INVALID_SEED_SCENARIO_NAME,
  })
  .min(1, INVALID_SEED_SCENARIO_NAME)
  .brand<'SeedScenarioName'>();

export type SeedScenarioName = z.infer<typeof SeedScenarioNameSchema>;

export const SeedEntityRefSchema = z
  .object({
    id: SeedRecordIdSchema,
    state: SeedEntityStateSchema,
    version: SeedRecordVersionSchema,
    label: SeedEntityLabelSchema,
  })
  .strict()
  .readonly();

export type SeedEntityRef = z.infer<typeof SeedEntityRefSchema>;

export const SeedEntityCountsSchema = z
  .object({ active: SeedCountSchema, softDeleted: SeedCountSchema })
  .strict()
  .readonly();

export type SeedEntityCounts = z.infer<typeof SeedEntityCountsSchema>;

export type SeedEntitiesMap = Readonly<Record<string, Readonly<Record<string, SeedEntityRef>>>>;

export type SeedTenant<TRole extends string = string> = {
  readonly tenantId: TenantId;
  readonly canary: CanaryToken;
  readonly users: Readonly<Record<TRole, UserId>>;
};

export type SeedTenants<TRole extends string = string> = {
  readonly [TKey in QaTenantKey]: SeedTenant<TRole>;
};

export type SeedTenantEntities<TEntities extends SeedEntitiesMap = SeedEntitiesMap> = {
  readonly [TKey in QaTenantKey]: TEntities;
};

export type SeedEntityCountsMap<TEntities extends SeedEntitiesMap = SeedEntitiesMap> = {
  readonly [TEntity in keyof TEntities]: SeedEntityCounts;
};

export type SeedTenantCounts<TEntities extends SeedEntitiesMap = SeedEntitiesMap> = {
  readonly [TKey in QaTenantKey]: SeedEntityCountsMap<TEntities>;
};

export type SeedManifest<
  TRole extends string = string,
  TEntities extends SeedEntitiesMap = SeedEntitiesMap,
> = {
  readonly schemaVersion: 1;
  readonly scenario: SeedScenarioName;
  readonly epoch: SeedEpoch;
  readonly tenants: SeedTenants<TRole>;
  readonly entities: SeedTenantEntities<TEntities>;
  readonly counts: SeedTenantCounts<TEntities>;
};
