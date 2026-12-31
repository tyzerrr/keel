import { err, errAsync, ok, okAsync, ResultAsync } from 'neverthrow';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import { TenantIdSchema, UserIdSchema } from './auth-context.type.ts';
import { newFailedPreconditionError, newInternalError } from './errors.ts';
import type { InternalError } from './errors.type.ts';
import type { InternalErrorReport } from './http.type.ts';
import { ApiErrorResponseSchema } from './http-error.type.ts';
import { createMemoryIdempotencyStore, IDEMPOTENCY_KEY_HEADER } from './idempotency.ts';
import { IdempotencyLeaseDurationMsSchema } from './idempotency.type.ts';
import { extractOpenApiEndpoints, renderOpenApiDocument } from './keel-app.ts';
import type { KeelHttpApp } from './keel-app.type.ts';
import { type KeelEnv, KeelEnvSchema } from './keel-env.type.ts';
import { keelMutationRoute, keelPublicRoute, keelRoute } from './keel-route.ts';
import { KEEL_ROUTE, type KeelRoute, type KeelRoutePath } from './keel-route.type.ts';
import * as qaModule from './qa.ts';
import { createKeelQaApp } from './qa.ts';
import type { CreateKeelQaAppOptions } from './qa.type.ts';
import {
  CanaryTokenSchema,
  QA_NOW_COOKIE,
  QA_NOW_HEADER,
  QA_RESET_PATH,
  QA_ROLE_COOKIE,
  QA_ROLE_HEADER,
  QA_RUN_ID_HEADER,
  QA_TENANT_COOKIE,
  QA_TENANT_HEADER,
  QA_USER_COOKIE,
  QA_USER_HEADER,
  SeedEntityCountsSchema,
  SeedEntityRefSchema,
  SeedEpochSchema,
  SeedScenarioNameSchema,
} from './qa-protocol.ts';
import { defineSeedScenarios } from './qa-seed.ts';
import { createFakeKeelDatabase } from './testing.ts';
import { verifyWritableTx } from './tx-context.ts';

const RoleSchema = z.enum(['admin', 'viewer']);

type Role = z.infer<typeof RoleSchema>;

const DOC_CONFIG = { openapi: '3.0.0', info: { version: '0.1.0', title: 'keel qa app test' } };

const EPOCH = '2026-01-01T09:00:00+09:00';

const REAL_NOW = '2026-06-15T00:00:00.000Z';

const FROZEN_NOW = '2026-04-01T00:00:00+09:00';

const TenantSchema = z
  .object({
    tenantId: TenantIdSchema,
    canary: CanaryTokenSchema,
    users: z.object({ admin: UserIdSchema, viewer: UserIdSchema }).strict().readonly(),
  })
  .strict()
  .readonly();

const EntitiesSchema = z
  .object({ invoices: z.record(SeedEntityRefSchema).readonly() })
  .strict()
  .readonly();

const CountsSchema = z.object({ invoices: SeedEntityCountsSchema }).strict().readonly();

const ManifestSchema = z
  .object({
    schemaVersion: z.literal(1),
    scenario: SeedScenarioNameSchema,
    epoch: SeedEpochSchema,
    tenants: z.object({ 'tenant-a': TenantSchema, 'tenant-b': TenantSchema }).strict().readonly(),
    entities: z
      .object({ 'tenant-a': EntitiesSchema, 'tenant-b': EntitiesSchema })
      .strict()
      .readonly(),
    counts: z.object({ 'tenant-a': CountsSchema, 'tenant-b': CountsSchema }).strict().readonly(),
  })
  .strict()
  .readonly();

type Manifest = z.infer<typeof ManifestSchema>;

const newTenant = (tenantId: string, canary: string) => ({
  tenantId,
  canary,
  users: { admin: `user-admin-${tenantId}`, viewer: `user-viewer-${tenantId}` },
});

const NO_INVOICES = { invoices: { active: 0, softDeleted: 0 } };

const emptyManifest = ManifestSchema.parse({
  schemaVersion: 1,
  scenario: 'empty',
  epoch: EPOCH,
  tenants: {
    'tenant-a': newTenant('tenant-a', 'cnrya1x9q3'),
    'tenant-b': newTenant('tenant-b', 'cnryb7f4k2'),
  },
  entities: { 'tenant-a': { invoices: {} }, 'tenant-b': { invoices: {} } },
  counts: { 'tenant-a': NO_INVOICES, 'tenant-b': NO_INVOICES },
});

