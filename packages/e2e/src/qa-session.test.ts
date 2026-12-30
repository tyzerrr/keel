import {
  defineSeedScenarios,
  IdempotencyLeaseDurationMsSchema,
  KeelEnvSchema,
  KeelQaResetResponseSchema,
  newInternalError,
  newInvalidArgumentError,
  type TenantId,
  type UserId,
} from '@keel/runtime';
import { createMemoryIdempotencyStore, type KeelRoute, keelRoute } from '@keel/runtime/http';
import { createKeelQaApp } from '@keel/runtime/qa';
import {
  QA_ROLE_COOKIE,
  QA_ROLE_HEADER,
  QA_TENANT_COOKIE,
  QA_TENANT_HEADER,
  QA_USER_COOKIE,
  QA_USER_HEADER,
} from '@keel/runtime/qa-protocol';
import { createFakeKeelDatabase, readTxNow } from '@keel/runtime/testing';
import { err, errAsync, ok, okAsync } from 'neverthrow';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import {
  DEFAULT_QA_BASE_URL,
  DEFAULT_QA_SESSION,
  newQaNowCookie,
  newQaSessionCookies,
  newQaSessionHeaders,
  parseQaBaseUrl,
  parseQaRole,
  parseQaSession,
  resolveQaActorFromHeaders,
} from './qa-session.ts';
import {
  type QaBaseUrl,
  type QaCookieBase,
  type QaCookieDomain,
  type QaCookiePath,
  QaIsoDateTimeSchema,
  type QaRole,
  type QaSession,
  type QaSessionCookie,
} from './qa-session.type.ts';

const RoleSchema = z.enum(['admin', 'accounting', 'viewer', 'billing_admin-2']);

type ServerRole = z.infer<typeof RoleSchema>;

const serverDb = createFakeKeelDatabase({ now: () => new Date('2026-01-01T00:00:00.000Z') });

const newServerApp = (
  roleSchema: z.ZodType<ServerRole, z.ZodTypeDef, unknown>,
  routes: readonly KeelRoute<ServerRole>[],
) =>
  createKeelQaApp<ServerRole>({
    keelEnv: KeelEnvSchema.parse('qa'),
    runId: null,
    roleSchema,
    routes,
    db: serverDb,
    idempotencyStore: createMemoryIdempotencyStore({
      leaseDurationMs: IdempotencyLeaseDurationMsSchema.parse(600_000),
    }),
    reportInternalError: () => undefined,
    seed: {
      registry: defineSeedScenarios({
        empty: {
          epoch: '2026-01-01T00:00:00Z',
          run: () => errAsync(newInternalError(new Error('シードは使わない'))),
        },
      }),
      manifestSchema: KeelQaResetResponseSchema,
    },
  })._unsafeUnwrap();

describe('parseQaSession', () => {
  it('tenantId・role・userId が揃っている場合はそのまま QaSession を返す', () => {
    const result = parseQaSession({
      tenantId: 'tenant-b',
      role: 'member',
      userId: 'user-custom-1',
    });

    expect(result).toEqual(
      ok({
        tenantId: 'tenant-b',
        role: 'member',
        userId: 'user-custom-1',
      }),
    );
  });

  it('userId を省略した場合は user-${role}-${tenantId} で補完される', () => {
    const result = parseQaSession({
      tenantId: 'tenant-b',
      role: 'viewer',
    });

    expect(result).toEqual(
      ok({
        tenantId: 'tenant-b',
        role: 'viewer',
        userId: 'user-viewer-tenant-b',
      }),
    );
  });

  it('tenantId が空文字の場合は InvalidArgumentError を返す', () => {
    expect(parseQaSession({ tenantId: '', role: 'admin' })).toEqual(
      err(newInvalidArgumentError('テナント ID が不正です')),
    );
  });

  it('role が空文字の場合は InvalidArgumentError を返す', () => {
    expect(parseQaSession({ tenantId: 'tenant-a', role: '' })).toEqual(
      err(newInvalidArgumentError('ロールが不正です')),
    );
  });

  it('未知のキーを含む場合は既定ユーザーへ補完せず InvalidArgumentError を返す', () => {
    expect(parseQaSession({ tenantId: 'tenant-a', role: 'admin', userid: 'user-99' })).toEqual(
      err(newInvalidArgumentError('QA セッションに未知の項目が含まれています')),
    );
  });

  it('role にヘッダ不正文字を含む場合は InvalidArgumentError を返す', () => {
    expect(parseQaSession({ tenantId: 'tenant-a', role: 'admin\r\nx-injected: 1' })).toEqual(
      err(newInvalidArgumentError('ロールが不正です')),
    );
  });

  it('userId が空文字の場合は補完せず InvalidArgumentError を返す', () => {
    expect(parseQaSession({ tenantId: 'tenant-a', role: 'admin', userId: '' })).toEqual(
      err(newInvalidArgumentError('ユーザー ID が不正です')),
    );
  });
});

