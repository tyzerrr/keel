import type { Result, ResultAsync } from 'neverthrow';
import { z } from 'zod';
import type { TenantId, UserId } from './auth-context.type.ts';
import type { InternalError, InvalidArgumentError } from './errors.type.ts';
import { RecordIdSchema, RecordVersionSchema } from './table.type.ts';

const INVALID_CANARY_TOKEN = 'カナリアトークンは8文字以上の半角英小文字・数字で指定してください';
const INVALID_SEED_ENTITY_LABEL = 'シードデータのラベルは1文字以上で指定してください';
const INVALID_SEED_COUNT = 'シードデータの件数は0以上の整数で指定してください';
const INVALID_SEED_EPOCH = 'シードの基準時刻はタイムゾーン付きの ISO 8601 形式で指定してください';
const INVALID_SEED_SCENARIO_NAME = 'シナリオ名は1文字以上で指定してください';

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
    id: RecordIdSchema,
    state: SeedEntityStateSchema,
    version: RecordVersionSchema,
    label: SeedEntityLabelSchema,
  })
  .readonly();

export type SeedEntityRef = z.infer<typeof SeedEntityRefSchema>;

export const SeedEntityCountsSchema = z
  .object({ active: SeedCountSchema, softDeleted: SeedCountSchema })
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

export type SeedManifestSource<TManifest extends SeedManifest, TError> =
  TManifest | ResultAsync<TManifest, TError>;

export type SeedScenarioHandler<TManifest extends SeedManifest, TError> = () => SeedManifestSource<
  TManifest,
  TError
>;

export type SeedScenarioHandlers<
  TKey extends string,
  TManifest extends SeedManifest,
  TError,
> = Readonly<Record<TKey, SeedScenarioHandler<TManifest, TError>>>;

export type NonEmptySeedScenarios<TKey extends string> = [TKey] extends [never]
  ? { readonly シナリオを1つ以上定義してください: never }
  : unknown;

export type SeedScenarioRegistry<TKey extends string, TManifest extends SeedManifest, TError> = {
  readonly scenarios: SeedScenarioHandlers<TKey, TManifest, TError>;
  readonly names: readonly TKey[];
  readonly resolve: (scenario: unknown) => Result<TKey, InvalidArgumentError>;
  readonly run: (
    scenario: unknown,
  ) => ResultAsync<TManifest, InvalidArgumentError | InternalError | TError>;
};
