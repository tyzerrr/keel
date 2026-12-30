import type { z } from 'zod';
import type { InternalError, InvalidArgumentError } from './errors.type.ts';
import type { KeelAppDependencies } from './keel-app.type.ts';
import type { KeelEnv } from './keel-env.type.ts';
import type { KeelQaResetRequest } from './qa-protocol.type.ts';
import type { SeedManifest, SeedScenarioRegistry } from './qa-seed.type.ts';

export type KeelQaRunId = string;

export type KeelQaResetSeedError = InvalidArgumentError | InternalError;

export type KeelQaSeedOptions<
  TScenario extends string,
  TManifest extends SeedManifest,
  TRequest extends { readonly scenario?: unknown } = KeelQaResetRequest,
> = {
  readonly registry: SeedScenarioRegistry<TScenario, TManifest, KeelQaResetSeedError>;
  readonly manifestSchema: z.ZodType<TManifest, z.ZodTypeDef, unknown>;
  readonly requestSchema?: z.ZodType<TRequest, z.ZodTypeDef, unknown>;
};

export type CreateKeelQaAppOptions<
  TRole extends string,
  TScenario extends string = string,
  TManifest extends SeedManifest = SeedManifest,
  TRequest extends { readonly scenario?: unknown } = KeelQaResetRequest,
> = KeelAppDependencies<TRole> & {
  readonly keelEnv: KeelEnv;
  readonly runId?: KeelQaRunId | null | undefined;
  readonly roleSchema: z.ZodType<TRole, z.ZodTypeDef, unknown>;
  readonly seed: KeelQaSeedOptions<TScenario, TManifest, TRequest>;
};