describe('QaSession 型制約', () => {
  it('TenantId・UserId・QaRole は相互に取り違えられない', () => {
    expectTypeOf<TenantId>().not.toExtend<UserId>();
    expectTypeOf<TenantId>().not.toExtend<QaRole>();
    expectTypeOf<UserId>().not.toExtend<QaRole>();
  });

  it('Cookie 名と値の組み合わせを取り違えられない', () => {
    expectTypeOf<{
      name: 'keel_qa_tenant';
      value: QaRole;
      domain: QaCookieDomain;
      path: QaCookiePath;
      secure: boolean;
    }>().not.toExtend<QaSessionCookie>();
  });

  it('newQaSessionCookies は 3 種の Cookie を固定長タプルで返す', () => {
    expectTypeOf(newQaSessionCookies).returns.toHaveProperty('length').toEqualTypeOf<3>();
  });

  it('素の文字列オブジェクトは QaSession に代入できない', () => {
    expectTypeOf<{ tenantId: string; userId: string; role: string }>().not.toExtend<QaSession>();
  });

  it('ヘッダーキーと Cookie 名が @keel/runtime/qa-protocol の定数と一致する', () => {
    expect(Object.keys(newQaSessionHeaders(DEFAULT_QA_SESSION))).toEqual([
      QA_TENANT_HEADER,
      QA_ROLE_HEADER,
      QA_USER_HEADER,
    ]);
    expect(newQaSessionCookies(DEFAULT_QA_SESSION).map((cookie) => cookie.name)).toEqual([
      QA_TENANT_COOKIE,
      QA_ROLE_COOKIE,
      QA_USER_COOKIE,
    ]);
  });
});

describe('DEFAULT_QA_SESSION', () => {
  it('tenant-a・admin と既定の userId を持つ', () => {
    expect(DEFAULT_QA_SESSION).toEqual({
      tenantId: 'tenant-a',
      role: 'admin',
      userId: 'user-admin-tenant-a',
    });
  });
});

describe('parseQaRole', () => {
  it('空でない文字列からロールを作れる', () => {
    expect(parseQaRole('admin')).toEqual(ok('admin'));
  });

  it('空文字からは作れない', () => {
    expect(parseQaRole('')).toEqual(err(newInvalidArgumentError('ロールが不正です')));
  });

  it('英数字・ハイフン・アンダースコアのロールを受け入れる', () => {
    expect(parseQaRole('billing_admin-2')).toEqual(ok('billing_admin-2'));
  });

  it.each(['   ', 'admin\r\nbad', 'admin; Path=/', ' admin', '-admin'])(
    'ヘッダや Cookie に載せられない %j からは作れない',
    (value) => {
      expect(parseQaRole(value)).toEqual(err(newInvalidArgumentError('ロールが不正です')));
    },
  );
});

describe('parseQaBaseUrl', () => {
  it('http または https の URL を受け入れる', () => {
    expect(parseQaBaseUrl('http://127.0.0.1:5173')).toEqual(ok('http://127.0.0.1:5173'));
    expect(parseQaBaseUrl('https://app.example.com/invoices')).toEqual(
      ok('https://app.example.com/invoices'),
    );
  });

  it('URL 形式でない文字列は拒否する', () => {
    expect(parseQaBaseUrl('not-a-url')).toEqual(
      err(newInvalidArgumentError('ベース URL が不正です')),
    );
  });

  it('http と https 以外のスキームは拒否する', () => {
    expect(parseQaBaseUrl('ftp://example.com')).toEqual(
      err(newInvalidArgumentError('ベース URL は http または https で指定してください')),
    );
  });
});

