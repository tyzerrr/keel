import { fileURLToPath } from 'node:url';
import { createRoute, extendZodWithOpenApi } from '@hono/zod-openapi';
import { err, errAsync, okAsync, type ResultAsync } from 'neverthrow';
import ts from 'typescript';
import { beforeAll, describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import { z as foreignZod } from '../node_modules/zod/index.cjs';
import { type AuthContext, TenantIdSchema, UserIdSchema } from './auth-context.type.ts';
import { newInternalError, newNotFoundError, newUnavailableError } from './errors.ts';
import {
  createKeelApp,
  extractOpenApiEndpoints,
  keelErrorResponses,
  keelPublicRoute,
  keelRoute,
  newKeelContext,
  publicRoute,
  renderOpenApiDocument,
} from './http.ts';
import type { CreateKeelAppOptions, InternalErrorReport, KeelApp, KeelRoute } from './http.ts';
import { KEEL_ROUTE } from './keel-route.type.ts';
import { ApiErrorResponseSchema } from './http-error.type.ts';
import type { KeelRouteResponseBody } from './keel-route.type.ts';
import { parseMoney } from './money.ts';
import { type Money, MoneySchema } from './money.type.ts';
import { newIntegerQueryParamSchema } from './pagination.ts';
import { newRecordIdSchema } from './record-id.ts';
import type { RecordId } from './record-id.type.ts';

type Role = 'admin' | 'accounting' | 'viewer';

const DOC_CONFIG = { openapi: '3.0.0', info: { version: '0.1.0', title: 'keel route test' } };

const CLIENT_ID = '550e8400-e29b-41d4-a716-446655440000';

const okResponse = {
  status: 200,
  description: 'ok',
  schema: z.object({ ok: z.boolean() }).strict(),
} as const;

const newApp = (
  routes: readonly KeelRoute<Role>[],
  options: Omit<CreateKeelAppOptions<Role>, 'reportInternalError' | 'routes'> = {},
): { readonly app: KeelApp<Role>; readonly reports: readonly InternalErrorReport[] } => {
  const reports: InternalErrorReport[] = [];
  const app = createKeelApp<Role>({
    reportInternalError: (report) => {
      reports.push(report);
    },
    routes,
    ...options,
  });
  return { app, reports };
};

const readError = async (response: Response) =>
  ApiErrorResponseSchema.parse(await response.json()).error;

describe('keelPublicRoute', () => {
  it('認証なしで handler の値を 200 の JSON で返し、Cache-Control: no-store を付ける', async () => {
    const { app } = newApp([
      keelPublicRoute({
        method: 'get',
        path: '/api/health',
        request: {},
        response: okResponse,
        handler: () => okAsync({ ok: true }),
      }),
    ]);

    const response = await app.request('/api/health');

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/json');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ ok: true });
  });

  it('検証済みの params と query を、スキーマの出力型で handler に渡す', async () => {
    const { app } = newApp([
      keelPublicRoute({
        method: 'get',
        path: '/api/clients/{id}/notes',
        request: {
          params: z.object({ id: newRecordIdSchema('clients') }).strict(),
          query: z
            .object({ page: newIntegerQueryParamSchema({ min: 1, defaultValue: 1 }) })
            .strict(),
        },
        response: {
          status: 200,
          description: 'notes',
          schema: z.object({ id: newRecordIdSchema('clients'), page: z.number() }).strict(),
        },
        handler: ({ input }) => {
          expectTypeOf(input.params.id).toEqualTypeOf<RecordId<'clients'>>();
          expectTypeOf(input.query.page).toEqualTypeOf<number>();
          return okAsync({ id: input.params.id, page: input.query.page });
        },
      }),
    ]);

    const withDefault = await app.request(`/api/clients/${CLIENT_ID}/notes`);
    const withPage = await app.request(`/api/clients/${CLIENT_ID}/notes?page=3`);

    expect(await withDefault.json()).toEqual({ id: CLIENT_ID, page: 1 });
    expect(await withPage.json()).toEqual({ id: CLIENT_ID, page: 3 });
  });

  it('入力の誤りは、params と query をまとめて、接頭辞のない項目名で 400 にし、handler を呼ばない', async () => {
    const calls: string[] = [];
    const { app } = newApp([
      keelPublicRoute({
        method: 'get',
        path: '/api/clients/{id}',
        request: {
          params: z.object({ id: z.enum(['a', 'b'], { message: 'ID が不正です' }) }).strict(),
          query: z.object({ filter: z.object({ name: z.string() }).optional() }).strict(),
        },
        response: okResponse,
        handler: () => {
          calls.push('handler');
          return okAsync({ ok: true });
        },
      }),
    ]);

    const response = await app.request('/api/clients/x?filter=a&unknown=1');

    expect(response.status).toBe(400);
    expect(await readError(response)).toEqual({
      code: 'INVALID_ARGUMENT',
      message: '入力内容を確認してください',
      fieldErrors: [
        { field: 'id', message: 'ID が不正です' },
        { field: 'filter', message: 'Expected object, received string' },
        { field: '', message: "Unrecognized key(s) in object: 'unknown'" },
      ],
      retryable: false,
    });
    expect(calls).toEqual([]);
  });

  it('.readonly() 付きの params と query をそのまま受け取り、検証と OpenAPI に使う', async () => {
    const { app } = newApp([
      keelPublicRoute({
        method: 'get',
        path: '/api/clients/{id}/tags',
        request: {
          params: z
            .object({ id: newRecordIdSchema('clients') })
            .strict()
            .readonly(),
          query: z
            .object({ tag: z.array(z.string()) })
            .strict()
            .readonly(),
        },
        response: {
          status: 200,
          description: 'tags',
          schema: z.object({ id: z.string(), tag: z.array(z.string()) }).strict(),
        },
        handler: ({ input }) => {
          expectTypeOf(input.params).toEqualTypeOf<{ readonly id: RecordId<'clients'> }>();
          return okAsync({ id: input.params.id, tag: input.query.tag });
        },
      }),
    ]);

    const response = await app.request(`/api/clients/${CLIENT_ID}/tags?tag=a`);

    expect(await response.json()).toEqual({ id: CLIENT_ID, tag: ['a'] });
    expect((await app.request(`/api/clients/${CLIENT_ID}/tags?tag=a&x=1`)).status).toBe(400);
    expect(
      app.getOpenAPIDocument(DOC_CONFIG).paths['/api/clients/{id}/tags']?.get?.parameters,
    ).toMatchObject([
      { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
      { name: 'tag', in: 'query', required: true, schema: { type: 'array' } },
    ]);
  });

  it('非同期の検証を含むスキーマでも入力を検証する', async () => {
    const { app } = newApp([
      keelPublicRoute({
        method: 'get',
        path: '/api/search',
        request: {
          query: z
            .object({ q: z.string().refine(async (value) => value !== 'ng', '使えない語です') })
            .strict(),
        },
        response: okResponse,
        handler: () => okAsync({ ok: true }),
      }),
    ]);

    expect((await app.request('/api/search?q=ok')).status).toBe(200);
    const rejected = await app.request('/api/search?q=ng');
    expect(rejected.status).toBe(400);
    expect((await readError(rejected)).fieldErrors).toEqual([
      { field: 'q', message: '使えない語です' },
    ]);
  });

  it('検証の処理が例外を投げたら 500 にして原因を報告する', async () => {
    const cause = new Error('refine failed');
    const { app, reports } = newApp([
      keelPublicRoute({
        method: 'get',
        path: '/api/search',
        request: {
          query: z
            .object({
              q: z.string().refine(() => {
                throw cause;
              }),
            })
            .strict(),
        },
        response: okResponse,
        handler: () => okAsync({ ok: true }),
      }),
    ]);

    expect((await app.request('/api/search?q=a')).status).toBe(500);
    expect(reports).toEqual([{ cause, method: 'GET', path: '/api/search', auth: null }]);
  });
});

describe('keelRoute', () => {
  const newAuth = <TRole extends Role>(role: TRole): AuthContext<TRole> => ({
    tenantId: TenantIdSchema.parse('tenant-a'),
    userId: UserIdSchema.parse('user-1'),
    role,
  });

  const newAuthMiddleware =
    (auth: AuthContext<Role>): NonNullable<CreateKeelAppOptions<Role>['authMiddleware']> =>
    async (c, next) => {
      c.set('ctx', auth);
      await next();
    };

  const newMeApp = (auth: AuthContext<Role> | null) => {
    const received: unknown[] = [];
    const { app, reports } = newApp(
      [
        keelRoute({
          method: 'get',
          path: '/api/clients/{id}',
          access: ['admin', 'viewer'],
          request: { params: z.object({ id: newRecordIdSchema('clients') }).strict() },
          response: {
            status: 200,
            description: 'client',
            schema: z.object({ id: z.string(), role: z.enum(['admin', 'viewer']) }).strict(),
          },
          handler: ({ ctx, input }) => {
            expectTypeOf(ctx).toEqualTypeOf<AuthContext<'admin' | 'viewer'>>();
            received.push(ctx);
            return okAsync({ id: input.params.id, role: ctx.role });
          },
        }),
      ],
      {
        authMiddleware: async (c, next) => {
          c.set('ctx', auth);
          await next();
        },
      },
    );
    return { app, received, reports };
  };

  it.each(['admin', 'viewer'] as const)(
    'access に書いたロール %s なら、認証コンテキストと検証済みの入力を handler に渡す',
    async (role) => {
      const { app, received } = newMeApp(newAuth(role));

      const response = await app.request(`/api/clients/${CLIENT_ID}`);

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ id: CLIENT_ID, role });
      expect(received).toEqual([newAuth(role)]);
    },
  );

  it.each([
    ['未認証', null, 401, 'UNAUTHENTICATED'],
    ['access にないロール', newAuth('accounting'), 403, 'PERMISSION_DENIED'],
  ] as const)(
    '%sなら、入力が誤っていても検証より先に拒否し、handler を呼ばない',
    async (_name, auth, status, code) => {
      const { app, received, reports } = newMeApp(auth);

      const response = await app.request('/api/clients/not-a-uuid');

      expect(response.status).toBe(status);
      expect((await readError(response)).code).toBe(code);
      expect(received).toEqual([]);
      expect(reports).toEqual([]);
    },
  );

  it('認証ミドルウェアを渡さないアプリでは 401 になる', async () => {
    const { app } = newApp([
      keelRoute({
        method: 'get',
        path: '/api/me',
        access: ['admin'],
        request: {},
        response: okResponse,
        handler: () => okAsync({ ok: true }),
      }),
    ]);

    expect((await app.request('/api/me')).status).toBe(401);
  });

  it('入力のスキーマの transform が例外を投げたら、handler を呼ばずに 500 にして原因を報告する', async () => {
    const calls: string[] = [];
    const route = keelRoute({
      method: 'get',
      path: '/api/pages',
      access: ['admin'],
      request: {
        query: z.object({ url: z.string().transform((value) => new URL(value).href) }).strict(),
      },
      response: okResponse,
      handler: () => {
        calls.push('handler');
        return okAsync({ ok: true });
      },
    });
    const { app, reports } = newApp([route], {
      authMiddleware: newAuthMiddleware(newAuth('admin')),
    });

    const result = await route[KEEL_ROUTE].run({
      auth: newAuth('admin'),
      params: {},
      queries: { url: ['keel'] },
    });
    const response = await app.request('/api/pages?url=keel');

    expect(result).toEqual(err({ kind: 'Internal', cause: expect.any(TypeError) }));
    expect(response.status).toBe(500);
    expect((await readError(response)).code).toBe('INTERNAL');
    expect(calls).toEqual([]);
    expect(reports).toEqual([
      { cause: expect.any(TypeError), method: 'GET', path: '/api/pages', auth: newAuth('admin') },
    ]);
  });

  it('応答のスキーマの transform が例外を投げたら 500 にして原因を報告する', async () => {
    const route = keelRoute({
      method: 'get',
      path: '/api/logo',
      access: ['admin'],
      request: {},
      response: {
        status: 200,
        description: 'logo',
        schema: z.object({ url: z.string().transform((value) => new URL(value).href) }).strict(),
      },
      handler: () => okAsync({ url: '/logo.png' }),
    });
    const { app, reports } = newApp([route], {
      authMiddleware: newAuthMiddleware(newAuth('admin')),
    });

    const result = await route[KEEL_ROUTE].run({
      auth: newAuth('admin'),
      params: {},
      queries: {},
    });
    const response = await app.request('/api/logo');

    expect(result).toEqual(err({ kind: 'Internal', cause: expect.any(TypeError) }));
    expect(response.status).toBe(500);
    expect((await readError(response)).code).toBe('INTERNAL');
    expect(reports).toEqual([
      { cause: expect.any(TypeError), method: 'GET', path: '/api/logo', auth: newAuth('admin') },
    ]);
  });

  it('認証コンテキストの余分な項目は handler に渡さない', async () => {
    const authWithExtra = { ...newAuth('admin'), sessionToken: 'secret' };
    const { app, received } = newMeApp(authWithExtra);

    expect((await app.request(`/api/clients/${CLIENT_ID}`)).status).toBe(200);
    expect(received).toEqual([newAuth('admin')]);
  });

  it('OpenAPI 文書に access のロールを載せる', () => {
    const { app } = newMeApp(null);

    expect(app.getOpenAPIDocument(DOC_CONFIG).paths['/api/clients/{id}']?.get).toMatchObject({
      'x-keel-access': ['admin', 'viewer'],
      parameters: [{ name: 'id', in: 'path' }],
    });
  });
});

