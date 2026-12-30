import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { resolve as resolvePath } from 'node:path';
import { createRoute, extendZodWithOpenApi, OpenAPIHono } from '@hono/zod-openapi';
import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { err, errAsync, ok, okAsync, ResultAsync } from 'neverthrow';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import { z as foreignZod } from '../node_modules/zod/index.cjs';
import { type AuthContext, TenantIdSchema, UserIdSchema } from './auth-context.type.ts';
import {
  newFailedPreconditionError,
  newInternalError,
  newInvalidArgumentError,
  newNotFoundError,
  newPermissionDeniedError,
  newUnauthenticatedError,
  newUnavailableError,
} from './errors.ts';
import type { InternalError } from './errors.type.ts';
import * as httpSubpath from './http.ts';
import {
  createKeelApp,
  createMemoryIdempotencyStore,
  createQaAuthMiddleware,
  extractOpenApiEndpoints,
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENCY_REPLAYED_HEADER,
  keelErrorResponses,
  keelMutationRoute,
  keelPublicRoute,
  keelRoute,
  mountKeelQaResetRoute,
  newKeelContext,
  publicRoute,
  renderOpenApiDocument,
  requireIdempotency,
  requireRole,
  unauthenticatedMiddleware,
} from './http.ts';
import {
  type CreateKeelAppOptions,
  type InternalErrorReport,
  type InternalErrorReporter,
  type KeelApp,
  type KeelContext,
  type KeelHttpEnv,
  type KeelMiddleware,
  KeelQaResetRequestSchema,
  type MountKeelQaResetRouteOptions,
  type OpenApiDocumentJson,
  OpenApiDocumentJsonSchema,
  type OpenApiEndpoint,
  OpenApiEndpointSchema,
  type QaAuthMiddlewareOptions,
} from './http.type.ts';
import { ApiErrorResponseSchema } from './http-error.type.ts';
import { IdempotencyLeaseDurationMsSchema, type IdempotencyStore } from './idempotency.type.ts';
import { type KeelEnv, KeelEnvSchema, type KeelEnvValue } from './keel-env.type.ts';
import {
  KEEL_ROUTE,
  type KeelRoute,
  type KeelRoutePath,
  type RouteDefinition,
} from './keel-route.type.ts';
import { newIntegerQueryParamSchema } from './pagination.ts';
import { defineSeedScenarios, qaId } from './qa-seed.ts';
import {
  CanaryTokenSchema,
  SeedEntityCountsSchema,
  SeedEntityRefSchema,
  SeedEpochSchema,
  SeedScenarioNameSchema,
} from './qa-seed.type.ts';
import { validateZodSchema } from './validate-zod-schema.ts';

const RoleSchema = z.enum(['admin', 'viewer']);

type Role = z.infer<typeof RoleSchema>;

const DOC_CONFIG = { openapi: '3.0.0', info: { version: '0.1.0', title: 'keel test api' } };

const readJson = async (response: Response): Promise<unknown> => response.json();

const readApiError = async (response: Response) =>
  validateZodSchema(ApiErrorResponseSchema, await readJson(response));

const apiError = (
  code: z.infer<typeof ApiErrorResponseSchema>['error']['code'],
  message: string,
  options: {
    readonly retryable?: boolean;
    readonly fieldErrors?: readonly { readonly field: string; readonly message: string }[];
  } = {},
) =>
  ok({
    error: {
      code,
      message,
      fieldErrors: options.fieldErrors ?? [],
      retryable: options.retryable ?? false,
    },
  });

const qaHeaders = (values: {
  readonly tenant?: string;
  readonly role?: string;
  readonly user?: string;
  readonly cookie?: string;
}): Record<string, string> =>
  Object.fromEntries(
    [
      ['x-keel-tenant-id', values.tenant],
      ['x-keel-role', values.role],
      ['x-keel-user-id', values.user],
      ['cookie', values.cookie],
    ].flatMap(([name, value]) =>
      name !== undefined && value !== undefined ? [[name, value]] : [],
    ),
  );

const newTestApp = (options?: Partial<CreateKeelAppOptions<Role>>): KeelApp<Role> =>
  createKeelApp<Role>({ reportInternalError: () => undefined, ...options });

const IDEMPOTENCY_LEASE_DURATION_MS = IdempotencyLeaseDurationMsSchema.parse(600_000);

const newTestIdempotencyStore = (
  now: () => Date = () => new Date('2026-01-01T00:00:00.000Z'),
): IdempotencyStore =>
  createMemoryIdempotencyStore({ leaseDurationMs: IDEMPOTENCY_LEASE_DURATION_MS, now });

const newSignal = (): { readonly promise: Promise<void>; readonly resolve: () => void } => {
  const callbacks: Array<() => void> = [];
  const promise = new Promise<void>((resolve) => {
    callbacks.push(resolve);
  });
  return {
    promise,
    resolve: () => {
      callbacks[0]?.();
    },
  };
};

const newSessionApp = (app: KeelApp<Role>): KeelApp<Role> => {
  app.get('/session', (c) => {
    const keel = newKeelContext(c);
    return keel.json({ session: keel.auth }, 200);
  });
  return app;
};

const keelEnv = (value: KeelEnvValue): KeelEnv => KeelEnvSchema.parse(value);

const QA_ENV = keelEnv('qa');

const newQaApp = (runId?: string | null, env: KeelEnv = QA_ENV): KeelApp<Role> =>
  newSessionApp(
    newTestApp({
      authMiddleware: createQaAuthMiddleware({
        keelEnv: env,
        roleSchema: RoleSchema,
        ...(runId === undefined ? {} : { runId }),
      }),
    }),
  );

const readSession = async (response: Response) =>
  validateZodSchema(
    z.object({
      session: z
        .object({ tenantId: TenantIdSchema, userId: UserIdSchema, role: RoleSchema })
        .nullable(),
    }),
    await readJson(response),
  );

const session = (tenantId: string, userId: string, role: Role) =>
  ok({
    session: {
      tenantId: TenantIdSchema.parse(tenantId),
      userId: UserIdSchema.parse(userId),
      role,
    },
  });

describe('newKeelContext', () => {
  const itemRoute = createRoute({
    method: 'get',
    path: '/api/items/{id}',
    middleware: [requireRole<Role>(['admin', 'viewer'])],
    request: {
      params: z.object({ id: z.string().min(1) }),
      query: z.object({
        limit: newIntegerQueryParamSchema({ min: 1, max: 10, defaultValue: 5 }),
      }),
    },
    responses: {
      200: {
        description: 'item',
        content: {
          'application/json': {
            schema: z.object({ id: z.string(), limit: z.number(), tenantId: z.string() }),
          },
        },
      },
      ...keelErrorResponses,
    },
  });

  const newItemApp = (): KeelApp<Role> => {
    const app = newTestApp({
      authMiddleware: createQaAuthMiddleware({ keelEnv: QA_ENV, roleSchema: RoleSchema }),
    });
    app.openapi(itemRoute, (c) => {
      const keel = newKeelContext(c);
      expectTypeOf(keel.valid('param')).toEqualTypeOf<{ id: string }>();
      expectTypeOf(keel.valid('query')).toEqualTypeOf<{ limit: number }>();
      expectTypeOf(keel.auth).toEqualTypeOf<AuthContext<Role> | null>();
      const { id } = keel.valid('param');
      const { limit } = keel.valid('query');
      return keel.requireAuth().match(
        (auth) => keel.json({ id, limit, tenantId: auth.tenantId }, 200),
        (error) => keel.unauthenticated(error),
      );
    });
    return app;
  };

  it('app.openapi のハンドラで検証済みの入力と認証情報を型付きで扱える', async () => {
    const response = await newItemApp().request('/api/items/inv-1?limit=3', {
      headers: qaHeaders({ tenant: 'tenant-a', role: 'viewer' }),
    });

    expect(response.status).toBe(200);
    expect(await readJson(response)).toEqual({ id: 'inv-1', limit: 3, tenantId: 'tenant-a' });
  });

  it('クエリの既定値と defaultHook による 400 応答が newKeelContext 経由でも効く', async () => {
    const app = newItemApp();
    const defaulted = await app.request('/api/items/inv-1', {
      headers: qaHeaders({ tenant: 'tenant-a', role: 'admin' }),
    });
    const invalid = await app.request('/api/items/inv-1?limit=1e2', {
      headers: qaHeaders({ tenant: 'tenant-a', role: 'admin' }),
    });

    expect(await readJson(defaulted)).toEqual({ id: 'inv-1', limit: 5, tenantId: 'tenant-a' });
    expect(invalid.status).toBe(400);
    expect(await readApiError(invalid)).toEqual(
      apiError('INVALID_ARGUMENT', '入力内容を確認してください', {
        fieldErrors: [{ field: 'limit', message: '整数で指定してください' }],
      }),
    );
  });

  it('KeelContext の型は Hono の Context の req.valid と json をそのまま公開する', () => {
    expectTypeOf<KeelContext<Role>['auth']>().toEqualTypeOf<AuthContext<Role> | null>();
    expectTypeOf<KeelHttpEnv<Role>['Variables']['ctx']>().toEqualTypeOf<
      AuthContext<Role> | null | undefined
    >();
  });

  it('認証されていなければ auth は null で requireAuth は Unauthenticated を返す', async () => {
    const app = newTestApp();
    app.get('/me', (c) => {
      const keel = newKeelContext(c);
      expect(keel.auth).toBeNull();
      expect(keel.requireAuth()).toEqual(err(newUnauthenticatedError('認証が必要です')));
      return keel.requireAuth().match(
        (auth) => keel.json(auth, 200),
        (error) => keel.unauthenticated(error),
      );
    });

    const response = await app.request('/me');

    expect(response.status).toBe(401);
    expect(await readApiError(response)).toEqual(apiError('UNAUTHENTICATED', '認証が必要です'));
  });

  it.each([
    [newNotFoundError(), 404, apiError('NOT_FOUND', '対象データが見つかりません')],
    [
      newPermissionDeniedError(),
      403,
      apiError('PERMISSION_DENIED', 'この操作を行う権限がありません'),
    ],
    [
      newInvalidArgumentError('入力内容を確認してください', [
        { field: 'name', message: '必須です' },
      ]),
      400,
      apiError('INVALID_ARGUMENT', '入力内容を確認してください', {
        fieldErrors: [{ field: 'name', message: '必須です' }],
      }),
    ],
    [
      newInternalError(new Error('SECRET')),
      500,
      apiError('INTERNAL', 'サーバーエラーが発生しました'),
    ],
  ])(
    'error は %o を対応する HTTP ステータスの ApiErrorResponse に変換する',
    async (error, status, body) => {
      const app = newTestApp();
      app.get('/error', (c) => newKeelContext(c).error(error));

      const response = await app.request('/error');

      expect(response.status).toBe(status);
      expect(await readApiError(response)).toEqual(body);
    },
  );

  it('invalidArgument・internalError は固定のステータスで応答し内部原因を漏らさない', async () => {
    const app = newTestApp();
    app.get('/invalid', (c) =>
      newKeelContext(c).invalidArgument(newInvalidArgumentError('不正です')),
    );
    app.get('/internal', (c) =>
      newKeelContext(c).internalError(newInternalError(new Error('SECRET_CAUSE'))),
    );

    const invalid = await app.request('/invalid');
    const internal = await app.request('/internal');
    const internalText = await internal.text();

    expect(invalid.status).toBe(400);
    expect(await readApiError(invalid)).toEqual(apiError('INVALID_ARGUMENT', '不正です'));
    expect(internal.status).toBe(500);
    expect(internalText).not.toContain('SECRET_CAUSE');
    expect(validateZodSchema(ApiErrorResponseSchema, JSON.parse(internalText))).toEqual(
      apiError('INTERNAL', 'サーバーエラーが発生しました'),
    );
  });

  it('rawText はリクエスト本文を ResultAsync で返す', async () => {
    const app = newTestApp();
    app.post('/echo', async (c) => {
      const keel = newKeelContext(c);
      return (await keel.rawText()).match(
        (text) => keel.json({ text }, 200),
        (error) => keel.invalidArgument(error),
      );
    });

    const response = await app.request('/echo', { method: 'POST', body: 'hello keel' });

    expect(await readJson(response)).toEqual({ text: 'hello keel' });
  });
});

describe('createKeelApp', () => {
  it('defaultHook は Zod の検証エラーを fieldErrors 付きの 400 に変換する', async () => {
    const app = newTestApp();
    app.openapi(
      createRoute({
        method: 'get',
        path: '/api/search',
        middleware: [publicRoute<Role>()],
        request: { query: z.object({ q: z.string().min(2, '2文字以上で指定してください') }) },
        responses: {
          200: {
            description: 'search',
            content: { 'application/json': { schema: z.object({ q: z.string() }) } },
          },
          ...keelErrorResponses,
        },
      }),
      (c) => newKeelContext(c).json(newKeelContext(c).valid('query'), 200),
    );

    const response = await app.request('/api/search?q=a');

    expect(response.status).toBe(400);
    expect(await readApiError(response)).toEqual(
      apiError('INVALID_ARGUMENT', '入力内容を確認してください', {
        fieldErrors: [{ field: 'q', message: '2文字以上で指定してください' }],
      }),
    );
  });

  it('onError は status 400 の HTTPException を InvalidArgument に変換する', async () => {
    const app = newTestApp();
    app.get('/broken-body', () => {
      throw new HTTPException(400, { message: 'Malformed JSON in request body' });
    });

    const response = await app.request('/broken-body');

    expect(response.status).toBe(400);
    expect(await readApiError(response)).toEqual(
      apiError('INVALID_ARGUMENT', 'リクエスト形式が不正です'),
    );
  });

  it('onError はそれ以外の例外を内部原因を隠した 500 に変換する', async () => {
    const app = newTestApp();
    app.get('/crash', () => {
      throw new Error('SECRET_STACK');
    });
    app.get('/forbidden', () => {
      throw new HTTPException(403, { message: 'SECRET_FORBIDDEN' });
    });

    const crash = await app.request('/crash');
    const forbidden = await app.request('/forbidden');
    const crashText = await crash.text();

    expect(crash.status).toBe(500);
    expect(crashText).not.toContain('SECRET_STACK');
    expect(validateZodSchema(ApiErrorResponseSchema, JSON.parse(crashText))).toEqual(
      apiError('INTERNAL', 'サーバーエラーが発生しました'),
    );
    expect(forbidden.status).toBe(500);
    expect(await readApiError(forbidden)).toEqual(
      apiError('INTERNAL', 'サーバーエラーが発生しました'),
    );
  });

  it('notFound は未定義のパスを NotFound の 404 に変換する', async () => {
    const response = await newTestApp().request('/missing');

    expect(response.status).toBe(404);
    expect(await readApiError(response)).toEqual(
      apiError('NOT_FOUND', '対象データが見つかりません'),
    );
  });

  it('認証ミドルウェアが ctx を設定しなくても ctx は null で初期化される', async () => {
    const app = newTestApp({
      authMiddleware: async (_c, next) => {
        await next();
      },
    });
    app.get('/ctx', (c) => c.json({ isNull: c.get('ctx') === null }, 200));

    expect(await readJson(await app.request('/ctx'))).toEqual({ isNull: true });
  });

  it('authMiddleware を省略すると QA ヘッダを無視して未認証として扱う', async () => {
    const response = await newSessionApp(newTestApp()).request('/session', {
      headers: qaHeaders({ tenant: 'tenant-a', role: 'admin' }),
    });

    expect(await readSession(response)).toEqual(ok({ session: null }));
  });
});

