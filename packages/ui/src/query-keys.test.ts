import { QueryObserver } from '@tanstack/react-query';
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { z } from 'zod';
import { createKeelQueryClient } from './query-client.ts';
import { defineQueryKeys, queryParams } from './query-keys.ts';
import type { QueryKeyScopes, QueryParams, StaticQueryKeyName } from './query-keys.type.ts';

const ClientIdSchema = z.string().brand<'ClientId'>();
type ClientId = z.infer<typeof ClientIdSchema>;
type ScopesParameter<TScopes extends QueryKeyScopes> = Parameters<
  typeof defineQueryKeys<'clients', TScopes>
>[1];
type ClientFilter = { readonly q: string; readonly archived: boolean };

const CLIENT_ID = ClientIdSchema.parse('c-1');
const LIST_PATH = '/api/clients?page=2&q=acme';
const DETAIL_PATH = '/api/clients/c-1';
const SESSION_PATH = '/api/me';

const clientQueryKeys = defineQueryKeys('clients', {
  list: queryParams<[page: number, q: string]>(),
  detail: queryParams<[clientId: ClientId]>(),
  search: queryParams<[filter: ClientFilter]>(),
});

const SCOPE_SYMBOL: unique symbol = Symbol('detail');

const sessionQueryKeys = defineQueryKeys('session', {
  me: queryParams<[]>(),
});

describe('defineQueryKeys', () => {
  it('機能・スコープ・引数の順に並ぶキーと、それぞれの接頭辞を返す', () => {
    expect(clientQueryKeys.all).toEqual(['clients']);
    expect(clientQueryKeys.list.all).toEqual(['clients', 'list']);
    expect(clientQueryKeys.list.key(2, 'acme')).toEqual(['clients', 'list', 2, 'acme']);
    expect(clientQueryKeys.detail.all).toEqual(['clients', 'detail']);
    expect(clientQueryKeys.detail.key(CLIENT_ID)).toEqual(['clients', 'detail', 'c-1']);
  });

  it('オブジェクトの引数も、そのままキーに入る', () => {
    expect(clientQueryKeys.search.key({ q: 'acme', archived: false })).toEqual([
      'clients',
      'search',
      { q: 'acme', archived: false },
    ]);
  });

  it('引数のないクエリは、空のタプルを指定したスコープで表す', () => {
    expect(sessionQueryKeys.me.key()).toEqual(['session', 'me']);
  });

  it('機能名・スコープ名のリテラル型と、引数の型を保つ', () => {
    expectTypeOf(clientQueryKeys.all).toEqualTypeOf<readonly ['clients']>();
    expectTypeOf(clientQueryKeys.list.all).toEqualTypeOf<readonly ['clients', 'list']>();
    expectTypeOf(clientQueryKeys.list.key).toEqualTypeOf<
      (page: number, q: string) => readonly ['clients', 'list', number, string]
    >();
    expectTypeOf(clientQueryKeys.detail.key).toEqualTypeOf<
      (clientId: ClientId) => readonly ['clients', 'detail', ClientId]
    >();
    expectTypeOf(sessionQueryKeys.me.key).toEqualTypeOf<() => readonly ['session', 'me']>();
  });

  it('静的に決まらない機能名と空の機能名を型で拒む', () => {
    expectTypeOf<StaticQueryKeyName<'clients'>>().toEqualTypeOf<'clients'>();
    expectTypeOf<StaticQueryKeyName<string>>().toBeNever();
    expectTypeOf<StaticQueryKeyName<''>>().toBeNever();
    expectTypeOf(defineQueryKeys<string, { readonly list: QueryParams<[]> }>)
      .parameter(0)
      .toBeNever();
  });

  it('機能全体の接頭辞と衝突する all と、空のスコープ名を型で拒む', () => {
    expectTypeOf<{ readonly list: QueryParams<[page: number]> }>().toExtend<QueryKeyScopes>();
    expectTypeOf<{ readonly all: QueryParams<[]> }>().not.toExtend<QueryKeyScopes>();
    expectTypeOf<{ readonly '': QueryParams<[]> }>().not.toExtend<QueryKeyScopes>();
  });

  it('実行時のキーと型がずれる数値・シンボル・省略可能・静的に決まらないスコープ名を型で拒む', () => {
    type ListScope = { readonly list: QueryParams<[page: number]> };
    type NumericScope = { readonly 0: QueryParams<[]> };
    type SymbolScope = { readonly [SCOPE_SYMBOL]: QueryParams<[]> };
    type OptionalScope = { readonly list?: QueryParams<[page: number]> };
    type DynamicScope = Readonly<Record<string, QueryParams<[]>>>;

    expectTypeOf<ListScope>().toExtend<ScopesParameter<ListScope>>();
    expectTypeOf<NumericScope>().not.toExtend<ScopesParameter<NumericScope>>();
    expectTypeOf<SymbolScope>().not.toExtend<ScopesParameter<SymbolScope>>();
    expectTypeOf<OptionalScope>().not.toExtend<ScopesParameter<OptionalScope>>();
    expectTypeOf<DynamicScope>().not.toExtend<ScopesParameter<DynamicScope>>();
  });

  it('型引数を省いた queryParams の呼び出しを型で拒む', () => {
    const callWithoutTypeArgument = (missing: never) => queryParams(missing);
    expectTypeOf(callWithoutTypeArgument).toExtend<(missing: never) => QueryParams<never>>();
    expectTypeOf<Parameters<typeof queryParams<never>>>().toEqualTypeOf<[never]>();
    expectTypeOf<Parameters<typeof queryParams<[]>>>().toEqualTypeOf<[]>();
    expectTypeOf<Parameters<typeof queryParams<[id: string]>>>().toEqualTypeOf<[]>();
    expectTypeOf(queryParams<[]>()).toEqualTypeOf<QueryParams<[]>>();
  });

  it('queryParams を通さずに書いたオブジェクトをスコープの定義に使えない', () => {
    expectTypeOf<{
      readonly list: { readonly kind: 'QueryParams' };
    }>().not.toExtend<QueryKeyScopes>();
  });

  it('引数をキーへ写す関数をスコープの定義に書けない', () => {
    expectTypeOf<{ readonly list: (page: number) => [number] }>().not.toExtend<QueryKeyScopes>();
  });
});