describe('クエリ文字列の同名キー', () => {
  const Status = z.enum(['open', 'closed']);
  const Statuses = z.array(Status);

  const requestStatus = async (schema: z.ZodTypeAny, search: string) => {
    const { app } = newApp([
      keelPublicRoute({
        method: 'get',
        path: '/api/invoices',
        request: { query: z.object({ status: schema }).strict() },
        response: {
          status: 200,
          description: 'echo',
          schema: z.object({ status: z.unknown() }).strict(),
        },
        handler: ({ input }) => okAsync({ status: input.query['status'] }),
      }),
    ]);
    const response = await app.request(`/api/invoices${search}`);
    return { status: response.status, body: await response.json() };
  };

  it.each<readonly [string, z.ZodTypeAny]>([
    ['配列', Statuses],
    ['optional', Statuses.optional()],
    ['nullable', Statuses.nullable()],
    ['default', Statuses.default(['open'])],
    ['catch', Statuses.catch([])],
    ['readonly', Statuses.readonly()],
    ['brand', Statuses.brand<'Statuses'>()],
    ['refine', Statuses.refine((values) => values.length < 5)],
    ['transform', Statuses.transform((values) => [...values])],
    ['pipe', z.array(z.string()).pipe(Statuses)],
    ['文字列との union', z.union([z.literal('all'), Statuses])],
    ['重ねた修飾', Statuses.min(1).readonly().optional().default(['open'])],
  ])('配列を宣言したスキーマ（%s）には、1 個でも複数でも配列で渡す', async (_name, schema) => {
    expect(await requestStatus(schema, '?status=open')).toEqual({
      status: 200,
      body: { status: ['open'] },
    });
    expect(await requestStatus(schema, '?status=open&status=closed')).toEqual({
      status: 200,
      body: { status: ['open', 'closed'] },
    });
  });

  it('タプルを宣言したスキーマにも配列で渡す', async () => {
    expect(await requestStatus(z.tuple([Status]), '?status=open')).toEqual({
      status: 200,
      body: { status: ['open'] },
    });
  });

  it('配列でないスキーマには文字列で渡し、繰り返しは 2 つ目を捨てずに 400 にする', async () => {
    expect(await requestStatus(Status, '?status=open')).toEqual({
      status: 200,
      body: { status: 'open' },
    });
    expect((await requestStatus(Status, '?status=open&status=closed')).status).toBe(400);
  });

  it('配列を宣言したキーが無ければ、空配列を補わずスキーマに任せる', async () => {
    expect((await requestStatus(Statuses, '')).status).toBe(400);
    expect(await requestStatus(Statuses.default(['closed']), '')).toEqual({
      status: 200,
      body: { status: ['closed'] },
    });
  });
});