describe('newQaSessionHeaders', () => {
  it('x-keel-tenant-id・x-keel-role・x-keel-user-id ヘッダを生成する', () => {
    const session = parseQaSession({
      tenantId: 'tenant-c',
      role: 'billing',
      userId: 'user-42',
    })._unsafeUnwrap();

    expect(newQaSessionHeaders(session)).toEqual({
      'x-keel-tenant-id': 'tenant-c',
      'x-keel-role': 'billing',
      'x-keel-user-id': 'user-42',
    });
  });
});

describe('newQaSessionCookies', () => {
  it('指定したベース URL のホスト名で 3 つの QA Cookie を生成する', () => {
    const session = parseQaSession({
      tenantId: 'tenant-b',
      role: 'viewer',
    })._unsafeUnwrap();
    const baseUrl = parseQaBaseUrl('https://staging.example.com:8443/app')._unsafeUnwrap();

    expect(newQaSessionCookies(session, baseUrl)).toEqual([
      {
        name: 'keel_qa_tenant',
        value: 'tenant-b',
        domain: 'staging.example.com',
        path: '/',
        secure: true,
      },
      {
        name: 'keel_qa_role',
        value: 'viewer',
        domain: 'staging.example.com',
        path: '/',
        secure: true,
      },
      {
        name: 'keel_qa_user',
        value: 'user-viewer-tenant-b',
        domain: 'staging.example.com',
        path: '/',
        secure: true,
      },
    ]);
  });

  it('ベース URL を省略した場合は既定の 127.0.0.1 ドメインを使う', () => {
    expect(DEFAULT_QA_BASE_URL).toBe('http://127.0.0.1:5173');
    expect(newQaSessionCookies(DEFAULT_QA_SESSION)).toEqual([
      {
        name: 'keel_qa_tenant',
        value: 'tenant-a',
        domain: '127.0.0.1',
        path: '/',
        secure: false,
      },
      {
        name: 'keel_qa_role',
        value: 'admin',
        domain: '127.0.0.1',
        path: '/',
        secure: false,
      },
      {
        name: 'keel_qa_user',
        value: 'user-admin-tenant-a',
        domain: '127.0.0.1',
        path: '/',
        secure: false,
      },
    ]);
  });

  it('IPv6 のベース URL ではブラウザが受理する角括弧付きホスト名をドメインにする', () => {
    const baseUrl = parseQaBaseUrl('http://[::1]:5173')._unsafeUnwrap();

    expect(newQaSessionCookies(DEFAULT_QA_SESSION, baseUrl).map((cookie) => cookie.domain)).toEqual(
      ['[::1]', '[::1]', '[::1]'],
    );
  });

  it('実行時に不正な URL が渡されても例外を投げず fail-closed な無効ドメインと secure: true を返す', () => {
    const invalidUrl = z
      .custom<QaBaseUrl>((value) => typeof value === 'string')
      .parse('not-a-valid-url');

    expect(newQaSessionCookies(DEFAULT_QA_SESSION, invalidUrl)).toEqual([
      {
        name: QA_TENANT_COOKIE,
        value: 'tenant-a',
        domain: 'invalid.invalid',
        path: '/',
        secure: true,
      },
      {
        name: QA_ROLE_COOKIE,
        value: 'admin',
        domain: 'invalid.invalid',
        path: '/',
        secure: true,
      },
      {
        name: QA_USER_COOKIE,
        value: 'user-admin-tenant-a',
        domain: 'invalid.invalid',
        path: '/',
        secure: true,
      },
    ]);
  });
});

