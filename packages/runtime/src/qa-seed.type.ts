import type { Result, ResultAsync } from 'neverthrow';
import type { InternalError, InvalidArgumentError } from './errors.type.ts';
import type { SeedEpoch, SeedManifest } from './qa-protocol.type.ts';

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

export type SeedEpochLiteral =
  | `${number}-${number}-${number}T${string}Z`
  | `${number}-${number}-${number}T${string}+${number}:${number}`
  | `${number}-${number}-${number}T${string}-${number}:${number}`;

export type SeedScenarioContext = {
  readonly epoch: SeedEpoch;
  readonly now: () => Date;
};

export type SeedScenarioHandler<TManifest extends SeedManifest, TError> = {
  readonly epoch: SeedEpoch | SeedEpochLiteral;
  readonly run: (context: SeedScenarioContext) => SeedManifestSource<TManifest, TError>;
};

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