describe('応答', () => {
  const requestClient = async (schema: z.ZodType<{ readonly id: string }>) => {
    const row = { id: CLIENT_ID, secret: 'internal-note' };
    const { app, reports } = newApp([
      keelPublicRoute({
        method: 'get',
        path: '/api/client',
        request: {},
        response: { status: 200, description: 'client', schema },
        handler: () => okAsync(row),
      }),
    ]);
    const response = await app.request('/api/client');
    return { status: response.status, text: await response.text(), reports };
  };

  it('スキーマにない項目は送信前に取り除く', async () => {
    const { status, text } = await requestClient(z.object({ id: z.string() }));

    expect(status).toBe(200);
    expect(text).toBe(JSON.stringify({ id: CLIENT_ID }));
  });

  it('strict なスキーマに合わない応答は、値を漏らさず 500 にして原因を報告する', async () => {
    const { status, text, reports } = await requestClient(z.object({ id: z.string() }).strict());

    expect(status).toBe(500);
    expect(text).not.toContain('internal-note');
    expect(reports).toEqual([
      { cause: expect.any(z.ZodError), method: 'GET', path: '/api/client', auth: null },
    ]);
  });

  it('204 は本文も Content-Type も持たない', async () => {
    const { app } = newApp([
      keelPublicRoute({
        method: 'get',
        path: '/api/ping',
        request: {},
        response: { status: 204, description: 'alive' },
        handler: () => okAsync(undefined),
      }),
    ]);

    const response = await app.request('/api/ping');

    expect(response.status).toBe(204);
    expect(response.headers.get('content-type')).toBeNull();
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.text()).toBe('');
  });

  const toJsonError = new TypeError('toJSON failed');

  it.each<readonly [string, z.ZodTypeAny, unknown]>([
    ['undefined', z.object({ id: z.string() }).strict().optional(), undefined],
    ['BigInt', z.object({ total: z.bigint() }).strict(), { total: 1n }],
    [
      '例外を投げる toJSON',
      z.object({ value: z.unknown() }).strict(),
      {
        value: {
          toJSON: () => {
            throw toJsonError;
          },
        },
      },
    ],
  ])(
    'JSON にできない値（%s）は、500 にして原因を 1 件だけ報告する',
    async (_name, schema, body) => {
      const route = keelPublicRoute({
        method: 'get',
        path: '/api/unserializable',
        request: {},
        response: { status: 200, description: 'unserializable', schema },
        handler: () => okAsync(body),
      });
      const { app, reports } = newApp([route]);

      const result = await route[KEEL_ROUTE].run({ auth: null, params: {}, queries: {} });
      const response = await app.request('/api/unserializable');

      expect(result).toEqual(err({ kind: 'Internal', cause: expect.any(TypeError) }));
      expect(response.status).toBe(500);
      expect((await readError(response)).code).toBe('INTERNAL');
      expect(reports).toEqual([
        { cause: expect.any(TypeError), method: 'GET', path: '/api/unserializable', auth: null },
      ]);
    },
  );
});

