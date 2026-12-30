import { emitWarning } from 'node:process';
import { inspect } from 'node:util';
import { createRoute, OpenAPIHono, type RouteConfig } from '@hono/zod-openapi';
import type { Context, Env, Input, Next } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { RouterRoute } from 'hono/types';
import { validator } from 'hono/validator';
import { err, ok, Result, ResultAsync } from 'neverthrow';
import { ZodType, type z } from 'zod';
import { authorize, parseTenantId, parseUserId } from './auth-context.ts';
import type { AuthContext } from './auth-context.type.ts';
import {
  fromZodError,
  newAbortedError,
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
import {
  type CreateKeelAppOptions,
  type InternalErrorReport,
  type KeelApp,
  type KeelContext,
  type KeelHttpEnv,
  type KeelMiddleware,
  type MountKeelQaResetRouteOptions,
  type OpenApiDocumentConfig,
  type OpenApiDocumentJson,
  OpenApiDocumentJsonSchema,
  type OpenApiEndpoints,
  OpenApiEndpointsSchema,
  type OpenApiMethodSchema,
  type QaAuthMiddlewareOptions,
} from './http.type.ts';
import { toHttpResponse } from './http-error.ts';
import { ApiErrorResponseSchema } from './http-error.type.ts';
import {
  createAsyncMutex,
  createMemoryIdempotencyStore,
  createPostgresIdempotencyStore,
  createUnavailableIdempotencyStore,
  hashIdempotencyPayload,
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENCY_REPLAYED_HEADER,
  IdempotencyLeaseDurationMsSchema,
  IdempotencyResponseBodySchema,
  IdempotencyScopeSchema,
  IdempotencyStatusCodeSchema,
  parseIdempotencyKey,
} from './idempotency.ts';
import type {
  IdempotencyKeyInput,
  IdempotencyLeaseInput,
  IdempotencyStore,
  IdempotencyStoreOptions,
} from './idempotency.type.ts';
import {
  KEEL_ROUTE,
  type RegisteredRoute,
  type RouteDefinition,
  type RouteMutation,
} from './keel-route.type.ts';
import { ForeignZodResultSchema, parseJsonText } from './keel-route.ts';
import { listRouteIssues } from './keel-route-issues.ts';
import { findIntegerQueryDocSchema } from './pagination.ts';
import {
  KeelQaResetRequestSchema,
  QA_KEEL_ENVS,
  QA_RESET_PATH,
  QA_ROLE_SOURCE,
  QA_RUN_ID_HEADER,
  QA_TENANT_SOURCE,
  QA_USER_SOURCE,
  type QaInputSource,
} from './qa-protocol.type.ts';
import type { SeedManifest } from './qa-seed.type.ts';
import { isCanonicalRequestPath } from './request-path.ts';
import { createUnavailableKeelDatabase } from './scoped-repo.ts';
import { validateZodSchema } from './validate-zod-schema.ts';

export {
  createMemoryIdempotencyStore,
  createPostgresIdempotencyStore,
  createUnavailableIdempotencyStore,
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENCY_REPLAYED_HEADER,
  IdempotencyLeaseDurationMsSchema,
  parseIdempotencyKey,
  type IdempotencyStore,
  type IdempotencyStoreOptions,
};

export {
  type CreateKeelAppOptions,
  type InternalErrorReport,
  type InternalErrorReporter,
  type KeelApp,
  type KeelContext,
  type KeelErrorJsonResponse,
  type KeelHttpEnv,
  type KeelHttpVariables,
  type KeelMiddleware,
  type KeelQaResetSeedError,
  type KeelRequestMethod,
  type KeelRequestPath,
  type KeelRequestText,
  type MountKeelQaResetRouteOptions,
  type OpenApiDocumentConfig,
  type OpenApiDocumentJson,
  OpenApiDocumentJsonSchema,
  type OpenApiEndpoint,
  OpenApiEndpointSchema,
  type OpenApiEndpoints,
  OpenApiEndpointsSchema,
  type OpenApiMethod,
  OpenApiMethodSchema,
  type OpenApiPath,
  OpenApiPathSchema,
  type QaAuthMiddlewareOptions,
} from './http.type.ts';

export { keelMutationRoute, keelPublicRoute, keelRoute } from './keel-route.ts';

export type {
  KeelEmptyResponse,
  KeelJsonResponse,
  KeelMutationJsonResponse,
  KeelMutationMethod,
  KeelMutationRouteConfig,
  KeelMutationRouteInput,
  KeelMutationRouteRequest,
  KeelMutationRouteResponse,
  KeelPublicRouteConfig,
  KeelReadRouteConfig,
  KeelRoute,
  KeelRouteAccess,
  KeelRouteInput,
  KeelRouteInputSchema,
  KeelRoutePath,
  KeelRouteRequest,
  KeelRouteResponse,
  KeelRouteResponseBody,
} from './keel-route.type.ts';

export { type KeelQaResetRequest, KeelQaResetRequestSchema } from './qa-protocol.type.ts';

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

const warnReportFailure = (failure: InternalError): void => {
  emitWarning('reportInternalError が失敗したため、内部エラーを報告できませんでした', {
    code: 'KEEL_INTERNAL_ERROR_REPORT_FAILED',
    detail: inspect(failure.cause),
  });
};

const reportInternalCause = <TRole extends string, TPath extends string, TInput extends Input>(
  c: Context<KeelHttpEnv<TRole>, TPath, TInput>,
  error: InternalError,
): void => {
  const report: InternalErrorReport = {
    cause: error.cause,
    method: c.req.method,
    path: c.req.path,
    auth: c.get('ctx') ?? null,
  };
  void ResultAsync.fromThrowable(
    async () => c.get('reportInternalError')(report),
    newInternalError,
  )().match(() => undefined, warnReportFailure);
};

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
      if (error.kind === 'Internal') {
        reportInternalCause(c, error);
      }
      const response = toHttpResponse(error);
      return c.json(response.body, response.status);
    },
    unauthenticated: (error) => c.json(toHttpResponse(error).body, 401),
    invalidArgument: (error) => c.json(toHttpResponse(error).body, 400),
    internalError: (error) => {
      reportInternalCause(c, error);
      return c.json(toHttpResponse(error).body, 500);
    },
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