describe('reportInternalError', () => {
  const adminAuth = {
    tenantId: TenantIdSchema.parse('tenant-a'),
    userId: UserIdSchema.parse('user-1'),
    role: 'admin',
  };

  const newReportingApp = (reportInternalError: InternalErrorReporter): KeelApp<Role> =>
    newTestApp({
      authMiddleware: createQaAuthMiddleware({ keelEnv: QA_ENV, roleSchema: RoleSchema }),
      reportInternalError,
    });

  it('createKeelApp は reportInternalError の指定を型で必須にする', () => {
    expectTypeOf<Parameters<typeof createKeelApp<Role>>>().toEqualTypeOf<
      [options: CreateKeelAppOptions<Role>]
    >();
    expectTypeOf<
      CreateKeelAppOptions<Role>['reportInternalError']
    >().toEqualTypeOf<InternalErrorReporter>();
  });

  it('ハンドラの例外を元の cause とメソッド・パスとともに 1 回報告する', async () => {
    const reports: InternalErrorReport[] = [];
    const app = newReportingApp((report) => {
      reports.push(report);
    });
    const cause = new Error('SECRET_CRASH');
    app.post('/crash/:id', () => {
      throw cause;
    });

    const response = await app.request('/crash/42?token=SECRET_QUERY', { method: 'POST' });

    expect(response.status).toBe(500);
    expect(reports).toEqual([{ cause, method: 'POST', path: '/crash/42', auth: null }]);
    expect(reports[0]?.cause).toBe(cause);
  });

  it.each(['error', 'internalError'] as const)(
    'ハンドラが %s で返した内部エラーを認証情報とともに報告し、レスポンスには漏らさない',
    async (responder) => {
      const reports: InternalErrorReport[] = [];
      const app = newReportingApp((report) => {
        reports.push(report);
      });
      const cause = new Error('SECRET_CAUSE');
      app.get('/internal', (c) => newKeelContext(c)[responder](newInternalError(cause)));

      const response = await app.request('/internal', {
        headers: qaHeaders({ tenant: 'tenant-a', role: 'admin', user: 'user-1' }),
      });

      expect(response.status).toBe(500);
      expect(await readJson(response)).toEqual({
        error: {
          code: 'INTERNAL',
          message: 'サーバーエラーが発生しました',
          fieldErrors: [],
          retryable: false,
        },
      });
      expect(reports).toEqual([{ cause, method: 'GET', path: '/internal', auth: adminAuth }]);
    },
  );

  it('想定内のエラーは報告しない', async () => {
    const reports: InternalErrorReport[] = [];
    const app = newReportingApp((report) => {
      reports.push(report);
    });
    app.get('/bad-request', () => {
      throw new HTTPException(400, { message: 'Malformed JSON in request body' });
    });
    app.get('/unavailable', (c) => newKeelContext(c).error(newUnavailableError()));

    const statuses = [
      (await app.request('/bad-request')).status,
      (await app.request('/unavailable')).status,
      (await app.request('/missing')).status,
    ];

    expect(statuses).toEqual([400, 503, 404]);
    expect(reports).toEqual([]);
  });

  it('別インスタンスの Zod スキーマが想定外の値を返したときも報告する', async () => {
    const reports: InternalErrorReport[] = [];
    const app = newReportingApp((report) => {
      reports.push(report);
    });
    Reflect.apply(app.openapi, app, [
      {
        method: 'post',
        path: '/broken-schema',
        request: {
          body: {
            required: true,
            content: {
              'application/json': {
                schema: { safeParseAsync: async () => ({ unexpected: true }) },
              },
            },
          },
        },
        responses: {},
      },
      () => new Response(null, { status: 204 }),
    ]);

    const response = await app.request('/broken-schema', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });

    expect(response.status).toBe(500);
    expect(reports.map(({ method, path }) => ({ method, path }))).toEqual([
      { method: 'POST', path: '/broken-schema' },
    ]);
  });

  it.each<{ readonly name: string; readonly reporter: InternalErrorReporter }>([
    {
      name: '同期的に例外を投げる',
      reporter: () => {
        throw new Error('SECRET_REPORTER_FAILURE');
      },
    },
    {
      name: '非同期に失敗する',
      reporter: () =>
        Promise.resolve().then(() => {
          throw new Error('SECRET_REPORTER_FAILURE');
        }),
    },
  ])('フックが$nameときも 500 を返し、失敗をプロセス警告に残す', async ({ reporter }) => {
    const warning = once(process, 'warning');
    const app = newReportingApp(reporter);
    app.get('/crash', () => {
      throw new Error('SECRET_CRASH');
    });

    const response = await app.request('/crash');

    expect(response.status).toBe(500);
    expect(await readApiError(response)).toEqual(
      apiError('INTERNAL', 'サーバーエラーが発生しました'),
    );
    expect(await warning).toEqual([
      expect.objectContaining({
        code: 'KEEL_INTERNAL_ERROR_REPORT_FAILED',
        detail: expect.stringContaining('SECRET_REPORTER_FAILURE'),
      }),
    ]);
  });

  it('フックが完了しなくても 500 を返す', async () => {
    const app = newReportingApp(() => new Promise<void>(() => undefined));
    app.get('/crash', () => {
      throw new Error('SECRET_CRASH');
    });

    expect((await app.request('/crash')).status).toBe(500);
  });
});

describe('publicRoute / requireRole / unauthenticatedMiddleware', () => {
  const newGuardedApp = (): KeelApp<Role> => {
    const app = newTestApp({
      authMiddleware: createQaAuthMiddleware({ keelEnv: QA_ENV, roleSchema: RoleSchema }),
    });
    app.get('/public', publicRoute<Role>(), (c) => c.json({ ok: true }, 200));
    app.get('/admin', requireRole<Role>(['admin']), (c) => c.json({ ok: true }, 200));
    return app;
  };

  it('publicRoute は認証なしでも次のハンドラへ進む', async () => {
    const response = await newGuardedApp().request('/public');

    expect(response.status).toBe(200);
    expect(await readJson(response)).toEqual({ ok: true });
  });

  it('requireRole は未認証なら 401 を返す', async () => {
    const response = await newGuardedApp().request('/admin');

    expect(response.status).toBe(401);
    expect(await readApiError(response)).toEqual(apiError('UNAUTHENTICATED', '認証が必要です'));
  });

  it('requireRole は許可されていないロールなら 403 を返す', async () => {
    const response = await newGuardedApp().request('/admin', {
      headers: qaHeaders({ tenant: 'tenant-a', role: 'viewer' }),
    });

    expect(response.status).toBe(403);
    expect(await readApiError(response)).toEqual(
      apiError('PERMISSION_DENIED', 'この操作を行う権限がありません'),
    );
  });

  it('requireRole は許可されたロールなら次のハンドラへ進む', async () => {
    const response = await newGuardedApp().request('/admin', {
      headers: qaHeaders({ tenant: 'tenant-a', role: 'admin' }),
    });

    expect(response.status).toBe(200);
    expect(await readJson(response)).toEqual({ ok: true });
  });

  it('requireRole は上流が ctx を初期化しなくても fail-closed で 401 を返す', async () => {
    const app = newTestApp();
    app.get('/raw', async (c, next) => {
      c.set('ctx', undefined);
      await next();
    });
    app.get('/raw', requireRole<Role>(['admin']), (c) => c.json({ ok: true }, 200));

    expect((await app.request('/raw')).status).toBe(401);
  });

  it('unauthenticatedMiddleware は先に設定された ctx も null に戻す', async () => {
    const app = newSessionApp(
      newTestApp({
        authMiddleware: async (c, next) => {
          c.set('ctx', {
            tenantId: TenantIdSchema.parse('tenant-a'),
            userId: UserIdSchema.parse('user-1'),
            role: 'admin',
          });
          await unauthenticatedMiddleware(c, next);
        },
      }),
    );

    expect(await readSession(await app.request('/session'))).toEqual(ok({ session: null }));
  });

  it('unauthenticatedMiddleware は任意のロール型の authMiddleware として渡せる', () => {
    expectTypeOf(newTestApp({ authMiddleware: unauthenticatedMiddleware })).toEqualTypeOf<
      KeelApp<Role>
    >();
  });
});

describe('createQaAuthMiddleware', () => {
  it('ヘッダも Cookie もなければ未認証として扱う', async () => {
    expect(await readSession(await newQaApp().request('/session'))).toEqual(ok({ session: null }));
  });

  it.each([
    ['テナントだけ', { tenant: 'tenant-a' }],
    ['ロールだけ', { role: 'admin' }],
    ['ユーザーだけ', { user: 'user-1' }],
  ])('%s のヘッダは未認証として扱う', async (_label, headers) => {
    const response = await newQaApp().request('/session', { headers: qaHeaders(headers) });

    expect(await readSession(response)).toEqual(ok({ session: null }));
  });

  it('未定義のロールは他のロールへフォールバックせず未認証として扱う', async () => {
    const response = await newQaApp().request('/session', {
      headers: qaHeaders({ tenant: 'tenant-a', role: 'owner' }),
    });

    expect(await readSession(response)).toEqual(ok({ session: null }));
  });

  it('ヘッダと Cookie の値が矛盾していれば未認証として扱う', async () => {
    const response = await newQaApp().request('/session', {
      headers: qaHeaders({
        tenant: 'tenant-a',
        role: 'admin',
        cookie: 'keel_qa_tenant=tenant-b; keel_qa_role=admin',
      }),
    });

    expect(await readSession(response)).toEqual(ok({ session: null }));
  });

  it('同名 Cookie の重複は未認証として扱う', async () => {
    const response = await newQaApp().request('/session', {
      headers: qaHeaders({
        cookie: 'keel_qa_tenant=tenant-a; keel_qa_role=admin; keel_qa_tenant=tenant-b',
      }),
    });

    expect(await readSession(response)).toEqual(ok({ session: null }));
  });

  it('カンマで連結された重複ヘッダは未認証として扱う', async () => {
    const response = await newQaApp().request('/session', {
      headers: qaHeaders({ tenant: 'tenant-a, tenant-b', role: 'admin' }),
    });

    expect(await readSession(response)).toEqual(ok({ session: null }));
  });

  it('URI エンコードが不正な Cookie は未認証として扱う', async () => {
    const response = await newQaApp().request('/session', {
      headers: qaHeaders({ cookie: 'keel_qa_tenant=%E0%A4%A; keel_qa_role=admin' }),
    });

    expect(await readSession(response)).toEqual(ok({ session: null }));
  });

  it('空白だけの値は未指定として扱う', async () => {
    const response = await newQaApp().request('/session', {
      headers: qaHeaders({ tenant: '   ', role: 'admin', cookie: 'keel_qa_tenant=%20' }),
    });

    expect(await readSession(response)).toEqual(ok({ session: null }));
  });

  it('Cookie だけでも認証でき、ユーザー ID を省略するとロールとテナントから導出する', async () => {
    const response = await newQaApp().request('/session', {
      headers: qaHeaders({ cookie: 'keel_qa_tenant=tenant-b; keel_qa_role=viewer' }),
    });

    expect(await readSession(response)).toEqual(
      session('tenant-b', 'user-viewer-tenant-b', 'viewer'),
    );
  });

  it('明示されたユーザー ID を使い、ヘッダと Cookie が一致していれば受け入れる', async () => {
    const response = await newQaApp().request('/session', {
      headers: qaHeaders({
        tenant: 'tenant-a',
        role: 'admin',
        user: 'user-42',
        cookie: 'keel_qa_tenant=tenant-a; keel_qa_user=user-42',
      }),
    });

    expect(await readSession(response)).toEqual(session('tenant-a', 'user-42', 'admin'));
  });

  it('runId を指定すると x-keel-qa-run-id レスポンスヘッダを付ける', async () => {
    const withRunId = await newQaApp('qr_2026_test').request('/session');
    const withNull = await newQaApp(null).request('/session');
    const withoutRunId = await newQaApp().request('/session');

    expect(withRunId.headers.get('x-keel-qa-run-id')).toBe('qr_2026_test');
    expect(withNull.headers.get('x-keel-qa-run-id')).toBeNull();
    expect(withoutRunId.headers.get('x-keel-qa-run-id')).toBeNull();
  });

  it.each(['local', 'qa', 'fuzz'] as const)(
    'keelEnv が %s のときは QA ヘッダで認証できる',
    async (envValue) => {
      const response = await newQaApp(undefined, keelEnv(envValue)).request('/session', {
        headers: qaHeaders({ tenant: 'tenant-a', role: 'admin' }),
      });

      expect(await readSession(response)).toEqual(
        session('tenant-a', 'user-admin-tenant-a', 'admin'),
      );
    },
  );

  it.each(['staging', 'production'] as const)(
    'keelEnv が %s のときは QA ヘッダ・Cookie・runId を無効化して未認証として扱う',
    async (envValue) => {
      const response = await newQaApp('qr_blocked', keelEnv(envValue)).request('/session', {
        headers: qaHeaders({
          tenant: 'tenant-a',
          role: 'admin',
          user: 'user-1',
          cookie: 'keel_qa_tenant=tenant-a; keel_qa_role=admin; keel_qa_user=user-1',
        }),
      });

      expect(await readSession(response)).toEqual(ok({ session: null }));
      expect(response.headers.get('x-keel-qa-run-id')).toBeNull();
    },
  );

  it('QaAuthMiddlewareOptions の keelEnv は必須の KeelEnv 型である', () => {
    expectTypeOf<QaAuthMiddlewareOptions<Role>['keelEnv']>().toEqualTypeOf<KeelEnv>();
  });
});

const SeedTenantTestSchema = z
  .object({
    tenantId: TenantIdSchema,
    canary: CanaryTokenSchema,
    users: z.object({ admin: UserIdSchema, viewer: UserIdSchema }).readonly(),
  })
  .readonly();

const SeedInvoicesTestSchema = z
  .object({ invoices: z.record(z.string(), SeedEntityRefSchema).readonly() })
  .readonly();

const SeedCountsTestSchema = z.object({ invoices: SeedEntityCountsSchema }).readonly();

const ManifestSchema = z
  .object({
    schemaVersion: z.literal(1),
    scenario: SeedScenarioNameSchema,
    epoch: SeedEpochSchema,
    tenants: z
      .object({ 'tenant-a': SeedTenantTestSchema, 'tenant-b': SeedTenantTestSchema })
      .readonly(),
    entities: z
      .object({ 'tenant-a': SeedInvoicesTestSchema, 'tenant-b': SeedInvoicesTestSchema })
      .readonly(),
    counts: z
      .object({ 'tenant-a': SeedCountsTestSchema, 'tenant-b': SeedCountsTestSchema })
      .readonly(),
  })
  .readonly();

type Manifest = z.infer<typeof ManifestSchema>;

const CANARY_A = 'cnrya1x9q3';
const CANARY_B = 'cnryb7f4k2';

const invoice = (
  tenantKey: 'tenant-a' | 'tenant-b',
  index: number,
  state: 'active' | 'softDeleted',
  version: number,
  label: string,
) => ({ id: qaId(tenantKey, 'invoice', index), state, version, label });

const tenant = (tenantKey: 'tenant-a' | 'tenant-b', canary: string) => ({
  tenantId: tenantKey,
  canary,
  users: { admin: `user-admin-${tenantKey}`, viewer: `user-viewer-${tenantKey}` },
});

const EPOCH = '2026-01-01T09:00:00+09:00';

const defaultManifest: Manifest = ManifestSchema.parse({
  schemaVersion: 1,
  scenario: 'default',
  epoch: EPOCH,
  tenants: { 'tenant-a': tenant('tenant-a', CANARY_A), 'tenant-b': tenant('tenant-b', CANARY_B) },
  entities: {
    'tenant-a': {
      invoices: {
        first: invoice('tenant-a', 1, 'active', 1, '請求書 A-001'),
        edited: invoice('tenant-a', 2, 'active', 2, '請求書 A-002 (更新済み)'),
        removed: invoice('tenant-a', 3, 'softDeleted', 2, '請求書 A-003 (削除済み)'),
        marker: invoice('tenant-a', 4, 'active', 1, `A社 ${CANARY_A}`),
      },
    },
    'tenant-b': {
      invoices: {
        first: invoice('tenant-b', 1, 'active', 1, '請求書 B-001'),
        marker: invoice('tenant-b', 2, 'active', 1, `B社 ${CANARY_B}`),
        removed: invoice('tenant-b', 3, 'softDeleted', 2, '請求書 B-003 (削除済み)'),
      },
    },
  },
  counts: {
    'tenant-a': { invoices: { active: 23, softDeleted: 1 } },
    'tenant-b': { invoices: { active: 3, softDeleted: 1 } },
  },
});

const emptyManifest: Manifest = ManifestSchema.parse({
  ...defaultManifest,
  scenario: 'empty',
  entities: { 'tenant-a': { invoices: {} }, 'tenant-b': { invoices: {} } },
  counts: {
    'tenant-a': { invoices: { active: 0, softDeleted: 0 } },
    'tenant-b': { invoices: { active: 0, softDeleted: 0 } },
  },
});

const seedRegistry = defineSeedScenarios({
  default: { epoch: EPOCH, run: () => defaultManifest },
  empty: { epoch: EPOCH, run: () => emptyManifest },
});

const UNKNOWN_SCENARIO =
  'シナリオ名が不正です。登録済みのシナリオ (default / empty) から指定してください';

