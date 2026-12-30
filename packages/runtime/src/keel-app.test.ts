import { once } from 'node:events';
import { err, errAsync, ok, okAsync } from 'neverthrow';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import { z as foreignZod } from '../node_modules/zod/index.cjs';
import { type AuthContext, TenantIdSchema, UserIdSchema } from './auth-context.type.ts';
import {
  newInternalError,
  newPermissionDeniedError,
  newUnauthenticatedError,
  newUnavailableError,
} from './errors.ts';
import type { AppError, InvalidArgumentError } from './errors.type.ts';
import type { InternalErrorReport, InternalErrorReporter } from './http.type.ts';
import { ApiErrorResponseSchema } from './http-error.type.ts';
import {
  createMemoryIdempotencyStore,
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENCY_REPLAYED_HEADER,
} from './idempotency.ts';
import { IdempotencyKeySchema, IdempotencyLeaseDurationMsSchema } from './idempotency.type.ts';
import {
  createKeelApp,
  extractOpenApiEndpoints,
  keelErrorResponses,
  renderOpenApiDocument,
} from './keel-app.ts';
import type { CreateKeelAppOptions, KeelHttpApp } from './keel-app.type.ts';
import { keelMutationRoute, keelPublicRoute, keelRoute } from './keel-route.ts';
import { KEEL_ROUTE, type KeelRoute, type KeelRoutePath } from './keel-route.type.ts';
import { newRecordIdSchema } from './record-id.ts';
import { createFakeKeelDatabase } from './testing.ts';

type Role = 'admin' | 'viewer';

const DOC_CONFIG = { openapi: '3.0.0', info: { version: '0.1.0', title: 'keel app test' } };

const now = () => new Date('2026-01-01T00:00:00.000Z');

const newOptions = (
  options: Partial<CreateKeelAppOptions<Role>> = {},
): CreateKeelAppOptions<Role> => ({
  routes: [],
  authenticate: () => null,
  db: createFakeKeelDatabase({ now }),
  idempotencyStore: createMemoryIdempotencyStore({
    leaseDurationMs: IdempotencyLeaseDurationMsSchema.parse(600_000),
    now,
  }),
  reportInternalError: () => undefined,
  ...options,
});

const newApp = (options?: Partial<CreateKeelAppOptions<Role>>): KeelHttpApp =>
  createKeelApp<Role>(newOptions(options))._unsafeUnwrap();

const send = async (app: KeelHttpApp, path: string, init?: RequestInit): Promise<Response> =>
  app.fetch(new Request(`http://localhost${path}`, init));

const readError = async (response: Response) =>
  ApiErrorResponseSchema.parse(await response.json()).error;

const newAuth = (role: Role = 'admin'): AuthContext<Role> => ({
  tenantId: TenantIdSchema.parse('tenant-a'),
  userId: UserIdSchema.parse('user-1'),
  role,
});

type TestRequest = { readonly params?: z.AnyZodObject; readonly query?: z.AnyZodObject };

const newRequest = (path: KeelRoutePath): TestRequest =>
  path.includes('{id}') ? { params: z.object({ id: z.enum(['1', 'new', 'x']) }).strict() } : {};

const newPublicRoute = (
  path: KeelRoutePath,
  {
    handler = () => okAsync(undefined),
    request = newRequest(path),
  }: {
    readonly handler?: () => ReturnType<typeof okAsync<undefined, AppError>>;
    readonly request?: TestRequest;
  } = {},
): KeelRoute<never> =>
  keelPublicRoute({
    method: 'get',
    path,
    request,
    response: { status: 204, description: 'none' },
    handler,
  });

const newNamedRoute = (path: KeelRoutePath, name: string): KeelRoute<never> =>
  keelPublicRoute({
    method: 'get',
    path,
    request: newRequest(path),
    response: { status: 200, description: 'name', schema: z.object({ name: z.string() }) },
    handler: () => okAsync({ name }),
  });

const sessionRoute = keelRoute({
  method: 'get',
  path: '/api/session',
  access: ['admin', 'viewer'],
  request: {},
  response: {
    status: 200,
    description: 'session',
    schema: z.object({ tenantId: z.string(), userId: z.string(), role: z.string() }),
  },
  handler: ({ ctx }) => okAsync({ tenantId: ctx.tenantId, userId: ctx.userId, role: ctx.role }),
});

const newCrashRoute = (cause: unknown): KeelRoute<never> =>
  newPublicRoute('/api/crash', {
    handler: () => {
      throw cause;
    },
  });

describe('createKeelApp', () => {
  it('fetch だけを持つ、書き換えられないアプリを返す', async () => {
    const app = newApp({ routes: [newPublicRoute('/api/health')] });

    expect(Object.keys(app)).toEqual(['fetch']);
    expect(Object.isFrozen(app)).toBe(true);
    expect((await send(app, '/api/health')).status).toBe(204);
  });

  it('未定義のパスは 404 の ApiErrorResponse を返す', async () => {
    const response = await send(newApp(), '/missing');

    expect(response.status).toBe(404);
    expect(await readError(response)).toEqual({
      code: 'NOT_FOUND',
      message: '対象データが見つかりません',
      fieldErrors: [],
      retryable: false,
    });
  });

  it('要る依存と認証関数を、型で必須にする', () => {
    expectTypeOf<Parameters<typeof createKeelApp<Role>>>().toEqualTypeOf<
      [options: CreateKeelAppOptions<Role>]
    >();
    expectTypeOf<Omit<CreateKeelAppOptions<Role>, 'authenticate'>>().not.toExtend<
      CreateKeelAppOptions<Role>
    >();
    expectTypeOf<Omit<CreateKeelAppOptions<Role>, 'db'>>().not.toExtend<
      CreateKeelAppOptions<Role>
    >();
    expectTypeOf<Omit<CreateKeelAppOptions<Role>, 'idempotencyStore'>>().not.toExtend<
      CreateKeelAppOptions<Role>
    >();
    expectTypeOf<() => Response>().not.toExtend<CreateKeelAppOptions<Role>['authenticate']>();
  });
});