const buildReplayResponse = <TRole extends string>(
  c: Context<KeelHttpEnv<TRole>>,
  status: number,
  body: string,
): Response => {
  const baseResponse = c.body(body);
  const headers = new Headers(baseResponse.headers);
  headers.set(IDEMPOTENCY_REPLAYED_HEADER, 'true');
  headers.delete('content-length');
  const isEmptyBodyStatus = status === 204 || status === 205;
  if (isEmptyBodyStatus) {
    headers.delete('content-type');
  } else {
    headers.set('content-type', 'application/json; charset=UTF-8');
  }
  return new Response(isEmptyBodyStatus ? null : body, {
    status,
    headers,
  });
};

const handleAcquiredIdempotency = async <TRole extends string>(
  c: Context<KeelHttpEnv<TRole>>,
  next: Next,
  store: IdempotencyStore,
  claim: IdempotencyLeaseInput,
): Promise<Response | undefined> => {
  const keel = newKeelContext(c);
  const releaseClaim = async (): Promise<void> =>
    (await store.release(claim)).match(
      () => undefined,
      (error) =>
        reportInternalCause(c, error.kind === 'Internal' ? error : newInternalError(error)),
    );
  const nextResult = await ResultAsync.fromPromise(next(), newInternalError);
  if (nextResult.isErr()) {
    const response = keel.internalError(nextResult.error);
    await releaseClaim();
    c.res = response;
    return response;
  }
  const responseStatus = c.res.status;
  if (responseStatus < 200 || responseStatus >= 300) {
    await releaseClaim();
    return undefined;
  }
  const bodyResult = await ResultAsync.fromPromise(c.res.clone().text(), newInternalError);
  return bodyResult
    .andThen((bodyText) =>
      Result.combine([
        validateZodSchema(IdempotencyStatusCodeSchema, responseStatus).mapErr(newInternalError),
        validateZodSchema(IdempotencyResponseBodySchema, bodyText).mapErr(newInternalError),
      ]),
    )
    .asyncAndThen(([status, body]) => store.complete({ ...claim, status, body }))
    .match(
      (outcome) => {
        switch (outcome.kind) {
          case 'settled':
            return undefined;
          case 'leaseLost': {
            const response = keel.error(
              newAbortedError(
                '同じリクエストの処理が別の再試行に引き継がれました。しばらくしてから再度お試しください',
              ),
            );
            c.res = response;
            return response;
          }
        }
      },
      (error) => {
        const response = keel.error(error);
        c.res = response;
        return response;
      },
    );
};