const seed = {
  registry: defineSeedScenarios({ empty: { epoch: EPOCH, run: () => emptyManifest } }),
  manifestSchema: ManifestSchema,
};

const newPublicRoute = (path: KeelRoutePath, params: readonly string[] = []): KeelRoute<never> =>
  keelPublicRoute({
    method: 'get',
    path,
    request: {
      params: z.object(Object.fromEntries(params.map((name) => [name, z.enum(['1'])]))).strict(),
    },
    response: { status: 204, description: 'none' },
    handler: () => okAsync(undefined),
  });

const healthRoute = newPublicRoute('/api/health');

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

const newOptions = (
  options: Partial<CreateKeelQaAppOptions<Role>> = {},
): CreateKeelQaAppOptions<Role> => ({
  keelEnv: KeelEnvSchema.parse('qa'),
  runId: null,
  roleSchema: RoleSchema,
  routes: [healthRoute, sessionRoute],
  db: createFakeKeelDatabase({ now: () => new Date(REAL_NOW) }),
  idempotencyStore: createMemoryIdempotencyStore({
    leaseDurationMs: IdempotencyLeaseDurationMsSchema.parse(600_000),
    now: () => new Date(REAL_NOW),
  }),
  reportInternalError: () => undefined,
  seed: {
    registry: defineSeedScenarios({ empty: { epoch: EPOCH, run: () => emptyManifest } }),
    manifestSchema: ManifestSchema,
  },
  ...options,
});

const newApp = (options?: Partial<CreateKeelQaAppOptions<Role>>): KeelHttpApp =>
  createKeelQaApp<Role>(newOptions(options))._unsafeUnwrap();

const send = async (app: KeelHttpApp, path: string, init?: RequestInit): Promise<Response> =>
  app.fetch(new Request(`http://localhost${path}`, init));

const readError = async (response: Response) =>
  ApiErrorResponseSchema.parse(await response.json()).error;

const qaHeaders = ({
  tenant,
  role,
  user,
  cookie,
}: Partial<Readonly<Record<'tenant' | 'role' | 'user' | 'cookie', string>>>) => ({
  ...(tenant === undefined ? {} : { [QA_TENANT_HEADER]: tenant }),
  ...(role === undefined ? {} : { [QA_ROLE_HEADER]: role }),
  ...(user === undefined ? {} : { [QA_USER_HEADER]: user }),
  ...(cookie === undefined ? {} : { cookie }),
});

const ADMIN = qaHeaders({ tenant: 'tenant-a', role: 'admin' });

describe('@keel/runtime/qa の公開範囲', () => {
  it('意図した値シンボルのみを公開する', () => {
    expect(Object.keys(qaModule).toSorted()).toEqual(['createKeelQaApp']);
  });
});

describe('createKeelQaApp の起動', () => {
  it.each(['local', 'qa', 'fuzz'])(
    'KEEL_ENV が %s なら起動し、QA ヘッダーで認証できる',
    async (value) => {
      const app = newApp({ keelEnv: KeelEnvSchema.parse(value) });

      const response = await send(app, '/api/session', { headers: ADMIN });

      expect(Object.keys(app)).toEqual(['fetch']);
      expect(Object.isFrozen(app)).toBe(true);
      expect(await response.json()).toEqual({
        tenantId: 'tenant-a',
        userId: 'user-admin-tenant-a',
        role: 'admin',
      });
    },
  );

  it.each(['staging', 'production'])(
    'KEEL_ENV が %s なら、受け取った値と使える値を示して起動しない',
    (value) => {
      expect(createKeelQaApp(newOptions({ keelEnv: KeelEnvSchema.parse(value) }))).toEqual(
        err(
          newFailedPreconditionError(
            `createKeelQaApp は KEEL_ENV が local / qa / fuzz のときだけ使えます（受け取った値: ${value}）`,
          ),
        ),
      );
    },
  );

  it('keelEnv は検証済みの KeelEnv だけを受け取り、環境で切り替わる認証関数は受け取らない', () => {
    expectTypeOf<CreateKeelQaAppOptions<Role>['keelEnv']>().toEqualTypeOf<KeelEnv>();
    expectTypeOf<CreateKeelQaAppOptions<Role>>().not.toHaveProperty('authenticate');
  });

  it.each<readonly [string, readonly KeelRoute<Role>[], string]>([
    [
      '複製して run を差し替えたルート',
      [
        {
          [KEEL_ROUTE]: {
            ...sessionRoute[KEEL_ROUTE],
            run: () => okAsync({ kind: 'empty', status: 204 }),
          },
        },
      ],
      'keelRoute・keelPublicRoute が作った定義ではありません',
    ],
    [
      '公開ルートと保護ルートの重複',
      [sessionRoute, newPublicRoute('/api/session')],
      '先に登録した GET /api/session と重複しています',
    ],
    ['* を含むパス', [newPublicRoute('/api/*')], "path の '*' は書けない形です"],
    ['/:名前 を含むパス', [newPublicRoute('/api/:id')], "path の ':id' は書けない形です"],
    [
      '交差する重なり',
      [newPublicRoute('/a/{id}/b', ['id']), newPublicRoute('/a/new/{x}', ['x'])],
      'GET /a/new/b への要求が、先に登録した GET /a/{id}/b にも届きます',
    ],
  ])('%s があれば、起動せずに問題を返す', (_name, routes, problem) => {
    expect(
      createKeelQaApp(newOptions({ routes })).mapErr(({ kind, message }) => ({ kind, message })),
    ).toEqual(err({ kind: 'InvalidArgument', message: expect.stringContaining(problem) }));
  });
});