describe('authenticate', () => {
  it.each<readonly [string, CreateKeelAppOptions<Role>['authenticate']]>([
    ['値', () => newAuth()],
    ['Promise', async () => newAuth()],
    ['Result', () => ok(newAuth())],
    ['ResultAsync', () => okAsync(newAuth())],
  ])('%s で返した認証コンテキストを、保護ルートに渡す', async (_name, authenticate) => {
    const response = await send(newApp({ routes: [sessionRoute], authenticate }), '/api/session');

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(newAuth());
  });

  it.each<readonly [string, CreateKeelAppOptions<Role>['authenticate']]>([
    ['null', () => null],
    ['null の Promise', async () => null],
    ['null の Result', () => ok(null)],
    ['null の ResultAsync', () => okAsync(null)],
    ['エラーの Result', () => err(newUnauthenticatedError('SECRET_REASON'))],
    ['エラーの ResultAsync', () => errAsync(newUnauthenticatedError('SECRET_REASON'))],
  ])('%s なら、公開ルートは通し、保護ルートは標準の 401 にする', async (_name, authenticate) => {
    const reports: InternalErrorReport[] = [];
    const app = newApp({
      routes: [sessionRoute, newPublicRoute('/api/health')],
      authenticate,
      reportInternalError: (report) => {
        reports.push(report);
      },
    });

    const denied = await send(app, '/api/session');

    expect((await send(app, '/api/health')).status).toBe(204);
    expect(denied.status).toBe(401);
    expect(await readError(denied)).toEqual({
      code: 'UNAUTHENTICATED',
      message: '認証が必要です',
      fieldErrors: [],
      retryable: false,
    });
    expect(reports).toEqual([]);
  });

  it.each<readonly [string, (cause: Error) => CreateKeelAppOptions<Role>['authenticate']]>([
    [
      '例外を投げた',
      (cause) => () => {
        throw cause;
      },
    ],
    [
      'Promise が失敗した',
      (cause) => () =>
        Promise.resolve().then(() => {
          throw cause;
        }),
    ],
  ])('%s ら、handler を呼ばずに 500 にして原因を報告する', async (_name, newAuthenticate) => {
    const cause = new Error('SECRET_AUTH');
    const reports: InternalErrorReport[] = [];
    const app = newApp({
      routes: [sessionRoute],
      authenticate: newAuthenticate(cause),
      reportInternalError: (report) => {
        reports.push(report);
      },
    });

    const response = await send(app, '/api/session');

    expect(response.status).toBe(500);
    expect((await readError(response)).code).toBe('INTERNAL');
    expect(reports).toEqual([{ cause, method: 'GET', path: '/api/session', auth: null }]);
  });

  it('型を無視して Response を返しても、その応答は使わずに 500 にする', async () => {
    const options = newOptions({ routes: [sessionRoute] });
    Reflect.set(options, 'authenticate', () => new Response('SECRET', { status: 200 }));

    const response = await send(createKeelApp(options)._unsafeUnwrap(), '/api/session');

    expect(response.status).toBe(500);
    expect((await readError(response)).code).toBe('INTERNAL');
  });

  it('本文を読む認証関数でも、handler は同じ本文を受け取る', async () => {
    const received: string[] = [];
    const app = newApp({
      routes: [
        keelMutationRoute({
          method: 'post',
          path: '/api/items',
          access: ['admin'],
          request: { body: z.object({ name: z.string() }).strict() },
          response: { status: 204, description: 'none' },
          handler: ({ input }) => {
            received.push(input.body.name);
            return okAsync(undefined);
          },
        }),
      ],
      authenticate: async (request) => {
        received.push(await request.text());
        return newAuth();
      },
    });

    const response = await send(app, '/api/items', {
      method: 'POST',
      headers: { 'content-type': 'application/json', [IDEMPOTENCY_KEY_HEADER]: 'body-key' },
      body: '{"name":"a"}',
    });

    expect(response.status).toBe(204);
    expect(received).toEqual(['{"name":"a"}', 'a']);
  });
});

describe('ルートに渡した設定の、後からの書き換え', () => {
  it('ロールの配列と応答を書き換えても、認可と応答の検証は変わらない', async () => {
    const access: [Role, ...Role[]] = ['admin'];
    const response = { status: 200 as const, description: 'ok', schema: z.object({}).strict() };
    const config = { path: '/api/a', request: {}, response } as const;
    const handler = () => okAsync({ secret: 1 });
    const routes = [
      keelRoute({ ...config, method: 'get', access, handler }),
      keelMutationRoute({ ...config, method: 'post', access, handler }),
      keelPublicRoute({ ...config, method: 'get', path: '/api/b', handler }),
    ];
    access.push('viewer');
    Reflect.set(response, 'schema', z.unknown());
    const requestStatuses = async (role: Role): Promise<readonly number[]> => {
      const app = newApp({ routes, authenticate: () => newAuth(role) });
      const responses = await Promise.all([
        send(app, '/api/a'),
        send(app, '/api/a', { method: 'POST', headers: { [IDEMPOTENCY_KEY_HEADER]: 'key-1' } }),
        send(app, '/api/b'),
      ]);
      return responses.map(({ status }) => status);
    };

    expect(await requestStatuses('viewer')).toEqual([403, 403, 500]);
    expect(await requestStatuses('admin')).toEqual([500, 500, 500]);
  });
});

