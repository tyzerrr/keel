import { emitWarning } from 'node:process';
import { inspect } from 'node:util';
import { OpenAPIHono, type RouteConfig } from '@hono/zod-openapi';
import type { Context } from 'hono';
import { err, ok, Result, ResultAsync } from 'neverthrow';
import { z } from 'zod';
import type { AuthContext } from './auth-context.type.ts';
import { newInternalError, newInvalidArgumentError, newNotFoundError } from './errors.ts';
import type {
  AppError,
  InternalError,
  InvalidArgumentError,
  UnauthenticatedError,
} from './errors.type.ts';
import {
  type InternalErrorReporter,
  type OpenApiDocumentConfig,
  type OpenApiDocumentJson,
  type OpenApiEndpoints,
  OpenApiEndpointsSchema,
  type OpenApiMethodSchema,
} from './http.type.ts';
import { toHttpResponse } from './http-error.ts';
import { ApiErrorResponseSchema } from './http-error.type.ts';
import { IDEMPOTENCY_KEY_HEADER, IDEMPOTENCY_REPLAYED_HEADER } from './idempotency.ts';
import type { IdempotencyStatusCode } from './idempotency.type.ts';
import type {
  CreateKeelAppOptions,
  KeelAppBlueprint,
  KeelAppEnv,
  KeelAuthenticator,
  KeelHttpApp,
  OpenApiDocument,
} from './keel-app.type.ts';
import {
  type JsonText,
  KEEL_ROUTE,
  type RegisteredRoute,
  type RouteDefinition,
  type RouteFinding,
  type RouteIssue,
  type RouteMutation,
  type RouteObjectSchemas,
} from './keel-route.type.ts';
import { listRouteIssues, sortRoutesBySpecificity } from './keel-route-issues.ts';
import { formatOpenApiJson } from './openapi-json.ts';
import { findIntegerQueryDocSchema } from './pagination.ts';
import { isCanonicalRequestPath } from './request-path.ts';
import { validateZodSchema } from './validate-zod-schema.ts';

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

const OpenApiAwareSchema = z.object({ openapi: z.function() });

const OPENAPI_SCHEMA_REMEDY =
  'params・query のスキーマを @hono/zod-openapi の z で作るか、アプリと @keel/runtime が同じ zod を読み込むようにそろえてください';

const hasOpenApiMethod = (schema: unknown): boolean => OpenApiAwareSchema.safeParse(schema).success;

const newQueryDocSchema = (query: z.AnyZodObject): z.AnyZodObject =>
  query.extend(
    Object.fromEntries(
      Object.entries<z.ZodTypeAny>(query.shape).flatMap(([key, schema]) => {
        const docSchema = findIntegerQueryDocSchema(schema);
        return docSchema === undefined ? [] : [[key, docSchema]];
      }),
    ),
  );

const newOpenApiParameterSchemas = ({
  params,
  query,
}: RouteObjectSchemas): Pick<RouteObjectSchemas, 'params' | 'query'> => ({
  params,
  query: query === undefined ? undefined : newQueryDocSchema(query),
});

const listOpenApiParameterFindings = (
  location: 'params' | 'query',
  schema: z.AnyZodObject | undefined,
): readonly RouteFinding[] =>
  Object.entries<unknown>(schema?.shape ?? {}).flatMap(([key, fieldSchema]) =>
    hasOpenApiMethod(fieldSchema)
      ? []
      : [
          {
            problem: `${location} の ${key} は @keel/runtime と別の zod から作られているため（zod が 2 つ読み込まれているため）、.openapi() がなく OpenAPI の文書を作れません`,
            remedy: OPENAPI_SCHEMA_REMEDY,
          },
        ],
  );

const listOpenApiParameterIssues = (routes: readonly RegisteredRoute[]): readonly RouteIssue[] =>
  routes.flatMap(({ method, path, definition }) => {
    const { params, query } = newOpenApiParameterSchemas(definition.request);
    return [
      ...listOpenApiParameterFindings('params', params),
      ...listOpenApiParameterFindings('query', query),
    ].map((finding): RouteIssue => ({ route: `${method} ${path}`, ...finding }));
  });

const MutationHeadersDocSchema = z.object({
  'Idempotency-Key': z
    .string()
    .min(1)
    .max(128)
    .regex(/^[A-Za-z0-9._:-]+$/),
});