describe('QA 認証', () => {
  it.each<readonly [string, Record<string, string>]>([
    ['ヘッダーも Cookie もない', {}],
    ['テナントだけ', qaHeaders({ tenant: 'tenant-a' })],
    ['ロールだけ', qaHeaders({ role: 'admin' })],
    ['ユーザーだけ', qaHeaders({ user: 'user-1' })],
    ['未定義のロール', qaHeaders({ tenant: 'tenant-a', role: 'owner' })],
    ['カンマで連結されたヘッダー', qaHeaders({ tenant: 'tenant-a, tenant-b', role: 'admin' })],
    [
      'ヘッダーと Cookie の矛盾',
      qaHeaders({ tenant: 'tenant-a', role: 'admin', cookie: `${QA_TENANT_COOKIE}=tenant-b` }),
    ],
    [
      '同じ名前の Cookie の重複',
      qaHeaders({
        role: 'admin',
        cookie: `${QA_TENANT_COOKIE}=tenant-a; ${QA_TENANT_COOKIE}=tenant-a`,
      }),
    ],
    [
      '壊れたエンコードの Cookie',
      qaHeaders({ role: 'admin', cookie: `${QA_TENANT_COOKIE}=%E0%A4%A` }),
    ],
    [
      '空白だけの値',
      qaHeaders({ tenant: '   ', role: 'admin', cookie: `${QA_TENANT_COOKIE}=%20` }),
    ],
  ])('%s なら、保護ルートは 401、公開ルートは通す', async (_name, headers) => {
    const app = newApp();

    const denied = await send(app, '/api/session', { headers });

    expect(denied.status).toBe(401);
    expect(await readError(denied)).toMatchObject({
      code: 'UNAUTHENTICATED',
      message: '認証が必要です',
    });
    expect((await send(app, '/api/health', { headers })).status).toBe(204);
  });

  it.each<readonly [string, Record<string, string>, readonly [string, string, Role]]>([
    [
      'Cookie だけで、ユーザー ID を省略',
      qaHeaders({ cookie: `${QA_TENANT_COOKIE}=tenant-b; ${QA_ROLE_COOKIE}=viewer` }),
      ['tenant-b', 'user-viewer-tenant-b', 'viewer'],
    ],
    [
      'ヘッダーと Cookie が一致し、ユーザー ID を指定',
      qaHeaders({
        tenant: 'tenant-a',
        role: 'admin',
        user: 'user-42',
        cookie: `${QA_TENANT_COOKIE}=tenant-a; ${QA_USER_COOKIE}=user-42`,
      }),
      ['tenant-a', 'user-42', 'admin'],
    ],
  ])('%sでも認証できる', async (_name, headers, [tenantId, userId, role]) => {
    const response = await send(newApp(), '/api/session', { headers });

    expect(await response.json()).toEqual({ tenantId, userId, role });
  });

  it.each([
    ['qr_2026_test', 'qr_2026_test'],
    [null, null],
    [undefined, null],
  ])('runId が %s なら、すべての応答の実行 ID ヘッダーは %s になる', async (runId, expected) => {
    const app = newApp({ runId });
    const responses = await Promise.all([
      send(app, '/api/health'),
      send(app, '/api/session'),
      send(app, '/missing'),
      send(app, '/api/%2F'),
      send(app, QA_RESET_PATH, { method: 'POST', body: '{"scenario":"empty"}' }),
      send(app, QA_RESET_PATH, { method: 'POST', body: '{bad' }),
    ]);

    expect(responses.map(({ status }) => status)).toEqual([204, 401, 404, 400, 200, 400]);
    expect(responses.map(({ headers }) => headers.get(QA_RUN_ID_HEADER))).toEqual(
      responses.map(() => expected),
    );
    expect(responses.map(({ headers }) => headers.get('cache-control'))).toEqual(
      responses.map(() => 'no-store'),
    );
  });
});