describe('起動時のルート検査', () => {
  const { [KEEL_ROUTE]: definition } = newPublicRoute('/api/a/{id}');
  const HEADER = 'ルートの定義に問題があります:';

  const readStartError = (routes: readonly KeelRoute<Role>[]) =>
    createKeelApp<Role>(newOptions({ routes })).mapErr((error: InvalidArgumentError) =>
      error.message.split('\n'),
    );

  it.each<readonly [string, readonly KeelRoute<Role>[], readonly string[]]>([
    [
      '複製して run を差し替えたルート',
      [{ [KEEL_ROUTE]: { ...definition, run: () => okAsync({ kind: 'empty', status: 204 }) } }],
      [
        '- GET /api/a/{id}: keelRoute・keelPublicRoute が作った定義ではありません。ルートを複製・変更せず、keelRoute か keelPublicRoute で定義し直してください',
      ],
    ],
    [
      '公開ルートと保護ルートの重複',
      [newPublicRoute('/api/session'), sessionRoute],
      [
        '- GET /api/session: 先に登録した GET /api/session と重複しています。どちらかを消すか、メソッドかパスを変えてください',
      ],
    ],
    [
      '* と :名前 を含むパス',
      [newPublicRoute('/api/*'), newPublicRoute('/api/:id')],
      [
        "- GET /api/*: path の '*' は書けない形です。path は、固定の文字列か {名前} だけを '/' で区切って書いてください（:名前・*・{名前}.csv は使えません）",
        "- GET /api/:id: path の ':id' は書けない形です。path は、固定の文字列か {名前} だけを '/' で区切って書いてください（:名前・*・{名前}.csv は使えません）",
      ],
    ],
    [
      '交差する重なり',
      [newPublicRoute('/a/{id}/b'), newPublicRoute('/a/new/{id}')],
      [
        '- GET /a/new/{id}: GET /a/new/b への要求が、先に登録した GET /a/{id}/b にも届きます。どちらを優先するか決められないので、パスを変えてください',
      ],
    ],
    [
      '交差する重なり（逆順）',
      [newPublicRoute('/a/new/{id}'), newPublicRoute('/a/{id}/b')],
      [
        '- GET /a/{id}/b: GET /a/new/b への要求が、先に登録した GET /a/new/{id} にも届きます。どちらを優先するか決められないので、パスを変えてください',
      ],
    ],
  ])('%s があれば、起動せずに問題を返す', (_name, routes, issues) => {
    expect(readStartError(routes)).toEqual(err([HEADER, ...issues]));
  });

  it('全ルートの全部の問題を、書いた順に 1 つのエラーへ並べる', () => {
    const query = z.object({ q: z.lazy(() => z.string()) }).strict();

    expect(
      readStartError([
        newPublicRoute('/api/a/{id}', { request: { query } }),
        newPublicRoute('/api/ok'),
        newPublicRoute('/api/b/{x}', { request: {} }),
      ]),
    ).toEqual(
      err([
        HEADER,
        '- GET /api/a/{id}: path の {id} が params にありません。path の {名前} と params のキーを一致させてください',
        '- GET /api/a/{id}: query の q は、配列かどうかを判定できない ZodLazy を含みます。z.lazy と z.intersection を使わずに書いてください',
        '- GET /api/b/{x}: path の {x} が params にありません。path の {名前} と params のキーを一致させてください',
      ]),
    );
  });

  it('query の項目が未拡張の別インスタンス Zod なら、起動時に InvalidArgument を返す', () => {
    expect(foreignZod.string()).not.toBeInstanceOf(z.ZodType);
    const route = keelPublicRoute({
      method: 'get',
      path: '/api/search',
      request: {
        query: foreignZod.object({ q: foreignZod.string().optional() }).strict(),
      },
      response: { status: 204, description: 'none' },
      handler: () => okAsync(undefined),
    });

    expect(
      createKeelApp<Role>(newOptions({ routes: [route] })).mapErr(({ kind, message }) => ({
        kind,
        lines: message.split('\n'),
      })),
    ).toEqual(
      err({
        kind: 'InvalidArgument',
        lines: [
          HEADER,
          '- GET /api/search: query の q は @keel/runtime と別の zod から作られているため（zod が 2 つ読み込まれているため）、.openapi() がなく OpenAPI の文書を作れません。params・query のスキーマを @hono/zod-openapi の z で作るか、アプリと @keel/runtime が同じ zod を読み込むようにそろえてください',
        ],
      }),
    );
  });

  it('params の z.enum が未拡張の別インスタンス Zod なら、起動時に InvalidArgument を返す', () => {
    const route = keelPublicRoute({
      method: 'get',
      path: '/api/items/{status}',
      request: {
        params: foreignZod.object({ status: foreignZod.enum(['open', 'closed']) }).strict(),
      },
      response: { status: 204, description: 'none' },
      handler: () => okAsync(undefined),
    });

    expect(
      createKeelApp<Role>(newOptions({ routes: [route] })).mapErr(({ kind, message }) => ({
        kind,
        lines: message.split('\n'),
      })),
    ).toEqual(
      err({
        kind: 'InvalidArgument',
        lines: [
          HEADER,
          '- GET /api/items/{status}: params の status は @keel/runtime と別の zod から作られているため（zod が 2 つ読み込まれているため）、.openapi() がなく OpenAPI の文書を作れません。params・query のスキーマを @hono/zod-openapi の z で作るか、アプリと @keel/runtime が同じ zod を読み込むようにそろえてください',
        ],
      }),
    );
  });

  it('未拡張の別インスタンス Zod を使うルートが複数あれば、全件を 1 つのエラーに並べる', () => {
    const routes: readonly KeelRoute<Role>[] = [
      keelPublicRoute({
        method: 'get',
        path: '/api/search',
        request: {
          query: foreignZod.object({ q: foreignZod.string().optional() }).strict(),
        },
        response: { status: 204, description: 'none' },
        handler: () => okAsync(undefined),
      }),
      keelPublicRoute({
        method: 'get',
        path: '/api/items/{status}',
        request: {
          params: foreignZod.object({ status: foreignZod.enum(['open', 'closed']) }).strict(),
        },
        response: { status: 204, description: 'none' },
        handler: () => okAsync(undefined),
      }),
    ];

    expect(readStartError(routes)).toEqual(
      err([
        HEADER,
        '- GET /api/search: query の q は @keel/runtime と別の zod から作られているため（zod が 2 つ読み込まれているため）、.openapi() がなく OpenAPI の文書を作れません。params・query のスキーマを @hono/zod-openapi の z で作るか、アプリと @keel/runtime が同じ zod を読み込むようにそろえてください',
        '- GET /api/items/{status}: params の status は @keel/runtime と別の zod から作られているため（zod が 2 つ読み込まれているため）、.openapi() がなく OpenAPI の文書を作れません。params・query のスキーマを @hono/zod-openapi の z で作るか、アプリと @keel/runtime が同じ zod を読み込むようにそろえてください',
      ]),
    );
  });

  it('同じ zod インスタンスの params・query は起動と OpenAPI 生成のどちらも通る', () => {
    const route = keelPublicRoute({
      method: 'get',
      path: '/api/items/{status}',
      request: {
        params: z.object({ status: z.enum(['open', 'closed']) }).strict(),
        query: z.object({ q: z.string().optional() }).strict(),
      },
      response: { status: 204, description: 'none' },
      handler: () => okAsync(undefined),
    });

    const rendered = createKeelApp<Role>(newOptions({ routes: [route] })).andThen((app) =>
      renderOpenApiDocument(app, DOC_CONFIG),
    );

    expect(
      rendered.map((json) => JSON.parse(json).paths['/api/items/{status}'].get.parameters),
    ).toEqual(
      ok([
        expect.objectContaining({ name: 'status', in: 'path', required: true }),
        expect.objectContaining({ name: 'q', in: 'query', required: false }),
      ]),
    );
  });

  it('未拡張の別インスタンス Zod を body と response だけに渡すルートは起動と OpenAPI 生成を通る', () => {
    const route = keelMutationRoute({
      method: 'post',
      path: '/api/items',
      access: ['admin'],
      request: {
        body: foreignZod.object({ name: foreignZod.string().min(1) }).strict(),
      },
      response: {
        status: 201,
        description: 'created',
        schema: foreignZod.object({ name: foreignZod.string() }).strict(),
      },
      handler: ({ input }) => okAsync({ name: input.body.name }),
    });

    const rendered = createKeelApp<Role>(newOptions({ routes: [route] })).andThen((app) =>
      renderOpenApiDocument(app, DOC_CONFIG),
    );

    expect(rendered.map((json) => JSON.parse(json).paths['/api/items'].post)).toEqual(
      ok(
        expect.objectContaining({
          requestBody: expect.objectContaining({
            required: true,
            content: {
              'application/json': { schema: expect.objectContaining({ type: 'object' }) },
            },
          }),
          responses: expect.objectContaining({
            201: expect.objectContaining({
              description: 'created',
              content: {
                'application/json': { schema: expect.objectContaining({ type: 'object' }) },
              },
            }),
          }),
        }),
      ),
    );
  });

  it('params の外枠だけが未拡張の別インスタンス Zod で中身が newRecordIdSchema なら通る', () => {
    const route = keelPublicRoute({
      method: 'get',
      path: '/api/clients/{id}',
      request: {
        params: foreignZod.object({ id: newRecordIdSchema('clients') }).strict(),
      },
      response: { status: 204, description: 'none' },
      handler: () => okAsync(undefined),
    });

    const rendered = createKeelApp<Role>(newOptions({ routes: [route] })).andThen((app) =>
      renderOpenApiDocument(app, DOC_CONFIG),
    );

    expect(
      rendered.map((json) => JSON.parse(json).paths['/api/clients/{id}'].get.parameters),
    ).toEqual(
      ok([
        expect.objectContaining({
          name: 'id',
          in: 'path',
          required: true,
          schema: expect.objectContaining({ format: 'uuid' }),
        }),
      ]),
    );
  });

  it.each<readonly [string, unknown]>([
    ['空オブジェクト', {}],
    ['shape だけのオブジェクト', { shape: { q: z.string() } }],
  ])(
    '複製した定義の query が Zod の object でない（%s）ときも例外を投げず InvalidArgument を返す',
    (_name, query) => {
      const request = { ...definition.request };
      Reflect.set(request, 'query', query);
      const forged: KeelRoute<Role> = { [KEEL_ROUTE]: { ...definition, request } };

      expect(
        createKeelApp<Role>(newOptions({ routes: [forged] })).mapErr(({ kind, message }) => ({
          kind,
          lines: message.split('\n'),
        })),
      ).toEqual(
        err({
          kind: 'InvalidArgument',
          lines: [
            HEADER,
            '- GET /api/a/{id}: keelRoute・keelPublicRoute が作った定義ではありません。ルートを複製・変更せず、keelRoute か keelPublicRoute で定義し直してください',
          ],
        }),
      );
    },
  );
});