describe('mountKeelQaResetRoute', () => {
  const newResetApp = (): KeelApp<Role> => {
    const app = newQaApp('qr_reset');
    return mountKeelQaResetRoute(app, {
      keelEnv: QA_ENV,
      manifestSchema: ManifestSchema,
      seedRegistry,
    })._unsafeUnwrap();
  };

  const postReset = (app: KeelApp<Role>, body?: string) =>
    app.request('/__qa/reset', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body }),
    });

  it('本文が空なら default シナリオでリセットしマニフェストを 200 で返す', async () => {
    const response = await postReset(newResetApp());

    expect(response.status).toBe(200);
    expect(response.headers.get('x-keel-qa-run-id')).toBe('qr_reset');
    expect(validateZodSchema(ManifestSchema, await readJson(response))).toEqual(
      ok(defaultManifest),
    );
  });

  it('指定したシナリオでリセットする', async () => {
    const response = await postReset(newResetApp(), JSON.stringify({ scenario: 'empty' }));

    expect(response.status).toBe(200);
    expect(validateZodSchema(ManifestSchema, await readJson(response))).toEqual(ok(emptyManifest));
  });

  it('JSON として不正な本文は 400 を返す', async () => {
    const response = await postReset(newResetApp(), '{bad');

    expect(response.status).toBe(400);
    expect(await readApiError(response)).toEqual(
      apiError('INVALID_ARGUMENT', 'JSON 形式が不正です'),
    );
  });

  it('未知のキーを含む本文は 400 を返す', async () => {
    const response = await postReset(
      newResetApp(),
      JSON.stringify({ scenario: 'default', extra: 1 }),
    );

    expect(response.status).toBe(400);
    expect(await readApiError(response)).toEqual(
      ok(expect.objectContaining({ error: expect.objectContaining({ code: 'INVALID_ARGUMENT' }) })),
    );
  });

  it('未登録のシナリオは 400 を返す', async () => {
    const response = await postReset(newResetApp(), JSON.stringify({ scenario: 'missing' }));

    expect(response.status).toBe(400);
    expect(await readApiError(response)).toEqual(
      apiError('INVALID_ARGUMENT', UNKNOWN_SCENARIO, {
        fieldErrors: [{ field: 'scenario', message: UNKNOWN_SCENARIO }],
      }),
    );
  });

  it('シードの内部エラーは原因を漏らさず 500 を返す', async () => {
    const app = newTestApp();
    mountKeelQaResetRoute(app, {
      keelEnv: QA_ENV,
      manifestSchema: ManifestSchema,
      seedRegistry: defineSeedScenarios({
        default: {
          epoch: EPOCH,
          run: (): ResultAsync<Manifest, InternalError> =>
            errAsync(newInternalError(new Error('SECRET_QA_DB_FAILURE'))),
        },
      }),
    })._unsafeUnwrap();

    const response = await postReset(app);
    const text = await response.text();

    expect(response.status).toBe(500);
    expect(text).not.toContain('SECRET_QA_DB_FAILURE');
    expect(validateZodSchema(ApiErrorResponseSchema, JSON.parse(text))).toEqual(
      apiError('INTERNAL', 'サーバーエラーが発生しました'),
    );
  });

  it('requestSchema を渡すと既定シナリオや受け付ける本文を差し替えられる', async () => {
    const app = newTestApp();
    mountKeelQaResetRoute(app, {
      keelEnv: QA_ENV,
      manifestSchema: ManifestSchema,
      seedRegistry,
      requestSchema: z.object({
        scenario: z.string().default('empty'),
        seed: z.number().optional(),
      }),
    })._unsafeUnwrap();

    const empty = await postReset(app);
    const withExtra = await postReset(app, JSON.stringify({ scenario: 'default', seed: 1 }));

    expect(validateZodSchema(ManifestSchema, await readJson(empty))).toEqual(ok(emptyManifest));
    expect(validateZodSchema(ManifestSchema, await readJson(withExtra))).toEqual(
      ok(defaultManifest),
    );
  });

  it.each(['staging', 'production'] as const)(
    'keelEnv が %s のときは FailedPrecondition を返しルートを登録しない',
    async (envValue) => {
      const app = newTestApp();
      const mounted = mountKeelQaResetRoute(app, {
        keelEnv: keelEnv(envValue),
        manifestSchema: ManifestSchema,
        seedRegistry,
      });

      expect(mounted).toEqual(
        err(
          newFailedPreconditionError(
            '/__qa/reset は KEEL_ENV が local / qa / fuzz のときだけ登録できます',
          ),
        ),
      );
      expect((await postReset(app)).status).toBe(404);
    },
  );

  it('MountKeelQaResetRouteOptions の keelEnv は必須の KeelEnv 型である', () => {
    expectTypeOf<
      MountKeelQaResetRouteOptions<'default' | 'empty', Manifest>['keelEnv']
    >().toEqualTypeOf<KeelEnv>();
  });
});

describe('@keel/runtime/http サブパス', () => {
  it('http.type.ts のスキーマと型を http.ts から再公開する', () => {
    expect(httpSubpath.OpenApiDocumentJsonSchema).toBe(OpenApiDocumentJsonSchema);
    expect(httpSubpath.OpenApiEndpointSchema).toBe(OpenApiEndpointSchema);
    expect(httpSubpath.KeelQaResetRequestSchema).toBe(KeelQaResetRequestSchema);
    expect(httpSubpath.IdempotencyLeaseDurationMsSchema).toBe(IdempotencyLeaseDurationMsSchema);
    expectTypeOf<httpSubpath.KeelContext<Role>>().toEqualTypeOf<KeelContext<Role>>();
    expectTypeOf<httpSubpath.KeelApp<Role>>().toEqualTypeOf<KeelApp<Role>>();
    expectTypeOf<httpSubpath.OpenApiDocumentJson>().toEqualTypeOf<OpenApiDocumentJson>();
  });

  it('KeelQaResetRequestSchema は scenario を既定で default にし未知のキーを拒否する', () => {
    expect(validateZodSchema(KeelQaResetRequestSchema, {})).toEqual(ok({ scenario: 'default' }));
    expect(
      validateZodSchema(KeelQaResetRequestSchema, { scenario: 'default', extra: 1 }).mapErr(
        (error) => error.kind,
      ),
    ).toEqual(err('InvalidArgument'));
  });
});

describe('keelErrorResponses', () => {
  it('400・401・403・404・409・500・503 の ApiErrorResponse を定義する', () => {
    expect(Object.keys(keelErrorResponses)).toEqual([
      '400',
      '401',
      '403',
      '404',
      '409',
      '500',
      '503',
    ]);
    expect(
      Object.values(keelErrorResponses).map(
        (response) => response.content['application/json'].schema,
      ),
    ).toEqual(Array.from({ length: 7 }, () => ApiErrorResponseSchema));
  });
});

describe('extractOpenApiEndpoints', () => {
  const okResponse = {
    200: {
      description: 'ok',
      content: { 'application/json': { schema: z.object({ ok: z.boolean() }) } },
    },
    ...keelErrorResponses,
  };

  const newDocumentedApp = (): KeelApp<Role> => {
    const app = newTestApp();
    const okHandler = (c: Context<KeelHttpEnv<Role>>) => c.json({ ok: true }, 200);
    app.openapi(
      createRoute({ method: 'post', path: '/api/invoices', responses: okResponse }),
      okHandler,
    );
    app.openapi(
      createRoute({ method: 'get', path: '/api/invoices/{id}', responses: okResponse }),
      okHandler,
    );
    app.openapi(
      createRoute({ method: 'get', path: '/api/invoices', responses: okResponse }),
      okHandler,
    );
    app.openapi(
      createRoute({ method: 'delete', path: '/api/invoices/{id}', responses: okResponse }),
      okHandler,
    );
    app.openapi(
      createRoute({ method: 'patch', path: '/api/invoices/{id}', responses: okResponse }),
      okHandler,
    );
    app.openapi(
      createRoute({ method: 'put', path: '/api/clients/{id}', responses: okResponse }),
      okHandler,
    );
    app.openapi(
      createRoute({ method: 'options', path: '/api/clients', responses: okResponse }),
      okHandler,
    );
    app.openapi(
      createRoute({ method: 'head', path: '/api/clients', responses: okResponse }),
      okHandler,
    );
    app.openapi(
      createRoute({ method: 'trace', path: '/api/clients', responses: okResponse }),
      okHandler,
    );
    mountKeelQaResetRoute(app, {
      keelEnv: QA_ENV,
      manifestSchema: ManifestSchema,
      seedRegistry,
    })._unsafeUnwrap();
    return app;
  };

  it('全 HTTP メソッドの OpenAPI 操作を大文字化し path → method の順で決定的に並べる', () => {
    const expected: readonly (readonly [OpenApiEndpoint['method'], string])[] = [
      ['POST', '/__qa/reset'],
      ['HEAD', '/api/clients'],
      ['OPTIONS', '/api/clients'],
      ['TRACE', '/api/clients'],
      ['PUT', '/api/clients/{id}'],
      ['GET', '/api/invoices'],
      ['POST', '/api/invoices'],
      ['DELETE', '/api/invoices/{id}'],
      ['GET', '/api/invoices/{id}'],
      ['PATCH', '/api/invoices/{id}'],
    ];

    expect(
      extractOpenApiEndpoints(newDocumentedApp(), DOC_CONFIG).map((endpoints) =>
        endpoints.map((endpoint) => [endpoint.method, endpoint.path]),
      ),
    ).toEqual(ok(expected));
  });

  it('OpenAPI ルートがなければ空配列を返す', () => {
    expect(extractOpenApiEndpoints(newTestApp(), DOC_CONFIG)).toEqual(ok([]));
  });

  it('OpenAPI ドキュメントの生成に失敗したら InternalError を返す', () => {
    const app = newTestApp();
    app.openapi(
      createRoute({
        method: 'get',
        path: '/api/broken',
        responses: {
          200: {
            description: 'broken',
            content: { 'application/json': { schema: z.object({ run: z.function() }) } },
          },
        },
      }),
      (c) => c.json({ run: {} }, 200),
    );

    expect(extractOpenApiEndpoints(app, DOC_CONFIG).mapErr((error) => error.kind)).toEqual(
      err('Internal'),
    );
  });
});

describe('cross-realm Zod body validation', () => {
  const newForeignSchema = <TOutput, TInput = TOutput>(
    schema: z.ZodType<TOutput, z.ZodTypeDef, TInput>,
  ) => ({
    safeParseAsync: (value: unknown) => schema.safeParseAsync(value),
  });

  const registerForeignRoute = (
    app: KeelApp<Role>,
    path: string,
    foreignSchema: { readonly safeParseAsync: (value: unknown) => Promise<unknown> },
    options?: {
      readonly middleware?: readonly ReturnType<typeof publicRoute<Role>>[];
      readonly contentType?: 'application/json' | 'application/x-www-form-urlencoded';
      readonly required?: boolean;
      readonly handler?: (
        c: Context<
          KeelHttpEnv<Role>,
          string,
          { in: { json: unknown; form: unknown }; out: { json: unknown; form: unknown } }
        >,
        next: () => Promise<void>,
      ) => Response | undefined | Promise<Response | undefined | void>;
      readonly hook?: (
        result: { readonly success: boolean; readonly error?: unknown },
        c: Context<KeelHttpEnv<Role>>,
      ) => Response | undefined;
    },
  ): void => {
    const contentType = options?.contentType ?? 'application/json';
    const foreignRoute = {
      method: 'post',
      path,
      middleware: options?.middleware ? [...options.middleware] : [publicRoute<Role>()],
      request: {
        body: {
          required: options?.required ?? true,
          content: {
            [contentType]: {
              schema: foreignSchema,
            },
          },
        },
      },
      responses: {
        200: {
          description: 'echo',
          content: {
            'application/json': {
              schema: z.object({ doubled: z.number() }),
            },
          },
        },
        ...keelErrorResponses,
      },
    };
    const defaultHandler = (
      c: Context<
        KeelHttpEnv<Role>,
        string,
        { in: { json: unknown; form: unknown }; out: { json: unknown; form: unknown } }
      >,
    ) => {
      const keel = newKeelContext(c);
      const body = contentType === 'application/json' ? keel.valid('json') : keel.valid('form');
      const amount =
        typeof body === 'object' &&
        body !== null &&
        'amount' in body &&
        typeof body['amount'] === 'number'
          ? body['amount']
          : 0;
      return keel.json({ doubled: amount * 2 }, 200);
    };
    Reflect.apply(app.openapi, app, [
      foreignRoute,
      options?.handler ?? defaultHandler,
      options?.hook,
    ]);
  };

  it('別インスタンスの Zod スキーマでも valid/invalid/malformed JSON を正しく検証する', async () => {
    const foreignAmountSchema = newForeignSchema(
      z
        .object({
          amount: z.number().int().positive(),
        })
        .strict(),
    );
    const app = newTestApp();
    registerForeignRoute(app, '/api/echo', foreignAmountSchema);

    const validRes = await app.request('/api/echo', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ amount: 7 }),
    });
    expect(validRes.status).toBe(200);
    expect(await readJson(validRes)).toEqual({ doubled: 14 });

    const invalidRes = await app.request('/api/echo', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ amount: -3 }),
    });
    expect(invalidRes.status).toBe(400);
    expect(await readApiError(invalidRes)).toEqual(
      apiError('INVALID_ARGUMENT', '入力内容を確認してください', {
        fieldErrors: [{ field: 'amount', message: 'Number must be greater than 0' }],
      }),
    );

    const malformedRes = await app.request('/api/echo', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{bad',
    });
    expect(malformedRes.status).toBe(400);
    expect(await readApiError(malformedRes)).toEqual(
      apiError('INVALID_ARGUMENT', 'リクエスト形式が不正です'),
    );
  });

  it('認可ミドルウェアがボディ解析より先に走り、未認証の不正 JSON は 401 になる', async () => {
    const foreignAmountSchema = newForeignSchema(z.object({ amount: z.number() }).strict());
    const app = newTestApp();
    registerForeignRoute(app, '/api/protected', foreignAmountSchema, {
      middleware: [requireRole<Role>(['admin'])],
    });

    const res = await app.request('/api/protected', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{bad',
    });
    expect(res.status).toBe(401);
    expect(await readApiError(res)).toEqual(apiError('UNAUTHENTICATED', '認証が必要です'));
  });

  it('カスタム hook が元の ZodError を参照でき、basePath 経由でも別インスタンス検証を維持する', async () => {
    const foreignAmountSchema = newForeignSchema(
      z.object({ amount: z.number().positive() }).strict(),
    );
    const root = newTestApp();
    const sub = root.basePath('/v1');
    registerForeignRoute(sub, '/echo', foreignAmountSchema, {
      hook: (result, c) => {
        if (result.success) {
          return undefined;
        }
        const zodError = result.error;
        const flattened =
          typeof zodError === 'object' &&
          zodError !== null &&
          'flatten' in zodError &&
          typeof zodError['flatten'] === 'function'
            ? Reflect.apply(zodError['flatten'], zodError, [])
            : undefined;
        const firstCode =
          zodError instanceof z.ZodError ? (zodError.issues[0]?.code ?? 'missing') : 'not-zod';
        const hasFieldErrors =
          typeof flattened === 'object' && flattened !== null && 'fieldErrors' in flattened;
        return c.json(
          {
            error: {
              code: 'INVALID_ARGUMENT',
              message: `${firstCode}:${hasFieldErrors ? 'flattened' : 'raw'}`,
              fieldErrors: [],
              retryable: false,
            },
          },
          400,
        );
      },
    });
    root.route('/', sub);

    const validRes = await root.request('/v1/echo', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ amount: 4 }),
    });
    expect(validRes.status).toBe(200);
    expect(await readJson(validRes)).toEqual({ doubled: 8 });

    const invalidRes = await root.request('/v1/echo', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ amount: 0 }),
    });
    expect(invalidRes.status).toBe(400);
    expect(await readApiError(invalidRes)).toEqual(
      apiError('INVALID_ARGUMENT', 'too_small:flattened'),
    );
  });

  it('未確定のハンドラ（await next() で後続なし）は空の 200 ではなく 404 NOT_FOUND を返す', async () => {
    const foreignAmountSchema = newForeignSchema(z.object({ amount: z.number() }).strict());
    const app = newTestApp();
    registerForeignRoute(app, '/api/fallthrough', foreignAmountSchema, {
      handler: async (_c, next) => {
        await next();
      },
    });

    const res = await app.request('/api/fallthrough', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ amount: 1 }),
    });
    expect(res.status).toBe(404);
    expect(await readApiError(res)).toEqual(apiError('NOT_FOUND', '対象データが見つかりません'));
  });

  it('application/x-www-form-urlencoded の別インスタンス Zod ボディを検証する', async () => {
    const foreignFormSchema = newForeignSchema(
      z
        .object({
          amount: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().positive()),
        })
        .strict(),
    );
    const app = newTestApp();
    registerForeignRoute(app, '/api/form', foreignFormSchema, {
      contentType: 'application/x-www-form-urlencoded',
    });

    const validRes = await app.request('/api/form', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'amount=9',
    });
    expect(validRes.status).toBe(200);
    expect(await readJson(validRes)).toEqual({ doubled: 18 });

    const invalidRes = await app.request('/api/form', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'amount=0',
    });
    expect(invalidRes.status).toBe(400);
    expect(await readApiError(invalidRes)).toEqual(
      apiError('INVALID_ARGUMENT', '入力内容を確認してください', {
        fieldErrors: [{ field: 'amount', message: 'Number must be greater than 0' }],
      }),
    );
  });

  it('required: false の別インスタンス Zod ルートで Content-Type 不一致時は検証をスキップし一致時は検証する', async () => {
    const foreignAmountSchema = newForeignSchema(
      z.object({ amount: z.number().int().positive() }).strict(),
    );
    const app = newTestApp();
    registerForeignRoute(app, '/api/optional', foreignAmountSchema, { required: false });

    const resWithoutContentType = await app.request('/api/optional', { method: 'POST' });
    expect(resWithoutContentType.status).toBe(200);
    expect(await readJson(resWithoutContentType)).toEqual({ doubled: 0 });

    const resInvalidJson = await app.request('/api/optional', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ amount: -1 }),
    });
    expect(resInvalidJson.status).toBe(400);
    expect(await readApiError(resInvalidJson)).toEqual(
      apiError('INVALID_ARGUMENT', '入力内容を確認してください', {
        fieldErrors: [{ field: 'amount', message: 'Number must be greater than 0' }],
      }),
    );
  });

  it('safeParseAsync が想定外の値を返した場合は 500 INTERNAL を返す', async () => {
    const brokenSchema = {
      safeParseAsync: async (): Promise<unknown> => ({ unexpected: true }),
    };
    const app = newTestApp();
    registerForeignRoute(app, '/api/broken-schema', brokenSchema);

    const res = await app.request('/api/broken-schema', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ amount: 1 }),
    });
    expect(res.status).toBe(500);
    expect(await readApiError(res)).toEqual(apiError('INTERNAL', 'サーバーエラーが発生しました'));
  });

  it('onError が別インスタンス相当の 400 HTTPException のみ 400 に変換し 403/500 は 500 INTERNAL のままにする', async () => {
    const app = newTestApp();
    const newForeignHttpError = (status: number) =>
      Object.assign(new Error(`http-${status}`), {
        status,
        getResponse: () => new Response('err'),
        constructor: { name: 'HTTPException' },
      });
    app.get('/cross-realm-400', () => {
      throw newForeignHttpError(400);
    });
    app.get('/cross-realm-403', () => {
      throw newForeignHttpError(403);
    });
    app.get('/cross-realm-500', () => {
      throw newForeignHttpError(500);
    });

    const res400 = await app.request('/cross-realm-400');
    expect(res400.status).toBe(400);
    expect(await readApiError(res400)).toEqual(
      apiError('INVALID_ARGUMENT', 'リクエスト形式が不正です'),
    );

    const res403 = await app.request('/cross-realm-403');
    expect(res403.status).toBe(500);
    expect(await readApiError(res403)).toEqual(
      apiError('INTERNAL', 'サーバーエラーが発生しました'),
    );

    const res500 = await app.request('/cross-realm-500');
    expect(res500.status).toBe(500);
    expect(await readApiError(res500)).toEqual(
      apiError('INTERNAL', 'サーバーエラーが発生しました'),
    );
  });
});