describe('newQaNowCookie', () => {
  const now = QaIsoDateTimeSchema.parse('2026-04-01T09:00:00+09:00');

  it('時刻をそのままの表記で持ち、送り先はセッションの Cookie と同じになる', () => {
    const baseUrl = parseQaBaseUrl('https://staging.example.com:8443/app')._unsafeUnwrap();

    expect(newQaNowCookie(now, baseUrl)).toEqual({
      name: 'keel_qa_now',
      value: '2026-04-01T09:00:00+09:00',
      domain: 'staging.example.com',
      path: '/',
      secure: true,
    });
  });

  it.each(['http://127.0.0.1:4173', 'http://[::1]:5173', 'https://app.example.com'])(
    'ベース URL %s の送り先は、セッションの Cookie と一致する',
    (url) => {
      const baseUrl = parseQaBaseUrl(url)._unsafeUnwrap();
      const readTarget = ({ domain, path, secure }: QaCookieBase) => ({ domain, path, secure });
      const target = readTarget(newQaNowCookie(now, baseUrl));

      expect(newQaSessionCookies(DEFAULT_QA_SESSION, baseUrl).map(readTarget)).toEqual([
        target,
        target,
        target,
      ]);
    },
  );

  it('createKeelQaApp に送ると、トランザクションの now() がその時刻で止まる', async () => {
    const cookies = [
      ...newQaSessionCookies(DEFAULT_QA_SESSION),
      newQaNowCookie(now, DEFAULT_QA_BASE_URL),
    ];
    const app = newServerApp(RoleSchema, [
      keelRoute({
        method: 'get',
        path: '/clock',
        access: ['admin'],
        request: {},
        response: { status: 200, description: 'clock', schema: z.object({ now: z.string() }) },
        handler: ({ ctx }) =>
          serverDb.readOnlyTransaction(ctx, (tx) =>
            readTxNow(tx).asyncMap(async (time) => ({ now: time.toISOString() })),
          ),
      }),
    ]);

    const response = await app.fetch(
      new Request('http://localhost/clock', {
        headers: { cookie: cookies.map(({ name, value }) => `${name}=${value}`).join('; ') },
      }),
    );

    expect(await response.json()).toEqual({ now: '2026-04-01T00:00:00.000Z' });
  });
});

