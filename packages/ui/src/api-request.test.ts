import { resolve } from 'node:path';
import { IDEMPOTENCY_KEY_HEADER, IdempotencyKeySchema } from '@keel/runtime/idempotency';
import ts from 'typescript';
import { afterEach, beforeAll, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { z } from 'zod';
import type { ApiError } from './api-error.type.ts';
import { apiGet, apiMutation, sendApiMutation } from './api-request.ts';
import type { ApiPathParamName, StaticApiPath } from './api-request.type.ts';

const COMPILE_TIMEOUT_MS = 60_000;

const ClientSchema = z.object({ id: z.string(), companyName: z.string() }).strict().readonly();
type Client = z.infer<typeof ClientSchema>;

const CLIENT: Client = { id: 'c-1', companyName: '株式会社サンプル' };

const LogoSchema = z.object({ logoUrl: z.string().transform((value) => new URL(value).href) });

const stubFetch = (respond: () => Promise<Response>) => {
  const fetchMock = vi.fn<typeof fetch>(respond);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

const stubJson = (body: unknown, status = 200) =>
  stubFetch(async () => new Response(JSON.stringify(body), { status }));

const readSentUrl = (fetchMock: ReturnType<typeof stubFetch>): string =>
  String(fetchMock.mock.lastCall?.[0]);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('apiGet', () => {
  it('GET を同一オリジンの Cookie 付きで送り、検証した応答を返す', async () => {
    const fetchMock = stubJson(CLIENT);

    const result = await apiGet({
      path: '/api/clients/{id}',
      params: { id: 'c-1' },
      schema: ClientSchema,
    });

    expectTypeOf(result._unsafeUnwrap()).toEqualTypeOf<Client>();
    expect(result._unsafeUnwrap()).toEqual(CLIENT);
    expect(fetchMock.mock.calls).toEqual([
      ['/api/clients/c-1', { method: 'GET', headers: {}, credentials: 'same-origin' }],
    ]);
  });

  it('クエリは値のあるものだけを渡した順に付け、配列は同じ名前で繰り返す', async () => {
    const fetchMock = stubJson(CLIENT);

    await apiGet({
      path: '/api/clients',
      query: {
        page: 1,
        q: '検索 & 語',
        archived: false,
        sort: undefined,
        tag: ['a', 'b'],
        none: [],
      },
      schema: ClientSchema,
    });

    expect(readSentUrl(fetchMock)).toBe(
      '/api/clients?page=1&q=%E6%A4%9C%E7%B4%A2+%26+%E8%AA%9E&archived=false&tag=a&tag=b',
    );
  });

  it('値のあるクエリが 1 つもなければ ? を付けない', async () => {
    const fetchMock = stubJson(CLIENT);

    await apiGet({ path: '/api/me', query: { q: undefined }, schema: ClientSchema });

    expect(readSentUrl(fetchMock)).toBe('/api/me');
  });

  it('パスパラメータを区切り文字ごとにエンコードして、書かれた位置へ入れる', async () => {
    const fetchMock = stubJson(CLIENT);

    await apiGet({
      path: '/api/clients/{clientId}/files/{name}.csv',
      params: { name: '$&/請求?#', clientId: 7 },
      schema: ClientSchema,
    });

    expect(readSentUrl(fetchMock)).toBe(
      '/api/clients/7/files/%24%26%2F%E8%AB%8B%E6%B1%82%3F%23.csv',
    );
  });

  it.each([
    ['空文字', ''],
    ['1 つ上の階層', '..'],
    ['同じ階層', '.'],
    ['エンコードできない文字', '\ud800'],
  ])('別のパスへ届くパラメータ（%s）は送信せずに失敗にする', async (_label, id) => {
    const fetchMock = stubJson(CLIENT);

    const result = await apiGet({
      path: '/api/clients/{id}',
      params: { id },
      schema: ClientSchema,
    });

    expect(result._unsafeUnwrapErr()).toEqual({ kind: 'NotSent', reason: 'InvalidRequest' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['/api/clients/{}', '/api/clients/{a{b}', '/api/clients/{id', '/api/clients/id}'])(
    '型を迂回して渡されたかっこの崩れたパス（%s）は、送信できないパラメータと同じ失敗にする',
    async (path) => {
      const fetchMock = stubJson(CLIENT);
      const params = { '': 'c-1', b: 'c-1' };

      const result = await apiGet({
        path: z.custom<'/api/clients/{b}'>((value) => typeof value === 'string').parse(path),
        params,
        schema: ClientSchema,
      });
      const unsendable = await apiGet({
        path: '/api/clients/{id}',
        params: { id: '' },
        schema: ClientSchema,
      });

      expect(result._unsafeUnwrapErr()).toEqual(unsendable._unsafeUnwrapErr());
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it('スキーマに合わない応答を UnexpectedResponse にする', async () => {
    stubJson({ id: 'c-1' });

    const result = await apiGet({ path: '/api/me', schema: ClientSchema });

    expect(result._unsafeUnwrapErr()).toEqual({ kind: 'UnexpectedResponse', status: 200 });
  });

  it('応答のスキーマの transform が例外を投げても、reject せず UnexpectedResponse にする', async () => {
    stubJson({ logoUrl: '/logo.png' });

    const result = await apiGet({ path: '/api/me', schema: LogoSchema });

    expect(result._unsafeUnwrapErr()).toEqual({ kind: 'UnexpectedResponse', status: 200 });
  });

  it('API のエラー応答を、項目別エラーを含む ApiError にする', async () => {
    const error = {
      code: 'INVALID_ARGUMENT',
      message: '入力内容に誤りがあります',
      fieldErrors: [{ field: 'q', message: '200 文字以内で入力してください' }],
      retryable: false,
    };
    stubJson({ error }, 400);

    const result = await apiGet({ path: '/api/clients', schema: ClientSchema });

    expect(result._unsafeUnwrapErr()).toEqual({ kind: 'ApiError', status: 400, ...error });
  });

  it('通信できなければ NetworkError にする', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockRejectedValue(new TypeError('offline')));

    const result = await apiGet({ path: '/api/me', schema: ClientSchema });

    expectTypeOf(result._unsafeUnwrapErr()).toEqualTypeOf<ApiError>();
    expect(result._unsafeUnwrapErr()).toEqual({ kind: 'NetworkError' });
  });
});

describe('apiMutation', () => {
  const KEY = IdempotencyKeySchema.parse('key-1');

  it('記述を作るだけでは送信しない', () => {
    const fetchMock = stubJson(CLIENT);

    apiMutation({ method: 'POST', path: '/api/clients', body: CLIENT, schema: ClientSchema });

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['POST', 'PUT', 'PATCH'] as const)(
    '%s は JSON の本文と冪等キーを付けて送り、検証した応答を返す',
    async (method) => {
      const fetchMock = stubJson(CLIENT);
      const request = apiMutation({
        method,
        path: '/api/clients/{id}',
        params: { id: 'c-1' },
        body: { version: 2, companyName: '株式会社更新', memo: undefined },
        schema: ClientSchema,
      });

      const result = await sendApiMutation(request, KEY);

      expectTypeOf(result._unsafeUnwrap()).toEqualTypeOf<Client>();
      expect(result._unsafeUnwrap()).toEqual(CLIENT);
      expect(fetchMock.mock.calls).toEqual([
        [
          '/api/clients/c-1',
          {
            method,
            headers: { [IDEMPOTENCY_KEY_HEADER]: 'key-1', 'content-type': 'application/json' },
            body: '{"companyName":"株式会社更新","version":2}',
            credentials: 'same-origin',
          },
        ],
      ]);
    },
  );

  it('クエリと本文のキーの順序だけが違う 2 つの記述を、同じ URL と本文で送る', async () => {
    const fetchMock = stubJson(CLIENT);
    const target = { method: 'POST', path: '/api/clients', schema: ClientSchema } as const;

    await sendApiMutation(
      apiMutation({
        ...target,
        query: { b: ['2', '1'], a: 1 },
        body: { z: [{ d: 1, c: undefined, b: null }, 'x'], a: { y: 1, x: 2 } },
      }),
      KEY,
    );
    await sendApiMutation(
      apiMutation({
        ...target,
        query: { a: 1, b: ['2', '1'] },
        body: { a: { x: 2, y: 1 }, z: [{ b: null, d: 1 }, 'x'] },
      }),
      KEY,
    );

    const [first, second] = fetchMock.mock.calls;
    expect(first).toEqual(second);
    expect(first?.[0]).toBe('/api/clients?a=1&b=2&b=1');
    expect(first?.[1]?.body).toBe('{"a":{"x":2,"y":1},"z":[{"b":null,"d":1},"x"]}');
  });

  it('JSON にできない本文は送信せずに失敗にする', async () => {
    const fetchMock = stubJson(CLIENT);
    const cyclic: Record<string, unknown> = {};
    cyclic['self'] = cyclic;

    const result = await sendApiMutation(
      apiMutation({
        method: 'POST',
        path: '/api/clients',
        body: z
          .custom<string>((value) => typeof value === 'object' && value !== null)
          .parse(cyclic),
        schema: ClientSchema,
      }),
      KEY,
    );

    expect(result._unsafeUnwrapErr()).toEqual({ kind: 'NotSent', reason: 'InvalidRequest' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('応答のスキーマの transform が例外を投げても、reject せず UnexpectedResponse にする', async () => {
    stubJson({ logoUrl: '/logo.png' }, 201);

    const result = await sendApiMutation(
      apiMutation({ method: 'POST', path: '/api/clients', body: CLIENT, schema: LogoSchema }),
      KEY,
    );

    expect(result._unsafeUnwrapErr()).toEqual({ kind: 'UnexpectedResponse', status: 201 });
  });

  it('DELETE は楽観ロックの version をクエリで渡し、本文と content-type を付けない', async () => {
    const fetchMock = stubJson(CLIENT);

    await sendApiMutation(
      apiMutation({
        method: 'DELETE',
        path: '/api/clients/{id}',
        params: { id: 'c-1' },
        query: { version: 3 },
        schema: ClientSchema,
      }),
      KEY,
    );

    expect(fetchMock.mock.calls).toEqual([
      [
        '/api/clients/c-1?version=3',
        {
          method: 'DELETE',
          headers: { [IDEMPOTENCY_KEY_HEADER]: 'key-1' },
          credentials: 'same-origin',
        },
      ],
    ]);
  });
});

describe('本文のない応答', () => {
  const KEY = IdempotencyKeySchema.parse('key-1');

  const stubNoContent = () => stubFetch(async () => new Response(null, { status: 204 }));

  it("schema に 'noContent' を書いた GET と更新は、204 を undefined の成功にする", async () => {
    stubNoContent();

    const read = await apiGet({ path: '/api/ping', schema: 'noContent' });
    const deleted = await sendApiMutation(
      apiMutation({
        method: 'DELETE',
        path: '/api/clients/{id}',
        params: { id: 'c-1' },
        schema: 'noContent',
      }),
      KEY,
    );

    expectTypeOf(read._unsafeUnwrap()).toEqualTypeOf<undefined>();
    expectTypeOf(deleted._unsafeUnwrap()).toEqualTypeOf<undefined>();
    expect([read.isOk(), deleted.isOk()]).toEqual([true, true]);
  });

  it("schema に 'noContent' を書いて本文が来たら UnexpectedResponse にする", async () => {
    stubJson(CLIENT);

    const result = await apiGet({ path: '/api/ping', schema: 'noContent' });

    expect(result._unsafeUnwrapErr()).toEqual({ kind: 'UnexpectedResponse', status: 200 });
  });

  it.each([
    ['本文の形を決めたスキーマ', ClientSchema],
    ['undefined を許すスキーマ', z.undefined()],
  ])('%sを書いて 204 が来たら UnexpectedResponse にする', async (_label, schema) => {
    stubNoContent();

    const result = await apiGet({ path: '/api/ping', schema });

    expect(result._unsafeUnwrapErr()).toEqual({ kind: 'UnexpectedResponse', status: 204 });
  });
});

describe('パスの型', () => {
  it('{名前} をすべて取り出す', () => {
    expectTypeOf<ApiPathParamName<'/api/clients'>>().toBeNever();
    expectTypeOf<ApiPathParamName<'/api/clients/{clientId}/files/{name}.csv'>>().toEqualTypeOf<
      'clientId' | 'name'
    >();
  });

  it('静的に決まらないパスと、クエリやかっこの崩れを含むパスを拒む', () => {
    expectTypeOf<StaticApiPath<'/api/clients/{id}'>>().toEqualTypeOf<'/api/clients/{id}'>();
    expectTypeOf<StaticApiPath<string>>().toBeNever();
    expectTypeOf<StaticApiPath<`/api/clients/${string}`>>().toBeNever();
    expectTypeOf<StaticApiPath<'/api/clients?page=1'>>().toBeNever();
    expectTypeOf<StaticApiPath<'/api/clients#top'>>().toBeNever();
    expectTypeOf<StaticApiPath<'/api/clients/{id'>>().toBeNever();
    expectTypeOf<StaticApiPath<'/api/clients/id}'>>().toBeNever();
  });

  it('空の名前と、予約文字や / を含む名前のプレースホルダを拒む', () => {
    expectTypeOf<StaticApiPath<'/api/clients/{}'>>().toBeNever();
    expectTypeOf<StaticApiPath<'/api/clients/{a{b}'>>().toBeNever();
    expectTypeOf<StaticApiPath<'/api/clients/{a{b}/{b}'>>().toBeNever();
    expectTypeOf<StaticApiPath<'/api/clients/{a?b}'>>().toBeNever();
    expectTypeOf<StaticApiPath<'/api/clients/{a#b}'>>().toBeNever();
    expectTypeOf<StaticApiPath<'/api/clients/{a/b}'>>().toBeNever();
    expectTypeOf<StaticApiPath<'/api/clients/{id}/files/{}'>>().toBeNever();
  });

  it('複数のパスのユニオンを拒む', () => {
    expectTypeOf<StaticApiPath<'/api/a' | '/api/b'>>().toBeNever();
    expectTypeOf<StaticApiPath<'/api/a' | '/api/b?page=1'>>().toBeNever();
    expectTypeOf<StaticApiPath<'/api/a' | `/api/b/${string}`>>().toBeNever();
    expectTypeOf<StaticApiPath<'/api/a' | '/api/b/{id'>>().toBeNever();
  });
});

const packageRoot = resolve(import.meta.dirname, '..');
const snippetDirectory = `${packageRoot}/api-misuse-snippets/`;
const snippetPath = (name: string): string => `${snippetDirectory}${name}.ts`;

const PRELUDE = `
import { type AffectedQueries, type AffectedQuery, apiGet, apiMutation, type ApiMutationRequest, useAppMutation } from '@keel/ui';
import { z } from 'zod';
const ClientSchema = z.object({ id: z.string().brand<'ClientId'>() }).strict().readonly();
type Client = z.infer<typeof ClientSchema>;
declare const id: Client['id'];
declare const text: string;
declare const affectedQueries: () => AffectedQueries;
declare const archive: (id: Client['id']) => ApiMutationRequest<Client>;
declare const removeClient: (id: Client['id']) => ApiMutationRequest<Client, 'DELETE'>;
declare const archiveOrRemove: (id: Client['id']) => ApiMutationRequest<Client, 'POST' | 'DELETE'>;
declare const input: { readonly version: number; readonly name: Client['id']; readonly memo?: string };
declare const query: { readonly page: number; readonly q: string | undefined };
`;

const VALID: Readonly<Record<string, string>> = {
  '影響するクエリを型注釈つきで組み立てて useAppMutation に渡す':
    "const list: AffectedQuery = { queryKey: ['clients', 'list'] }; const affected: AffectedQueries = { invalidate: [list], remove: [] }; useAppMutation({ request: archive, affectedQueries: () => affected });",
  'パラメータのない GET': "apiGet({ path: '/api/clients', schema: ClientSchema });",
  'Newtype のパラメータとクエリを渡す GET':
    "apiGet({ path: '/api/clients/{id}', params: { id }, query, schema: ClientSchema });",
  '本文を渡す PATCH':
    "const request: ApiMutationRequest<Client> = apiMutation({ method: 'PATCH', path: '/api/clients/{id}', params: { id }, body: input, schema: ClientSchema });",
  '本文のない POST':
    "apiMutation({ method: 'POST', path: '/api/clients/{id}/archive', params: { id }, schema: ClientSchema });",
  'クエリを渡す DELETE':
    "apiMutation({ method: 'DELETE', path: '/api/clients/{id}', params: { id }, query: { version: 1 }, schema: ClientSchema });",
  'DELETE と書いた注釈の DELETE':
    "const request: ApiMutationRequest<Client, 'DELETE'> = apiMutation({ method: 'DELETE', path: '/api/clients/{id}', params: { id }, schema: ClientSchema });",
  本文のない応答を宣言する更新:
    "const request: ApiMutationRequest<undefined> = apiMutation({ method: 'POST', path: '/api/clients/{id}/archive', params: { id }, schema: 'noContent' });",
  '更新の記述を useAppMutation に渡す':
    'useAppMutation({ request: archive, affectedQueries }).mutate(id);',
  'DELETE で消すクエリがないことを書く':
    'useAppMutation({ request: removeClient, affectedQueries: () => ({ invalidate: [], remove: [] }) }).mutate(id);',
  'DELETE の affectedQueries を request より先に書く':
    'useAppMutation({ affectedQueries: (id) => ({ invalidate: [], remove: [{ queryKey: [id] }] }), request: removeClient }).mutate(id);',
  'DELETE の記述をその場で書く':
    "useAppMutation({ request: (id: Client['id']) => apiMutation({ method: 'DELETE', path: '/api/clients/{id}', params: { id }, schema: ClientSchema }), affectedQueries: (id) => ({ invalidate: [], remove: [{ queryKey: [id] }] }) }).mutate(id);",
};

const NOT_ASSIGNABLE = 2322;
const NOT_ASSIGNABLE_ARGUMENT = 2345;
const UNKNOWN_PROPERTY = 2353;
const UNDEFINED_MEMBER = 2339;
const MISSING_PROPERTY = 2741;

const MISUSES: readonly (readonly [string, string, number, string])[] = [
  [
    'GET に更新系のメソッドを渡す',
    "apiGet({ path: '/api/clients', schema: ClientSchema, method: 'POST' });",
    NOT_ASSIGNABLE,
    'undefined',
  ],
  [
    'GET に本文を渡す',
    "apiGet({ path: '/api/clients', schema: ClientSchema, body: { id } });",
    NOT_ASSIGNABLE,
    'undefined',
  ],
  [
    'パスパラメータを渡し忘れる',
    "apiGet({ path: '/api/clients/{id}', schema: ClientSchema });",
    NOT_ASSIGNABLE_ARGUMENT,
    "'params' is missing",
  ],
  [
    'パスパラメータの名前を間違える',
    "apiGet({ path: '/api/clients/{id}', params: { clientId: id }, schema: ClientSchema });",
    UNKNOWN_PROPERTY,
    "'clientId'",
  ],
  [
    'パスにないパラメータを足す',
    "apiGet({ path: '/api/clients/{id}', params: { id, page: 1 }, schema: ClientSchema });",
    UNKNOWN_PROPERTY,
    "'page'",
  ],
  [
    'パラメータのないパスに params を渡す',
    "apiGet({ path: '/api/clients', params: { id }, schema: ClientSchema });",
    NOT_ASSIGNABLE,
    'undefined',
  ],
  [
    'テンプレート文字列でパスを組み立てる',
    'apiGet({ path: `/api/clients/${id}`, schema: ClientSchema });',
    NOT_ASSIGNABLE,
    "'never'",
  ],
  [
    'クエリをパスに直接書く',
    "apiGet({ path: '/api/clients?page=1', schema: ClientSchema });",
    NOT_ASSIGNABLE,
    "'never'",
  ],
  [
    '条件式で 2 つのパスから選ぶ',
    "declare const cond: boolean; apiGet({ path: cond ? '/api/a' : '/api/b', schema: ClientSchema });",
    NOT_ASSIGNABLE,
    "'never'",
  ],
  [
    '条件式の片方でクエリをパスに書く',
    "declare const cond: boolean; apiGet({ path: cond ? '/api/a' : '/api/b?page=1', schema: ClientSchema });",
    NOT_ASSIGNABLE,
    "'never'",
  ],
  [
    '条件式の片方でテンプレート文字列を使う',
    "declare const cond: boolean; apiGet({ path: cond ? '/api/a' : `/api/b/${id}`, schema: ClientSchema });",
    NOT_ASSIGNABLE,
    "'never'",
  ],
  [
    '条件式の片方でかっこを閉じ忘れる',
    "declare const cond: boolean; apiGet({ path: cond ? '/api/a' : '/api/b/{id', schema: ClientSchema });",
    NOT_ASSIGNABLE,
    "'never'",
  ],
  [
    'プレースホルダの名前を書かない',
    "apiGet({ path: '/api/clients/{}', params: { '': id }, schema: ClientSchema });",
    NOT_ASSIGNABLE,
    "'never'",
  ],
  [
    'プレースホルダの名前に { を入れる',
    "apiGet({ path: '/api/clients/{a{b}', params: { 'a{b': id }, schema: ClientSchema });",
    NOT_ASSIGNABLE,
    "'never'",
  ],
  [
    'プレースホルダの名前に ? を入れる',
    "apiGet({ path: '/api/clients/{a?b}', params: { 'a?b': id }, schema: ClientSchema });",
    NOT_ASSIGNABLE,
    "'never'",
  ],
  [
    'プレースホルダの名前に / を入れる',
    "apiGet({ path: '/api/clients/{a/b}', params: { 'a/b': id }, schema: ClientSchema });",
    NOT_ASSIGNABLE,
    "'never'",
  ],
  [
    '/api/ の外へ送る',
    "apiGet({ path: '//example.com/clients', schema: ClientSchema });",
    NOT_ASSIGNABLE,
    "'never'",
  ],
  [
    'string 型の変数をパスに渡す',
    'apiGet({ path: text, schema: ClientSchema });',
    NOT_ASSIGNABLE,
    "'never'",
  ],
  [
    'オブジェクトをクエリに渡す',
    "apiGet({ path: '/api/clients', query: { createdAfter: new Date(0) }, schema: ClientSchema });",
    NOT_ASSIGNABLE,
    "'Date'",
  ],
  [
    '応答のスキーマを省略する',
    "apiGet({ path: '/api/clients' });",
    NOT_ASSIGNABLE_ARGUMENT,
    "'schema' is missing",
  ],
  [
    '本文なしの宣言を書き間違える',
    "apiGet({ path: '/api/clients', schema: 'none' });",
    NOT_ASSIGNABLE,
    '"none"',
  ],
  [
    '更新の記述に GET を渡す',
    "apiMutation({ method: 'GET', path: '/api/clients', schema: ClientSchema });",
    NOT_ASSIGNABLE,
    '"GET"',
  ],
  [
    '更新のパスパラメータを渡し忘れる',
    "apiMutation({ method: 'PATCH', path: '/api/clients/{id}', body: input, schema: ClientSchema });",
    NOT_ASSIGNABLE_ARGUMENT,
    "'params' is missing",
  ],
  [
    'DELETE に本文を渡す',
    "apiMutation({ method: 'DELETE', path: '/api/clients', body: input, schema: ClientSchema });",
    NOT_ASSIGNABLE,
    'undefined',
  ],
  [
    'DELETE を、DELETE と書かない注釈で隠す',
    "const request: ApiMutationRequest<Client> = apiMutation({ method: 'DELETE', path: '/api/clients', schema: ClientSchema });",
    NOT_ASSIGNABLE,
    '"DELETE"',
  ],
  [
    'JSON にできない本文を渡す',
    "apiMutation({ method: 'POST', path: '/api/files', body: new FormData(), schema: ClientSchema });",
    NOT_ASSIGNABLE,
    "'FormData'",
  ],
  [
    '本文に Date を入れる',
    "apiMutation({ method: 'POST', path: '/api/files', body: { at: new Date(0) }, schema: ClientSchema });",
    NOT_ASSIGNABLE,
    "'Date'",
  ],
  [
    'ヘッダーを手で付ける',
    "apiMutation({ method: 'POST', path: '/api/clients', headers: {}, schema: ClientSchema });",
    UNKNOWN_PROPERTY,
    "'headers'",
  ],
  [
    '更新の記述を手で組み立てる',
    "const request: ApiMutationRequest<Client> = { method: 'POST', path: '/api/clients', schema: ClientSchema };",
    UNKNOWN_PROPERTY,
    "'method'",
  ],
  [
    '更新の記述をアプリから送信する',
    "apiMutation({ method: 'POST', path: '/api/clients', schema: ClientSchema }).send();",
    UNDEFINED_MEMBER,
    "'send' does not exist",
  ],
  [
    '1 回の更新で 2 つの記述を返す',
    'useAppMutation({ request: (id: Client["id"]) => [archive(id), archive(id)], affectedQueries });',
    NOT_ASSIGNABLE,
    'ApiMutationRequest',
  ],
  [
    '更新の前に別の API を待つ',
    'useAppMutation({ request: async (id: Client["id"]) => archive(id), affectedQueries });',
    NOT_ASSIGNABLE,
    'ApiMutationRequest',
  ],
  [
    '更新の中で GET を送って返す',
    "useAppMutation({ request: () => apiGet({ path: '/api/clients', schema: ClientSchema }), affectedQueries });",
    MISSING_PROPERTY,
    'ApiMutationRequest',
  ],
  [
    'request の代わりに mutationFn を渡す',
    "useAppMutation({ mutationFn: () => apiGet({ path: '/api/me', schema: ClientSchema }), affectedQueries });",
    UNKNOWN_PROPERTY,
    "'mutationFn'",
  ],
  [
    'request と mutationFn を両方渡す',
    "useAppMutation({ request: archive, affectedQueries, mutationFn: () => apiGet({ path: '/api/me', schema: ClientSchema }) });",
    UNKNOWN_PROPERTY,
    "'mutationFn'",
  ],
  [
    '並行して送る指定（concurrency）を渡す',
    "useAppMutation({ request: archive, affectedQueries, concurrency: 'allow' });",
    UNKNOWN_PROPERTY,
    "'concurrency'",
  ],
  [
    'request を渡さない',
    "useAppMutation({ successMessage: '保存しました' });",
    NOT_ASSIGNABLE_ARGUMENT,
    'missing the following properties from type',
  ],
  [
    'request に冪等キーを受け取らせる',
    "useAppMutation({ request: (id: Client['id'], meta: { readonly idempotencyKey: string }) => archive(id), affectedQueries });",
    NOT_ASSIGNABLE,
    'ApiMutationRequest',
  ],
  [
    '更新が影響するクエリを書き忘れる',
    'useAppMutation({ request: archive });',
    NOT_ASSIGNABLE_ARGUMENT,
    "'affectedQueries' is missing",
  ],
  [
    'DELETE で remove を書かない',
    'useAppMutation({ request: removeClient, affectedQueries: () => ({ invalidate: [] }) });',
    MISSING_PROPERTY,
    "'remove' is missing",
  ],
  [
    'DELETE で remove を書かず、affectedQueries を request より先に書く',
    'useAppMutation({ affectedQueries: (_id) => ({ invalidate: [] }), request: removeClient });',
    MISSING_PROPERTY,
    "'remove' is missing",
  ],
  [
    'その場で書いた DELETE で remove を書かない',
    "useAppMutation({ request: (id: Client['id']) => apiMutation({ method: 'DELETE', path: '/api/clients/{id}', params: { id }, schema: ClientSchema }), affectedQueries: () => ({ invalidate: [] }) });",
    MISSING_PROPERTY,
    "'remove' is missing",
  ],
  [
    'DELETE になりうる更新で remove を書かない',
    'useAppMutation({ request: archiveOrRemove, affectedQueries: () => ({ invalidate: [] }) });',
    MISSING_PROPERTY,
    "'remove' is missing",
  ],
  [
    '更新の結果を待って、画面側で次の処理をつなぐ（mutateAsync）',
    'useAppMutation({ request: archive, affectedQueries }).mutateAsync(id);',
    UNDEFINED_MEMBER,
    "'mutateAsync' does not exist",
  ],
  [
    '更新の結果を mutate の戻り値で受け取る',
    'useAppMutation({ request: archive, affectedQueries }).mutate(id).map(() => id);',
    UNDEFINED_MEMBER,
    "'map' does not exist on type 'void'",
  ],
  [
    '冪等キーを画面から作り直す（resetIdempotencyKey）',
    'useAppMutation({ request: archive, affectedQueries }).resetIdempotencyKey();',
    UNDEFINED_MEMBER,
    "'resetIdempotencyKey' does not exist",
  ],
  [
    '別の種類の変数で更新を始める',
    'useAppMutation({ request: archive, affectedQueries }).mutate({ id });',
    NOT_ASSIGNABLE_ARGUMENT,
    'BRAND<"ClientId">',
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
  const program = ts.createProgram(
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
  );
  return ts.getPreEmitDiagnostics(program);
};

describe('公開した型定義（.d.ts）を使う側での、API 呼び出しの誤用', () => {
  const messages = new Map<string, readonly string[]>();

  beforeAll(() => {
    const config = readBuildConfig();
    const snippets = [
      ...Object.entries(VALID),
      ...MISUSES.map(([name, code]): readonly [string, string] => [name, code]),
    ];
    const diagnostics = listDiagnostics(
      new Map([
        ...emitDeclarations(config),
        ...snippets.map(([, code], index): readonly [string, string] => [
          snippetPath(`case-${index}`),
          `${PRELUDE}${code}\n`,
        ]),
      ]),
      { ...config.options, rootDir: packageRoot, noEmit: true, emitDeclarationOnly: false },
    );
    for (const [index, [name]] of snippets.entries()) {
      messages.set(
        name,
        diagnostics
          .filter(
            ({ file }) => file === undefined || file.fileName === snippetPath(`case-${index}`),
          )
          .map(
            ({ code, messageText }) =>
              `TS${code}: ${ts.flattenDiagnosticMessageText(messageText, ' ')}`,
          ),
      );
    }
  }, COMPILE_TIMEOUT_MS);

  it.each(Object.keys(VALID))('正しい使い方はコンパイルできる: %s', (name) => {
    expect(messages.get(name)).toEqual([]);
  });

  it.each(MISUSES)('コンパイルエラーになる: %s', (name, _code, errorCode, expected) => {
    expect(messages.get(name)).toEqual([expect.stringMatching(`^TS${errorCode}: `)]);
    expect(messages.get(name)?.[0]).toContain(expected);
  });
});