const readRawSearch = (url: string): string => {
  const queryIndex = url.indexOf('?');
  const rawSearch = queryIndex >= 0 ? url.slice(queryIndex) : '';
  const hashIndex = rawSearch.indexOf('#');
  return hashIndex >= 0 ? rawSearch.slice(0, hashIndex) : rawSearch;
};

export const requireIdempotency =
  <TRole extends string = string>(): KeelMiddleware<TRole> =>
  async (c, next) => {
    const keel = newKeelContext(c);
    const store = c.get('idempotencyStore');
    const resolvedInput = await keel.requireAuth().asyncAndThen((auth) => {
      const rawKey = c.req.header(IDEMPOTENCY_KEY_HEADER);
      return parseIdempotencyKey(rawKey).asyncAndThen((key) =>
        validateZodSchema(
          IdempotencyScopeSchema,
          `${c.req.method.toUpperCase()}:${c.req.path}`,
        ).asyncAndThen((scope) =>
          ResultAsync.fromPromise(c.req.raw.clone().arrayBuffer(), () =>
            newInvalidArgumentError('リクエスト本文を読み取れません'),
          ).map((buffer): IdempotencyKeyInput => {
            return {
              tenantId: auth.tenantId,
              scope,
              key,
              requestHash: hashIdempotencyPayload({
                method: c.req.method,
                path: `${c.req.path}${readRawSearch(c.req.url)}`,
                bodyBytes: new Uint8Array(buffer),
              }),
            };
          }),
        ),
      );
    });

    return resolvedInput.match(
      async (keyInput) => {
        const acquired = await store.acquire(keyInput);
        return acquired.match(
          async (outcome) => {
            switch (outcome.kind) {
              case 'acquired':
                return handleAcquiredIdempotency(c, next, store, outcome.claim);
              case 'replay':
                return buildReplayResponse(c, outcome.status, outcome.body);
              case 'conflict':
                return keel.invalidArgument(
                  newInvalidArgumentError(
                    '同じ Idempotency-Key に異なるリクエスト内容は指定できません',
                  ),
                );
              case 'inProgress':
                return keel.error(
                  newAbortedError('同じリクエストが処理中です。しばらくしてから再度お試しください'),
                );
            }
          },
          (error) => keel.error(error),
        );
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
  source: QaInputSource,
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
  QA_KEEL_ENVS.some((env) => env === options.keelEnv)
    ? async (c, next) => {
        if (options.runId !== null && options.runId !== undefined) {
          c.header(QA_RUN_ID_HEADER, options.runId);
        }
        c.set('ctx', resolveQaAuthContext(c, options.roleSchema));
        await next();
      }
    : unauthenticatedMiddleware;

const JSON_CONTENT_TYPE_PATTERN = /^application\/([a-z-.]+\+)?json/i;

const isJsonContentType = (contentType: string): boolean =>
  JSON_CONTENT_TYPE_PATTERN.test(contentType);

const isFormContentType = (contentType: string): boolean =>
  contentType.startsWith('multipart/form-data') ||
  contentType.startsWith('application/x-www-form-urlencoded');

const readProperty = (value: unknown, key: string): unknown =>
  typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined;

const readForeignSafeParseAsync = (value: unknown): ((input: unknown) => unknown) | null => {
  if (typeof value !== 'object' || value === null || value instanceof ZodType) {
    return null;
  }
  const candidate = readProperty(value, 'safeParseAsync');
  if (typeof candidate !== 'function') {
    return null;
  }
  return (input: unknown): unknown => Reflect.apply(candidate, value, [input]);
};

const isBadRequestHttpException = (error: Error): boolean =>
  (error instanceof HTTPException && error.status === 400) ||
  (error.constructor.name === 'HTTPException' &&
    readProperty(error, 'status') === 400 &&
    typeof readProperty(error, 'getResponse') === 'function');

const readBodyConfig = (
  route: unknown,
): {
  readonly required: boolean;
  readonly content: readonly (readonly [string, unknown])[];
} | null => {
  const body = readProperty(readProperty(route, 'request'), 'body');
  const content = readProperty(body, 'content');
  if (typeof content !== 'object' || content === null) {
    return null;
  }
  return {
    required: readProperty(body, 'required') === true,
    content: Object.entries(content),
  };
};

const readHookResponse = (hookResult: unknown): Response | null => {
  if (hookResult instanceof Response) {
    return hookResult;
  }
  const nested = readProperty(hookResult, 'response');
  return nested instanceof Response ? nested : null;
};

const newForeignBodyValidator = <TRole extends string>(
  target: 'json' | 'form',
  safeParseAsync: (input: unknown) => unknown,
  hook: unknown,
): KeelMiddleware<TRole> =>
  validator(target, async (value: unknown, c: Context<KeelHttpEnv<TRole>>) => {
    const rawResult: unknown = await safeParseAsync(value);
    const parsed = validateZodSchema(ForeignZodResultSchema, rawResult);
    return parsed.match(
      async (result) => {
        if (typeof hook === 'function') {
          const hookPayload = result.success
            ? { data: result.data, success: true, target }
            : { data: value, success: false, error: readProperty(rawResult, 'error'), target };
          const hookResult: unknown = await Reflect.apply(hook, undefined, [hookPayload, c]);
          const hookResponse = readHookResponse(hookResult);
          if (hookResponse !== null) {
            return hookResponse;
          }
        }
        if (!result.success) {
          const response = toHttpResponse(
            newInvalidArgumentError(
              '入力内容を確認してください',
              result.error.issues.map((issue) => ({
                field: issue.path.join('.'),
                message: issue.message,
              })),
            ),
          );
          return c.json(response.body, response.status);
        }
        return result.data;
      },
      (error) => newKeelContext(c).internalError(newInternalError(error)),
    );
  });

const newOptionalBodyMiddleware =
  <TRole extends string>(
    target: 'json' | 'form',
    matcher: (contentType: string) => boolean,
    bodyValidator: KeelMiddleware<TRole>,
  ): KeelMiddleware<TRole> =>
  async (c, next) => {
    const contentType = c.req.header('content-type');
    if (contentType !== undefined && matcher(contentType)) {
      return bodyValidator(c, next);
    }
    c.req.addValidatedData(target, {});
    await next();
    return undefined;
  };

const collectForeignBodyValidators = <TRole extends string>(
  route: unknown,
  hook: unknown,
): readonly KeelMiddleware<TRole>[] => {
  const bodyConfig = readBodyConfig(route);
  if (bodyConfig === null) {
    return [];
  }
  return bodyConfig.content.flatMap(([mediaType, entry]) => {
    const safeParseAsync = readForeignSafeParseAsync(readProperty(entry, 'schema'));
    if (safeParseAsync === null) {
      return [];
    }
    const jsonMiddleware = isJsonContentType(mediaType)
      ? (() => {
          const bodyValidator = newForeignBodyValidator<TRole>('json', safeParseAsync, hook);
          return bodyConfig.required
            ? [bodyValidator]
            : [newOptionalBodyMiddleware('json', isJsonContentType, bodyValidator)];
        })()
      : [];
    const formMiddleware = isFormContentType(mediaType)
      ? (() => {
          const bodyValidator = newForeignBodyValidator<TRole>('form', safeParseAsync, hook);
          return bodyConfig.required
            ? [bodyValidator]
            : [newOptionalBodyMiddleware('form', isFormContentType, bodyValidator)];
        })()
      : [];
    return [...jsonMiddleware, ...formMiddleware];
  });
};

const frameworkRoutes = new WeakSet<RouterRoute>();

const declaredRoutes = new WeakMap<
  OpenAPIHono['openAPIRegistry'],
  WeakMap<RouterRoute, RegisteredRoute>
>();

const recordDeclaredRoutes = <TEnv extends Env, T>(
  { routes, openAPIRegistry }: OpenAPIHono<TEnv>,
  register: () => T,
  definition?: RouteDefinition<string>,
): T => {
  const routeCount = routes.length;
  const definitionCount = openAPIRegistry.definitions.length;
  const registered = register();
  const [first, ...rest] = routes.slice(routeCount);
  if (first !== undefined && openAPIRegistry.definitions.length > definitionCount) {
    const declared = declaredRoutes.get(openAPIRegistry) ?? new WeakMap();
    const registeredRoute = {
      method: first.method,
      path: definition?.path ?? first.path.replaceAll(/:([^/]+)/g, '{$1}'),
      definition,
    };
    [first, ...rest].forEach((route) => declared.set(route, registeredRoute));
    declaredRoutes.set(openAPIRegistry, declared);
  }
  return registered;
};

const attachCrossRealmZodBodyValidation = <TRole extends string>(
  app: KeelApp<TRole>,
): KeelApp<TRole> => {
  const baseOpenapi = app.openapi;
  const baseBasePath = app.basePath.bind(app);
  const wrappedOpenapi = (route: unknown, handler: unknown, hook?: unknown): unknown => {
    const foreignValidators = collectForeignBodyValidators<TRole>(route, hook);
    if (foreignValidators.length === 0) {
      return recordDeclaredRoutes(app, () =>
        Reflect.apply(baseOpenapi, app, [route, handler, hook]),
      );
    }
    const wrappedHandler = async (
      c: Context<KeelHttpEnv<TRole>>,
      next: Next,
    ): Promise<Response | void> => {
      const runAt = async (index: number): Promise<void> => {
        const mw = foreignValidators[index];
        if (mw !== undefined) {
          const res = await mw(c, () => runAt(index + 1));
          if (res instanceof Response) {
            c.res = res;
          }
          return;
        }
        if (typeof handler !== 'function') {
          return;
        }
        const res: unknown = await Reflect.apply(handler, undefined, [c, next]);
        if (res instanceof Response) {
          c.res = res;
        }
      };
      await runAt(0);
      return c.finalized ? c.res : undefined;
    };
    recordDeclaredRoutes(app, () => Reflect.apply(baseOpenapi, app, [route, wrappedHandler, hook]));
    return app;
  };
  Object.defineProperty(app, 'openapi', {
    value: wrappedOpenapi,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(app, 'basePath', {
    value: (path: string): KeelApp<TRole> => attachCrossRealmZodBodyValidation(baseBasePath(path)),
    configurable: true,
    writable: true,
  });
  return app;
};

const newQueryDocSchema = (query: z.AnyZodObject): z.AnyZodObject =>
  query.extend(
    Object.fromEntries(
      Object.entries<z.ZodTypeAny>(query.shape).flatMap(([key, schema]) => {
        const docSchema = findIntegerQueryDocSchema(schema);
        return docSchema === undefined ? [] : [[key, docSchema]];
      }),
    ),
  );

const newOpenApiRouteConfig = ({
  method,
  path,
  access,
  request: { params, query, body },
  response,
}: RouteDefinition<string>): RouteConfig => ({
  method,
  path,
  'x-keel-access': access,
  request: {
    ...(params === undefined ? {} : { params }),
    ...(query === undefined ? {} : { query: newQueryDocSchema(query) }),
    ...(body === undefined
      ? {}
      : { body: { required: true, content: { 'application/json': { schema: body } } } }),
  },
  responses: {
    [response.status]: {
      description: response.description,
      ...(response.status === 204
        ? {}
        : { content: { 'application/json': { schema: response.schema } } }),
    },
    ...keelErrorResponses,
  },
});

const mountKeelRoute = <TRole extends string>(
  app: KeelApp<TRole>,
  definition: RouteDefinition<TRole>,
  dependencies: Pick<RouteMutation, 'db' | 'idempotencyStore'>,
): void => {
  app.openAPIRegistry.registerPath(newOpenApiRouteConfig(definition));
  app.on(definition.method, definition.path.replaceAll(/\/{(.+?)}/g, '/:$1'), async (c) => {
    const reply = await definition.run(
      {
        auth: c.get('ctx') ?? null,
        params: c.req.param(),
        queries: c.req.queries(),
      },
      {
        ...dependencies,
        reportInternalError: (error) => reportInternalCause(c, error),
        method: c.req.method,
        path: c.req.path,
        search: readRawSearch(c.req.url),
        idempotencyKey: c.req.header(IDEMPOTENCY_KEY_HEADER),
        contentType: c.req.header('content-type'),
        readBody: () =>
          ResultAsync.fromPromise(c.req.arrayBuffer(), () =>
            newInvalidArgumentError('リクエスト本文を読み取れません'),
          ).map((buffer) => new Uint8Array(buffer)),
      },
    );
    return reply.match(
      (success) => {
        switch (success.kind) {
          case 'empty':
            return c.body(null, success.status);
          case 'json':
            return c.body(success.body, success.status, { 'content-type': 'application/json' });
          case 'replay':
            return buildReplayResponse(c, success.status, success.body);
        }
      },
      (error) => newKeelContext(c).error(error),
    );
  });
};

export const createKeelApp = <TRole extends string = string>(
  options: CreateKeelAppOptions<TRole>,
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

  app.onError((error, c) =>
    newKeelContext(c).error(
      isBadRequestHttpException(error)
        ? newInvalidArgumentError('リクエスト形式が不正です')
        : newInternalError(error),
    ),
  );

  app.notFound((c) => {
    const response = toHttpResponse(newNotFoundError());
    return c.json(response.body, response.status);
  });

  const idempotencyStore = options.idempotencyStore ?? createUnavailableIdempotencyStore();
  const db = options.db ?? createUnavailableKeelDatabase();

  app.use('*', async (c, next) => {
    c.set('ctx', null);
    c.set('idempotencyStore', idempotencyStore);
    c.set('reportInternalError', options.reportInternalError);
    if (!isCanonicalRequestPath(c.req.path)) {
      const response = toHttpResponse(newInvalidArgumentError('リクエストパスの形式が不正です'));
      c.header('Cache-Control', 'no-store');
      return c.json(response.body, response.status);
    }
    await next();
    c.header('Cache-Control', 'no-store');
    return undefined;
  });

  app.use('*', options.authMiddleware ?? unauthenticatedMiddleware);

  app.routes.forEach((route) => frameworkRoutes.add(route));

  options.routes?.forEach(({ [KEEL_ROUTE]: definition }) =>
    recordDeclaredRoutes(
      app,
      () => mountKeelRoute(app, definition, { db, idempotencyStore }),
      definition,
    ),
  );

  return attachCrossRealmZodBodyValidation(app);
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
    path: '/__qa/reset' satisfies typeof QA_RESET_PATH,
    responses: {
      200: {
        description: 'QA 用データベースをリセットし、決定的なシードのマニフェストを返します',
        content: { 'application/json': { schema: manifestSchema } },
      },
      400: keelErrorResponses[400],
      500: keelErrorResponses[500],
    },
  });

  const resetMutex = createAsyncMutex();

  app.openapi(route, async (c) => {
    const keel = newKeelContext(c);
    const body = await keel
      .rawText()
      .andThen((text) =>
        text.trim().length === 0
          ? validateZodSchema(requestSchema, {})
          : parseJsonText(text).andThen((raw) => validateZodSchema(requestSchema, raw)),
      );
    return body.match(
      async (request) =>
        (await resetMutex.run(() => options.seedRegistry.run(request.scenario))).match(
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
  QA_KEEL_ENVS.some((env) => env === options.keelEnv)
    ? ok(registerQaResetRoute(app, options))
    : err(
        newFailedPreconditionError(
          `${QA_RESET_PATH} は KEEL_ENV が local / qa / fuzz のときだけ登録できます`,
        ),
      );

const describeUndeclaredRoutes = (undeclared: readonly RouterRoute[]): readonly string[] =>
  undeclared.length === 0
    ? []
    : [
        `OpenAPI に宣言していない登録があります: ${[...new Set(undeclared.map(({ method, path }) => `${method} ${path}`))].join(', ')}。app.get・app.use・app.doc などで足した登録を消し、createRoute と app.openapi、または keelRoute で宣言してください`,
      ];

const describeRouteIssues = (routes: readonly RegisteredRoute[]): readonly string[] => {
  const issues = listRouteIssues(routes);
  return issues.length === 0
    ? []
    : [
        'ルートの定義に問題があります:',
        ...issues.map(({ route, problem, remedy }) => `- ${route}: ${problem}。${remedy}`),
      ];
};

const newDeclaredDocument = <TEnv extends Env>(
  app: OpenAPIHono<TEnv>,
  config: OpenApiDocumentConfig,
): Result<ReturnType<OpenAPIHono['getOpenAPIDocument']>, InternalError> => {
  const declared = declaredRoutes.get(app.openAPIRegistry);
  const appRoutes = app.routes.filter((route) => !frameworkRoutes.has(route));
  const problems = [
    ...describeUndeclaredRoutes(appRoutes.filter((route) => declared?.has(route) !== true)),
    ...describeRouteIssues([...new Set(appRoutes.flatMap((route) => declared?.get(route) ?? []))]),
  ];
  return problems.length === 0
    ? Result.fromThrowable(() => app.getOpenAPIDocument(config), newInternalError)()
    : err(newInternalError(new Error(problems.join('\n'))));
};

export const extractOpenApiEndpoints = <TEnv extends Env>(
  app: OpenAPIHono<TEnv>,
  config: OpenApiDocumentConfig,
): Result<OpenApiEndpoints, InternalError> =>
  newDeclaredDocument(app, config).andThen((doc) =>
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

const OPENAPI_JSON_INDENT = 2;
const OPENAPI_JSON_LINE_WIDTH = 100;

const compareOpenApiKeys = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

const isZeroWidthCodePoint = (cp: number): boolean =>
  (cp >= 0x0300 && cp <= 0x036f) ||
  (cp >= 0xfe00 && cp <= 0xfe0f) ||
  cp === 0x200b ||
  cp === 0x200c ||
  cp === 0x200d ||
  cp === 0xfeff;

const EMOJI_PRESENTATION_PATTERN = /^\p{Emoji_Presentation}$/u;

const isWideCodePoint = (cp: number): boolean =>
  (cp <= 0xffff && EMOJI_PRESENTATION_PATTERN.test(String.fromCodePoint(cp))) ||
  (cp >= 0x1100 && cp <= 0x115f) ||
  cp === 0x2329 ||
  cp === 0x232a ||
  (cp >= 0x2e80 && cp <= 0x303e) ||
  (cp >= 0x3040 && cp <= 0xa4cf) ||
  (cp >= 0xac00 && cp <= 0xd7a3) ||
  (cp >= 0xf900 && cp <= 0xfaff) ||
  (cp >= 0xfe10 && cp <= 0xfe19) ||
  (cp >= 0xfe30 && cp <= 0xfe6f) ||
  (cp >= 0xff01 && cp <= 0xff60) ||
  (cp >= 0xffe0 && cp <= 0xffe6) ||
  (cp >= 0x1f300 && cp <= 0x1faff) ||
  (cp >= 0x20000 && cp <= 0x3fffd);

const measureDisplayWidth = (text: string): number =>
  Array.from(text).reduce((total, char) => {
    const cp = char.codePointAt(0);
    if (cp === undefined || isZeroWidthCodePoint(cp)) {
      return total;
    }
    return total + (isWideCodePoint(cp) ? 2 : 1);
  }, 0);

const formatJsonPrimitive = (value: string | number | boolean | null): string =>
  typeof value === 'number' ? JSON.stringify(value).replace('e+', 'e') : JSON.stringify(value);

const fillNumberLines = (values: readonly number[], indent: number): readonly string[] => {
  const prefix = ' '.repeat(indent);
  return values
    .map((value, index) => `${formatJsonPrimitive(value)}${index < values.length - 1 ? ',' : ''}`)
    .reduce<readonly string[]>((lines, token) => {
      const last = lines.at(-1);
      return last !== undefined && last.length + 1 + token.length <= OPENAPI_JSON_LINE_WIDTH
        ? [...lines.slice(0, -1), `${last} ${token}`]
        : [...lines, `${prefix}${token}`];
    }, []);
};

const tryFormatInlineJson = (value: unknown): string | null => {
  if (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'number' ||
    typeof value === 'string'
  ) {
    return formatJsonPrimitive(value);
  }
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return '[]';
    }
    const items = value.flatMap((item) => {
      const formatted = tryFormatInlineJson(item);
      return formatted === null ? [] : [formatted];
    });
    return items.length === value.length ? `[${items.join(', ')}]` : null;
  }
  if (typeof value === 'object') {
    return Object.keys(value).length === 0 ? '{}' : null;
  }
  return 'null';
};

const formatDeterministicJson = (
  value: unknown,
  indent: number,
  startColumn: number,
  hasTrailingComma: boolean,
): string => {
  if (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'number' ||
    typeof value === 'string'
  ) {
    return formatJsonPrimitive(value);
  }
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return '[]';
    }
    const inline = tryFormatInlineJson(value);
    if (
      inline !== null &&
      startColumn + measureDisplayWidth(inline) + (hasTrailingComma ? 1 : 0) <=
        OPENAPI_JSON_LINE_WIDTH
    ) {
      return inline;
    }
    const childIndent = indent + OPENAPI_JSON_INDENT;
    const numbers = value.flatMap((item) => (typeof item === 'number' ? [item] : []));
    if (numbers.length === value.length) {
      return `[\n${fillNumberLines(numbers, childIndent).join('\n')}\n${' '.repeat(indent)}]`;
    }
    const childPrefix = ' '.repeat(childIndent);
    const lines = value.map((item, index) => {
      const itemHasComma = index < value.length - 1;
      const formatted = formatDeterministicJson(item, childIndent, childIndent, itemHasComma);
      return `${childPrefix}${formatted}${itemHasComma ? ',' : ''}`;
    });
    return `[\n${lines.join('\n')}\n${' '.repeat(indent)}]`;
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value).toSorted(([leftKey], [rightKey]) =>
      compareOpenApiKeys(leftKey, rightKey),
    );
    if (entries.length === 0) {
      return '{}';
    }
    const childIndent = indent + OPENAPI_JSON_INDENT;
    const childPrefix = ' '.repeat(childIndent);
    const lines = entries.map(([key, entryValue], index) => {
      const entryHasComma = index < entries.length - 1;
      const keyPrefix = `${JSON.stringify(key)}: `;
      const formattedValue = formatDeterministicJson(
        entryValue,
        childIndent,
        childIndent + measureDisplayWidth(keyPrefix),
        entryHasComma,
      );
      return `${childPrefix}${keyPrefix}${formattedValue}${entryHasComma ? ',' : ''}`;
    });
    return `{\n${lines.join('\n')}\n${' '.repeat(indent)}}`;
  }
  return 'null';
};

const normalizeOpenApiDocument = Result.fromThrowable(
  (doc: unknown): unknown => JSON.parse(JSON.stringify(doc)),
  newInternalError,
);

export const renderOpenApiDocument = <TEnv extends Env>(
  app: OpenAPIHono<TEnv>,
  config: OpenApiDocumentConfig,
): Result<OpenApiDocumentJson, InternalError> =>
  newDeclaredDocument(app, config)
    .andThen(normalizeOpenApiDocument)
    .andThen((normalized) =>
      validateZodSchema(
        OpenApiDocumentJsonSchema,
        `${formatDeterministicJson(normalized, 0, 0, false)}\n`,
      ).mapErr(newInternalError),
    );
