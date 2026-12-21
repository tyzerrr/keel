import { createRoute, OpenAPIHono } from '@hono/zod-openapi';
import type { Context, Env, Input, Next } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { err, ok, Result, ResultAsync } from 'neverthrow';
import type { z } from 'zod';
import { authorize, parseTenantId, parseUserId } from './auth-context.ts';
import type { AuthContext } from './auth-context.type.ts';
import {
  fromZodError,
  newFailedPreconditionError,
  newInternalError,
  newInvalidArgumentError,
  newNotFoundError,
  newUnauthenticatedError,
} from './errors.ts';
import type {
  FailedPreconditionError,
  InternalError,
  InvalidArgumentError,
  UnauthenticatedError,
} from './errors.type.ts';
import { toHttpResponse } from './http-error.ts';
import { ApiErrorResponseSchema } from './http-error.type.ts';
import {
  KeelQaResetRequestSchema,
  OpenApiEndpointsSchema,
  OpenApiMethodSchema,
  type CreateKeelAppOptions,
  type KeelApp,
  type KeelContext,
  type KeelHttpEnv,
  type KeelMiddleware,
  type MountKeelQaResetRouteOptions,
  type OpenApiDocumentConfig,
  type OpenApiEndpoints,
  type QaAuthMiddlewareOptions,
} from './http.type.ts';
import type { KeelEnvValue } from './keel-env.type.ts';
import type { SeedManifest } from './qa-seed.type.ts';
import { validateZodSchema } from './validate-zod-schema.ts';

export {
  KeelQaResetRequestSchema,
  OpenApiEndpointSchema,
  OpenApiEndpointsSchema,
  OpenApiMethodSchema,
  OpenApiPathSchema,
  type CreateKeelAppOptions,
  type KeelApp,
  type KeelContext,
  type KeelErrorJsonResponse,
  type KeelHttpEnv,
  type KeelHttpVariables,
  type KeelMiddleware,
  type KeelQaResetRequest,
  type KeelQaResetSeedError,
  type KeelRequestText,
  type MountKeelQaResetRouteOptions,
  type OpenApiDocumentConfig,
  type OpenApiEndpoint,
  type OpenApiEndpoints,
  type OpenApiMethod,
  type OpenApiPath,
  type QaAuthMiddlewareOptions,
} from './http.type.ts';

const QA_KEEL_ENVS: readonly KeelEnvValue[] = ['local', 'qa', 'fuzz'];

const QA_RUN_ID_HEADER = 'x-keel-qa-run-id';

const QA_TENANT_SOURCE = { headerName: 'x-keel-tenant-id', cookieName: 'keel_qa_tenant' };

const QA_ROLE_SOURCE = { headerName: 'x-keel-role', cookieName: 'keel_qa_role' };

const QA_USER_SOURCE = { headerName: 'x-keel-user-id', cookieName: 'keel_qa_user' };

const OPENAPI_OPERATION_KEYS = [
  'get',
  'post',
  'put',
  'patch',
  'delete',
  'options',
  'head',
  'trace',
] satisfies readonly Lowercase<z.infer<typeof OpenApiMethodSchema>>[];

const newUnauthenticatedResponseError = (): UnauthenticatedError =>
  newUnauthenticatedError('認証が必要です');

export const newKeelContext = <TRole extends string, TPath extends string, TInput extends Input>(
  c: Context<KeelHttpEnv<TRole>, TPath, TInput>,
): KeelContext<TRole, TPath, TInput> => {
  const auth = c.get('ctx') ?? null;
  return {
    auth,
    requireAuth: () => (auth !== null ? ok(auth) : err(newUnauthenticatedResponseError())),
    valid: c.req.valid.bind(c.req),
    json: c.json.bind(c),
    error: (error) => {
      const response = toHttpResponse(error);
      return c.json(response.body, response.status);
    },
    unauthenticated: (error) => c.json(toHttpResponse(error).body, 401),
    invalidArgument: (error) => c.json(toHttpResponse(error).body, 400),
    internalError: (error) => c.json(toHttpResponse(error).body, 500),
    rawText: () =>
      ResultAsync.fromPromise(c.req.text(), () =>
        newInvalidArgumentError('リクエスト本文を読み取れません'),
      ),
  };
};

export const publicRoute =
  <TRole extends string = string>(): KeelMiddleware<TRole> =>
  async (_c, next) => {
    await next();
  };

export const requireRole =
  <TRole extends string>(allowedRoles: readonly TRole[]): KeelMiddleware<TRole> =>
  async (c, next) => {
    const keel = newKeelContext(c);
    return keel
      .requireAuth()
      .andThen(authorize(allowedRoles))
      .match(
        async () => {
          await next();
          return undefined;
        },
        (error) => keel.error(error),
      );
  };