describe('登録順によらないルーティング', () => {
  const readNames = async (
    routes: readonly KeelRoute<never>[],
    paths: readonly string[],
  ): Promise<readonly unknown[]> => {
    const app = newApp({ routes });
    return Promise.all(
      paths.map(async (path) => {
        const response = await send(app, path);
        return response.status === 200 ? await response.json() : response.status;
      }),
    );
  };

  it.each<readonly [string, readonly KeelRoute<never>[], readonly (readonly [string, unknown])[]]>([
    [
      '固定の文字列とパラメータ',
      [newNamedRoute('/a/{id}', 'item'), newNamedRoute('/a/new', 'new')],
      [
        ['/a/new', { name: 'new' }],
        ['/a/x', { name: 'item' }],
      ],
    ],
    [
      '3 段の具体性',
      [
        newNamedRoute('/a/{id}/c', 'middle'),
        newNamedRoute('/a/new/c', 'fixed'),
        newNamedRoute('/b/{id}/c', 'other'),
      ],
      [
        ['/a/new/c', { name: 'fixed' }],
        ['/a/x/c', { name: 'middle' }],
        ['/b/new/c', { name: 'other' }],
      ],
    ],
    [
      '空のセグメント',
      [
        newNamedRoute('/{id}', 'root-item'),
        newNamedRoute('/', 'root'),
        newNamedRoute('/a/{id}', 'item'),
        newNamedRoute('/a/', 'slash'),
        newNamedRoute('/{id}/', 'item-slash'),
      ],
      [
        ['/', { name: 'root' }],
        ['/x', { name: 'root-item' }],
        ['/a/', { name: 'slash' }],
        ['/a/x', { name: 'item' }],
        ['/x/', { name: 'item-slash' }],
        ['/b/', 400],
        ['/a//', 404],
      ],
    ],
  ])('%s は、どちらの順で書いても同じルートに届く', async (_name, routes, expected) => {
    const paths = expected.map(([path]) => path);
    const replies = expected.map(([, reply]) => reply);

    expect(await readNames(routes, paths)).toEqual(replies);
    expect(await readNames(routes.toReversed(), paths)).toEqual(replies);
  });
});