describe('POST /__qa/reset', () => {
  const postReset = (app: KeelHttpApp, body?: string, headers: Record<string, string> = {}) =>
    send(app, QA_RESET_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      ...(body === undefined ? {} : { body }),
    });

  it('認証も冪等キーもなしで、指定したシナリオのマニフェストを返す', async () => {
    const response = await postReset(newApp(), JSON.stringify({ scenario: 'empty' }));

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/json');
    expect(await response.json()).toEqual(emptyManifest);
  });

  it('本文が空なら default を実行し、未登録なら登録済みの名前を示して 400 にする', async () => {
    const message = 'シナリオ名が不正です。登録済みのシナリオ (empty) から指定してください';

    const response = await postReset(newApp());

    expect(response.status).toBe(400);
    expect(await readError(response)).toEqual({
      code: 'INVALID_ARGUMENT',
      message,
      fieldErrors: [{ field: 'scenario', message }],
      retryable: false,
    });
  });

  it.each([
    ['JSON として不正な本文', '{bad', 'JSON 形式が不正です'],
    ['未知のキー', '{"scenario":"empty","extra":1}', "Unrecognized key(s) in object: 'extra'"],
  ])('%s は 400 にする', async (_name, body, message) => {
    const response = await postReset(newApp(), body);

    expect(response.status).toBe(400);
    expect(await readError(response)).toMatchObject({ code: 'INVALID_ARGUMENT', message });
  });

  it('requestSchema を渡すと、既定のシナリオと受け付ける本文を差し替えられる', async () => {
    const received: unknown[] = [];
    const app = createKeelQaApp({
      ...newOptions(),
      seed: {
        ...seed,
        requestSchema: z
          .object({ scenario: z.string().default('empty'), size: z.number().optional() })
          .strict()
          .transform((request) => {
            received.push(request);
            return request;
          }),
      },
    })._unsafeUnwrap();

    expect((await postReset(app)).status).toBe(200);
    expect((await postReset(app, '{"size":3}')).status).toBe(200);
    expect(received).toEqual([{ scenario: 'empty' }, { scenario: 'empty', size: 3 }]);
  });

  it.each<readonly [string, () => ResultAsync<Manifest, InternalError>]>([
    ['シードの内部エラー', () => errAsync(newInternalError(new Error('SECRET_QA_DB_FAILURE')))],
    [
      'シードの例外',
      () => {
        throw new Error('SECRET_QA_DB_FAILURE');
      },
    ],
  ])('%s は、原因を報告し、応答には漏らさずに 500 にする', async (_name, run) => {
    const reports: InternalErrorReport[] = [];
    const app = newApp({
      reportInternalError: (report) => {
        reports.push(report);
      },
      seed: {
        registry: defineSeedScenarios({ empty: { epoch: EPOCH, run } }),
        manifestSchema: ManifestSchema,
      },
    });

    const response = await postReset(app, '{"scenario":"empty"}');
    const text = await response.text();

    expect(response.status).toBe(500);
    expect(text).not.toContain('SECRET');
    expect(ApiErrorResponseSchema.parse(JSON.parse(text)).error.code).toBe('INTERNAL');
    expect(reports).toEqual([
      {
        cause: new Error('SECRET_QA_DB_FAILURE'),
        method: 'POST',
        path: QA_RESET_PATH,
        auth: null,
      },
    ]);
  });

  it('manifestSchema に合わないマニフェストは 500 にする', async () => {
    const app = newApp({
      seed: { ...seed, manifestSchema: ManifestSchema.refine(() => false, 'テナントが足りません') },
    });

    const response = await postReset(app, '{"scenario":"empty"}');

    expect(response.status).toBe(500);
    expect((await readError(response)).code).toBe('INTERNAL');
  });

  it('manifestSchema が落としたキーは、応答に含めない', async () => {
    const TenantObject = TenantSchema.unwrap();
    const LenientTenantSchema = TenantObject.extend({
      users: TenantObject.shape.users.unwrap().strip(),
    });
    const tenant = emptyManifest.tenants['tenant-a'];
    const users = { ...tenant.users, auditor: UserIdSchema.parse('user-auditor-tenant-a') };
    const app = newApp({
      seed: {
        registry: defineSeedScenarios({
          empty: {
            epoch: EPOCH,
            run: () => ({
              ...emptyManifest,
              tenants: { ...emptyManifest.tenants, 'tenant-a': { ...tenant, users } },
            }),
          },
        }),
        manifestSchema: ManifestSchema.unwrap().extend({
          tenants: z
            .object({ 'tenant-a': LenientTenantSchema, 'tenant-b': LenientTenantSchema })
            .strict(),
        }),
      },
    });

    const response = await postReset(app, '{"scenario":"empty"}');

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(emptyManifest);
  });

  it('manifestSchema が変換した値を、応答に返す', async () => {
    const entities = {
      ...emptyManifest.entities,
      'tenant-b': { invoices: {}, clients: {} },
    };
    const app = newApp({
      seed: {
        ...seed,
        manifestSchema: ManifestSchema.transform((manifest) => ({ ...manifest, entities })),
      },
    });

    const response = await postReset(app, '{"scenario":"empty"}');

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ...emptyManifest, entities });
  });

  it('同時に届いたリセットは、届いた順に 1 つずつ実行する', async () => {
    const events: string[] = [];
    const app = newApp({
      seed: {
        registry: defineSeedScenarios({
          empty: {
            epoch: EPOCH,
            run: () => {
              events.push('start');
              return ResultAsync.fromSafePromise(
                Promise.resolve()
                  .then(() => undefined)
                  .then(() => {
                    events.push('end');
                    return emptyManifest;
                  }),
              );
            },
          },
        }),
        manifestSchema: ManifestSchema,
      },
    });

    const responses = await Promise.all(
      Array.from({ length: 3 }, () => postReset(app, '{"scenario":"empty"}')),
    );

    expect(responses.map(({ status }) => status)).toEqual([200, 200, 200]);
    expect(events).toEqual(['start', 'end', 'start', 'end', 'start', 'end']);
  });

  it('OpenAPI には載せない', () => {
    const app = newApp();

    expect(extractOpenApiEndpoints(app, DOC_CONFIG)).toEqual(
      ok([
        { method: 'GET', path: '/api/health' },
        { method: 'GET', path: '/api/session' },
      ]),
    );
    expect(renderOpenApiDocument(app, DOC_CONFIG)._unsafeUnwrap()).not.toContain(QA_RESET_PATH);
  });

  it('時刻の上書きが付いていても無視し、宣言した epoch でシードする', async () => {
    const times: string[] = [];
    const app = newApp({
      seed: {
        registry: defineSeedScenarios({
          empty: {
            epoch: EPOCH,
            run: ({ now }) => {
              times.push(now().toISOString());
              return emptyManifest;
            },
          },
        }),
        manifestSchema: ManifestSchema,
      },
    });

    const frozen = await postReset(app, '{"scenario":"empty"}', { [QA_NOW_HEADER]: FROZEN_NOW });
    const invalid = await postReset(app, '{"scenario":"empty"}', { [QA_NOW_HEADER]: 'yesterday' });

    expect([frozen.status, invalid.status]).toEqual([200, 200]);
    expect(times).toEqual(['2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z']);
  });
});

