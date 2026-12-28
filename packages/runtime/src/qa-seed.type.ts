import type { Result, ResultAsync } from 'neverthrow';
import type { InternalError, InvalidArgumentError } from './errors.type.ts';
import type { SeedManifest } from './qa-protocol.type.ts';

export {
  CanaryTokenSchema,
  QaTenantKeySchema,
  SeedCountSchema,
  SeedEntityCountsSchema,
  SeedEntityLabelSchema,
  SeedEntityRefSchema,
  SeedEntityStateSchema,
  SeedEpochSchema,
  SeedScenarioNameSchema,
  type CanaryToken,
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