describe('reportInternalError', () => {
  const newReportingApp = (
    routes: readonly KeelRoute<Role>[],
    options: Partial<CreateKeelAppOptions<Role>> = {},
  ) => {
    const reports: InternalErrorReport[] = [];
    const app = newApp({
      routes,
      reportInternalError: (report) => {
        reports.push(report);
      },
      ...options,
    });
    return { app, reports };
  };

  it('handler の例外を、クエリを含まないパスとともに 1 回報告し、応答には漏らさない', async () => {
    const cause = new Error('SECRET_CRASH');
    const { app, reports } = newReportingApp([newCrashRoute(cause)]);

    const response = await send(app, '/api/crash?token=SECRET_QUERY');
    const text = await response.text();

    expect(response.status).toBe(500);
    expect(text).not.toContain('SECRET');
    expect(ApiErrorResponseSchema.parse(JSON.parse(text)).error).toEqual({
      code: 'INTERNAL',
      message: 'サーバーエラーが発生しました',
      fieldErrors: [],
      retryable: false,
    });
    expect(reports).toEqual([{ cause, method: 'GET', path: '/api/crash', auth: null }]);
    expect(reports[0]?.cause).toBe(cause);
  });

  it('保護ルートが返した内部エラーは、認証コンテキストとともに報告する', async () => {
    const cause = new Error('SECRET_CAUSE');
    const { app, reports } = newReportingApp(
      [
        keelRoute({
          method: 'get',
          path: '/api/internal',
          access: ['admin'],
          request: {},
          response: { status: 204, description: 'none' },
          handler: () => errAsync(newInternalError(cause)),
        }),
      ],
      { authenticate: () => newAuth() },
    );

    expect((await send(app, '/api/internal')).status).toBe(500);
    expect(reports).toEqual([{ cause, method: 'GET', path: '/api/internal', auth: newAuth() }]);
  });

  it('想定内のエラーは報告しない', async () => {
    const { app, reports } = newReportingApp([
      newPublicRoute('/api/unavailable', { handler: () => errAsync(newUnavailableError()) }),
      newPublicRoute('/api/denied', { handler: () => errAsync(newPermissionDeniedError()) }),
      newPublicRoute('/api/a/{id}'),
    ]);

    const statuses = await Promise.all(
      ['/api/unavailable', '/api/denied', '/api/a/bad', '/missing'].map(
        async (path) => (await send(app, path)).status,
      ),
    );

    expect(statuses).toEqual([503, 403, 400, 404]);
    expect(reports).toEqual([]);
  });

  it.each<readonly [string, InternalErrorReporter]>([
    [
      '同期的に例外を投げる',
      () => {
        throw new Error('SECRET_REPORTER_FAILURE');
      },
    ],
    [
      '非同期に失敗する',
      () =>
        Promise.resolve().then(() => {
          throw new Error('SECRET_REPORTER_FAILURE');
        }),
    ],
  ])('報告の関数が%sときも 500 を返し、失敗をプロセス警告に残す', async (_name, reporter) => {
    const warning = once(process, 'warning');
    const app = newApp({
      routes: [newCrashRoute(new Error('SECRET_CRASH'))],
      reportInternalError: reporter,
    });

    const response = await send(app, '/api/crash');

    expect(response.status).toBe(500);
    expect((await readError(response)).code).toBe('INTERNAL');
    expect(await warning).toEqual([
      expect.objectContaining({
        code: 'KEEL_INTERNAL_ERROR_REPORT_FAILED',
        detail: expect.stringContaining('SECRET_REPORTER_FAILURE'),
      }),
    ]);
  });

  it('報告の関数が完了しなくても 500 を返す', async () => {
    const app = newApp({
      routes: [newCrashRoute(new Error('SECRET_CRASH'))],
      reportInternalError: () => new Promise<void>(() => undefined),
    });

    expect((await send(app, '/api/crash')).status).toBe(500);
  });
});