describe('resolveQaActorFromHeaders', () => {
  const AppRoleSchema = z.enum(['admin', 'accounting', 'viewer']);

  const ServerSessionSchema = z.object({ tenant: z.string(), role: z.string() }).strict();

  const readServerActor = async (
    roleSchema: z.ZodType<ServerRole, z.ZodTypeDef, unknown>,
    headers: Readonly<Record<string, string>>,
  ): Promise<unknown> => {
    const app = newServerApp(roleSchema, [
      keelRoute({
        method: 'get',
        path: '/session',
        access: ['admin', 'accounting', 'viewer', 'billing_admin-2'],
        request: {},
        response: { status: 200, description: 'session', schema: ServerSessionSchema },
        handler: ({ ctx }) => okAsync({ tenant: ctx.tenantId, role: ctx.role }),
      }),
    ]);
    const response = await app.fetch(new Request('http://localhost/session', { headers }));
    return response.status === 401 ? null : response.json();
  };

  it.each<
    [
      string,
      Readonly<Record<string, string>>,
      { readonly tenant: string; readonly role: string } | null,
    ]
  >([
    ['ヘッダーも Cookie も無い場合は null', {}, null],
    [
      'x-keel-tenant-id と x-keel-role ヘッダーから actor を解決する',
      { 'x-keel-tenant-id': 'tenant-a', 'x-keel-role': 'admin' },
      { tenant: 'tenant-a', role: 'admin' },
    ],
    [
      'ヘッダー名の大文字小文字を区別せず解決する',
      { 'X-Keel-Tenant-Id': 'tenant-b', 'X-Keel-Role': 'viewer' },
      { tenant: 'tenant-b', role: 'viewer' },
    ],
    [
      'Cookie のみから actor を解決する',
      { cookie: 'other=1; keel_qa_tenant=tenant-b; keel_qa_role=viewer' },
      { tenant: 'tenant-b', role: 'viewer' },
    ],
    [
      'パーセントエンコードされた Cookie をデコードして解決する',
      { cookie: 'keel_qa_tenant=tenant%2Db; keel_qa_role=accounting' },
      { tenant: 'tenant-b', role: 'accounting' },
    ],
    [
      'ヘッダーと一致する Cookie が両方ある場合は解決する',
      {
        'x-keel-tenant-id': 'tenant-a',
        'x-keel-role': 'admin',
        cookie: 'keel_qa_tenant=tenant-a; keel_qa_role=admin',
      },
      { tenant: 'tenant-a', role: 'admin' },
    ],
    [
      'ヘッダーと Cookie で別項目を補完している場合は両方から解決する',
      {
        'x-keel-tenant-id': 'tenant-a',
        cookie: 'keel_qa_role=viewer',
      },
      { tenant: 'tenant-a', role: 'viewer' },
    ],
    [
      'Cookie が空白のみでヘッダーがある場合はヘッダーを採用する',
      {
        'x-keel-tenant-id': 'tenant-a',
        'x-keel-role': 'admin',
        cookie: 'keel_qa_tenant=%20; keel_qa_role=%20',
      },
      { tenant: 'tenant-a', role: 'admin' },
    ],
    [
      'ヘッダーと Cookie が矛盾している場合はサーバーと同様に null',
      {
        'x-keel-tenant-id': 'tenant-a',
        'x-keel-role': 'admin',
        cookie: 'keel_qa_tenant=tenant-b; keel_qa_role=admin',
      },
      null,
    ],
    ['テナントのみでは null', { 'x-keel-tenant-id': 'tenant-a' }, null],
    ['ロールのみでは null', { 'x-keel-role': 'admin' }, null],
    [
      '同名 Cookie が重複している場合は null',
      { cookie: 'keel_qa_tenant=tenant-a; keel_qa_role=admin; keel_qa_tenant=tenant-b' },
      null,
    ],
    [
      'カンマで連結された重複ヘッダーは null',
      { 'x-keel-tenant-id': 'tenant-a, tenant-b', 'x-keel-role': 'admin' },
      null,
    ],
    [
      '不正なパーセントエンコードの Cookie は例外を投げず null',
      { cookie: 'keel_qa_tenant=%ZZ; keel_qa_role=admin' },
      null,
    ],
    [
      '不完全な UTF-8 パーセントエンコードの Cookie も null',
      { cookie: 'keel_qa_tenant=%E0%A4%A; keel_qa_role=admin' },
      null,
    ],
    [
      '空白のみのヘッダーと Cookie は null',
      { 'x-keel-tenant-id': '   ', 'x-keel-role': 'admin', cookie: 'keel_qa_tenant=%20' },
      null,
    ],
    [
      'ロールの形式が不正な場合は null',
      { 'x-keel-tenant-id': 'tenant-a', 'x-keel-role': 'admin; Path=/' },
      null,
    ],
    [
      'roleSchema に含まれないロール（superuser）はサーバーと同様に null',
      { cookie: 'keel_qa_tenant=tenant-a; keel_qa_role=superuser' },
      null,
    ],
    [
      'roleSchema と大文字小文字が異なるロール（Admin）はサーバーと同様に null',
      { cookie: 'keel_qa_tenant=tenant-a; keel_qa_role=Admin' },
      null,
    ],
    [
      'ユーザー ID のヘッダーと Cookie が矛盾している場合は null',
      {
        'x-keel-tenant-id': 'tenant-a',
        'x-keel-role': 'admin',
        'x-keel-user-id': 'user-1',
        cookie: 'keel_qa_user=user-2',
      },
      null,
    ],
  ])('createKeelQaApp の QA 認証と同じ結果を返す: %s', async (_label, headers, expected) => {
    const serverActor = await readServerActor(AppRoleSchema, headers);

    expect(resolveQaActorFromHeaders({ headers, roleSchema: AppRoleSchema })).toEqual(expected);
    expect(serverActor).toEqual(expected);
  });

  it('ハイフン・アンダースコアを含むロール形式（billing_admin-2）も対応する roleSchema でサーバーと同様に解決する', async () => {
    const headers = { cookie: 'keel_qa_tenant=tenant%2Db; keel_qa_role=billing_admin%2D2' };
    const serverActor = await readServerActor(RoleSchema, headers);

    expect(resolveQaActorFromHeaders({ headers, roleSchema: RoleSchema })).toEqual({
      tenant: 'tenant-b',
      role: 'billing_admin-2',
    });
    expect(serverActor).toEqual({ tenant: 'tenant-b', role: 'billing_admin-2' });
  });
});
