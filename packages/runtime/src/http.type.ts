import type { OpenAPIHono } from '@hono/zod-openapi';
import type { Context, HonoRequest, Input, MiddlewareHandler, TypedResponse } from 'hono';
import type { Result, ResultAsync } from 'neverthrow';
import { z } from 'zod';
import type { AuthContext } from './auth-context.type.ts';
import type {
  AppError,
  InternalError,
  InvalidArgumentError,
  UnauthenticatedError,
} from './errors.type.ts';
import type { ApiErrorResponse, HttpErrorStatus } from './http-error.type.ts';
import type { IdempotencyStore } from './idempotency.type.ts';
import type { KeelEnv } from './keel-env.type.ts';
import type { KeelRoute } from './keel-route.type.ts';
import type { KeelQaResetRequest } from './qa-protocol.type.ts';
import type { SeedManifest, SeedScenarioRegistry } from './qa-seed.type.ts';
import type { KeelDatabase } from './tx-context.type.ts';

export type KeelRequestMethod = HonoRequest['method'];

export type KeelRequestPath = HonoRequest['path'];

export type InternalErrorReport = {
  readonly cause: unknown;
  readonly method: KeelRequestMethod;
  readonly path: KeelRequestPath;
  readonly auth: AuthContext | null;
};

export type InternalErrorReporter = (report: InternalErrorReport) => void | Promise<void>;

export type KeelHttpVariables<TRole extends string = string> = {
  readonly ctx: AuthContext<TRole> | null | undefined;
  readonly idempotencyStore: IdempotencyStore;
  readonly reportInternalError: InternalErrorReporter;
};

export type KeelHttpEnv<TRole extends string = string> = {
  readonly Variables: KeelHttpVariables<TRole>;
};

export type KeelApp<TRole extends string = string> = OpenAPIHono<KeelHttpEnv<TRole>>;

export type KeelMiddleware<TRole extends string = string> = MiddlewareHandler<KeelHttpEnv<TRole>>;

export type KeelRequestText = Awaited<ReturnType<HonoRequest['text']>>;

export type KeelErrorJsonResponse<TStatus extends HttpErrorStatus> = Response &
  TypedResponse<ApiErrorResponse, TStatus, 'json'>;

export type KeelContext<
  TRole extends string,
  TPath extends string = string,
  TInput extends Input = Input,
> = {
  readonly auth: AuthContext<TRole> | null;
  readonly requireAuth: () => Result<AuthContext<TRole>, UnauthenticatedError>;
  readonly valid: Context<KeelHttpEnv<TRole>, TPath, TInput>['req']['valid'];
  readonly json: Context<KeelHttpEnv<TRole>, TPath, TInput>['json'];
  readonly error: (error: AppError) => KeelErrorJsonResponse<HttpErrorStatus>;
  readonly unauthenticated: (error: UnauthenticatedError) => KeelErrorJsonResponse<401>;
  readonly invalidArgument: (error: InvalidArgumentError) => KeelErrorJsonResponse<400>;
  readonly internalError: (error: InternalError) => KeelErrorJsonResponse<500>;
  readonly rawText: () => ResultAsync<KeelRequestText, InvalidArgumentError>;
};

export const OpenApiMethodSchema = z.enum([
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'OPTIONS',
  'HEAD',
  'TRACE',
]);

export type OpenApiMethod = z.infer<typeof OpenApiMethodSchema>;

export const OpenApiPathSchema = z
  .string()
  .min(1, 'OpenAPI のパスが不正です')
  .brand<'OpenApiPath'>();

export type OpenApiPath = z.infer<typeof OpenApiPathSchema>;

export const OpenApiEndpointSchema = z
  .object({
    method: OpenApiMethodSchema,
    path: OpenApiPathSchema,
  })
  .readonly();

export type OpenApiEndpoint = z.infer<typeof OpenApiEndpointSchema>;

export const OpenApiEndpointsSchema = z.array(OpenApiEndpointSchema).readonly();

export type OpenApiEndpoints = z.infer<typeof OpenApiEndpointsSchema>;

export type OpenApiDocumentConfig = Parameters<KeelApp['getOpenAPIDocument']>[0];

export const OpenApiDocumentJsonSchema = z
  .string()
  .min(1, 'OpenAPI ドキュメントの JSON 文字列が空です')
  .brand<'OpenApiDocumentJson'>();

export type OpenApiDocumentJson = z.infer<typeof OpenApiDocumentJsonSchema>;

export type CreateKeelAppOptions<TRole extends string = string> = {
  readonly reportInternalError: InternalErrorReporter;
  readonly authMiddleware?: KeelMiddleware<TRole>;
  readonly db?: KeelDatabase;
  readonly idempotencyStore?: IdempotencyStore;
  readonly routes?: readonly KeelRoute<TRole>[];
};

export type QaAuthMiddlewareOptions<TRole extends string, TRunId extends string = string> = {
  readonly keelEnv: KeelEnv;
  readonly roleSchema: z.ZodType<TRole, z.ZodTypeDef, unknown>;
  readonly runId?: TRunId | null;
};

export { type KeelQaResetRequest, KeelQaResetRequestSchema } from './qa-protocol.type.ts';

export type KeelQaResetSeedError = InvalidArgumentError | InternalError;

export type MountKeelQaResetRouteOptions<
  TScenario extends string,
  TManifest extends SeedManifest,
  TRequest extends { readonly scenario?: unknown } = KeelQaResetRequest,
> = {
  readonly keelEnv: KeelEnv;
  readonly manifestSchema: z.ZodType<TManifest, z.ZodTypeDef, unknown>;
  readonly seedRegistry: SeedScenarioRegistry<TScenario, TManifest, KeelQaResetSeedError>;
  readonly requestSchema?: z.ZodType<TRequest, z.ZodTypeDef, unknown>;
};