const openEveryQuery = async () => {
  const fetchMock = vi.fn<typeof fetch>(async () => new Response('{}', { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);

  const queryClient = createKeelQueryClient();
  const observers = [
    { queryKey: clientQueryKeys.list.key(2, 'acme'), path: LIST_PATH },
    { queryKey: clientQueryKeys.detail.key(CLIENT_ID), path: DETAIL_PATH },
    { queryKey: sessionQueryKeys.me.key(), path: SESSION_PATH },
  ].map(
    ({ queryKey, path }) =>
      new QueryObserver(queryClient, {
        queryKey,
        queryFn: async () => (await fetch(path)).json(),
      }),
  );
  const unsubscribes = observers.map((observer) => observer.subscribe(() => undefined));
  await vi.waitFor(() => {
    expect(observers.map((observer) => observer.getCurrentResult().isSuccess)).toEqual([
      true,
      true,
      true,
    ]);
  });
  fetchMock.mockClear();

  return {
    queryClient,
    readRequestedPaths: () => fetchMock.mock.calls.map(([input]) => String(input)).toSorted(),
    close: () => {
      for (const unsubscribe of unsubscribes) {
        unsubscribe();
      }
      queryClient.clear();
    },
  };
};

describe('接頭辞による無効化', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    ['一覧のスコープ', clientQueryKeys.list.all, [LIST_PATH]],
    ['詳細のスコープ', clientQueryKeys.detail.all, [DETAIL_PATH]],
    ['機能全体', clientQueryKeys.all, [DETAIL_PATH, LIST_PATH]],
    ['個別のキー', clientQueryKeys.list.key(2, 'acme'), [LIST_PATH]],
    ['1 つ目の引数が違うキー', clientQueryKeys.list.key(3, 'acme'), []],
    ['2 つ目の引数が違うキー', clientQueryKeys.list.key(2, 'other'), []],
  ])('%s で無効化すると、対象のクエリだけを再取得する', async (_label, queryKey, expected) => {
    const { queryClient, readRequestedPaths, close } = await openEveryQuery();

    await queryClient.invalidateQueries({ queryKey });

    expect(readRequestedPaths()).toEqual(expected.toSorted());
    close();
  });

  it('オブジェクトの引数は、プロパティの順序が違っても同じクエリになる', () => {
    const queryClient = createKeelQueryClient();
    queryClient.setQueryData(clientQueryKeys.search.key({ q: 'acme', archived: false }), 'cached');

    expect(
      queryClient.getQueryData(clientQueryKeys.search.key({ archived: false, q: 'acme' })),
    ).toBe('cached');
    expect(
      queryClient.getQueryData(clientQueryKeys.search.key({ archived: true, q: 'acme' })),
    ).toBeUndefined();
    queryClient.clear();
  });
});