const newOpenApiRouteConfig = ({
  method,
  path,
  access,
  request,
  response,
}: RouteDefinition<string>): RouteConfig => {
  const { params, query } = newOpenApiParameterSchemas(request);
  return {
    method,
    path,
    'x-keel-access': access,
    request: {
      ...(params === undefined ? {} : { params }),
      ...(query === undefined ? {} : { query }),
      ...(method === 'get' ? {} : { headers: MutationHeadersDocSchema }),
      ...(request.body === undefined
        ? {}
        : { body: { required: true, content: { 'application/json': { schema: request.body } } } }),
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
  };
};

const readRawSearch = (url: string): string => {
  const queryIndex = url.indexOf('?');
  const rawSearch = queryIndex >= 0 ? url.slice(queryIndex) : '';
  const hashIndex = rawSearch.indexOf('#');
  return hashIndex >= 0 ? rawSearch.slice(0, hashIndex) : rawSearch;
};

const warnReportFailure = (failure: InternalError): void => {
  emitWarning('reportInternalError が失敗したため、内部エラーを報告できませんでした', {
    code: 'KEEL_INTERNAL_ERROR_REPORT_FAILED',
    detail: inspect(failure.cause),
  });
};

const reportCause = (
  c: Context<KeelAppEnv>,
  reportInternalError: InternalErrorReporter,
  { cause }: InternalError,
): void => {
  void ResultAsync.fromThrowable(
    async () =>
      reportInternalError({
        cause,
        method: c.req.method,
        path: c.req.path,
        auth: c.get('auth') ?? null,
      }),
    newInternalError,
  )().match(() => undefined, warnReportFailure);
};

const newErrorResponse = (
  c: Context<KeelAppEnv>,
  reportInternalError: InternalErrorReporter,
  error: AppError,
): Response => {
  if (error.kind === 'Internal') {
    reportCause(c, reportInternalError, error);
  }
  const { body, status } = toHttpResponse(error);
  return c.json(body, status);
};

const newReplayResponse = (status: IdempotencyStatusCode, body: JsonText): Response =>
  status === 204 || status === 205
    ? new Response(null, { status, headers: { [IDEMPOTENCY_REPLAYED_HEADER]: 'true' } })
    : new Response(body, {
        status,
        headers: {
          [IDEMPOTENCY_REPLAYED_HEADER]: 'true',
          'content-type': 'application/json; charset=UTF-8',
        },
      });

const describeRouteIssues = (routes: readonly RegisteredRoute[]): readonly string[] => {
  const structuralIssues = listRouteIssues(routes);
  const issues =
    structuralIssues.length > 0 ? structuralIssues : listOpenApiParameterIssues(routes);
  return issues.length === 0
    ? []
    : [
        'ルートの定義に問題があります:',
        ...issues.map(({ route, problem, remedy }) => `- ${route}: ${problem}。${remedy}`),
      ];
};

const listDocumentEndpoints = (doc: OpenApiDocument): Result<OpenApiEndpoints, InternalError> =>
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
  ).mapErr(newInternalError);

const mountRoute = <TRole extends string>(
  hono: OpenAPIHono<KeelAppEnv>,
  definition: RouteDefinition<TRole>,
  { db, idempotencyStore, reportInternalError }: KeelAppBlueprint<TRole>,
): void => {
  hono.on(definition.method, definition.path.replaceAll(/\/{(.+?)}/g, '/:$1'), async (c) => {
    const reply = await definition.run(
      { auth: c.get('auth') ?? null, params: c.req.param(), queries: c.req.queries() },
      {
        db,
        idempotencyStore,
        reportInternalError: (error) => reportCause(c, reportInternalError, error),
        method: c.req.method,
        path: c.req.path,
        search: readRawSearch(c.req.url),
        idempotencyKey: c.req.header(IDEMPOTENCY_KEY_HEADER),
        contentType: c.req.header('content-type'),
        readBody: () =>
          ResultAsync.fromPromise(c.req.arrayBuffer(), () =>
            newInvalidArgumentError('リクエスト本文を読み取れません'),
          ).map((buffer) => new Uint8Array(buffer)),
      } satisfies RouteMutation,
    );
    return reply.match(
      (success) => {
        switch (success.kind) {
          case 'empty':
            return c.body(null, success.status);
          case 'json':
            return c.body(success.body, success.status, { 'content-type': 'application/json' });
          case 'replay':
            return newReplayResponse(success.status, success.body);
        }
      },
      (error) => newErrorResponse(c, reportInternalError, error),
    );
  });
};