describe('金額（MoneySchema）を含む応答', () => {
  const invoiceResponse = {
    status: 200,
    description: 'invoice',
    schema: z.object({ total: MoneySchema, discount: MoneySchema.nullable() }).strict(),
  } as const;

  const { app } = newApp([
    keelPublicRoute({
      method: 'get',
      path: '/api/invoice',
      request: {},
      response: invoiceResponse,
      handler: () => parseMoney(1100).asyncAndThen((total) => okAsync({ total, discount: null })),
    }),
  ]);

  it('handler が返す本文の型は Money のままになる', () => {
    expectTypeOf<KeelRouteResponseBody<typeof invoiceResponse>>().toEqualTypeOf<{
      total: Money;
      discount: Money | null;
    }>();
  });

  it('JSON では数値として返す', async () => {
    const response = await app.request('/api/invoice');

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('{"total":1100,"discount":null}');
  });

  it('OpenAPI 文書には、安全な整数の範囲の integer として載る', () => {
    const integer = {
      type: 'integer',
      minimum: Number.MIN_SAFE_INTEGER,
      maximum: Number.MAX_SAFE_INTEGER,
    };

    const { paths } = app.getOpenAPIDocument(DOC_CONFIG);

    expect(paths['/api/invoice']?.get?.responses['200']).toEqual({
      description: 'invoice',
      content: {
        'application/json': {
          schema: {
            type: 'object',
            properties: { total: integer, discount: { ...integer, nullable: true } },
            required: ['total', 'discount'],
            additionalProperties: false,
          },
        },
      },
    });
  });
});

describe('handler の失敗', () => {
  const requestFailing = async (handler: () => ResultAsync<{ ok: boolean }, never>) => {
    const { app, reports } = newApp([
      keelPublicRoute({
        method: 'get',
        path: '/api/fail',
        request: {},
        response: okResponse,
        handler,
      }),
    ]);
    const response = await app.request('/api/fail');
    return { status: response.status, error: await readError(response), reports };
  };

  it('ドメインエラーは対応する HTTP ステータスで返し、報告しない', async () => {
    const { app, reports } = newApp([
      keelPublicRoute({
        method: 'get',
        path: '/api/missing',
        request: {},
        response: okResponse,
        handler: () => errAsync(newNotFoundError('取引先が見つかりません')),
      }),
      keelPublicRoute({
        method: 'get',
        path: '/api/busy',
        request: {},
        response: okResponse,
        handler: () => errAsync(newUnavailableError()),
      }),
    ]);

    const missing = await app.request('/api/missing');
    const busy = await app.request('/api/busy');

    expect([missing.status, busy.status]).toEqual([404, 503]);
    expect(await readError(missing)).toEqual({
      code: 'NOT_FOUND',
      message: '取引先が見つかりません',
      fieldErrors: [],
      retryable: false,
    });
    expect(reports).toEqual([]);
  });

  it('Internal エラーは原因を隠した 500 にして 1 回だけ報告する', async () => {
    const { app, reports } = newApp([
      keelPublicRoute({
        method: 'get',
        path: '/api/internal',
        request: {},
        response: okResponse,
        handler: () => errAsync(newInternalError('db password')),
      }),
    ]);

    const response = await app.request('/api/internal');

    expect(response.status).toBe(500);
    expect((await readError(response)).message).toBe('サーバーエラーが発生しました');
    expect(reports).toEqual([
      { cause: 'db password', method: 'GET', path: '/api/internal', auth: null },
    ]);
  });

  it.each<readonly [string, (cause: Error) => ResultAsync<{ ok: boolean }, never>]>([
    [
      '同期の例外',
      (cause) => {
        throw cause;
      },
    ],
    [
      'reject した Promise ',
      (cause) =>
        okAsync({ ok: true }).map(() => {
          throw cause;
        }),
    ],
  ])('%sも 500 にして 1 回だけ報告する', async (_name, fail) => {
    const cause = new Error('boom');

    const { status, error, reports } = await requestFailing(() => fail(cause));

    expect(status).toBe(500);
    expect(error.code).toBe('INTERNAL');
    expect(reports).toEqual([{ cause, method: 'GET', path: '/api/fail', auth: null }]);
  });
});