describe('Cache-Control: no-store', () => {
  const expectNoStore = (response: Response, status: number): void => {
    expect({
      status: response.status,
      cacheControl: response.headers.get('cache-control'),
      pragma: response.headers.get('pragma'),
      expires: response.headers.get('expires'),
      vary: response.headers.get('vary'),
    }).toEqual({ status, cacheControl: 'no-store', pragma: null, expires: null, vary: null });
  };

  it('成功・HEAD・本文なし・400・401・403・404・500 のすべてに付ける', async () => {
    const app = newApp({
      routes: [
        newNamedRoute('/api/name', 'keel'),
        newPublicRoute('/api/a/{id}'),
        newCrashRoute(new Error('SECRET_CRASH')),
        sessionRoute,
        keelRoute({
          method: 'get',
          path: '/api/admin',
          access: ['admin'],
          request: {},
          response: { status: 204, description: 'none' },
          handler: () => okAsync(undefined),
        }),
      ],
      authenticate: (request) =>
        request.headers.get('x-role') === 'viewer' ? newAuth('viewer') : null,
    });
    const head = await send(app, '/api/name', { method: 'HEAD' });

    expectNoStore(await send(app, '/api/name'), 200);
    expectNoStore(head, 200);
    expect(await head.text()).toBe('');
    expectNoStore(await send(app, '/api/a/1'), 204);
    expectNoStore(await send(app, '/api/a/bad'), 400);
    expectNoStore(await send(app, '/api/session'), 401);
    expectNoStore(await send(app, '/api/admin', { headers: { 'x-role': 'viewer' } }), 403);
    expectNoStore(await send(app, '/missing'), 404);
    expectNoStore(await send(app, '/api/crash'), 500);
    expectNoStore(await send(app, '/api/a/1%2F2'), 400);
  });

  it('更新系の初回・再送・内容の不一致・キーなしのすべてに付ける', async () => {
    const app = newApp({
      routes: [
        keelMutationRoute({
          method: 'post',
          path: '/api/items',
          access: ['admin'],
          request: { body: z.object({ name: z.string() }).strict() },
          response: {
            status: 201,
            description: 'created',
            schema: z.object({ name: z.string() }).strict(),
          },
          handler: ({ input }) => okAsync({ name: input.body.name }),
        }),
      ],
      authenticate: () => newAuth(),
    });
    const post = (name: string, key?: string) =>
      send(app, '/api/items', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(key === undefined ? {} : { [IDEMPOTENCY_KEY_HEADER]: key }),
        },
        body: JSON.stringify({ name }),
      });

    const first = await post('Acme', 'key-1');
    const replay = await post('Acme', 'key-1');

    expectNoStore(first, 201);
    expect(first.headers.get(IDEMPOTENCY_REPLAYED_HEADER)).toBeNull();
    expectNoStore(replay, 201);
    expect(replay.headers.get(IDEMPOTENCY_REPLAYED_HEADER)).toBe('true');
    expect(replay.headers.get('content-type')).toBe('application/json; charset=UTF-8');
    expect(await replay.json()).toEqual({ name: 'Acme' });
    expectNoStore(await post('Other', 'key-1'), 400);
    expectNoStore(await post('Acme'), 400);
  });
});