export const unauthenticatedMiddleware = async <TRole extends string>(
  c: Context<KeelHttpEnv<TRole>>,
  next: Next,
): Promise<void> => {
  c.set('ctx', null);
  await next();
};

const decodeCookieComponent = Result.fromThrowable(
  (value: string): string => decodeURIComponent(value),
  () => newUnauthenticatedError('Cookie の形式が不正です'),
);

const readSingleCookie = <TRole extends string>(
  c: Context<KeelHttpEnv<TRole>>,
  cookieName: string,
): Result<string | null, UnauthenticatedError> => {
  const rawHeader = c.req.header('cookie');
  if (rawHeader === undefined || rawHeader.trim().length === 0) {
    return ok(null);
  }
  const matches = rawHeader
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${cookieName}=`));
  const [first, ...rest] = matches;
  if (first === undefined) {
    return ok(null);
  }
  if (rest.length > 0) {
    return err(newUnauthenticatedError('重複した Cookie が検出されました'));
  }
  return decodeCookieComponent(first.slice(cookieName.length + 1)).map((decoded) => {
    const trimmed = decoded.trim();
    return trimmed.length > 0 ? trimmed : null;
  });
};

const readSingleValue = <TRole extends string>(
  c: Context<KeelHttpEnv<TRole>>,
  source: { readonly headerName: string; readonly cookieName: string },
): Result<string | null, UnauthenticatedError> => {
  const headerValue = c.req.header(source.headerName)?.trim();
  const normalizedHeader = headerValue !== undefined && headerValue.length > 0 ? headerValue : null;
  return readSingleCookie(c, source.cookieName).andThen((normalizedCookie) => {
    if (
      normalizedHeader !== null &&
      normalizedCookie !== null &&
      normalizedHeader !== normalizedCookie
    ) {
      return err(newUnauthenticatedError('認証ヘッダと Cookie が矛盾しています'));
    }
    const value = normalizedHeader ?? normalizedCookie;
    if (value !== null && value.includes(',')) {
      return err(newUnauthenticatedError('認証ヘッダの形式が不正です'));
    }
    return ok(value);
  });
};

const failClosedAsUnauthenticated = (_error: UnauthenticatedError | InvalidArgumentError): null =>
  null;

const resolveQaAuthContext = <TRole extends string>(
  c: Context<KeelHttpEnv<TRole>>,
  roleSchema: z.ZodType<TRole, z.ZodTypeDef, unknown>,
): AuthContext<TRole> | null =>
  Result.combine([
    readSingleValue(c, QA_TENANT_SOURCE),
    readSingleValue(c, QA_ROLE_SOURCE),
    readSingleValue(c, QA_USER_SOURCE),
  ])
    .andThen(
      ([tenantValue, roleValue, userValue]): Result<
        AuthContext<TRole> | null,
        UnauthenticatedError | InvalidArgumentError
      > =>
        tenantValue === null || roleValue === null
          ? ok(null)
          : parseTenantId(tenantValue).andThen((tenantId) =>
              validateZodSchema(roleSchema, roleValue).andThen((role) =>
                parseUserId(userValue ?? `user-${role}-${tenantId}`).map(
                  (userId): AuthContext<TRole> => ({ tenantId, userId, role }),
                ),
              ),
            ),
    )
    .match((ctx) => ctx, failClosedAsUnauthenticated);

export const createQaAuthMiddleware = <TRole extends string, TRunId extends string = string>(
  options: QaAuthMiddlewareOptions<TRole, TRunId>,
): KeelMiddleware<TRole> =>
  QA_KEEL_ENVS.includes(options.keelEnv)
    ? async (c, next) => {
        if (options.runId !== null && options.runId !== undefined) {
          c.header(QA_RUN_ID_HEADER, options.runId);
        }
        c.set('ctx', resolveQaAuthContext(c, options.roleSchema));
        await next();
      }
    : unauthenticatedMiddleware;

export const createKeelApp = <TRole extends string = string>(
  options?: CreateKeelAppOptions<TRole>,
): KeelApp<TRole> => {
  const app = new OpenAPIHono<KeelHttpEnv<TRole>>({
    defaultHook: (result, c) => {
      if (!result.success) {
        const response = toHttpResponse(fromZodError(result.error));
        return c.json(response.body, response.status);
      }
      return undefined;
    },
  });

  app.onError((error, c) => {
    const response = toHttpResponse(
      error instanceof HTTPException && error.status === 400
        ? newInvalidArgumentError('リクエスト形式が不正です')
        : newInternalError(error),
    );
    return c.json(response.body, response.status);
  });

  app.notFound((c) => {
    const response = toHttpResponse(newNotFoundError());
    return c.json(response.body, response.status);
  });

  app.use('*', async (c, next) => {
    c.set('ctx', null);
    await next();
  });

  app.use('*', options?.authMiddleware ?? unauthenticatedMiddleware);

  return app;
};

export const keelErrorResponses = {
  400: {
    description: 'リクエストが不正です',
    content: { 'application/json': { schema: ApiErrorResponseSchema } },
  },
  401: {
    description: '認証が必要です',
    content: { 'application/json': { schema: ApiErrorResponseSchema } },
  },
  403: {
    description: '権限がありません',
    content: { 'application/json': { schema: ApiErrorResponseSchema } },
  },
  404: {
    description: '対象が見つかりません',
    content: { 'application/json': { schema: ApiErrorResponseSchema } },
  },
  409: {
    description: '競合が発生しました',
    content: { 'application/json': { schema: ApiErrorResponseSchema } },
  },
  500: {
    description: 'サーバーエラーが発生しました',
    content: { 'application/json': { schema: ApiErrorResponseSchema } },
  },
  503: {
    description: '一時的に利用できません',
    content: { 'application/json': { schema: ApiErrorResponseSchema } },
  },
};

const parseJsonBody = Result.fromThrowable(
  (text: string): unknown => JSON.parse(text),
  () => newInvalidArgumentError('JSON 形式が不正です'),
);

const registerQaResetRoute = <
  TRole extends string,
  TScenario extends string,
  TManifest extends SeedManifest,
  TRequest extends { readonly scenario?: unknown },
>(
  app: KeelApp<TRole>,
  options: MountKeelQaResetRouteOptions<TScenario, TManifest, TRequest>,
): KeelApp<TRole> => {
  const requestSchema: z.ZodType<{ readonly scenario?: unknown }, z.ZodTypeDef, unknown> =
    options.requestSchema ?? KeelQaResetRequestSchema;
  const manifestSchema: z.ZodType<SeedManifest, z.ZodTypeDef, unknown> = options.manifestSchema;
  const route = createRoute({
    method: 'post',
    path: '/__qa/reset',
    responses: {
      200: {
        description: 'QA 用データベースをリセットし、決定的なシードのマニフェストを返します',
        content: { 'application/json': { schema: manifestSchema } },
      },
      400: keelErrorResponses[400],
      500: keelErrorResponses[500],
    },
  });

  app.openapi(route, async (c) => {
    const keel = newKeelContext(c);
    const body = await keel
      .rawText()
      .andThen((text) =>
        text.trim().length === 0
          ? validateZodSchema(requestSchema, {})
          : parseJsonBody(text).andThen((raw) => validateZodSchema(requestSchema, raw)),
      );
    return body.match(
      async (request) =>
        (await options.seedRegistry.run(request.scenario)).match(
          (manifest: SeedManifest) => keel.json(manifest, 200),
          (error) =>
            error.kind === 'InvalidArgument'
              ? keel.invalidArgument(error)
              : keel.internalError(error),
        ),
      (error) => keel.invalidArgument(error),
    );
  });

  return app;
};

export const mountKeelQaResetRoute = <
  TRole extends string,
  TScenario extends string,
  TManifest extends SeedManifest,
  TRequest extends { readonly scenario?: unknown },
>(
  app: KeelApp<TRole>,
  options: MountKeelQaResetRouteOptions<TScenario, TManifest, TRequest>,
): Result<KeelApp<TRole>, FailedPreconditionError> =>
  QA_KEEL_ENVS.includes(options.keelEnv)
    ? ok(registerQaResetRoute(app, options))
    : err(
        newFailedPreconditionError(
          '/__qa/reset は KEEL_ENV が local / qa / fuzz のときだけ登録できます',
        ),
      );

export const extractOpenApiEndpoints = <TEnv extends Env>(
  app: OpenAPIHono<TEnv>,
  config: OpenApiDocumentConfig,
): Result<OpenApiEndpoints, InternalError> =>
  Result.fromThrowable(() => app.getOpenAPIDocument(config), newInternalError)().andThen((doc) =>
    validateZodSchema(
      OpenApiEndpointsSchema,
      Object.entries(doc.paths ?? {})
        .flatMap(([path, pathItem]) =>
          OPENAPI_OPERATION_KEYS.filter((key) => pathItem[key] !== undefined).map((key) => ({
            method: key.toUpperCase(),
            path,
          })),
        )
        .toSorted((a, b) =>
          a.path === b.path
            ? a.method < b.method
              ? -1
              : a.method > b.method
                ? 1
                : 0
            : a.path < b.path
              ? -1
              : 1,
        ),
    ).mapErr(newInternalError),
  );