describe('リクエストごとの時刻の上書き', () => {
  const newClockApp = () => {
    const calls: string[] = [];
    const leaseReads: string[] = [];
    const clockRoute = keelMutationRoute({
      method: 'post',
      path: '/api/clock',
      access: ['admin'],
      request: {},
      response: {
        status: 200,
        description: 'clock',
        schema: z.object({ first: z.string(), second: z.string() }).strict(),
      },
      handler: ({ tx }) =>
        verifyWritableTx(tx)
          .map(({ now }) => {
            calls.push('handler');
            return { first: now().toISOString(), second: now().toISOString() };
          })
          .asyncMap(async (times) => times),
    });
    const app = newApp({
      routes: [healthRoute, clockRoute],
      idempotencyStore: createMemoryIdempotencyStore({
        leaseDurationMs: IdempotencyLeaseDurationMsSchema.parse(600_000),
        now: () => {
          leaseReads.push(REAL_NOW);
          return new Date(REAL_NOW);
        },
      }),
    });
    const post = (headers: Record<string, string>) =>
      send(app, '/api/clock', {
        method: 'POST',
        headers: { ...ADMIN, [IDEMPOTENCY_KEY_HEADER]: 'clock-key', ...headers },
      });
    return { app, post, calls, leaseReads };
  };

  it.each<readonly [string, Record<string, string>, string]>([
    ['db の実時刻（指定なし）', {}, REAL_NOW],
    ['ヘッダー', { [QA_NOW_HEADER]: FROZEN_NOW }, '2026-03-31T15:00:00.000Z'],
    ['Cookie', { cookie: `${QA_NOW_COOKIE}=${FROZEN_NOW}` }, '2026-03-31T15:00:00.000Z'],
    [
      'エンコードした Cookie',
      { cookie: `${QA_NOW_COOKIE}=${encodeURIComponent(FROZEN_NOW)}` },
      '2026-03-31T15:00:00.000Z',
    ],
    [
      '一致するヘッダーと Cookie',
      { [QA_NOW_HEADER]: FROZEN_NOW, cookie: `${QA_NOW_COOKIE}=${FROZEN_NOW}` },
      '2026-03-31T15:00:00.000Z',
    ],
    [
      'UTC のミリ秒付き',
      { [QA_NOW_HEADER]: '2026-03-31T15:00:00.123Z' },
      '2026-03-31T15:00:00.123Z',
    ],
  ])('%sで届いた時刻で、トランザクションの時計を止める', async (_name, headers, iso) => {
    const { post, leaseReads } = newClockApp();

    const response = await post(headers);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ first: iso, second: iso });
    expect(leaseReads.length).toBeGreaterThan(0);
  });

  it('上書きは、そのリクエストだけに効く', async () => {
    const { post } = newClockApp();

    await post({ [QA_NOW_HEADER]: FROZEN_NOW });
    const next = await post({ [IDEMPOTENCY_KEY_HEADER]: 'next-key' });

    expect(await next.json()).toEqual({ first: REAL_NOW, second: REAL_NOW });
  });

  it.each<readonly [string, Record<string, string>]>([
    ['日時でない値', { [QA_NOW_HEADER]: 'yesterday' }],
    ['タイムゾーンのない値', { [QA_NOW_HEADER]: '2026-04-01T00:00:00' }],
    ['存在しない日付', { [QA_NOW_HEADER]: '2026-13-01T00:00:00Z' }],
    ['存在しないオフセット', { [QA_NOW_HEADER]: '2026-04-01T00:00:00+99:99' }],
    ['空のヘッダー', { [QA_NOW_HEADER]: '' }],
    ['空の Cookie', { cookie: `${QA_NOW_COOKIE}=` }],
    ['壊れたエンコードの Cookie', { cookie: `${QA_NOW_COOKIE}=%E0%A4%A` }],
    [
      '重複した Cookie',
      { cookie: `${QA_NOW_COOKIE}=${FROZEN_NOW}; ${QA_NOW_COOKIE}=${FROZEN_NOW}` },
    ],
    [
      '同じ時刻でも文字列が違うヘッダーと Cookie',
      {
        [QA_NOW_HEADER]: '2026-03-31T15:00:00.000Z',
        cookie: `${QA_NOW_COOKIE}=${FROZEN_NOW}`,
      },
    ],
  ])('%s は、handler を呼ばずに 400 にする', async (_name, headers) => {
    const { app, post, calls } = newClockApp();

    const response = await post(headers);
    const publicResponse = await send(app, '/api/health', { headers });

    expect(response.status).toBe(400);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await readError(response)).toMatchObject({
      code: 'INVALID_ARGUMENT',
      message: expect.stringContaining(QA_NOW_HEADER),
    });
    expect(publicResponse.status).toBe(400);
    expect(calls).toEqual([]);
  });

  it('未認証なら、正しい時刻が付いていても保護ルートは 401、公開ルートは通す', async () => {
    const app = newApp();
    const headers = { [QA_NOW_HEADER]: FROZEN_NOW };

    expect((await send(app, '/api/session', { headers })).status).toBe(401);
    expect((await send(app, '/api/health', { headers })).status).toBe(204);
  });
});