describe('リクエストパスの正規表記', () => {
  const INVALID_PATH = {
    code: 'INVALID_ARGUMENT',
    message: 'リクエストパスの形式が不正です',
    fieldErrors: [],
    retryable: false,
  };

  const newItemsApp = () => {
    const calls: string[] = [];
    const reports: InternalErrorReport[] = [];
    const app = newApp({
      routes: [
        keelMutationRoute({
          method: 'patch',
          path: '/api/items/{id}',
          access: ['admin'],
          request: { params: z.object({ id: z.enum(['1', 'あ', '%2F']) }).strict() },
          response: {
            status: 200,
            description: 'id',
            schema: z.object({ id: z.string() }).strict(),
          },
          handler: ({ input }) => {
            calls.push(input.params.id);
            return okAsync({ id: input.params.id });
          },
        }),
      ],
      authenticate: () => {
        calls.push('authenticate');
        return newAuth();
      },
      reportInternalError: (report) => {
        reports.push(report);
      },
    });
    const patch = (path: string, key = 'key') =>
      send(app, path, { method: 'PATCH', headers: { [IDEMPOTENCY_KEY_HEADER]: key } });
    return { patch, calls, reports };
  };

  it.each([
    'a%3Ab',
    '1%2F2',
    '1%2f2',
    'a%3Fb',
    '%',
    '%2',
    '%zz',
    '%E3%81',
    'a%00b',
    'a%0Ab',
    '%25%2F',
    '%%25',
    'secret-path-token%2F1',
  ])(
    '%s を含むパスは、認証より前に 400 で拒否し、送られてきたパスを応答に含めない',
    async (segment) => {
      const { patch, calls, reports } = newItemsApp();

      const matched = await patch(`/api/items/${segment}`);
      const missing = await patch(`/api/unknown/${segment}`);

      expect(matched.status).toBe(400);
      expect(await readError(matched)).toEqual(INVALID_PATH);
      expect(missing.status).toBe(400);
      expect(await readError(missing)).toEqual(INVALID_PATH);
      expect(calls).toEqual([]);
      expect(reports).toEqual([]);
    },
  );

  it.each([
    ['/api/items/%31', '1'],
    ['/api/%69tems/1', '1'],
    ['/api/items/%E3%81%82', 'あ'],
    ['/api/items/%e3%81%82', 'あ'],
    ['/api/items/%252F', '%2F'],
    ['/api/items/1?q=1%2F2&nul=a%00b&broken=%', '1'],
  ])('%s は通り、id は %s になる', async (path, id) => {
    const { patch, calls } = newItemsApp();

    const response = await patch(path);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id });
    expect(calls).toEqual(['authenticate', id]);
  });

  it('エンコードの違いだけのパスは、同じ冪等キーの再送として再生する', async () => {
    const { patch, calls } = newItemsApp();

    expect((await patch('/api/items/%31')).headers.get(IDEMPOTENCY_REPLAYED_HEADER)).toBeNull();
    expect((await patch('/api/items/1')).headers.get(IDEMPOTENCY_REPLAYED_HEADER)).toBe('true');
    expect(calls).toEqual(['authenticate', '1', 'authenticate']);
  });

  it('同じ冪等キーでも、パラメータの値が違うパスは別の要求として実行する', async () => {
    const { patch, calls } = newItemsApp();
    const patchReply = async (path: string) => {
      const response = await patch(path);
      return {
        status: response.status,
        replayed: response.headers.get(IDEMPOTENCY_REPLAYED_HEADER),
        body: await response.json(),
      };
    };

    const first = await patchReply('/api/items/1');
    const second = await patchReply('/api/items/%E3%81%82');
    const firstReplay = await patchReply('/api/items/1');
    const secondReplay = await patchReply('/api/items/%E3%81%82');

    expect(first).toEqual({ status: 200, replayed: null, body: { id: '1' } });
    expect(second).toEqual({ status: 200, replayed: null, body: { id: 'あ' } });
    expect(firstReplay).toEqual({ status: 200, replayed: 'true', body: { id: '1' } });
    expect(secondReplay).toEqual({ status: 200, replayed: 'true', body: { id: 'あ' } });
    expect(calls).toEqual([
      'authenticate',
      '1',
      'authenticate',
      'あ',
      'authenticate',
      'authenticate',
    ]);
  });
});

