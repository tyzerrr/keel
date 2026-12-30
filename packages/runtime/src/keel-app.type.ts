import type { OpenAPIHono } from '@hono/zod-openapi';
import type { Result, ResultAsync } from 'neverthrow';
import type { AuthContext } from './auth-context.type.ts';
import type { AppError, UnauthenticatedError } from './errors.type.ts';
import type { InternalErrorReporter } from './http.type.ts';
import type { IdempotencyStore } from './idempotency.type.ts';
import type { JsonText, KeelRoute, KeelRoutePath } from './keel-route.type.ts';
import type { KeelDatabase } from './tx-context.type.ts';

export type KeelAuthenticator<TRole extends string = string> = (
  request: Request,
) =>
  | AuthContext<TRole>
  | null
  | Promise<AuthContext<TRole> | null>
  | Result<AuthContext<TRole> | null, UnauthenticatedError>
  | ResultAsync<AuthContext<TRole> | null, UnauthenticatedError>;

export type KeelAppDependencies<TRole extends string = string> = {
  readonly routes: readonly KeelRoute<TRole>[];
  readonly db: KeelDatabase;
  readonly idempotencyStore: IdempotencyStore;
  readonly reportInternalError: InternalErrorReporter;
};

export type CreateKeelAppOptions<TRole extends string = string> = KeelAppDependencies<TRole> & {
  readonly authenticate: KeelAuthenticator<TRole>;
};

export type KeelHttpApp = {
  readonly fetch: (request: Request) => Response | Promise<Response>;
};

export type KeelAppEnv = {
  readonly Variables: { readonly auth: AuthContext | null | undefined };
};

export type OpenApiDocument = ReturnType<OpenAPIHono['getOpenAPIDocument']>;

export type KeelResponseHeaders = Readonly<Record<string, string>>;

export type KeelInternalRoute = {
  readonly path: KeelRoutePath;
  readonly run: (request: Request) => ResultAsync<JsonText, AppError>;
};

export type KeelAppBlueprint<TRole extends string = string> = KeelAppDependencies<TRole> & {
  readonly resolveAuth: (request: Request) => ResultAsync<AuthContext<TRole> | null, AppError>;
  readonly internalPostRoutes?: readonly KeelInternalRoute[];
  readonly responseHeaders?: KeelResponseHeaders;
};