describe('OpenAPI 文書', () => {
  const searchRoute = keelPublicRoute({
    method: 'get',
    path: '/api/clients/{id}',
    request: {
      params: z.object({ id: newRecordIdSchema('clients') }).strict(),
      query: z.object({ status: z.array(z.string()).optional() }).strict(),
    },
    response: okResponse,
    handler: () => okAsync({ ok: true }),
  });

  it('入力・成功応答・標準エラー応答・アクセス制御を載せる', () => {
    const { app } = newApp([
      searchRoute,
      keelPublicRoute({
        method: 'get',
        path: '/api/ping',
        request: {},
        response: { status: 204, description: 'alive' },
        handler: () => okAsync(undefined),
      }),
    ]);

    const { paths } = app.getOpenAPIDocument(DOC_CONFIG);

    expect(Object.keys(paths)).toEqual(['/api/clients/{id}', '/api/ping']);
    const search = paths['/api/clients/{id}']?.get;
    expect(search).toMatchObject({
      'x-keel-access': 'public',
      parameters: [
        { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        {
          name: 'status',
          in: 'query',
          required: false,
          schema: { type: 'array', items: { type: 'string' } },
        },
      ],
      responses: {
        200: { description: 'ok', content: { 'application/json': { schema: { type: 'object' } } } },
      },
    });
    expect(Object.keys(search?.responses ?? {})).toEqual([
      '200',
      ...Object.keys(keelErrorResponses),
    ]);
    expect(paths['/api/ping']?.get?.responses['204']).toEqual({ description: 'alive' });
  });

  it('整数のクエリは範囲と既定値を integer として載せ、ほかの項目と検証の動きは変えない', async () => {
    const { app } = newApp([
      keelPublicRoute({
        method: 'get',
        path: '/api/invoices',
        request: {
          query: z
            .object({
              page: newIntegerQueryParamSchema({ min: 1, max: 100, defaultValue: 20 }),
              q: z.string().max(5).optional(),
              version: newIntegerQueryParamSchema({ min: 0 }),
              offset: newIntegerQueryParamSchema({ min: -5 }).optional(),
            })
            .strict()
            .readonly(),
        },
        response: {
          status: 200,
          description: 'echo',
          schema: z.object({ page: z.number(), version: z.number() }).strict(),
        },
        handler: ({ input }) => okAsync({ page: input.query.page, version: input.query.version }),
      }),
    ]);

    expect(app.getOpenAPIDocument(DOC_CONFIG).paths['/api/invoices']?.get?.parameters).toEqual([
      {
        name: 'page',
        in: 'query',
        required: false,
        schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
      },
      { name: 'q', in: 'query', required: false, schema: { type: 'string', maxLength: 5 } },
      { name: 'version', in: 'query', required: true, schema: { type: 'integer', minimum: 0 } },
      { name: 'offset', in: 'query', required: false, schema: { type: 'integer', minimum: -5 } },
    ]);
    const valid = await app.request('/api/invoices?version=3');
    expect(await valid.json()).toEqual({ page: 20, version: 3 });
    expect((await app.request('/api/invoices?version=3&page=101')).status).toBe(400);
    expect((await app.request('/api/invoices?version=1e2')).status).toBe(400);
    expect((await app.request('/api/invoices?version=3&unknown=1')).status).toBe(400);
  });

  it('旧形式のルートと並行して動き、同じ文書に並ぶ', async () => {
    const { app } = newApp([searchRoute]);
    app.openapi(
      createRoute({
        method: 'get',
        path: '/api/legacy',
        middleware: [publicRoute<Role>()],
        responses: {
          200: {
            description: 'legacy',
            content: { 'application/json': { schema: okResponse.schema } },
          },
        },
      }),
      (c) => newKeelContext(c).json({ ok: true }, 200),
    );

    expect((await app.request(`/api/clients/${CLIENT_ID}`)).status).toBe(200);
    expect((await app.request('/api/legacy')).status).toBe(200);
    expect(extractOpenApiEndpoints(app, DOC_CONFIG)._unsafeUnwrap()).toEqual([
      { method: 'GET', path: '/api/clients/{id}' },
      { method: 'GET', path: '/api/legacy' },
    ]);
    expect(renderOpenApiDocument(app, DOC_CONFIG)._unsafeUnwrap()).toContain(
      '"x-keel-access": "public"',
    );
  });
});

describe('アプリ側の Zod が別インスタンスのとき', () => {
  extendZodWithOpenApi(foreignZod);

  const { app, reports } = newApp([
    keelPublicRoute({
      method: 'get',
      path: '/api/clients/{id}',
      request: {
        params: foreignZod
          .object({
            id: foreignZod
              .string()
              .uuid()
              .brand<'RecordId'>()
              .brand<'TableRecordId'>()
              .brand<'RecordId:clients'>(),
          })
          .strict(),
        query: foreignZod
          .object({
            limit: foreignZod
              .string()
              .regex(/^\d+$/)
              .transform(Number)
              .pipe(foreignZod.number().max(100)),
            tag: foreignZod.array(foreignZod.string()).optional().default([]),
          })
          .strict(),
      },
      response: {
        status: 200,
        description: 'echo',
        schema: foreignZod
          .object({
            limit: foreignZod.number().min(10),
            tag: foreignZod.array(foreignZod.string()),
          })
          .strict(),
      },
      handler: ({ input }) => okAsync({ limit: input.query.limit, tag: input.query.tag }),
    }),
  ]);

  it('前提: 比較に使う Zod は実際に別インスタンスである', () => {
    expect(foreignZod.string()).not.toBeInstanceOf(z.ZodType);
  });

  it('入力の変換と配列のクエリが動き、誤りは項目名付きの 400 になる', async () => {
    const valid = await app.request(`/api/clients/${CLIENT_ID}?limit=20&tag=a`);
    const invalid = await app.request('/api/clients/x?limit=101');

    expect(await valid.json()).toEqual({ limit: 20, tag: ['a'] });
    expect(invalid.status).toBe(400);
    expect((await readError(invalid)).fieldErrors).toEqual([
      { field: 'id', message: 'Invalid uuid' },
      { field: 'limit', message: 'Number must be less than or equal to 100' },
    ]);
  });

  it('応答の検証も動く', async () => {
    expect((await app.request(`/api/clients/${CLIENT_ID}?limit=5`)).status).toBe(500);
    expect(reports.map(({ cause }) => cause)).toEqual([expect.any(foreignZod.ZodError)]);
  });

  it('OpenAPI 文書に入力と応答のスキーマが載る', () => {
    expect(
      app.getOpenAPIDocument(DOC_CONFIG).paths['/api/clients/{id}']?.get?.parameters,
    ).toMatchObject([
      { name: 'id', in: 'path', schema: { type: 'string', format: 'uuid' } },
      { name: 'limit', in: 'query', required: true },
      { name: 'tag', in: 'query', required: false, schema: { type: 'array' } },
    ]);
  });
});

const COMPILE_TIMEOUT_MS = 60_000;

const packageRoot = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const snippetDirectory = `${packageRoot}/route-misuse-snippets/`;
const snippetPath = (name: string): string => `${snippetDirectory}${name}.ts`;

const PRELUDE = `
import { createKeelApp, keelPublicRoute, keelRoute, type KeelRoute, type KeelRouteInputSchema } from '@keel/runtime/http';
import { MoneySchema, newIntegerQueryParamSchema, newRecordIdSchema, parseMoney, type KeelDatabase, type RwTxContext } from '@keel/runtime';
import { z } from '@hono/zod-openapi';
import { okAsync } from 'neverthrow';
type Role = 'admin' | 'viewer';
const path = '/api/x';
const response = { status: 200, description: 'ok', schema: z.object({ ok: z.boolean() }).strict() } as const;
const handler = () => okAsync({ ok: true });
const invoice = { status: 200, description: 'invoice', schema: z.object({ total: MoneySchema }).strict() } as const;
const reportInternalError = () => undefined;
declare const db: KeelDatabase;
declare const readOnlyDb: Pick<KeelDatabase, 'readOnlyTransaction'>;
declare const create: (tx: RwTxContext<Role>) => ReturnType<typeof handler>;
`;

const VALID: Readonly<Record<string, string>> = {
  定義と登録: `
    const routes: readonly KeelRoute<Role>[] = [
      keelRoute({ method: 'get', path, access: ['admin', 'viewer'], request: {}, response, handler }),
      keelPublicRoute({ method: 'get', path, request: {}, response, handler }),
    ];
    createKeelApp<Role>({ reportInternalError, routes });`,
  読み取り専用トランザクションを張る読み取り: `
    keelRoute({
      method: 'get', path, access: ['admin'], request: {}, response,
      handler: ({ ctx }) => db.readOnlyTransaction(ctx, handler),
    });`,
  どの候補もparamsと一致するpathのユニオン: `
    const request = { params: z.object({ id: newRecordIdSchema('clients') }).strict() };
    declare const either: '/api/clients/{id}' | '/api/invoices/{id}';
    keelPublicRoute({ method: 'get', path: either, request, response, handler });`,
  本文のない応答: `
    keelPublicRoute({
      method: 'get', path, request: {}, response: { status: 204, description: 'none' },
      handler: () => okAsync(undefined),
    });`,
  pathのパラメータとparamsの一致: `
    const params = z.object({ clientId: newRecordIdSchema('clients'), noteId: newRecordIdSchema('notes').describe('ID') }).strict();
    const request = { params } as const;
    keelPublicRoute({ method: 'get', path: '/api/{clientId}/notes/{noteId}', request, response, handler });
    keelRoute({ method: 'get', path: '/api/{noteId}/{clientId}', access: ['admin'], request, response, handler });`,
  列挙のパスパラメータ: `
    const params = z.object({ status: z.enum(['open', 'closed']) }).strict().readonly();
    keelPublicRoute({ method: 'get', path: '/api/{status}', request: { params }, response, handler });`,
  型で表せないparamsとquery: `
    const params: z.AnyZodObject = z.object({ id: z.string() });
    keelPublicRoute({ method: 'get', path: '/api/{id}' as \`/\${string}\`, request: { params, query: params }, response, handler });`,
  配列とオブジェクトのquery: `
    const query = z.object({
      tag: z.array(z.string()).min(1).optional().default([]),
      status: z.union([z.literal('all'), z.array(z.enum(['open', 'closed']))]).optional(),
      page: newIntegerQueryParamSchema({ min: 1, defaultValue: 1 }),
      filter: z.object({ name: z.lazy(() => z.string()) }).optional(),
      any: z.unknown(),
    }).strict().readonly();
    keelPublicRoute({ method: 'get', path, request: { query }, response, handler });`,
  項目の型が決まっていないquery: `
    declare const inputSchema: KeelRouteInputSchema;
    declare const anyObject: z.AnyZodObject;
    keelPublicRoute({ method: 'get', path, request: { query: inputSchema }, response, handler });
    keelPublicRoute({ method: 'get', path, request: { query: anyObject }, response, handler });`,
  型の広いスキーマを選択肢に含むunionのquery: `
    declare const wideAny: z.ZodTypeAny;
    const query = z.object({ tag: z.union([wideAny, z.string()]) }).strict();
    keelPublicRoute({ method: 'get', path, request: { query }, response, handler });`,
  型で表せないpath: `
    const prefix: string = 'api';
    keelPublicRoute({ method: 'get', path: \`/\${prefix}/{id}\`, request: {}, response, handler });`,
  readonly付きの入力: `
    const id = z.object({ id: newRecordIdSchema('clients') }).strict().readonly();
    keelPublicRoute({
      method: 'get', path: '/api/x/{id}', request: { params: id, query: id }, response,
      handler: ({ input }) => okAsync({ ok: input.params.id === input.query.id }),
    });`,
  金額を含む応答: `
    keelPublicRoute({
      method: 'get', path, request: {}, response: invoice,
      handler: () => parseMoney(1000).asyncAndThen((total) => okAsync({ total })),
    });`,
};

const MISUSES: readonly (readonly [string, string, number, string])[] = [
  [
    '公開ルートで更新メソッドを宣言する',
    `keelPublicRoute({ method: 'post', path, request: {}, response, handler });`,
    2322,
    `'"post"'`,
  ],
  [
    '公開ルートで認証コンテキストを使う',
    `keelPublicRoute({ method: 'get', path, request: {}, response, handler: ({ ctx }) => okAsync({ ok: ctx !== undefined }) });`,
    2339,
    "'ctx' does not exist",
  ],
  [
    '公開ルートに access を書く',
    `keelPublicRoute({ method: 'get', path, access: ['admin'], request: {}, response, handler });`,
    2353,
    "'access' does not exist",
  ],
  [
    'レスポンスのスキーマと違う形を返す',
    `keelPublicRoute({ method: 'get', path, request: {}, response, handler: () => okAsync({ ok: 'yes' }) });`,
    2322,
    "'string' is not assignable to type 'boolean'",
  ],
  [
    '金額の項目に生の数値を返す',
    `keelPublicRoute({ method: 'get', path, request: {}, response: invoice, handler: () => okAsync({ total: 1000 }) });`,
    2322,
    "'number' is not assignable to type",
  ],
  [
    '金額の項目に中身のないオブジェクトを返す',
    `keelPublicRoute({ method: 'get', path, request: {}, response: invoice, handler: () => okAsync({ total: {} }) });`,
    2322,
    "Types of property 'total' are incompatible",
  ],
  [
    'request に未知のキーを書く',
    `keelPublicRoute({ method: 'get', path, request: { headers: z.object({}).strict() }, response, handler });`,
    2322,
    "'never'",
  ],
  [
    'GET のルートに body を宣言する',
    `keelPublicRoute({ method: 'get', path, request: { body: z.object({}).strict() }, response, handler });`,
    2322,
    "'never'",
  ],
  [
    'path のパラメータを params に書かない',
    `keelPublicRoute({ method: 'get', path: '/api/x/{id}', request: {}, response, handler });`,
    2322,
    "'params' is missing",
  ],
  [
    'path と違う名前を params に書く',
    `keelPublicRoute({ method: 'get', path: '/api/x/{id}', request: { params: z.object({ ident: newRecordIdSchema('clients') }).strict() }, response, handler });`,
    2322,
    'path の {名前} と params のキーを一致させてください',
  ],
  [
    'path のパラメータの一部だけを params に書く',
    `keelRoute({ method: 'get', path: '/api/{id}/{noteId}', access: ['admin'], request: { params: z.object({ id: newRecordIdSchema('clients') }).strict().readonly() }, response, handler });`,
    2322,
    'path の {名前} と params のキーを一致させてください',
  ],
  [
    'パラメータのある path とない path のユニオン',
    `declare const either: '/api/clients/{id}' | '/api/clients';
     keelPublicRoute({ method: 'get', path: either, request: { params: z.object({ id: newRecordIdSchema('clients') }).strict() }, response, handler });`,
    2322,
    'path の {名前} と params のキーを一致させてください',
  ],
  [
    '違うパラメータを持つ path のユニオン',
    `declare const either: '/api/clients/{clientId}' | '/api/invoices/{invoiceId}';
     const params = z.object({ clientId: newRecordIdSchema('clients'), invoiceId: newRecordIdSchema('invoices') }).strict();
     keelRoute({ method: 'get', path: either, access: ['admin'], request: { params }, response, handler });`,
    2322,
    'path の {名前} と params のキーを一致させてください',
  ],
  [
    'path と一致しない候補を含む params のユニオン',
    `const id = z.object({ id: newRecordIdSchema('clients') }).strict();
     const both = z.object({ id: newRecordIdSchema('clients'), noteId: newRecordIdSchema('notes') }).strict();
     declare const params: typeof id | typeof both;
     keelPublicRoute({ method: 'get', path: '/api/x/{id}', request: { params }, response, handler });`,
    2322,
    "Property 'noteId' is missing",
  ],
  [
    'パラメータのない path に省略可能な params を渡す',
    `const id = z.object({ id: newRecordIdSchema('clients') }).strict();
     declare const request: { readonly params?: typeof id };
     keelPublicRoute({ method: 'get', path, request, response, handler });`,
    2322,
    "Types of property 'params' are incompatible",
  ],
  ...(
    [
      ['セグメントの途中から始まる', '/api/clients-{id}', 'id'],
      ['後ろに文字が続く', '/api/clients/{id}.json', 'id'],
      ['名前が空の', '/api/clients/{}', ''],
      ['名前に予約文字を含む', '/api/clients/{id?}', 'id?'],
    ] as const
  ).flatMap(([name, invalidPath, key]) =>
    (['keelPublicRoute({', "keelRoute({ access: ['admin'],"] as const).map(
      (call) =>
        [
          `${name}プレースホルダを path に書く（${call}）`,
          `${call} method: 'get', path: '${invalidPath}', request: { params: z.object({ '${key}': newRecordIdSchema('clients') }).strict() }, response, handler });`,
          2322,
          'path の {名前} は /{名前} 形式のセグメントで書いてください',
        ] as const,
    ),
  ),
  ...(['/api/clients/{id', '/api/clients/id}'] as const).map(
    (invalidPath) =>
      [
        `波括弧の片方がない path を書く（${invalidPath}）`,
        `keelPublicRoute({ method: 'get', path: '${invalidPath}', request: {}, response, handler });`,
        2322,
        'path の {名前} は /{名前} 形式のセグメントで書いてください',
      ] as const,
  ),
  [
    'path にないパラメータを params に書く',
    `keelPublicRoute({ method: 'get', path, request: { params: z.object({ id: newRecordIdSchema('clients') }).strict() }, response, handler });`,
    2322,
    'path の {名前} と params のキーを一致させてください',
  ],
  ...(
    [
      ['z.string()', 'z.string()'],
      ['z.string().min(1)', 'z.string().min(1)'],
      ['z.string().uuid()', 'z.string().uuid()'],
      ['optional の ID', "newRecordIdSchema('clients').optional()"],
      ['整数のクエリ用スキーマ', 'newIntegerQueryParamSchema({ min: 1 })'],
    ] as const
  ).map(
    ([name, schema]) =>
      [
        `パスパラメータに ID のスキーマか z.enum 以外を書く（${name}）`,
        `keelPublicRoute({ method: 'get', path: '/api/{status}/{id}', request: { params: z.object({ status: z.enum(['open']), id: ${schema} }).strict() }, response, handler });`,
        2322,
        'パスパラメータは newRecordIdSchema(テーブル名) か z.enum で検証してください',
      ] as const,
  ),
  [
    'オブジェクトでない query を書く',
    `keelPublicRoute({ method: 'get', path, request: { query: z.array(z.string()).readonly() }, response, handler });`,
    2322,
    '\'ZodReadonly<ZodArray<ZodString, "many">>\'',
  ],
  ...(
    [
      ['z.lazy', 'z.lazy(() => tags)'],
      ['z.intersection', 'z.intersection(tags, tags)'],
      ['optional と readonly の内側の z.lazy', 'z.lazy(() => tags).optional().readonly()'],
      ['nullable と default の内側の z.lazy', "z.lazy(() => tags).nullable().default(['a'])"],
      ['catch と brand の内側の z.lazy', "z.lazy(() => tags).catch(['a']).brand<'Tags'>()"],
      ['refine の内側の z.intersection', 'tags.and(tags).refine(() => true)'],
      ['型を変える transform の内側の z.lazy', 'z.lazy(() => tags).transform((xs) => xs.length)'],
      [
        '型を変える transform の内側の z.intersection',
        "tags.and(tags).transform((xs) => xs.join(','))",
      ],
      ['preprocess の内側の z.lazy', 'z.preprocess((value) => value, z.lazy(() => tags))'],
      ['pipe の入力側の z.lazy', 'z.lazy(() => tags).pipe(tags)'],
      ['union の選択肢の z.lazy', "z.union([z.literal('all'), z.lazy(() => tags)])"],
    ] as const
  ).map(
    ([name, schema]) =>
      [
        `配列かどうかを判定できないスキーマを query に書く（${name}）`,
        `const tags = z.array(z.string());
         keelPublicRoute({ method: 'get', path, request: { query: z.object({ q: z.string(), tag: ${schema} }).strict().readonly() }, response, handler });`,
        2322,
        'z.lazy と z.intersection は query に使えません',
      ] as const,
  ),
  ...(
    [
      [
        'query のユニオン',
        'declare const request: { readonly query: typeof plain | typeof hidden };',
      ],
      [
        'readonly 付きの query のユニオン',
        'declare const request: { readonly query: z.ZodReadonly<typeof plain | typeof hidden> };',
      ],
      [
        'request のユニオン',
        'declare const request: { readonly query: typeof plain } | { readonly query: typeof hidden };',
      ],
      ['省略可能な query', 'declare const request: { readonly query?: typeof hidden };'],
    ] as const
  ).map(
    ([name, declaration]) =>
      [
        `配列かどうかを判定できない項目を持つスキーマを渡す（${name}）`,
        `const plain = z.object({ q: z.string() }).strict();
         const hidden = z.object({ tag: z.lazy(() => z.array(z.string())) }).strict();
         ${declaration}
         keelPublicRoute({ method: 'get', path, request, response, handler });`,
        2322,
        "'query' are incompatible",
      ] as const,
  ),
  [
    '宣言していない入力を読む',
    `keelPublicRoute({ method: 'get', path, request: {}, response, handler: ({ input }) => okAsync({ ok: input.query !== undefined }) });`,
    2339,
    "'query' does not exist",
  ],
  [
    '/ で始まらない path',
    `keelPublicRoute({ method: 'get', path: 'api/x', request: {}, response, handler });`,
    2322,
    `'"api/x"'`,
  ],
  [
    '200 の応答にスキーマを書かない',
    `keelPublicRoute({ method: 'get', path, request: {}, response: { status: 200, description: 'ok' }, handler });`,
    2322,
    "'schema' is missing",
  ],
  [
    '204 の応答にスキーマを書く',
    `keelPublicRoute({ method: 'get', path, request: {}, response: { ...response, status: 204 }, handler: () => okAsync(undefined) });`,
    2322,
    "'KeelEmptyResponse'",
  ],
  [
    '204 の応答で値を返す',
    `keelPublicRoute({ method: 'get', path, request: {}, response: { status: 204, description: 'none' }, handler });`,
    2322,
    "'void'",
  ],
  [
    'access を書かない',
    `keelRoute({ method: 'get', path, request: {}, response, handler });`,
    2345,
    "'access' is missing",
  ],
  [
    'access に空の配列を書く',
    `keelRoute({ method: 'get', path, access: [], request: {}, response, handler });`,
    2322,
    "'[]'",
  ],
  [
    "access に 'public' を書く",
    `keelRoute({ method: 'get', path, access: 'public', request: {}, response, handler });`,
    2322,
    'KeelRouteAccess',
  ],
  [
    'ロールの必要な GET ルートで更新メソッドを宣言する',
    `keelRoute({ method: 'post', path, access: ['admin'], request: {}, response, handler });`,
    2322,
    `'"post"'`,
  ],
  [
    '存在しないロール名を登録する',
    `createKeelApp<Role>({ reportInternalError, routes: [keelRoute({ method: 'get', path, access: ['admni'], request: {}, response, handler })] });`,
    2322,
    '"admni"',
  ],
  [
    'access にないロールかどうかを handler で比べる',
    `keelRoute({ method: 'get', path, access: ['admin'], request: {}, response, handler: ({ ctx }) => okAsync({ ok: ctx.role === 'viewer' }) });`,
    2367,
    '\'"admin"\' and \'"viewer"\' have no overlap',
  ],
  [
    'ctx のままトランザクションの外で書き込む',
    `keelRoute({ method: 'get', path, access: ['admin'], request: {}, response, handler: ({ ctx }) => create(ctx) });`,
    2345,
    "'RwTxContext<Role>'",
  ],
  [
    '読み取り専用の入口だけを持つコンテナで書き込みトランザクションを張る',
    `keelRoute({ method: 'get', path, access: ['admin'], request: {}, response, handler: ({ ctx }) => readOnlyDb.readWriteTransaction(ctx, handler) });`,
    2339,
    "'readWriteTransaction' does not exist",
  ],
  [
    'ルートの定義を手で組み立てる',
    `const routes: readonly KeelRoute<Role>[] = [{ method: 'get', path, access: 'public', handler }];`,
    2353,
    "'method' does not exist in type 'KeelRoute<Role>'",
  ],
];

const readBuildConfig = (): ts.ParsedCommandLine => {
  const parsed = ts.getParsedCommandLineOfConfigFile(
    `${packageRoot}/tsconfig.build.json`,
    { emitDeclarationOnly: true },
    { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => undefined },
  );
  if (parsed === undefined) {
    throw new Error('tsconfig.build.json を読めませんでした');
  }
  return parsed;
};

const emitDeclarations = ({
  fileNames,
  options,
}: ts.ParsedCommandLine): ReadonlyMap<string, string> => {
  const declarations = new Map<string, string>();
  ts.createProgram(fileNames, options).emit(undefined, (fileName, text) => {
    declarations.set(fileName, text);
  });
  return declarations;
};

const listDiagnostics = (
  virtualFiles: ReadonlyMap<string, string>,
  options: ts.CompilerOptions,
): readonly ts.Diagnostic[] => {
  const host = ts.createCompilerHost(options);
  return ts.getPreEmitDiagnostics(
    ts.createProgram(
      [...virtualFiles.keys()].filter((fileName) => fileName.startsWith(snippetDirectory)),
      options,
      {
        ...host,
        fileExists: (fileName) => virtualFiles.has(fileName) || host.fileExists(fileName),
        readFile: (fileName) => virtualFiles.get(fileName) ?? host.readFile(fileName),
        directoryExists: undefined,
        getSourceFile: (fileName, languageVersion) => {
          const text = virtualFiles.get(fileName);
          return text === undefined
            ? host.getSourceFile(fileName, languageVersion)
            : ts.createSourceFile(fileName, text, languageVersion);
        },
      },
    ),
  );
};

const EXACT_OPTIONAL_VALID = 'どちらの候補も path と一致する request のユニオン';
const EXACT_OPTIONAL_MISUSE = '片方の候補だけが params を持つ request のユニオン';

const EXACT_OPTIONAL_SNIPPETS: Readonly<Record<string, string>> = {
  [EXACT_OPTIONAL_VALID]: `
    const params = z.object({ id: newRecordIdSchema('clients') }).strict();
    declare const cond: boolean;
    const request = cond ? { params } : { params, query: z.object({ q: z.string() }).strict() };
    keelPublicRoute({ method: 'get', path: '/api/clients/{id}', request, response, handler });`,
  [EXACT_OPTIONAL_MISUSE]: `
    const params = z.object({ id: newRecordIdSchema('clients') }).strict();
    declare const cond: boolean;
    const request = cond ? { params } : {};
    keelPublicRoute({ method: 'get', path: '/api/clients/{id}', request, response, handler });`,
};

const compileSnippets = (
  snippets: readonly (readonly [string, string])[],
  declarations: ReadonlyMap<string, string>,
  options: ts.CompilerOptions,
): ReadonlyMap<string, readonly string[]> => {
  const diagnostics = listDiagnostics(
    new Map([
      ...declarations,
      ...snippets.map(([, code], index): readonly [string, string] => [
        snippetPath(`case-${index}`),
        `${PRELUDE}${code}\n`,
      ]),
    ]),
    { ...options, rootDir: packageRoot, noEmit: true, emitDeclarationOnly: false },
  );
  return new Map(
    snippets.map(([name], index) => [
      name,
      diagnostics
        .filter(({ file }) => file === undefined || file.fileName === snippetPath(`case-${index}`))
        .map(
          ({ code, messageText }) =>
            `TS${code}: ${ts.flattenDiagnosticMessageText(messageText, ' ')}`,
        ),
    ]),
  );
};

describe('公開した型定義（.d.ts）を使う側での、ルート定義の誤用', () => {
  const messages = new Map<string, readonly string[]>();

  beforeAll(() => {
    const config = readBuildConfig();
    const declarations = emitDeclarations(config);
    const compiled = [
      ...compileSnippets(
        [
          ...Object.entries(VALID),
          ...MISUSES.map(([name, code]): readonly [string, string] => [name, code]),
        ],
        declarations,
        config.options,
      ),
      ...compileSnippets(Object.entries(EXACT_OPTIONAL_SNIPPETS), declarations, {
        ...config.options,
        exactOptionalPropertyTypes: true,
      }),
    ];
    for (const [name, found] of compiled) {
      messages.set(name, found);
    }
  }, COMPILE_TIMEOUT_MS);

  it.each(Object.keys(VALID))('正しい使い方はコンパイルできる: %s', (name) => {
    expect(messages.get(name)).toEqual([]);
  });

  it.each(MISUSES)('コンパイルエラーになる: %s', (name, _code, errorCode, expected) => {
    expect(messages.get(name)).toEqual([expect.stringMatching(`^TS${errorCode}: `)]);
    expect(messages.get(name)?.[0]).toContain(expected);
  });

  it('exactOptionalPropertyTypes を有効にしても、request のユニオンの全候補を path と照合する', () => {
    expect(messages.get(EXACT_OPTIONAL_VALID)).toEqual([]);
    expect(messages.get(EXACT_OPTIONAL_MISUSE)).toEqual([expect.stringMatching('^TS2322: ')]);
    expect(messages.get(EXACT_OPTIONAL_MISUSE)?.[0]).toContain(
      'path の {名前} と params のキーを一致させてください',
    );
  });
});