describe('OpenAPI', () => {
  const routes: readonly KeelRoute<Role>[] = [
    keelPublicRoute({
      method: 'get',
      path: '/api/clients/{id}',
      request: { params: z.object({ id: newRecordIdSchema('clients') }).strict() },
      response: { status: 204, description: 'client' },
      handler: () => okAsync(undefined),
    }),
    ...(['put', 'delete', 'patch', 'post'] as const).map((method) =>
      keelMutationRoute({
        method,
        path: '/api/clients',
        access: ['admin'],
        request: {},
        response: { status: 204, description: 'none' },
        handler: () => okAsync(undefined),
      }),
    ),
    newPublicRoute('/api/clients'),
  ];

  it('全メソッドを大文字にし、パス・メソッドの順に並べる', () => {
    const expected = ok([
      { method: 'DELETE', path: '/api/clients' },
      { method: 'GET', path: '/api/clients' },
      { method: 'PATCH', path: '/api/clients' },
      { method: 'POST', path: '/api/clients' },
      { method: 'PUT', path: '/api/clients' },
      { method: 'GET', path: '/api/clients/{id}' },
    ]);

    expect(extractOpenApiEndpoints(newApp({ routes }), DOC_CONFIG)).toEqual(expected);
    expect(extractOpenApiEndpoints(newApp({ routes: routes.toReversed() }), DOC_CONFIG)).toEqual(
      expected,
    );
    expect(extractOpenApiEndpoints(newApp(), DOC_CONFIG)).toEqual(ok([]));
  });

  it('ルートを書く順が違っても、1 バイトも変わらない JSON を返す', () => {
    const rendered = renderOpenApiDocument(newApp({ routes }), DOC_CONFIG)._unsafeUnwrap();
    const doc = JSON.parse(rendered);

    expect(renderOpenApiDocument(newApp({ routes: routes.toReversed() }), DOC_CONFIG)).toEqual(
      ok(rendered),
    );
    expect(rendered.endsWith('}\n')).toBe(true);
    expect(Object.keys(doc)).toEqual(['components', 'info', 'openapi', 'paths']);
    expect(Object.keys(doc.paths['/api/clients'].get.responses)).toEqual([
      '204',
      ...Object.keys(keelErrorResponses),
    ]);
    expect(doc.paths['/api/clients'].post['x-keel-access']).toEqual(['admin']);
  });

  describe('Idempotency-Key ヘッダー', () => {
    const idempotencyKeyParameter = {
      in: 'header',
      name: 'Idempotency-Key',
      required: true,
      schema: { type: 'string', minLength: 1, maxLength: 128, pattern: '^[A-Za-z0-9._:-]+$' },
    };
    const readParameters = (route: KeelRoute<Role>, path: KeelRoutePath): unknown => {
      const rendered = renderOpenApiDocument(newApp({ routes: [route] }), DOC_CONFIG);
      const [operation] = Object.values<{ readonly parameters?: unknown }>(
        JSON.parse(rendered._unsafeUnwrap()).paths[path],
      );
      return operation?.parameters;
    };

    it.each(['post', 'put', 'patch', 'delete'] as const)(
      '%s の更新系ルートでは、必須のヘッダーとして載せる',
      (method) => {
        const route = keelMutationRoute({
          method,
          path: '/api/clients',
          access: ['admin'],
          request: {},
          response: { status: 204, description: 'none' },
          handler: () => okAsync(undefined),
        });

        expect(readParameters(route, '/api/clients')).toEqual([idempotencyKeyParameter]);
      },
    );

    it('params と query のある更新系ルートでは、どちらも残したまま加える', () => {
      const route = keelMutationRoute({
        method: 'patch',
        path: '/api/clients/{id}',
        access: ['admin'],
        request: {
          params: z.object({ id: newRecordIdSchema('clients') }).strict(),
          query: z.object({ force: z.enum(['yes']) }).strict(),
          body: z.object({ name: z.string() }).strict(),
        },
        response: { status: 204, description: 'none' },
        handler: () => okAsync(undefined),
      });

      expect(readParameters(route, '/api/clients/{id}')).toEqual([
        expect.objectContaining({ in: 'path', name: 'id' }),
        expect.objectContaining({ in: 'query', name: 'force' }),
        idempotencyKeyParameter,
      ]);
    });

    it('公開ルートとロールの必要な GET には載せない', () => {
      const guardedRoute = keelRoute({
        method: 'get',
        path: '/api/clients',
        access: ['admin'],
        request: {},
        response: { status: 204, description: 'none' },
        handler: () => okAsync(undefined),
      });

      expect(readParameters(newPublicRoute('/api/clients'), '/api/clients')).toBeUndefined();
      expect(readParameters(guardedRoute, '/api/clients')).toBeUndefined();
    });

    it('文書のヘッダー名は、サーバーが読むヘッダーと大文字・小文字を除いて同じになる', () => {
      expect(idempotencyKeyParameter.name.toLowerCase()).toBe(IDEMPOTENCY_KEY_HEADER);
    });

    it.each(['', 'a', 'a'.repeat(128), 'a'.repeat(129), 'A-z_0.9:', 'a b', 'あ'])(
      '文書の制約は、実行時の検証と同じ判定になる: %j',
      (key) => {
        const { minLength, maxLength, pattern } = idempotencyKeyParameter.schema;
        const allowedByDocument =
          key.length >= minLength && key.length <= maxLength && new RegExp(pattern).test(key);

        expect(IdempotencyKeySchema.safeParse(key).success).toBe(allowedByDocument);
      },
    );
  });

  it('文書にできないスキーマがあれば InternalError を返す', () => {
    const query = z.object({ tags: z.map(z.string(), z.string()) }).strict();
    const app = newApp({ routes: [newPublicRoute('/api/broken', { request: { query } })] });

    expect(renderOpenApiDocument(app, DOC_CONFIG).mapErr(({ kind }) => kind)).toEqual(
      err('Internal'),
    );
    expect(extractOpenApiEndpoints(app, DOC_CONFIG).mapErr(({ kind }) => kind)).toEqual(
      err('Internal'),
    );
  });

  it.each<readonly [string, () => KeelHttpApp]>([
    ['手書きのオブジェクト', () => ({ fetch: () => new Response(null) })],
    ['複製したアプリ', () => ({ ...newApp({ routes }) })],
  ])('%s からは、OpenAPI を出力しない', (_name, newForeignApp) => {
    const expected = err(
      newInternalError(
        new Error('createKeelApp か createKeelQaApp が返したアプリを、複製せずに渡してください'),
      ),
    );

    expect(renderOpenApiDocument(newForeignApp(), DOC_CONFIG)).toEqual(expected);
    expect(extractOpenApiEndpoints(newForeignApp(), DOC_CONFIG)).toEqual(expected);
  });
});

describe('keelErrorResponses', () => {
  it('400・401・403・404・409・500・503 の ApiErrorResponse を定義する', () => {
    expect(
      Object.entries(keelErrorResponses).map(([status, { content }]) => [
        status,
        content['application/json'].schema === ApiErrorResponseSchema,
      ]),
    ).toEqual(['400', '401', '403', '404', '409', '500', '503'].map((status) => [status, true]));
  });
});