const newHono = <TRole extends string>(
  blueprint: KeelAppBlueprint<TRole>,
): OpenAPIHono<KeelAppEnv> => {
  const { reportInternalError, resolveAuth, responseHeaders = {} } = blueprint;
  const definitions = blueprint.routes.map(({ [KEEL_ROUTE]: definition }) => definition);
  const hono = new OpenAPIHono<KeelAppEnv>();

  hono.onError((error, c) => newErrorResponse(c, reportInternalError, newInternalError(error)));
  hono.notFound((c) => newErrorResponse(c, reportInternalError, newNotFoundError()));

  hono.use('*', async (c, next) => {
    if (isCanonicalRequestPath(c.req.path)) {
      await next();
    } else {
      c.res = newErrorResponse(
        c,
        reportInternalError,
        newInvalidArgumentError('リクエストパスの形式が不正です'),
      );
    }
    Object.entries({ ...responseHeaders, 'Cache-Control': 'no-store' }).forEach(([name, value]) =>
      c.header(name, value),
    );
  });

  blueprint.internalPostRoutes?.forEach(({ path, run }) =>
    hono.post(path, async (c) =>
      run(c.req.raw).match(
        (body) => c.body(body, 200, { 'content-type': 'application/json' }),
        (error) => newErrorResponse(c, reportInternalError, error),
      ),
    ),
  );

  hono.use('*', async (c, next) =>
    (await resolveAuth(c.req.raw.clone())).match(
      async (auth): Promise<Response | undefined> => {
        c.set('auth', auth);
        await next();
        return undefined;
      },
      async (error) => newErrorResponse(c, reportInternalError, error),
    ),
  );

  definitions.forEach((definition) =>
    hono.openAPIRegistry.registerPath(newOpenApiRouteConfig(definition)),
  );
  sortRoutesBySpecificity(definitions).forEach((definition) =>
    mountRoute(hono, definition, blueprint),
  );
  return hono;
};

const documentSources = new WeakMap<
  KeelHttpApp,
  (config: OpenApiDocumentConfig) => OpenApiDocument
>();

export const buildKeelHttpApp = <TRole extends string>(
  blueprint: KeelAppBlueprint<TRole>,
): Result<KeelHttpApp, InvalidArgumentError> => {
  const problems = describeRouteIssues(
    blueprint.routes.map(({ [KEEL_ROUTE]: definition }) => ({
      method: definition.method.toUpperCase(),
      path: definition.path,
      definition,
    })),
  );
  if (problems.length > 0) {
    return err(newInvalidArgumentError(problems.join('\n')));
  }
  const hono = newHono(blueprint);
  const app: KeelHttpApp = Object.freeze({ fetch: (request: Request) => hono.fetch(request) });
  documentSources.set(app, (config) => hono.getOpenAPIDocument(config));
  return ok(app);
};

const passAuth = <TRole extends string>(auth: AuthContext<TRole> | null) => auth;

const treatAsUnauthenticated = (_error: UnauthenticatedError): null => null;

const newAuthResolver = <TRole extends string>(
  authenticate: KeelAuthenticator<TRole>,
): KeelAppBlueprint<TRole>['resolveAuth'] =>
  ResultAsync.fromThrowable(async (request: Request): Promise<AuthContext<TRole> | null> => {
    const outcome = await authenticate(request);
    return outcome === null || 'tenantId' in outcome
      ? outcome
      : outcome.match(passAuth, treatAsUnauthenticated);
  }, newInternalError);

export const createKeelApp = <TRole extends string = string>({
  routes,
  authenticate,
  db,
  idempotencyStore,
  reportInternalError,
}: CreateKeelAppOptions<TRole>): Result<KeelHttpApp, InvalidArgumentError> =>
  buildKeelHttpApp({
    routes,
    db,
    idempotencyStore,
    reportInternalError,
    resolveAuth: newAuthResolver(authenticate),
  });

const readOpenApiDocument = (
  app: KeelHttpApp,
  config: OpenApiDocumentConfig,
): Result<OpenApiDocument, InternalError> => {
  const source = documentSources.get(app);
  return source === undefined
    ? err(
        newInternalError(
          new Error('createKeelApp か createKeelQaApp が返したアプリを、複製せずに渡してください'),
        ),
      )
    : Result.fromThrowable(() => source(config), newInternalError)();
};

export const extractOpenApiEndpoints = (
  app: KeelHttpApp,
  config: OpenApiDocumentConfig,
): Result<OpenApiEndpoints, InternalError> =>
  readOpenApiDocument(app, config).andThen(listDocumentEndpoints);

export const renderOpenApiDocument = (
  app: KeelHttpApp,
  config: OpenApiDocumentConfig,
): Result<OpenApiDocumentJson, InternalError> =>
  readOpenApiDocument(app, config).andThen(formatOpenApiJson);