describe('requireIdempotency', () => {
  const CreateItemSchema = z.object({ name: z.string().min(1) }).strict();
  const ItemResponseSchema = z.object({ id: z.string(), name: z.string(), count: z.number() });

  const newIdempotentApp = (options?: {
    readonly omitStore?: boolean;
    readonly runId?: string;
    readonly store?: IdempotencyStore;
    readonly reportInternalError?: InternalErrorReporter;
    readonly onCreate?: (name: string) => Promise<'fail' | 'invalid' | undefined>;
  }) => {
    const app = newTestApp({
      authMiddleware: createQaAuthMiddleware({
        keelEnv: QA_ENV,
        roleSchema: RoleSchema,
        ...(options?.runId !== undefined ? { runId: options.runId } : {}),
      }),
      ...(options?.omitStore === true
        ? {}
        : { idempotencyStore: options?.store ?? newTestIdempotencyStore() }),
      ...(options?.reportInternalError === undefined
        ? {}
        : { reportInternalError: options.reportInternalError }),
    });
    const state = { count: 0 };
    const route = createRoute({
      method: 'post',
      path: '/api/items',
      middleware: [requireRole(['admin']), requireIdempotency<Role>()],
      request: {
        body: {
          required: true,
          content: { 'application/json': { schema: CreateItemSchema } },
        },
      },
      responses: {
        201: {
          description: 'Created item',
          content: { 'application/json': { schema: ItemResponseSchema } },
        },
        400: keelErrorResponses[400],
        401: keelErrorResponses[401],
        403: keelErrorResponses[403],
        409: keelErrorResponses[409],
        500: keelErrorResponses[500],
        503: keelErrorResponses[503],
      },
    });
    app.openapi(route, async (c) => {
      const keel = newKeelContext(c);
      const body = keel.valid('json');
      const custom = await options?.onCreate?.(body.name);
      if (custom === 'fail') {
        return keel.internalError(newInternalError(new Error('boom')));
      }
      if (custom === 'invalid') {
        return keel.invalidArgument(newInvalidArgumentError('業務エラー'));
      }
      state.count += 1;
      return keel.json({ id: `item-${state.count}`, name: body.name, count: state.count }, 201);
    });
    return { app, getCount: () => state.count };
  };

  it('認証 401 と認可 403 は Idempotency-Key 検証 400 より先に判定される', async () => {
    const { app } = newIdempotentApp();

    const res401 = await app.request('/api/items', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'A' }),
    });
    expect(res401.status).toBe(401);

    const res403 = await app.request('/api/items', {
      method: 'POST',
      headers: {
        ...qaHeaders({ tenant: 'tenant-a', role: 'viewer' }),
        'content-type': 'application/json',
      },
      body: JSON.stringify({ name: 'A' }),
    });
    expect(res403.status).toBe(403);

    const res400 = await app.request('/api/items', {
      method: 'POST',
      headers: {
        ...qaHeaders({ tenant: 'tenant-a', role: 'admin' }),
        'content-type': 'application/json',
      },
      body: JSON.stringify({ name: 'A' }),
    });
    expect(res400.status).toBe(400);
    expect((await readApiError(res400))._unsafeUnwrap().error.code).toBe('INVALID_ARGUMENT');
  });

  it('同一キーの再送はハンドラを再実行せず replay ヘッダと外側ヘッダ付きで同じレスポンスを返す', async () => {
    const { app, getCount } = newIdempotentApp({ runId: 'qa-run-123' });
    const headers = {
      ...qaHeaders({ tenant: 'tenant-a', role: 'admin' }),
      'content-type': 'application/json',
      [IDEMPOTENCY_KEY_HEADER]: 'idem-create-1',
    };

    const first = await app.request('/api/items', {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'Acme' }),
    });
    expect(first.status).toBe(201);
    expect(first.headers.get(IDEMPOTENCY_REPLAYED_HEADER)).toBeNull();
    expect(first.headers.get('x-keel-qa-run-id')).toBe('qa-run-123');
    const firstBody = await readJson(first);
    expect(firstBody).toEqual({ id: 'item-1', name: 'Acme', count: 1 });

    const second = await app.request('/api/items', {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'Acme' }),
    });
    expect(second.status).toBe(201);
    expect(second.headers.get(IDEMPOTENCY_REPLAYED_HEADER)).toBe('true');
    expect(second.headers.get('x-keel-qa-run-id')).toBe('qa-run-123');
    expect(await readJson(second)).toEqual(firstBody);
    expect(getCount()).toBe(1);
  });

  it('同一キーで異なる本文を送ると 400、別テナントなら独立して 201 になる', async () => {
    const { app, getCount } = newIdempotentApp();
    const baseHeaders = {
      'content-type': 'application/json',
      [IDEMPOTENCY_KEY_HEADER]: 'idem-shared',
    };

    const resA = await app.request('/api/items', {
      method: 'POST',
      headers: { ...baseHeaders, ...qaHeaders({ tenant: 'tenant-a', role: 'admin' }) },
      body: JSON.stringify({ name: 'Alpha' }),
    });
    expect(resA.status).toBe(201);

    const resConflict = await app.request('/api/items', {
      method: 'POST',
      headers: { ...baseHeaders, ...qaHeaders({ tenant: 'tenant-a', role: 'admin' }) },
      body: JSON.stringify({ name: 'Beta' }),
    });
    expect(resConflict.status).toBe(400);
    expect((await readApiError(resConflict))._unsafeUnwrap().error.code).toBe('INVALID_ARGUMENT');

    const resB = await app.request('/api/items', {
      method: 'POST',
      headers: { ...baseHeaders, ...qaHeaders({ tenant: 'tenant-b', role: 'admin' }) },
      body: JSON.stringify({ name: 'Beta' }),
    });
    expect(resB.status).toBe(201);
    expect(getCount()).toBe(2);
  });

  it('同時実行中の同一キーは 409 ABORTED を返し、失敗時 (400/500) はキーを解放して再試行を許可する', async () => {
    const firstEntered = newSignal();
    const releaseFirst = newSignal();
    const attempts = { count: 0 };
    const { app } = newIdempotentApp({
      onCreate: async (name) => {
        attempts.count += 1;
        if (name === 'slow') {
          firstEntered.resolve();
          await releaseFirst.promise;
          return undefined;
        }
        if (name === 'fail-once' && attempts.count === 1) {
          return 'fail';
        }
        return undefined;
      },
    });
    const baseHeaders = {
      ...qaHeaders({ tenant: 'tenant-a', role: 'admin' }),
      'content-type': 'application/json',
    };

    const p1 = app.request('/api/items', {
      method: 'POST',
      headers: { ...baseHeaders, [IDEMPOTENCY_KEY_HEADER]: 'idem-race' },
      body: JSON.stringify({ name: 'slow' }),
    });
    await firstEntered.promise;
    const res2 = await app.request('/api/items', {
      method: 'POST',
      headers: { ...baseHeaders, [IDEMPOTENCY_KEY_HEADER]: 'idem-race' },
      body: JSON.stringify({ name: 'slow' }),
    });
    expect(res2.status).toBe(409);
    expect((await readApiError(res2))._unsafeUnwrap().error.code).toBe('ABORTED');
    releaseFirst.resolve();
    expect((await p1).status).toBe(201);

    attempts.count = 0;
    const resFail = await app.request('/api/items', {
      method: 'POST',
      headers: { ...baseHeaders, [IDEMPOTENCY_KEY_HEADER]: 'idem-retry' },
      body: JSON.stringify({ name: 'fail-once' }),
    });
    expect(resFail.status).toBe(500);
    const resRetry = await app.request('/api/items', {
      method: 'POST',
      headers: { ...baseHeaders, [IDEMPOTENCY_KEY_HEADER]: 'idem-retry' },
      body: JSON.stringify({ name: 'fail-once' }),
    });
    expect(resRetry.status).toBe(201);
  });

  it('idempotencyStore 未設定時は 503 UNAVAILABLE で fail-closed する', async () => {
    const { app } = newIdempotentApp({ omitStore: true });

    const res = await app.request('/api/items', {
      method: 'POST',
      headers: {
        ...qaHeaders({ tenant: 'tenant-a', role: 'admin' }),
        'content-type': 'application/json',
        [IDEMPOTENCY_KEY_HEADER]: 'idem-no-store',
      },
      body: JSON.stringify({ name: 'Acme' }),
    });
    expect(res.status).toBe(503);
    expect((await readApiError(res))._unsafeUnwrap().error.code).toBe('UNAVAILABLE');
  });

  it('store.release が失敗しても元の業務エラーを返し、解放の失敗を報告する', async () => {
    const reports: InternalErrorReport[] = [];
    const baseStore = newTestIdempotencyStore();
    const app = newTestApp({
      authMiddleware: createQaAuthMiddleware({ keelEnv: QA_ENV, roleSchema: RoleSchema }),
      idempotencyStore: {
        ...baseStore,
        release: () => errAsync(newUnavailableError('ストア障害')),
      },
      reportInternalError: (report) => {
        reports.push(report);
      },
    });
    const route = createRoute({
      method: 'post',
      path: '/api/items',
      middleware: [requireRole(['admin']), requireIdempotency<Role>()],
      request: {
        body: {
          required: true,
          content: { 'application/json': { schema: CreateItemSchema } },
        },
      },
      responses: {
        201: {
          description: 'Created item',
          content: { 'application/json': { schema: ItemResponseSchema } },
        },
        400: keelErrorResponses[400],
        401: keelErrorResponses[401],
        403: keelErrorResponses[403],
        409: keelErrorResponses[409],
        503: keelErrorResponses[503],
      },
    });
    app.openapi(route, (c) =>
      newKeelContext(c).invalidArgument(newInvalidArgumentError('業務エラー')),
    );

    const res = await app.request('/api/items', {
      method: 'POST',
      headers: {
        ...qaHeaders({ tenant: 'tenant-a', role: 'admin' }),
        'content-type': 'application/json',
        [IDEMPOTENCY_KEY_HEADER]: 'idem-release-fail',
      },
      body: JSON.stringify({ name: 'Acme' }),
    });
    expect(res.status).toBe(400);
    expect(await readApiError(res)).toEqual(apiError('INVALID_ARGUMENT', '業務エラー'));
    expect(reports.map((report) => report.cause)).toEqual([newUnavailableError('ストア障害')]);
  });

  it('応答しなくなったリクエストのキーは、リース内は 409、リース切れ後は再試行が業務処理を実行して完了できる', async () => {
    const clock = new Map([['now', new Date('2026-01-01T00:00:00.000Z')]]);
    const gateResolvers: Array<() => void> = [];
    const enteredResolvers: Array<() => void> = [];
    const entered = new Promise<void>((resolve) => {
      enteredResolvers.push(resolve);
    });
    const attempts = { count: 0 };
    const { app, getCount } = newIdempotentApp({
      store: newTestIdempotencyStore(() => clock.get('now') ?? new Date(Number.NaN)),
      onCreate: async () => {
        attempts.count += 1;
        if (attempts.count === 1) {
          enteredResolvers[0]?.();
          await new Promise<void>((resolve) => {
            gateResolvers.push(resolve);
          });
        }
        return undefined;
      },
    });
    const send = () =>
      app.request('/api/items', {
        method: 'POST',
        headers: {
          ...qaHeaders({ tenant: 'tenant-a', role: 'admin' }),
          'content-type': 'application/json',
          [IDEMPOTENCY_KEY_HEADER]: 'idem-abandoned',
        },
        body: JSON.stringify({ name: 'Acme' }),
      });

    const abandoned = send();
    await entered;
    clock.set('now', new Date('2026-01-01T00:09:59.999Z'));
    const withinLease = await send();
    expect(withinLease.status).toBe(409);
    expect(getCount()).toBe(0);

    clock.set('now', new Date('2026-01-01T00:10:00.000Z'));
    const successor = await send();
    expect(successor.status).toBe(201);
    expect(successor.headers.get(IDEMPOTENCY_REPLAYED_HEADER)).toBeNull();
    const successorBody = await readJson(successor);
    expect(successorBody).toEqual({ id: 'item-1', name: 'Acme', count: 1 });

    gateResolvers[0]?.();
    expect((await abandoned).status).toBe(409);

    const replayed = await send();
    expect(replayed.headers.get(IDEMPOTENCY_REPLAYED_HEADER)).toBe('true');
    expect(await readJson(replayed)).toEqual(successorBody);
  });

  it('処理中に処理権を失ったら、成功レスポンスではなく 409 ABORTED を返して再試行を促す', async () => {
    const baseStore = newTestIdempotencyStore();
    const { app } = newIdempotentApp({
      store: {
        ...baseStore,
        complete: (input) => baseStore.release(input).andThen(() => baseStore.complete(input)),
      },
    });

    const res = await app.request('/api/items', {
      method: 'POST',
      headers: {
        ...qaHeaders({ tenant: 'tenant-a', role: 'admin' }),
        'content-type': 'application/json',
        [IDEMPOTENCY_KEY_HEADER]: 'idem-lost-complete',
      },
      body: JSON.stringify({ name: 'Acme' }),
    });

    expect(res.status).toBe(409);
    expect(await readApiError(res)).toEqual(
      apiError(
        'ABORTED',
        '同じリクエストの処理が別の再試行に引き継がれました。しばらくしてから再度お試しください',
        { retryable: true },
      ),
    );
  });

  it('処理権を失っていても、業務エラーのレスポンスはそのまま返す', async () => {
    const baseStore = newTestIdempotencyStore();
    const { app } = newIdempotentApp({
      store: {
        ...baseStore,
        release: (input) => baseStore.release(input).andThen(() => baseStore.release(input)),
      },
      onCreate: async () => 'invalid',
    });

    const res = await app.request('/api/items', {
      method: 'POST',
      headers: {
        ...qaHeaders({ tenant: 'tenant-a', role: 'admin' }),
        'content-type': 'application/json',
        [IDEMPOTENCY_KEY_HEADER]: 'idem-lost-release',
      },
      body: JSON.stringify({ name: 'Acme' }),
    });

    expect(res.status).toBe(400);
    expect(await readApiError(res)).toEqual(apiError('INVALID_ARGUMENT', '業務エラー'));
  });

  it.each([
    { operation: 'acquire', onCreate: undefined, status: 500 },
    { operation: 'complete', onCreate: undefined, status: 500 },
    { operation: 'release', onCreate: async () => 'invalid' as const, status: 400 },
  ] as const)(
    'store.$operation の内部エラーの cause を 1 回報告し、$status を返す',
    async ({ operation, onCreate, status }) => {
      const reports: InternalErrorReport[] = [];
      const cause = new Error('SECRET_STORE_FAILURE');
      const { app } = newIdempotentApp({
        store: {
          ...newTestIdempotencyStore(),
          [operation]: () => errAsync(newInternalError(cause)),
        },
        reportInternalError: (report) => {
          reports.push(report);
        },
        ...(onCreate === undefined ? {} : { onCreate }),
      });

      const res = await app.request('/api/items', {
        method: 'POST',
        headers: {
          ...qaHeaders({ tenant: 'tenant-a', role: 'admin', user: 'user-1' }),
          'content-type': 'application/json',
          [IDEMPOTENCY_KEY_HEADER]: 'idem-internal',
        },
        body: JSON.stringify({ name: 'Acme' }),
      });

      expect(res.status).toBe(status);
      expect(await res.text()).not.toContain('SECRET_STORE_FAILURE');
      expect(reports).toEqual([
        {
          cause,
          method: 'POST',
          path: '/api/items',
          auth: { tenantId: 'tenant-a', userId: 'user-1', role: 'admin' },
        },
      ]);
    },
  );

  it('ハンドラの例外は冪等ミドルウェアを通っても 1 回だけ報告する', async () => {
    const reports: InternalErrorReport[] = [];
    const cause = new Error('SECRET_CRASH');
    const { app } = newIdempotentApp({
      onCreate: () =>
        Promise.resolve().then(() => {
          throw cause;
        }),
      reportInternalError: (report) => {
        reports.push(report);
      },
    });

    const res = await app.request('/api/items', {
      method: 'POST',
      headers: {
        ...qaHeaders({ tenant: 'tenant-a', role: 'admin' }),
        'content-type': 'application/json',
        [IDEMPOTENCY_KEY_HEADER]: 'idem-crash',
      },
      body: JSON.stringify({ name: 'Acme' }),
    });

    expect(res.status).toBe(500);
    expect(reports.map((report) => report.cause)).toEqual([cause]);
  });

  it('Error 以外の例外の後に store.release も失敗したら、両方の cause を報告する', async () => {
    const reports: InternalErrorReport[] = [];
    const releaseCause = new Error('SECRET_RELEASE_FAILURE');
    const { app } = newIdempotentApp({
      onCreate: () =>
        Promise.resolve().then(() => {
          throw 'SECRET_NON_ERROR';
        }),
      store: {
        ...newTestIdempotencyStore(),
        release: () => errAsync(newInternalError(releaseCause)),
      },
      reportInternalError: (report) => {
        reports.push(report);
      },
    });

    const res = await app.request('/api/items', {
      method: 'POST',
      headers: {
        ...qaHeaders({ tenant: 'tenant-a', role: 'admin' }),
        'content-type': 'application/json',
        [IDEMPOTENCY_KEY_HEADER]: 'idem-non-error',
      },
      body: JSON.stringify({ name: 'Acme' }),
    });

    expect(res.status).toBe(500);
    expect(reports.map((report) => report.cause)).toEqual(['SECRET_NON_ERROR', releaseCause]);
  });

  it('同一キー・同一本文で query string が異なる場合は 400 INVALID_ARGUMENT を返し再実行しない', async () => {
    const { app, getCount } = newIdempotentApp();
    const headers = {
      ...qaHeaders({ tenant: 'tenant-a', role: 'admin' }),
      'content-type': 'application/json',
      [IDEMPOTENCY_KEY_HEADER]: 'idem-query-diff',
    };

    const first = await app.request('/api/items?mode=a', {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'Acme' }),
    });
    expect(first.status).toBe(201);

    const second = await app.request('/api/items?mode=b', {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'Acme' }),
    });
    expect(second.status).toBe(400);
    expect((await readApiError(second))._unsafeUnwrap().error.code).toBe('INVALID_ARGUMENT');
    expect(getCount()).toBe(1);
  });

  const ScopedItemResponseSchema = z.object({
    method: z.enum(['POST', 'PUT', 'PATCH']),
    path: z.string(),
    id: z.string().nullable(),
    name: z.string(),
    count: z.number(),
  });

  const newScopedIdempotentApp = () => {
    const app = newTestApp({
      authMiddleware: createQaAuthMiddleware({ keelEnv: QA_ENV, roleSchema: RoleSchema }),
      idempotencyStore: newTestIdempotencyStore(),
    });
    const counts = { post: 0, put: 0, patch: 0 };
    const scopedResponses = {
      200: {
        description: 'Scoped item response',
        content: { 'application/json': { schema: ScopedItemResponseSchema } },
      },
      201: {
        description: 'Scoped item created response',
        content: { 'application/json': { schema: ScopedItemResponseSchema } },
      },
      ...keelErrorResponses,
    };

    app.openapi(
      createRoute({
        method: 'post',
        path: '/api/items',
        middleware: [requireRole(['admin']), requireIdempotency<Role>()],
        request: {
          body: {
            required: true,
            content: { 'application/json': { schema: CreateItemSchema } },
          },
        },
        responses: scopedResponses,
      }),
      (c) => {
        const keel = newKeelContext(c);
        const body = keel.valid('json');
        counts.post += 1;
        return keel.json(
          {
            method: 'POST',
            path: '/api/items',
            id: null,
            name: body.name,
            count: counts.post,
          } satisfies z.infer<typeof ScopedItemResponseSchema>,
          201,
        );
      },
    );

    app.openapi(
      createRoute({
        method: 'put',
        path: '/api/items',
        middleware: [requireRole(['admin']), requireIdempotency<Role>()],
        request: {
          body: {
            required: true,
            content: { 'application/json': { schema: CreateItemSchema } },
          },
        },
        responses: scopedResponses,
      }),
      (c) => {
        const keel = newKeelContext(c);
        const body = keel.valid('json');
        counts.put += 1;
        return keel.json(
          {
            method: 'PUT',
            path: '/api/items',
            id: null,
            name: body.name,
            count: counts.put,
          } satisfies z.infer<typeof ScopedItemResponseSchema>,
          200,
        );
      },
    );

    app.openapi(
      createRoute({
        method: 'patch',
        path: '/api/items/{id}',
        middleware: [requireRole(['admin']), requireIdempotency<Role>()],
        request: {
          params: z.object({ id: z.string().min(1) }),
          body: {
            required: true,
            content: { 'application/json': { schema: CreateItemSchema } },
          },
        },
        responses: scopedResponses,
      }),
      (c) => {
        const keel = newKeelContext(c);
        const { id } = keel.valid('param');
        const body = keel.valid('json');
        counts.patch += 1;
        return keel.json(
          {
            method: 'PATCH',
            path: `/api/items/${id}`,
            id,
            name: body.name,
            count: counts.patch,
          } satisfies z.infer<typeof ScopedItemResponseSchema>,
          200,
        );
      },
    );

    return {
      app,
      getCounts: () => ({ ...counts }),
    };
  };

  it('同じキー・同じ本文でもメソッドが違えば独立して処理される', async () => {
    const { app, getCounts } = newScopedIdempotentApp();
    const headers = {
      ...qaHeaders({ tenant: 'tenant-a', role: 'admin' }),
      'content-type': 'application/json',
      [IDEMPOTENCY_KEY_HEADER]: 'idem-scope-method',
    };
    const body = JSON.stringify({ name: 'Acme' });

    const postRes = await app.request('/api/items', { method: 'POST', headers, body });
    const putRes = await app.request('/api/items', { method: 'PUT', headers, body });

    expect(postRes.status).toBe(201);
    expect(postRes.headers.get(IDEMPOTENCY_REPLAYED_HEADER)).toBeNull();
    expect(await readJson(postRes)).toEqual({
      method: 'POST',
      path: '/api/items',
      id: null,
      name: 'Acme',
      count: 1,
    });

    expect(putRes.status).toBe(200);
    expect(putRes.headers.get(IDEMPOTENCY_REPLAYED_HEADER)).toBeNull();
    expect(await readJson(putRes)).toEqual({
      method: 'PUT',
      path: '/api/items',
      id: null,
      name: 'Acme',
      count: 1,
    });
    expect(getCounts()).toEqual({ post: 1, put: 1, patch: 0 });
  });

  it('同じキー・同じ本文でもパスパラメータの具体パスが違えば独立して処理される', async () => {
    const { app, getCounts } = newScopedIdempotentApp();
    const headers = {
      ...qaHeaders({ tenant: 'tenant-a', role: 'admin' }),
      'content-type': 'application/json',
      [IDEMPOTENCY_KEY_HEADER]: 'idem-scope-path',
    };
    const body = JSON.stringify({ name: 'Acme' });

    const firstRes = await app.request('/api/items/1', { method: 'PATCH', headers, body });
    const secondRes = await app.request('/api/items/2', { method: 'PATCH', headers, body });

    expect(firstRes.status).toBe(200);
    expect(firstRes.headers.get(IDEMPOTENCY_REPLAYED_HEADER)).toBeNull();
    expect(await readJson(firstRes)).toEqual({
      method: 'PATCH',
      path: '/api/items/1',
      id: '1',
      name: 'Acme',
      count: 1,
    });

    expect(secondRes.status).toBe(200);
    expect(secondRes.headers.get(IDEMPOTENCY_REPLAYED_HEADER)).toBeNull();
    expect(await readJson(secondRes)).toEqual({
      method: 'PATCH',
      path: '/api/items/2',
      id: '2',
      name: 'Acme',
      count: 2,
    });
    expect(getCounts()).toEqual({ post: 0, put: 0, patch: 2 });
  });

  it('同じキーを複数のメソッドと具体パスで使った後の再送は、それぞれの組の初回応答を再生する', async () => {
    const { app, getCounts } = newScopedIdempotentApp();
    const headers = {
      ...qaHeaders({ tenant: 'tenant-a', role: 'admin' }),
      'content-type': 'application/json',
      [IDEMPOTENCY_KEY_HEADER]: 'idem-scope-replay',
    };
    const body = JSON.stringify({ name: 'Acme' });

    const firstPost = await app.request('/api/items', { method: 'POST', headers, body });
    const firstPut = await app.request('/api/items', { method: 'PUT', headers, body });
    const firstPatch1 = await app.request('/api/items/1', { method: 'PATCH', headers, body });
    const firstPatch2 = await app.request('/api/items/2', { method: 'PATCH', headers, body });

    const firstPostBody = await readJson(firstPost);
    const firstPutBody = await readJson(firstPut);
    const firstPatch1Body = await readJson(firstPatch1);
    const firstPatch2Body = await readJson(firstPatch2);

    expect(firstPostBody).toEqual({
      method: 'POST',
      path: '/api/items',
      id: null,
      name: 'Acme',
      count: 1,
    });
    expect(firstPutBody).toEqual({
      method: 'PUT',
      path: '/api/items',
      id: null,
      name: 'Acme',
      count: 1,
    });
    expect(firstPatch1Body).toEqual({
      method: 'PATCH',
      path: '/api/items/1',
      id: '1',
      name: 'Acme',
      count: 1,
    });
    expect(firstPatch2Body).toEqual({
      method: 'PATCH',
      path: '/api/items/2',
      id: '2',
      name: 'Acme',
      count: 2,
    });

    const replayPost = await app.request('/api/items', { method: 'POST', headers, body });
    const replayPut = await app.request('/api/items', { method: 'PUT', headers, body });
    const replayPatch1 = await app.request('/api/items/1', { method: 'PATCH', headers, body });
    const replayPatch2 = await app.request('/api/items/2', { method: 'PATCH', headers, body });

    expect(replayPost.status).toBe(201);
    expect(replayPost.headers.get(IDEMPOTENCY_REPLAYED_HEADER)).toBe('true');
    expect(await readJson(replayPost)).toEqual(firstPostBody);

    expect(replayPut.status).toBe(200);
    expect(replayPut.headers.get(IDEMPOTENCY_REPLAYED_HEADER)).toBe('true');
    expect(await readJson(replayPut)).toEqual(firstPutBody);

    expect(replayPatch1.status).toBe(200);
    expect(replayPatch1.headers.get(IDEMPOTENCY_REPLAYED_HEADER)).toBe('true');
    expect(await readJson(replayPatch1)).toEqual(firstPatch1Body);

    expect(replayPatch2.status).toBe(200);
    expect(replayPatch2.headers.get(IDEMPOTENCY_REPLAYED_HEADER)).toBe('true');
    expect(await readJson(replayPatch2)).toEqual(firstPatch2Body);

    expect(getCounts()).toEqual({ post: 1, put: 1, patch: 2 });
  });

  it('同じキーでもメソッドまたは具体パスが違えば、本文が違っても 400 にならず初回として処理される', async () => {
    const { app, getCounts } = newScopedIdempotentApp();
    const headers = {
      ...qaHeaders({ tenant: 'tenant-a', role: 'admin' }),
      'content-type': 'application/json',
      [IDEMPOTENCY_KEY_HEADER]: 'idem-scope-body-diff',
    };

    const postRes = await app.request('/api/items', {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'Alpha' }),
    });
    const putRes = await app.request('/api/items', {
      method: 'PUT',
      headers,
      body: JSON.stringify({ name: 'Beta' }),
    });
    const patch1Res = await app.request('/api/items/1', {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ name: 'Gamma' }),
    });
    const patch2Res = await app.request('/api/items/2', {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ name: 'Delta' }),
    });

    expect(postRes.status).toBe(201);
    expect(postRes.headers.get(IDEMPOTENCY_REPLAYED_HEADER)).toBeNull();
    expect(await readJson(postRes)).toEqual({
      method: 'POST',
      path: '/api/items',
      id: null,
      name: 'Alpha',
      count: 1,
    });

    expect(putRes.status).toBe(200);
    expect(putRes.headers.get(IDEMPOTENCY_REPLAYED_HEADER)).toBeNull();
    expect(await readJson(putRes)).toEqual({
      method: 'PUT',
      path: '/api/items',
      id: null,
      name: 'Beta',
      count: 1,
    });

    expect(patch1Res.status).toBe(200);
    expect(patch1Res.headers.get(IDEMPOTENCY_REPLAYED_HEADER)).toBeNull();
    expect(await readJson(patch1Res)).toEqual({
      method: 'PATCH',
      path: '/api/items/1',
      id: '1',
      name: 'Gamma',
      count: 1,
    });

    expect(patch2Res.status).toBe(200);
    expect(patch2Res.headers.get(IDEMPOTENCY_REPLAYED_HEADER)).toBeNull();
    expect(await readJson(patch2Res)).toEqual({
      method: 'PATCH',
      path: '/api/items/2',
      id: '2',
      name: 'Delta',
      count: 2,
    });
    expect(getCounts()).toEqual({ post: 1, put: 1, patch: 2 });
  });

  it('POST /__qa/reset は同時実行時に FIFO で直列化される', async () => {
    const events: string[] = [];
    const defaultStarted = newSignal();
    const releaseDefault = newSignal();
    const app = newTestApp();
    mountKeelQaResetRoute(app, {
      keelEnv: QA_ENV,
      manifestSchema: ManifestSchema,
      seedRegistry: defineSeedScenarios({
        default: {
          epoch: EPOCH,
          run: () => {
            events.push('default:start');
            defaultStarted.resolve();
            return ResultAsync.fromSafePromise(
              releaseDefault.promise.then(() => {
                events.push('default:end');
                return defaultManifest;
              }),
            );
          },
        },
        empty: {
          epoch: EPOCH,
          run: () => {
            events.push('empty:start');
            return ResultAsync.fromSafePromise(
              new Promise<Manifest>((resolve) => {
                events.push('empty:end');
                resolve(emptyManifest);
              }),
            );
          },
        },
      }),
    })._unsafeUnwrap();

    const firstRequest = app.request('/__qa/reset', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scenario: 'default' }),
    });
    const secondRequest = app.request('/__qa/reset', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scenario: 'empty' }),
    });

    await defaultStarted.promise;
    expect(events).toEqual(['default:start']);
    releaseDefault.resolve();

    const [firstRes, secondRes] = await Promise.all([firstRequest, secondRequest]);
    expect(firstRes.status).toBe(200);
    expect(secondRes.status).toBe(200);
    expect(events).toEqual(['default:start', 'default:end', 'empty:start', 'empty:end']);
  });
});

describe('createKeelApp Cache-Control: no-store', () => {
  const expectNoStoreHeaders = (response: Response): void => {
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('pragma')).toBeNull();
    expect(response.headers.get('expires')).toBeNull();
    expect(response.headers.get('vary')).toBeNull();
  };

  it('正常な JSON 応答 (200) に Cache-Control: no-store を付け、Pragma・Expires・Vary は足さない', async () => {
    const app = newTestApp();
    app.get('/api/ping', (c) => c.json({ ok: true }, 200));

    const response = await app.request('/api/ping');
    const headResponse = await app.request('/api/ping', { method: 'HEAD' });

    expect(response.status).toBe(200);
    expectNoStoreHeaders(response);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(await readJson(response)).toEqual({ ok: true });

    expect(headResponse.status).toBe(200);
    expectNoStoreHeaders(headResponse);
    expect(await headResponse.text()).toBe('');
  });

  it('defaultHook による入力検証エラー (400) にも Cache-Control: no-store を付ける', async () => {
    const app = newTestApp();
    app.openapi(
      createRoute({
        method: 'get',
        path: '/api/search',
        middleware: [publicRoute<Role>()],
        request: { query: z.object({ q: z.string().min(2, '2文字以上で指定してください') }) },
        responses: {
          200: {
            description: 'search',
            content: { 'application/json': { schema: z.object({ q: z.string() }) } },
          },
          ...keelErrorResponses,
        },
      }),
      (c) => newKeelContext(c).json(newKeelContext(c).valid('query'), 200),
    );

    const response = await app.request('/api/search?q=a');

    expect(response.status).toBe(400);
    expectNoStoreHeaders(response);
    expect(await readApiError(response)).toEqual(
      apiError('INVALID_ARGUMENT', '入力内容を確認してください', {
        fieldErrors: [{ field: 'q', message: '2文字以上で指定してください' }],
      }),
    );
  });

  it('未認証 (401) と権限不足 (403) の応答にも Cache-Control: no-store を付ける', async () => {
    const app = newTestApp({
      authMiddleware: createQaAuthMiddleware({ keelEnv: QA_ENV, roleSchema: RoleSchema }),
    });
    app.get('/api/admin', requireRole<Role>(['admin']), (c) => c.json({ ok: true }, 200));

    const unauthenticated = await app.request('/api/admin');
    const forbidden = await app.request('/api/admin', {
      headers: qaHeaders({ tenant: 'tenant-a', role: 'viewer' }),
    });

    expect(unauthenticated.status).toBe(401);
    expectNoStoreHeaders(unauthenticated);
    expect(await readApiError(unauthenticated)).toEqual(
      apiError('UNAUTHENTICATED', '認証が必要です'),
    );

    expect(forbidden.status).toBe(403);
    expectNoStoreHeaders(forbidden);
    expect(await readApiError(forbidden)).toEqual(
      apiError('PERMISSION_DENIED', 'この操作を行う権限がありません'),
    );
  });

  it('存在しないパス (404 / notFound) にも Cache-Control: no-store を付ける', async () => {
    const response = await newTestApp().request('/api/not-found');

    expect(response.status).toBe(404);
    expectNoStoreHeaders(response);
    expect(await readApiError(response)).toEqual(
      apiError('NOT_FOUND', '対象データが見つかりません'),
    );
  });

  it('ハンドラの例外 (500 / onError) にも Cache-Control: no-store を付け、例外前の Cache-Control を上書きする', async () => {
    const app = newTestApp();
    app.get('/api/crash', (c) => {
      c.header('Cache-Control', 'public, max-age=60');
      throw new Error('SECRET_CRASH');
    });

    const response = await app.request('/api/crash');
    const text = await response.text();

    expect(response.status).toBe(500);
    expectNoStoreHeaders(response);
    expect(text).not.toContain('SECRET_CRASH');
    expect(validateZodSchema(ApiErrorResponseSchema, JSON.parse(text))).toEqual(
      apiError('INTERNAL', 'サーバーエラーが発生しました'),
    );
  });

  it('冪等キー付き更新の初回・再送 (buildReplayResponse)・内容不一致 (400)・キーなし (400) のすべてに Cache-Control: no-store を付ける', async () => {
    const app = newTestApp({
      authMiddleware: createQaAuthMiddleware({
        keelEnv: QA_ENV,
        roleSchema: RoleSchema,
        runId: 'qr_no_store',
      }),
      idempotencyStore: newTestIdempotencyStore(),
    });
    const state = { count: 0 };
    app.openapi(
      createRoute({
        method: 'post',
        path: '/api/items',
        middleware: [requireRole<Role>(['admin']), requireIdempotency<Role>()],
        request: {
          body: {
            required: true,
            content: {
              'application/json': { schema: z.object({ name: z.string().min(1) }).strict() },
            },
          },
        },
        responses: {
          201: {
            description: 'created',
            content: {
              'application/json': { schema: z.object({ id: z.string(), name: z.string() }) },
            },
          },
          ...keelErrorResponses,
        },
      }),
      (c) => {
        const keel = newKeelContext(c);
        const body = keel.valid('json');
        state.count += 1;
        return keel.json({ id: `item-${state.count}`, name: body.name }, 201);
      },
    );
    const adminHeaders = {
      ...qaHeaders({ tenant: 'tenant-a', role: 'admin' }),
      'content-type': 'application/json',
    };

    const first = await app.request('/api/items', {
      method: 'POST',
      headers: { ...adminHeaders, [IDEMPOTENCY_KEY_HEADER]: 'idem-no-store-1' },
      body: JSON.stringify({ name: 'Acme' }),
    });
    const replay = await app.request('/api/items', {
      method: 'POST',
      headers: { ...adminHeaders, [IDEMPOTENCY_KEY_HEADER]: 'idem-no-store-1' },
      body: JSON.stringify({ name: 'Acme' }),
    });
    const conflict = await app.request('/api/items', {
      method: 'POST',
      headers: { ...adminHeaders, [IDEMPOTENCY_KEY_HEADER]: 'idem-no-store-1' },
      body: JSON.stringify({ name: 'Other' }),
    });
    const missingKey = await app.request('/api/items', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ name: 'Acme' }),
    });

    expect(first.status).toBe(201);
    expectNoStoreHeaders(first);
    expect(first.headers.get(IDEMPOTENCY_REPLAYED_HEADER)).toBeNull();
    expect(first.headers.get('x-keel-qa-run-id')).toBe('qr_no_store');
    expect(await readJson(first)).toEqual({ id: 'item-1', name: 'Acme' });

    expect(replay.status).toBe(201);
    expectNoStoreHeaders(replay);
    expect(replay.headers.get(IDEMPOTENCY_REPLAYED_HEADER)).toBe('true');
    expect(replay.headers.get('x-keel-qa-run-id')).toBe('qr_no_store');
    expect(await readJson(replay)).toEqual({ id: 'item-1', name: 'Acme' });

    expect(conflict.status).toBe(400);
    expectNoStoreHeaders(conflict);
    expect(await readApiError(conflict)).toEqual(
      apiError('INVALID_ARGUMENT', '同じ Idempotency-Key に異なるリクエスト内容は指定できません'),
    );

    expect(missingKey.status).toBe(400);
    expectNoStoreHeaders(missingKey);
    expect(await readApiError(missingKey)).toEqual(apiError('INVALID_ARGUMENT', 'Required'));
    expect(state.count).toBe(1);
  });

  it('ハンドラや後続ミドルウェアが付けた Cache-Control を no-store で上書きし、他のヘッダーは保つ', async () => {
    const app = newTestApp();
    app.use('/api/cached', async (c, next) => {
      await next();
      c.header('Cache-Control', 'private, max-age=60');
      c.header('x-after', 'kept');
    });
    app.get('/api/cached', (c) => {
      c.header('Cache-Control', 'public, max-age=60');
      c.header('x-custom', 'preserved');
      return c.json({ ok: true }, 200);
    });

    const response = await app.request('/api/cached');

    expect(response.status).toBe(200);
    expectNoStoreHeaders(response);
    expect(response.headers.get('x-custom')).toBe('preserved');
    expect(response.headers.get('x-after')).toBe('kept');
    expect(await readJson(response)).toEqual({ ok: true });
  });

  it('new Response の直接返却・本文なし (204)・不変ヘッダーの Response.redirect でも Cache-Control: no-store にする', async () => {
    const app = newTestApp();
    app.get(
      '/api/raw',
      () =>
        new Response('plain body', {
          status: 200,
          headers: {
            'content-type': 'text/plain; charset=UTF-8',
            'cache-control': 'public, max-age=300',
            'x-direct': 'yes',
          },
        }),
    );
    app.get(
      '/api/empty-raw',
      () => new Response(null, { status: 204, headers: { 'x-empty': 'raw' } }),
    );
    app.get('/api/empty-body', (c) => {
      c.header('x-empty', 'helper');
      return c.body(null, 204);
    });
    app.get('/api/redirect', () => Response.redirect('https://example.com/next', 302));

    const raw = await app.request('/api/raw');
    const emptyRaw = await app.request('/api/empty-raw');
    const emptyBody = await app.request('/api/empty-body');
    const redirect = await app.request('/api/redirect');

    expect(raw.status).toBe(200);
    expectNoStoreHeaders(raw);
    expect(raw.headers.get('content-type')).toBe('text/plain; charset=UTF-8');
    expect(raw.headers.get('x-direct')).toBe('yes');
    expect(await raw.text()).toBe('plain body');

    expect(emptyRaw.status).toBe(204);
    expectNoStoreHeaders(emptyRaw);
    expect(emptyRaw.headers.get('x-empty')).toBe('raw');
    expect(await emptyRaw.text()).toBe('');

    expect(emptyBody.status).toBe(204);
    expectNoStoreHeaders(emptyBody);
    expect(emptyBody.headers.get('x-empty')).toBe('helper');
    expect(await emptyBody.text()).toBe('');

    expect(redirect.status).toBe(302);
    expectNoStoreHeaders(redirect);
    expect(redirect.headers.get('location')).toBe('https://example.com/next');
  });

  it('mountKeelQaResetRoute の POST /__qa/reset の応答にも Cache-Control: no-store を付ける', async () => {
    const app = newQaApp('qr_reset_no_store');
    mountKeelQaResetRoute(app, {
      keelEnv: QA_ENV,
      manifestSchema: ManifestSchema,
      seedRegistry,
    })._unsafeUnwrap();

    const response = await app.request('/__qa/reset', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
    });

    expect(response.status).toBe(200);
    expectNoStoreHeaders(response);
    expect(response.headers.get('x-keel-qa-run-id')).toBe('qr_reset_no_store');
    expect(validateZodSchema(ManifestSchema, await readJson(response))).toEqual(
      ok(defaultManifest),
    );
  });

  it('OpenAPI 文書の生成結果に影響しない', () => {
    const app = newTestApp();
    app.openapi(
      createRoute({
        method: 'get',
        path: '/api/health',
        middleware: [publicRoute<Role>()],
        responses: {
          200: {
            description: 'ok',
            content: { 'application/json': { schema: z.object({ ok: z.boolean() }) } },
          },
        },
      }),
      (c) => c.json({ ok: true }, 200),
    );

    expect(app.getOpenAPIDocument(DOC_CONFIG)).toEqual({
      openapi: '3.0.0',
      info: { version: '0.1.0', title: 'keel test api' },
      components: { schemas: {}, parameters: {} },
      paths: {
        '/api/health': {
          get: {
            responses: {
              '200': {
                description: 'ok',
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      properties: { ok: { type: 'boolean' } },
                      required: ['ok'],
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
  });
});

describe('renderOpenApiDocument', () => {
  const okResponse = {
    200: {
      description: 'ok',
      content: { 'application/json': { schema: z.object({ ok: z.boolean() }) } },
    },
  };

  it('ルート登録順が異なってもキーを再帰的にソートし 1 バイトも変わらない JSON 文字列を返す', () => {
    const okHandler = (c: Context<KeelHttpEnv<Role>>) => c.json({ ok: true }, 200);
    const appA = newTestApp();
    appA.openapi(
      createRoute({
        method: 'post',
        path: '/api/invoices',
        responses: okResponse,
      }),
      okHandler,
    );
    appA.openapi(
      createRoute({
        method: 'get',
        path: '/api/clients',
        responses: okResponse,
      }),
      okHandler,
    );
    appA.openapi(
      createRoute({
        method: 'get',
        path: '/api/invoices',
        responses: okResponse,
      }),
      okHandler,
    );

    const appB = newTestApp();
    appB.openapi(
      createRoute({
        method: 'get',
        path: '/api/invoices',
        responses: okResponse,
      }),
      okHandler,
    );
    appB.openapi(
      createRoute({
        method: 'get',
        path: '/api/clients',
        responses: okResponse,
      }),
      okHandler,
    );
    appB.openapi(
      createRoute({
        method: 'post',
        path: '/api/invoices',
        responses: okResponse,
      }),
      okHandler,
    );

    const first = renderOpenApiDocument(appA, DOC_CONFIG)._unsafeUnwrap();
    const second = renderOpenApiDocument(appA, DOC_CONFIG)._unsafeUnwrap();
    const fromReordered = renderOpenApiDocument(appB, DOC_CONFIG)._unsafeUnwrap();

    expect(first).toBe(second);
    expect(first).toBe(fromReordered);
    expect(first.endsWith('\n')).toBe(true);
    expect(first.endsWith('\n\n')).toBe(false);
    expect(Object.keys(JSON.parse(first))).toEqual(['components', 'info', 'openapi', 'paths']);
    expect(Object.keys(JSON.parse(first).paths)).toEqual(['/api/clients', '/api/invoices']);
    expect(Object.keys(JSON.parse(first).paths['/api/invoices'])).toEqual(['get', 'post']);
  });

  it('必須・省略可クエリ、列挙値、形式付き文字列、必須項目のある本文、パスパラメータを出力し配列順を維持する', () => {
    const app = newTestApp();
    const route = createRoute({
      method: 'post',
      path: '/api/clients/{id}/invoices',
      request: {
        params: z.object({
          id: z.string().uuid(),
        }),
        query: z.object({
          status: z.enum(['zebra', 'alpha', 'middle']),
          keyword: z.string().optional(),
        }),
        body: {
          required: true,
          content: {
            'application/json': {
              schema: z
                .object({
                  issuedAt: z.string().datetime(),
                  contactEmail: z.string().email(),
                  currency: z.enum(['JPY', 'USD']),
                  note: z.string().optional(),
                })
                .strict(),
            },
          },
        },
      },
      responses: okResponse,
    });
    app.openapi(route, (c) => c.json({ ok: true }, 200));

    const rendered = renderOpenApiDocument(app, DOC_CONFIG)._unsafeUnwrap();
    const doc = JSON.parse(rendered);
    const operation = doc.paths['/api/clients/{id}/invoices'].post;

    expect(operation.parameters).toEqual([
      {
        in: 'path',
        name: 'id',
        required: true,
        schema: {
          format: 'uuid',
          type: 'string',
        },
      },
      {
        in: 'query',
        name: 'status',
        required: true,
        schema: {
          enum: ['zebra', 'alpha', 'middle'],
          type: 'string',
        },
      },
      {
        in: 'query',
        name: 'keyword',
        required: false,
        schema: {
          type: 'string',
        },
      },
    ]);
    expect(operation.requestBody).toEqual({
      content: {
        'application/json': {
          schema: {
            additionalProperties: false,
            properties: {
              contactEmail: {
                format: 'email',
                type: 'string',
              },
              currency: {
                enum: ['JPY', 'USD'],
                type: 'string',
              },
              issuedAt: {
                format: 'date-time',
                type: 'string',
              },
              note: {
                type: 'string',
              },
            },
            required: ['issuedAt', 'contactEmail', 'currency'],
            type: 'object',
          },
        },
      },
      required: true,
    });
  });

  it('短いプリミティブ配列は 1 行にまとめ、100 列を超える配列や全角文字で溢れる配列は複数行に展開する', () => {
    const app = newTestApp();
    const longEnumValues = [
      'status_value_alpha_001',
      'status_value_beta_002',
      'status_value_gamma_003',
      'status_value_delta_004',
    ] as const;
    const wideJapaneseEnum = [
      'あいうえおかきくけこさしすせそたちつてと',
      'なにぬねのはひふへほまみむめもやゆよらり',
    ] as const;
    app.openapi(
      createRoute({
        method: 'post',
        path: '/api/format-check',
        request: {
          body: {
            required: true,
            content: {
              'application/json': {
                schema: z.object({
                  shortStatus: z.enum(['active', 'archived']),
                  longStatus: z.enum(longEnumValues),
                  japaneseStatus: z.enum(wideJapaneseEnum),
                }),
              },
            },
          },
        },
        responses: okResponse,
      }),
      (c) => c.json({ ok: true }, 200),
    );

    const rendered = renderOpenApiDocument(app, DOC_CONFIG)._unsafeUnwrap();

    expect(rendered).toContain('"enum": ["active", "archived"],');
    expect(rendered).toContain('"required": ["shortStatus", "longStatus", "japaneseStatus"],');
    expect(rendered).toContain(
      [
        '"enum": [',
        '                      "status_value_alpha_001",',
        '                      "status_value_beta_002",',
        '                      "status_value_gamma_003",',
        '                      "status_value_delta_004"',
        '                    ],',
      ].join('\n'),
    );
    expect(rendered).toContain(
      [
        '"enum": [',
        '                      "あいうえおかきくけこさしすせそたちつてと",',
        '                      "なにぬねのはひふへほまみむめもやゆよらり"',
        '                    ],',
      ].join('\n'),
    );
  });

  const formatWithPresetBiome = (json: string): string => {
    const repoRoot = resolvePath(import.meta.dirname, '../../..');
    return execFileSync(
      resolvePath(repoRoot, 'packages/cli/node_modules/.bin/biome'),
      [
        'format',
        '--config-path',
        resolvePath(repoRoot, 'biome.json'),
        '--stdin-file-path=openapi.json',
      ],
      { cwd: repoRoot, input: json, encoding: 'utf8' },
    );
  };

  it('100 列を超える数値配列と正の指数表記の数値をプリセット Biome と 1 バイトも違わず整形する', () => {
    const app = newTestApp();
    const numericCodes = {
      C1000: 1000,
      C1001: 1001,
      C1002: 1002,
      C1003: 1003,
      C1004: 1004,
      C1005: 1005,
      C1006: 1006,
      C1007: 1007,
      C1008: 1008,
      C1009: 1009,
      C1010: 1010,
      C1011: 1011,
      C1012: 1012,
      C1013: 1013,
      C1014: 1014,
      C1015: 1015,
      C1016: 1016,
      C1017: 1017,
      C1018: 1018,
      C1019: 1019,
      C1020: 1020,
      C1021: 1021,
      C1022: 1022,
      C1023: 1023,
      C1024: 1024,
      C1025: 1025,
      C1026: 1026,
      C1027: 1027,
      C1028: 1028,
      C1029: 1029,
    } as const;
    app.openapi(
      createRoute({
        method: 'post',
        path: '/api/numeric-format',
        request: {
          body: {
            required: true,
            content: {
              'application/json': {
                schema: z.object({
                  numericCode: z.nativeEnum(numericCodes),
                  limit: z.number().max(1e21),
                  maxAmount: z.number().max(Number.MAX_VALUE),
                  smallStep: z.number().min(1e-7),
                }),
              },
            },
          },
        },
        responses: okResponse,
      }),
      (c) => c.json({ ok: true }, 200),
    );

    const rendered = renderOpenApiDocument(app, DOC_CONFIG)._unsafeUnwrap();

    expect(rendered).toContain(
      [
        '"enum": [',
        '                      1000, 1001, 1002, 1003, 1004, 1005, 1006, 1007, 1008, 1009, 1010, 1011, 1012,',
        '                      1013, 1014, 1015, 1016, 1017, 1018, 1019, 1020, 1021, 1022, 1023, 1024, 1025,',
        '                      1026, 1027, 1028, 1029',
        '                    ],',
      ].join('\n'),
    );
    expect(rendered).toContain('"maximum": 1e21,');
    expect(rendered).toContain('"maximum": 1.7976931348623157e308,');
    expect(rendered).toContain('"minimum": 1e-7,');
    expect(rendered).not.toContain('e+');
    expect(rendered).toBe(formatWithPresetBiome(rendered));
  });

  it('BMP の絵文字を含む文字列配列の 100 列境界の折り返しがプリセット Biome と 1 バイトも違わず一致する', () => {
    const app = newTestApp();
    const checkMarks = '✅'.repeat(35);
    const stars = '⭐'.repeat(35);
    const bolts = '⚡'.repeat(30);
    app.openapi(
      createRoute({
        method: 'post',
        path: '/api/emoji-format',
        request: {
          body: {
            required: true,
            content: {
              'application/json': {
                schema: z.object({
                  checkMarks: z.enum([checkMarks, 'x']),
                  stars: z.enum([stars, 'x']),
                  bolts: z.enum([bolts, 'x']),
                }),
              },
            },
          },
        },
        responses: okResponse,
      }),
      (c) => c.json({ ok: true }, 200),
    );

    const rendered = renderOpenApiDocument(app, DOC_CONFIG)._unsafeUnwrap();

    expect(rendered).toContain(
      [
        '"enum": [',
        `                      "${checkMarks}",`,
        '                      "x"',
        '                    ],',
      ].join('\n'),
    );
    expect(rendered).toContain(
      [
        '"enum": [',
        `                      "${stars}",`,
        '                      "x"',
        '                    ],',
      ].join('\n'),
    );
    expect(rendered).toContain(`"enum": ["${bolts}", "x"],`);
    expect(rendered).toBe(formatWithPresetBiome(rendered));
  });

  it('OpenAPI 文書の生成に失敗したら InternalError を返す', () => {
    const app = newTestApp();
    app.openapi(
      createRoute({
        method: 'get',
        path: '/api/broken',
        responses: {
          200: {
            description: 'broken',
            content: { 'application/json': { schema: z.object({ run: z.function() }) } },
          },
        },
      }),
      (c) => c.json({ run: {} }, 200),
    );

    expect(renderOpenApiDocument(app, DOC_CONFIG).mapErr((error) => error.kind)).toEqual(
      err('Internal'),
    );
  });
});

describe('OpenAPI に宣言していない登録の検出', () => {
  extendZodWithOpenApi(foreignZod);

  const itemRoute = createRoute({
    method: 'get',
    path: '/api/items/{id}',
    middleware: [requireRole<Role>(['admin']), publicRoute<Role>()],
    request: { params: z.object({ id: z.string() }) },
    responses: { ...keelErrorResponses, 204: { description: 'ok' } },
  });
  const noContent = async (c: Context): Promise<Response> => c.body(null, 204);
  const newDeclaredApp = (options?: Partial<CreateKeelAppOptions<Role>>): KeelApp<Role> => {
    const app = newTestApp(options);
    app.openapi(itemRoute, noContent);
    return app;
  };

  const checkApp = (app: OpenAPIHono<KeelHttpEnv<Role>>) => {
    const describeError = (error: InternalError): string => String(error.cause);
    return [
      renderOpenApiDocument(app, DOC_CONFIG).match(() => 'ok', describeError),
      extractOpenApiEndpoints(app, DOC_CONFIG).match(() => 'ok', describeError),
    ];
  };

  it.each<readonly [string, () => OpenAPIHono<KeelHttpEnv<Role>>]>([
    ['ルートごとの middleware を持つ app.openapi', newDeclaredApp],
    [
      'authMiddleware を渡したアプリ',
      () =>
        newDeclaredApp({
          authMiddleware: async (_c, next) => {
            await next();
          },
        }),
    ],
    [
      'createKeelApp の routes と app.openapi の併用',
      () =>
        newDeclaredApp({
          routes: [
            keelPublicRoute({
              method: 'get',
              path: '/api/health',
              request: {},
              response: { status: 204, description: 'alive' },
              handler: () => okAsync(undefined),
            }),
          ],
        }),
    ],
    [
      '別インスタンスの Zod の本文を検証するルート',
      () => {
        const app = newDeclaredApp();
        app.openapi(
          createRoute({
            method: 'post',
            path: '/api/items',
            request: {
              body: {
                required: true,
                content: { 'application/json': { schema: foreignZod.object({}) } },
              },
            },
            responses: { 204: { description: 'ok' } },
          }),
          noContent,
        );
        return app;
      },
    ],
    [
      'mountKeelQaResetRoute を使ったアプリ',
      () =>
        mountKeelQaResetRoute(newDeclaredApp(), {
          keelEnv: QA_ENV,
          manifestSchema: ManifestSchema,
          seedRegistry,
        })._unsafeUnwrap(),
    ],
    [
      'basePath の先で宣言し、そのアプリを出力',
      () => {
        const app = newTestApp().basePath('/v1');
        app.openapi(itemRoute, noContent);
        return app;
      },
    ],
  ])('宣言した登録だけなら成功する: %s', (_name, newDeclared) => {
    expect(checkApp(newDeclared())).toEqual(['ok', 'ok']);
  });

  it.each<readonly [string, string, (app: KeelApp<Role>) => unknown]>([
    ['app.get', 'GET /api/raw', (app) => app.get('/api/raw', noContent)],
    ['app.on', 'PURGE /api/raw', (app) => app.on('PURGE', '/api/raw', noContent)],
    ['app.all', 'ALL /api/raw', (app) => app.all('/api/raw', noContent)],
    ['パス付きの app.use', 'ALL /api/raw', (app) => app.use('/api/raw', noContent)],
    ["app.use('*')", 'ALL /*', (app) => app.use('*', noContent)],
    ['app.mount', 'ALL /raw/*', (app) => app.mount('/raw', () => new Response())],
    ['app.doc', 'GET /doc', (app) => app.doc('/doc', DOC_CONFIG)],
    [
      '宣言済みのパスに重ねた app.get',
      'GET /api/items/:id',
      (app) => app.get('/api/items/:id', noContent),
    ],
    [
      'hide: true のルート',
      'GET /api/items/:id',
      (app) => app.openapi({ ...itemRoute, hide: true }, noContent),
    ],
    [
      'basePath の先で宣言したルート',
      'GET /v1/api/items/:id',
      (app) => app.basePath('/v1').openapi(itemRoute, noContent),
    ],
    [
      '子のアプリをつなぐ app.route',
      'ALL /sub/*, GET /sub/api/items/:id',
      (app) => app.route('/sub', newDeclaredApp()),
    ],
  ])('%s で足した登録があれば、場所と直し方を示して失敗する', (_name, undeclared, register) => {
    const app = newDeclaredApp();
    register(app);

    const message = `Error: OpenAPI に宣言していない登録があります: ${undeclared}。app.get・app.use・app.doc などで足した登録を消し、createRoute と app.openapi、または keelRoute で宣言してください`;
    expect(checkApp(app)).toEqual([message, message]);
  });

  it('宣言より先に重ねた app.get も検出する（requireRole より先に応答してしまうため）', async () => {
    const app = newTestApp();
    app.get('/api/items/:id', noContent);
    app.openapi(itemRoute, noContent);

    expect((await app.request('/api/items/1')).status).toBe(204);
    expect((await newDeclaredApp().request('/api/items/1')).status).toBe(401);
    expect(checkApp(app)[0]).toContain('GET /api/items/:id');
  });

  it('createKeelApp を通さないアプリは、宣言の記録がないので失敗する', () => {
    const app = new OpenAPIHono<KeelHttpEnv<Role>>();
    app.openapi(itemRoute, noContent);

    expect(checkApp(app)[0]).toContain('GET /api/items/:id');
  });
});

describe('ルート定義の問題の検出', () => {
  const newRoute = (
    path: KeelRoutePath,
    request: Partial<Readonly<Record<'params' | 'query', z.AnyZodObject>>> = {},
  ): KeelRoute<never> =>
    keelPublicRoute({
      method: 'get',
      path,
      request,
      response: { status: 204, description: 'ok' },
      handler: () => okAsync(undefined),
    });
  const checkRoutes = (
    routes: readonly KeelRoute<never>[],
    register: (app: KeelApp<Role>) => unknown = () => undefined,
  ): readonly (readonly string[])[] => {
    const app = newTestApp({ routes });
    register(app);
    const describeError = (error: InternalError): readonly string[] =>
      String(error.cause).split('\n');
    return [
      renderOpenApiDocument(app, DOC_CONFIG).match(() => ['ok'], describeError),
      extractOpenApiEndpoints(app, DOC_CONFIG).match(() => ['ok'], describeError),
    ];
  };

  it('全ルートの全部の問題を、宣言していない登録と合わせて 1 回の失敗に並べる', () => {
    const query = z.object({ q: z.lazy(() => z.string()) }).strict();
    const lines = [
      'Error: OpenAPI に宣言していない登録があります: GET /api/raw。app.get・app.use・app.doc などで足した登録を消し、createRoute と app.openapi、または keelRoute で宣言してください',
      'ルートの定義に問題があります:',
      '- GET /api/a/{id}: path の {id} が params にありません。path の {名前} と params のキーを一致させてください',
      '- GET /api/a/{id}: query の q は、配列かどうかを判定できない ZodLazy を含みます。z.lazy と z.intersection を使わずに書いてください',
      "- GET /api/*: path の '*' は書けない形です。path は、固定の文字列か {名前} だけを '/' で区切って書いてください（:名前・*・{名前}.csv は使えません）",
    ];

    expect(
      checkRoutes([newRoute('/api/a/{id}', { query }), newRoute('/api/*')], (app) =>
        app.get('/api/raw', (c) => c.body(null, 204)),
      ),
    ).toEqual([lines, lines]);
  });

  it('スプレッドで複製しただけのルートからも、元の問題を見つける', () => {
    const original = newRoute('/api/a/{id}');

    expect(checkRoutes([{ ...original }])[0]).toEqual([
      'Error: ルートの定義に問題があります:',
      '- GET /api/a/{id}: path の {id} が params にありません。path の {名前} と params のキーを一致させてください',
    ]);
  });

  it.each<readonly [string, KeelRoutePath, Partial<RouteDefinition<never>>]>([
    ['path', '/api/a', { path: '/api/a' }],
    ['request', '/api/a/{id}', { request: { params: undefined, query: undefined } }],
    [
      'run（認可の確認を通らずに応答できる）',
      '/api/a/{id}',
      { run: () => okAsync({ kind: 'empty', status: 204 }) },
    ],
  ])('複製して %s を書き換えたルートを見つける', (_name, path, overrides) => {
    const { [KEEL_ROUTE]: definition } = newRoute('/api/a/{id}');

    expect(checkRoutes([{ [KEEL_ROUTE]: { ...definition, ...overrides } }])[0]).toContain(
      `- GET ${path}: keelRoute・keelPublicRoute が作った定義ではありません。ルートを複製・変更せず、keelRoute か keelPublicRoute で定義し直してください`,
    );
  });

  const sharedRoute = newRoute('/api/shared');

  it.each<readonly [string, readonly KeelRoute<never>[]]>([
    ['新形式', [newRoute('/api/a'), newRoute('/api/a')]],
    ['同じルートの値を 2 回渡した新形式', [sharedRoute, sharedRoute]],
    ['旧形式（app.openapi）', [newRoute('/api/legacy')]],
  ])('新形式と%sの重複を見つける', (_name, routes) => {
    const [first] = checkRoutes(routes, (app) =>
      app.openapi(
        createRoute({
          method: 'get',
          path: '/api/legacy',
          middleware: [requireRole<Role>(['admin'])],
          responses: { 204: { description: 'ok' } },
        }),
        (c) => c.body(null, 204),
      ),
    );

    expect(first).toEqual([
      'Error: ルートの定義に問題があります:',
      expect.stringMatching(
        /^- GET (\/api\/\w+): 先に登録した GET \1 と重複しています。どちらかを消すか、メソッドかパスを変えてください$/,
      ),
    ]);
  });

  it('先に登録したパラメータのルートが応答してしまう固定の文字列のルートを見つける', async () => {
    const schema = z.object({ name: z.string() });
    const item = keelPublicRoute({
      method: 'get',
      path: '/api/a/{id}',
      request: { params: z.object({ id: z.enum(['new']) }) },
      response: { status: 200, description: 'ok', schema },
      handler: () => okAsync({ name: 'item' }),
    });
    const fixed = keelPublicRoute({
      method: 'get',
      path: '/api/a/new',
      request: {},
      response: { status: 200, description: 'ok', schema },
      handler: () => okAsync({ name: 'new' }),
    });
    const requestNew = async (routes: readonly KeelRoute<never>[]): Promise<unknown> =>
      readJson(await newTestApp({ routes }).request('/api/a/new'));

    expect(await requestNew([item, fixed])).toEqual({ name: 'item' });
    expect(checkRoutes([item, fixed])[0]).toEqual([
      'Error: ルートの定義に問題があります:',
      '- GET /api/a/new: GET /api/a/new への要求が、先に登録した GET /api/a/{id} に届きます。GET /api/a/new を GET /api/a/{id} より先に登録するか、パスを変えてください',
    ]);
    expect(await requestNew([fixed, item])).toEqual({ name: 'new' });
    expect(checkRoutes([fixed, item])).toEqual([['ok'], ['ok']]);
  });

  it('パラメータは空のセグメントに一致しないので、後に登録した / や末尾 / のルートを問題にしない', async () => {
    const newNamedRoute = (
      path: KeelRoutePath,
      request: Partial<Readonly<Record<'params', z.AnyZodObject>>> = {},
    ): KeelRoute<never> =>
      keelPublicRoute({
        method: 'get',
        path,
        request,
        response: { status: 200, description: 'ok', schema: z.object({ path: z.string() }) },
        handler: () => okAsync({ path }),
      });
    const params = z.object({ id: z.enum(['new']) });
    const routes = [
      newNamedRoute('/{id}', { params }),
      newNamedRoute('/'),
      newNamedRoute('/a/{id}', { params }),
      newNamedRoute('/a/'),
    ];
    const app = newTestApp({ routes });

    expect(await readJson(await app.request('/'))).toEqual({ path: '/' });
    expect(await readJson(await app.request('/new'))).toEqual({ path: '/{id}' });
    expect(checkRoutes(routes)).toEqual([['ok'], ['ok']]);
  });

  it('更新系のルートも、複製して run を差し替えると見つかる', () => {
    const route = keelMutationRoute({
      method: 'post',
      path: '/api/a',
      access: ['admin'],
      request: {},
      response: { status: 204, description: 'ok' },
      handler: () => okAsync(undefined),
    });
    const listProblems = (definition: RouteDefinition<'admin'>): string =>
      renderOpenApiDocument(
        newTestApp({ routes: [{ [KEEL_ROUTE]: definition }] }),
        DOC_CONFIG,
      ).match(
        () => 'ok',
        ({ cause }) => String(cause),
      );

    expect(listProblems(route[KEEL_ROUTE])).toBe('ok');
    expect(
      listProblems({ ...route[KEEL_ROUTE], run: () => okAsync({ kind: 'empty', status: 204 }) }),
    ).toContain(
      '- POST /api/a: keelMutationRoute が作った定義ではありません。ルートを複製・変更せず、keelMutationRoute で定義し直してください',
    );
  });

  it('作ったルートの定義は、後から書き換えられない', () => {
    const { [KEEL_ROUTE]: definition } = newRoute('/api/a/{id}');

    expect(Reflect.set(definition, 'path', '/api/a')).toBe(false);
    expect(Reflect.set(definition.request, 'params', z.object({}))).toBe(false);
    expect(Reflect.set(definition.response, 'description', 'changed')).toBe(false);
  });

  it('ルートの入れ物・ロール・応答も、後から書き換えられない', () => {
    const route = keelRoute({
      method: 'get',
      path: '/api/a',
      access: ['admin'],
      request: {},
      response: { status: 200, description: 'ok', schema: z.object({}) },
      handler: () => okAsync({}),
    });
    const { [KEEL_ROUTE]: definition } = route;
    const { access } = definition;

    expect(access).toEqual(['admin']);
    expect(Reflect.set(route, KEEL_ROUTE, { ...definition })).toBe(false);
    expect(access !== 'public' && Reflect.set(access, 0, 'viewer')).toBe(false);
    expect(access !== 'public' && Reflect.set(access, 1, 'viewer')).toBe(false);
    expect(Reflect.set(definition.response, 'schema', z.unknown())).toBe(false);
  });

  it('渡したロールの配列と応答を後から書き換えても、認可と応答の検証は変わらない', async () => {
    const access: [Role, ...Role[]] = ['admin'];
    const response = { status: 200 as const, description: 'ok', schema: z.object({}).strict() };
    const handler = () => okAsync({ secret: 1 });
    const app = newTestApp({
      authMiddleware: createQaAuthMiddleware({ keelEnv: QA_ENV, roleSchema: RoleSchema }),
      routes: [
        keelRoute({ method: 'get', path: '/api/a', access, request: {}, response, handler }),
        keelPublicRoute({ method: 'get', path: '/api/b', request: {}, response, handler }),
      ],
    });
    access.push('viewer');
    Reflect.set(response, 'schema', z.unknown());
    const requestStatus = async (path: string, role: Role): Promise<number> =>
      (await app.request(path, { headers: qaHeaders({ tenant: 't1', user: 'u1', role }) })).status;

    expect(await requestStatus('/api/a', 'viewer')).toBe(403);
    expect(await requestStatus('/api/a', 'admin')).toBe(500);
    expect(await requestStatus('/api/b', 'viewer')).toBe(500);
  });

  it('問題のあるルートがあっても、アプリの起動とほかのルートの応答は変えない', async () => {
    const app = newTestApp({ routes: [newRoute('/api/a/{id}'), newRoute('/api/ok')] });

    expect((await app.request('/api/ok')).status).toBe(204);
  });
});

describe('createKeelApp リクエストパスの正規表記検証', () => {
  const INVALID_PATH_MESSAGE = 'リクエストパスの形式が不正です';

  const newCanonicalPathApp = (options?: {
    readonly reportInternalError?: InternalErrorReporter;
    readonly authMiddleware?: KeelMiddleware<Role>;
    readonly idempotencyStore?: IdempotencyStore;
  }) => {
    const state = { getCalls: 0, patchCalls: 0 };
    const app = newTestApp({
      authMiddleware:
        options?.authMiddleware ??
        createQaAuthMiddleware({ keelEnv: QA_ENV, roleSchema: RoleSchema }),
      ...(options?.reportInternalError === undefined
        ? {}
        : { reportInternalError: options.reportInternalError }),
      ...(options?.idempotencyStore === undefined
        ? {}
        : { idempotencyStore: options.idempotencyStore }),
    });

    app.openapi(
      createRoute({
        method: 'get',
        path: '/api/items/{id}',
        middleware: [requireRole<Role>(['admin', 'viewer'])],
        request: {
          params: z.object({ id: z.string().min(1) }),
        },
        responses: {
          200: {
            description: 'item',
            content: {
              'application/json': {
                schema: z.object({ id: z.string(), query: z.string().nullable() }),
              },
            },
          },
          ...keelErrorResponses,
        },
      }),
      (c) => {
        const keel = newKeelContext(c);
        state.getCalls += 1;
        const { id } = keel.valid('param');
        return keel.json({ id, query: c.req.query('q') ?? null }, 200);
      },
    );

    app.openapi(
      createRoute({
        method: 'patch',
        path: '/api/items/{id}',
        middleware: [requireRole<Role>(['admin']), requireIdempotency<Role>()],
        request: {
          params: z.object({ id: z.string().min(1) }),
          body: {
            required: true,
            content: {
              'application/json': {
                schema: z.object({ name: z.string().min(1) }).strict(),
              },
            },
          },
        },
        responses: {
          200: {
            description: 'updated',
            content: {
              'application/json': {
                schema: z.object({ id: z.string(), name: z.string(), count: z.number() }),
              },
            },
          },
          ...keelErrorResponses,
        },
      }),
      (c) => {
        const keel = newKeelContext(c);
        state.patchCalls += 1;
        const { id } = keel.valid('param');
        const { name } = keel.valid('json');
        return keel.json({ id, name, count: state.patchCalls }, 200);
      },
    );

    return { app, state };
  };

  it.each([
    { category: '予約文字のエンコード（大文字）', segment: 'a%3Ab' },
    { category: '予約文字のエンコード（大文字）', segment: 'a%40b' },
    { category: '予約文字のエンコード（大文字）', segment: 'a%2Bb' },
    { category: '予約文字のエンコード（大文字）', segment: 'a%2Cb' },
    { category: '予約文字のエンコード（大文字）', segment: 'a%3Db' },
    { category: '予約文字のエンコード（大文字）', segment: 'a%24b' },
    { category: '予約文字のエンコード（大文字）', segment: 'a%26b' },
    { category: '予約文字のエンコード（大文字）', segment: 'a%3Bb' },
    { category: '予約文字のエンコード（大文字）', segment: '1%2F2' },
    { category: '予約文字のエンコード（大文字）', segment: 'a%3Fb' },
    { category: '予約文字のエンコード（大文字）', segment: 'a%23b' },
    { category: '予約文字のエンコード（小文字）', segment: 'a%3ab' },
    { category: '予約文字のエンコード（小文字）', segment: 'a%2bb' },
    { category: '予約文字のエンコード（小文字）', segment: 'a%2cb' },
    { category: '予約文字のエンコード（小文字）', segment: 'a%3db' },
    { category: '予約文字のエンコード（小文字）', segment: 'a%3bb' },
    { category: '予約文字のエンコード（小文字）', segment: '1%2f2' },
    { category: '予約文字のエンコード（小文字）', segment: 'a%3fb' },
    { category: '壊れたエンコード', segment: '%' },
    { category: '壊れたエンコード', segment: '%2' },
    { category: '壊れたエンコード', segment: '%zz' },
    { category: '壊れたエンコード', segment: '%E3%81' },
    { category: '制御文字', segment: 'a%00b' },
    { category: '制御文字', segment: 'a%09b' },
    { category: '制御文字', segment: 'a%0Ab' },
    { category: '制御文字', segment: 'a%0Db' },
    { category: '制御文字', segment: 'a%1Fb' },
    { category: '制御文字', segment: 'a%7Fb' },
    { category: '%25 と不正な % の混在', segment: '%25%2F' },
    { category: '%25 と不正な % の混在', segment: '%25%' },
    { category: '%25 と不正な % の混在', segment: '%%25' },
  ] as const)(
    '[$category] /api/items/$segment は 400 INVALID_ARGUMENT で拒否しハンドラを呼ばない',
    async ({ segment }) => {
      const reports: InternalErrorReport[] = [];
      const { app, state } = newCanonicalPathApp({
        reportInternalError: (report) => {
          reports.push(report);
        },
      });

      const response = await app.request(`/api/items/${segment}`, {
        headers: qaHeaders({ tenant: 'tenant-a', role: 'viewer' }),
      });

      expect(response.status).toBe(400);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.headers.get('pragma')).toBeNull();
      expect(response.headers.get('expires')).toBeNull();
      expect(response.headers.get('vary')).toBeNull();
      expect(await readApiError(response)).toEqual(
        apiError('INVALID_ARGUMENT', INVALID_PATH_MESSAGE),
      );
      expect(state.getCalls).toBe(0);
      expect(reports).toEqual([]);
    },
  );

  it.each([
    { category: '% という文字', segment: '%25', expectedId: '%' },
    { category: '% という文字', segment: '%2525', expectedId: '%25' },
    { category: '% という文字', segment: '%252F', expectedId: '%2F' },
    { category: '生の予約文字', segment: 'a:b', expectedId: 'a:b' },
    { category: '生の予約文字', segment: 'a@b', expectedId: 'a@b' },
    { category: '生の予約文字', segment: 'a+b', expectedId: 'a+b' },
    { category: '生の予約文字', segment: 'a,b', expectedId: 'a,b' },
    { category: '生の予約文字', segment: 'a=b', expectedId: 'a=b' },
    { category: '生の予約文字', segment: 'a$b', expectedId: 'a$b' },
    { category: '生の予約文字', segment: 'a&b', expectedId: 'a&b' },
    { category: '生の予約文字', segment: 'a;b', expectedId: 'a;b' },
    { category: '予約文字でないエンコード', segment: '%31', expectedId: '1' },
    { category: '予約文字でないエンコード', segment: '%E3%81%82', expectedId: 'あ' },
    { category: '予約文字でないエンコード', segment: '%e3%81%82', expectedId: 'あ' },
    { category: '予約文字でないエンコード', segment: 'a%20b', expectedId: 'a b' },
    { category: '予約文字でないエンコード', segment: 'a%7Eb', expectedId: 'a~b' },
  ] as const)(
    '[$category] /api/items/$segment は 200 で通り id が "$expectedId" になる',
    async ({ segment, expectedId }) => {
      const { app, state } = newCanonicalPathApp();

      const response = await app.request(`/api/items/${segment}`, {
        headers: qaHeaders({ tenant: 'tenant-a', role: 'viewer' }),
      });

      expect(response.status).toBe(200);
      expect(await readJson(response)).toEqual({ id: expectedId, query: null });
      expect(state.getCalls).toBe(1);
    },
  );

  it('一致するルートがないパスでも正規表記でない場合は 404 ではなく 400 になる', async () => {
    const reports: InternalErrorReport[] = [];
    const app = newTestApp({
      reportInternalError: (report) => {
        reports.push(report);
      },
    });

    const encodedSlash = await app.request('/api/unknown/1%2F2');
    const controlChar = await app.request('/api/unknown/a%00b');

    expect(encodedSlash.status).toBe(400);
    expect(encodedSlash.headers.get('cache-control')).toBe('no-store');
    expect(await readApiError(encodedSlash)).toEqual(
      apiError('INVALID_ARGUMENT', INVALID_PATH_MESSAGE),
    );

    expect(controlChar.status).toBe(400);
    expect(controlChar.headers.get('cache-control')).toBe('no-store');
    expect(await readApiError(controlChar)).toEqual(
      apiError('INVALID_ARGUMENT', INVALID_PATH_MESSAGE),
    );
    expect(reports).toEqual([]);
  });

  it('認証ミドルウェアより前に判定し、未認証でも 401 ではなく 400 を返して認証処理を呼ばない', async () => {
    const authState = { calls: 0 };
    const { app: strictAuthApp, state: strictState } = newCanonicalPathApp({
      authMiddleware: async (c) => {
        authState.calls += 1;
        return newKeelContext(c).unauthenticated(newUnauthenticatedError('認証が必要です'));
      },
    });
    const { app: qaAuthApp, state: qaState } = newCanonicalPathApp();

    const strictEncoded = await strictAuthApp.request('/api/items/1%2F2');
    const strictControl = await strictAuthApp.request('/api/items/a%00b');
    const qaUnauthenticated = await qaAuthApp.request('/api/items/1%2F2');

    expect(strictEncoded.status).toBe(400);
    expect(strictEncoded.headers.get('cache-control')).toBe('no-store');
    expect(await readApiError(strictEncoded)).toEqual(
      apiError('INVALID_ARGUMENT', INVALID_PATH_MESSAGE),
    );

    expect(strictControl.status).toBe(400);
    expect(strictControl.headers.get('cache-control')).toBe('no-store');
    expect(await readApiError(strictControl)).toEqual(
      apiError('INVALID_ARGUMENT', INVALID_PATH_MESSAGE),
    );
    expect(authState.calls).toBe(0);
    expect(strictState.getCalls).toBe(0);

    expect(qaUnauthenticated.status).toBe(400);
    expect(qaUnauthenticated.headers.get('cache-control')).toBe('no-store');
    expect(await readApiError(qaUnauthenticated)).toEqual(
      apiError('INVALID_ARGUMENT', INVALID_PATH_MESSAGE),
    );
    expect(qaState.getCalls).toBe(0);
  });

  it('拒否時のエラー応答には送られてきたパスを含めない', async () => {
    const { app } = newCanonicalPathApp();

    const encodedRes = await app.request('/api/items/secret-path-token%2F1', {
      headers: qaHeaders({ tenant: 'tenant-a', role: 'viewer' }),
    });
    const controlRes = await app.request('/api/items/secret-path-token%001', {
      headers: qaHeaders({ tenant: 'tenant-a', role: 'viewer' }),
    });

    const encodedText = await encodedRes.text();
    const controlText = await controlRes.text();

    expect(encodedRes.status).toBe(400);
    expect(encodedText).not.toContain('secret-path-token');
    expect(validateZodSchema(ApiErrorResponseSchema, JSON.parse(encodedText))).toEqual(
      apiError('INVALID_ARGUMENT', INVALID_PATH_MESSAGE),
    );

    expect(controlRes.status).toBe(400);
    expect(controlText).not.toContain('secret-path-token');
    expect(validateZodSchema(ApiErrorResponseSchema, JSON.parse(controlText))).toEqual(
      apiError('INVALID_ARGUMENT', INVALID_PATH_MESSAGE),
    );
  });

  it('クエリ文字列に %2F や %00 や壊れた % が含まれていてもパスが正規表記なら拒否しない', async () => {
    const { app, state } = newCanonicalPathApp();

    const response = await app.request('/api/items/1?q=1%2F2&nul=a%00b&broken=%', {
      headers: qaHeaders({ tenant: 'tenant-a', role: 'viewer' }),
    });

    expect(response.status).toBe(200);
    expect(await readJson(response)).toEqual({ id: '1', query: '1/2' });
    expect(state.getCalls).toBe(1);
  });

  it('冪等性: 同じキー・同じ本文で 1%2F2 と 1%2f2 を順に送るとどちらも 400 でハンドラは 1 回も実行されない', async () => {
    const { app, state } = newCanonicalPathApp({
      idempotencyStore: newTestIdempotencyStore(),
    });
    const headers = {
      ...qaHeaders({ tenant: 'tenant-a', role: 'admin' }),
      'content-type': 'application/json',
      [IDEMPOTENCY_KEY_HEADER]: 'idem-path-canonical-reject',
    };
    const body = JSON.stringify({ name: 'Acme' });

    const upper = await app.request('/api/items/1%2F2', { method: 'PATCH', headers, body });
    const lower = await app.request('/api/items/1%2f2', { method: 'PATCH', headers, body });

    expect(upper.status).toBe(400);
    expect(upper.headers.get('cache-control')).toBe('no-store');
    expect(await readApiError(upper)).toEqual(apiError('INVALID_ARGUMENT', INVALID_PATH_MESSAGE));

    expect(lower.status).toBe(400);
    expect(lower.headers.get('cache-control')).toBe('no-store');
    expect(await readApiError(lower)).toEqual(apiError('INVALID_ARGUMENT', INVALID_PATH_MESSAGE));
    expect(state.patchCalls).toBe(0);
  });

  it('冪等性: 予約文字でないエンコード %31 は 1 と同じスコープになり同一キー再送が再生される', async () => {
    const { app, state } = newCanonicalPathApp({
      idempotencyStore: newTestIdempotencyStore(),
    });
    const headers = {
      ...qaHeaders({ tenant: 'tenant-a', role: 'admin' }),
      'content-type': 'application/json',
      [IDEMPOTENCY_KEY_HEADER]: 'idem-path-canonical-replay',
    };
    const body = JSON.stringify({ name: 'Acme' });

    const first = await app.request('/api/items/%31', { method: 'PATCH', headers, body });
    const second = await app.request('/api/items/1', { method: 'PATCH', headers, body });

    expect(first.status).toBe(200);
    expect(first.headers.get(IDEMPOTENCY_REPLAYED_HEADER)).toBeNull();
    expect(await readJson(first)).toEqual({ id: '1', name: 'Acme', count: 1 });

    expect(second.status).toBe(200);
    expect(second.headers.get(IDEMPOTENCY_REPLAYED_HEADER)).toBe('true');
    expect(await readJson(second)).toEqual({ id: '1', name: 'Acme', count: 1 });
    expect(state.patchCalls).toBe(1);
  });

  it('静的な部分のエンコード (/api/%69tems/1) は従来どおり通る', async () => {
    const { app, state } = newCanonicalPathApp();

    const response = await app.request('/api/%69tems/1', {
      headers: qaHeaders({ tenant: 'tenant-a', role: 'viewer' }),
    });

    expect(response.status).toBe(200);
    expect(await readJson(response)).toEqual({ id: '1', query: null });
    expect(state.getCalls).toBe(1);
  });
});
