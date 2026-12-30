import { okAsync } from 'neverthrow';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { z as foreignZod } from '../node_modules/zod/index.cjs';
import { keelMutationRoute, keelPublicRoute } from './keel-route.ts';
import {
  KEEL_ROUTE,
  type KeelMutationRouteResponse,
  type KeelRoutePath,
  type KeelRouteResponse,
  type RegisteredRoute,
} from './keel-route.type.ts';
import { listRouteIssues, sortRoutesBySpecificity } from './keel-route-issues.ts';
import { newRecordIdSchema } from './record-id.ts';

const newRegisteredRoute = (
  path: KeelRoutePath,
  request: Partial<Readonly<Record<'params' | 'query', z.AnyZodObject>>> = {},
  response: KeelRouteResponse = { status: 204, description: 'none' },
): RegisteredRoute => ({
  method: 'GET',
  path,
  definition: keelPublicRoute({
    method: 'get',
    path,
    request,
    response,
    handler: () => okAsync(undefined),
  })[KEEL_ROUTE],
});

const newParams = (...names: readonly string[]): z.AnyZodObject =>
  z.object(Object.fromEntries(names.map((name) => [name, newRecordIdSchema('clients')]))).strict();

const listProblems = (route: RegisteredRoute): readonly string[] =>
  listRouteIssues([route]).map(({ problem }) => problem);

const newMutationRoute = (
  path: KeelRoutePath,
  response: KeelMutationRouteResponse = { status: 204, description: 'none' },
  request: Partial<Readonly<Record<'params', z.AnyZodObject>>> = path.includes('{id}')
    ? { params: newParams('id') }
    : {},
): RegisteredRoute => ({
  method: 'POST',
  path,
  definition: keelMutationRoute({
    method: 'post',
    path,
    access: ['admin'],
    request,
    response,
    handler: () => okAsync(undefined),
  })[KEEL_ROUTE],
});

const newLegacyRoute = (path: string, method = 'GET'): RegisteredRoute => ({
  method,
  path,
  definition: undefined,
});
const newRoute = (path: KeelRoutePath): RegisteredRoute =>
  newRegisteredRoute(path, {
    params: newParams(...[...path.matchAll(/\{(\w+)\}/g)].flatMap(([, name]) => name ?? [])),
  });

describe('path と params の一致', () => {
  it.each<readonly [KeelRoutePath, readonly string[]]>([
    ['/api/clients', []],
    ['/api/clients/{id}', ['id']],
    ['/api/{clientId}/notes/{note-id}', ['note-id', 'clientId']],
  ])('%s と params %j は問題にしない', (path, names) => {
    expect(listRouteIssues([newRegisteredRoute(path, { params: newParams(...names) })])).toEqual(
      [],
    );
  });

  it.each<readonly [KeelRoutePath, readonly string[], readonly string[]]>([
    ['/api/{id}', [], ['path の {id} が params にありません']],
    ['/api', ['id'], ['params の id が path にありません']],
    [
      '/api/{x}',
      ['id'],
      ['path の {x} が params にありません', 'params の id が path にありません'],
    ],
    ['/api/{id}/{id}', ['id'], ['path に {id} が 2 回以上あります']],
    ['/api/{id}.csv', [], ["path の '{id}.csv' は書けない形です"]],
    ['/api/:id', [], ["path の ':id' は書けない形です"]],
    ['/api/*', [], ["path の '*' は書けない形です"]],
  ])('%s と params %j の誤りを報告する', (path, names, problems) => {
    expect(listProblems(newRegisteredRoute(path, { params: newParams(...names) }))).toEqual(
      problems,
    );
  });

  it('params を宣言していなければ、path の名前をすべて報告する', () => {
    expect(listProblems(newRegisteredRoute('/api/{a}/{b}'))).toEqual([
      'path の {a} が params にありません',
      'path の {b} が params にありません',
    ]);
  });
});

describe('パスパラメータのスキーマ', () => {
  const listParamProblems = (id: z.ZodTypeAny): readonly string[] =>
    listProblems(newRegisteredRoute('/api/{id}', { params: z.object({ id }).strict() }));

  it.each<readonly [string, z.ZodTypeAny]>([
    ['ID のスキーマ', newRecordIdSchema('clients')],
    ['説明を付けた ID のスキーマ', newRecordIdSchema('clients').describe('取引先')],
    ['z.enum', z.enum(['open', 'closed'])],
    ['別インスタンスの z.enum', foreignZod.enum(['open', 'closed'])],
  ])('%sは問題にしない', (_name, schema) => {
    expect(listParamProblems(schema)).toEqual([]);
  });

  it.each<readonly [string, z.ZodTypeAny, string]>([
    ['z.string()', z.string(), 'ZodString'],
    ['z.string().min(1)', z.string().min(1), 'ZodString'],
    ['z.string().uuid()', z.string().uuid(), 'ZodString'],
    [
      'ID のスキーマの型だけをまねた brand',
      z.string().brand<'RecordId'>().brand<'clients'>(),
      'ZodBranded',
    ],
    ['optional の ID', newRecordIdSchema('clients').optional(), 'ZodOptional'],
  ])('%sを報告する', (_name, schema, kind) => {
    expect(listParamProblems(schema)).toEqual([
      `params の id は、ID のスキーマでも z.enum でもありません (${kind})`,
    ]);
  });
});

describe('配列かどうかを判定できない query', () => {
  const tags = z.array(z.string());
  const listQueryProblems = (tag: z.ZodTypeAny): readonly string[] =>
    listProblems(newRegisteredRoute('/api/x', { query: z.object({ tag }).strict() }));

  it.each<readonly [string, z.ZodTypeAny]>([
    ['配列', tags.optional().default([])],
    ['文字列との union', z.union([z.literal('all'), tags])],
    ['オブジェクトの項目の z.lazy', z.object({ name: z.lazy(() => z.string()) })],
    ['pipe の出力側の z.lazy', z.string().pipe(z.lazy(() => z.string()))],
  ])('%s は問題にしない', (_name, schema) => {
    expect(listQueryProblems(schema)).toEqual([]);
  });

  it.each<readonly [string, z.ZodTypeAny, string]>([
    ['z.lazy', z.lazy(() => tags), 'ZodLazy'],
    ['z.intersection', tags.and(tags), 'ZodIntersection'],
    [
      'optional と readonly',
      z
        .lazy(() => tags)
        .optional()
        .readonly(),
      'ZodLazy',
    ],
    [
      'nullable と default',
      z
        .lazy(() => tags)
        .nullable()
        .default(['a']),
      'ZodLazy',
    ],
    [
      'catch と brand',
      z
        .lazy(() => tags)
        .catch(['a'])
        .brand<'Tags'>(),
      'ZodLazy',
    ],
    ['refine', tags.and(tags).refine(() => true), 'ZodIntersection'],
    ['pipe の入力側', z.lazy(() => tags).pipe(tags), 'ZodLazy'],
    ['union の選択肢', z.union([z.literal('all'), z.lazy(() => tags)]), 'ZodLazy'],
    ['別インスタンスの Zod', foreignZod.lazy(() => foreignZod.string()).optional(), 'ZodLazy'],
  ])('%s を報告する', (_name, schema, kind) => {
    expect(listQueryProblems(schema)).toEqual([
      `query の tag は、配列かどうかを判定できない ${kind} を含みます`,
    ]);
  });
});

describe('応答スキーマ', () => {
  it.each<readonly [string, z.ZodTypeAny]>([
    ['z.bigint()', z.bigint()],
    ['bigint の z.literal', z.literal(1n)],
  ])('JSON にできない %s を報告する', (_name, total) => {
    expect(
      listRouteIssues([
        newRegisteredRoute(
          '/api/x',
          {},
          { status: 200, description: 'ok', schema: z.object({ total: total.optional() }) },
        ),
      ]),
    ).toEqual([
      {
        route: 'GET /api/x',
        problem: '応答スキーマの total に、JSON にできない bigint があります',
        remedy: 'z.number() か z.string() にして、handler で変換してください',
      },
    ]);
  });
});

describe('更新系のルート', () => {
  it.each<readonly [string, 200 | 201, z.ZodTypeAny, string]>([
    ['transform', 201, z.string().transform(Number), 'ZodEffects'],
    ['transform', 200, z.string().transform(Number), 'ZodEffects'],
    ['pipe の入力側の transform', 201, z.string().transform(Number).pipe(z.number()), 'ZodEffects'],
    ['z.bigint()', 201, z.bigint(), 'bigint'],
  ])('%s を含む %i の応答スキーマを報告する', (_name, status, total, kind) => {
    expect(
      listProblems(
        newMutationRoute('/api/x', { status, description: 'ok', schema: z.object({ total }) }),
      ),
    ).toEqual([expect.stringMatching(new RegExp(`^応答スキーマの total に.*${kind}`))]);
  });

  it('問題のない 201 と 204 は報告しない', () => {
    expect(
      listRouteIssues([
        newMutationRoute('/api/x', {
          status: 201,
          description: 'ok',
          schema: z.object({ id: z.string() }),
        }),
        newMutationRoute('/api/x/{id}'),
      ]),
    ).toEqual([]);
  });

  it('重複と、交差する重なりを報告する', () => {
    expect(
      listRouteIssues([
        newMutationRoute('/a/{id}'),
        newMutationRoute('/a/{id}'),
        newMutationRoute('/a/new'),
        newMutationRoute('/{id}/new'),
      ]).map(({ route, problem }) => `${route}: ${problem}`),
    ).toEqual([
      'POST /a/{id}: 先に登録した POST /a/{id} と重複しています',
      'POST /{id}/new: POST /a/new への要求が、先に登録した POST /a/{id} にも届きます',
      'POST /{id}/new: POST /a/new への要求が、先に登録した POST /a/{id} にも届きます',
    ]);
  });

  it('後から登録した旧形式の更新系には、keelMutationRoute への移行を勧める', () => {
    expect(
      listRouteIssues([newMutationRoute('/a/{id}'), newLegacyRoute('/a/new', 'POST')]).map(
        ({ remedy }) => remedy,
      ),
    ).toEqual([
      'app.openapi のルートは routes の後に登録されます。keelMutationRoute に移して先に登録するか、パスを変えてください',
    ]);
  });

  it('複製して書き換えた定義を、keelMutationRoute での直し方を付けて報告する', () => {
    const route = newMutationRoute('/api/x');

    expect(
      listRouteIssues([
        {
          ...route,
          definition: {
            request: { params: undefined, query: undefined },
            response: { status: 204, description: 'none' },
          },
        },
      ]),
    ).toEqual([
      {
        route: 'POST /api/x',
        problem: 'keelMutationRoute が作った定義ではありません',
        remedy: 'ルートを複製・変更せず、keelMutationRoute で定義し直してください',
      },
    ]);
  });
});

describe('同じメソッドとパスの重複', () => {
  it.each<readonly [string, readonly RegisteredRoute[], readonly string[]]>([
    ['新形式どうし', [newRoute('/a'), newRoute('/a')], ['GET /a <- GET /a']],
    [
      '名前だけが違うパラメータ',
      [newRoute('/a/{id}'), newRoute('/a/{key}')],
      ['GET /a/{key} <- GET /a/{id}'],
    ],
    ['新形式の後の旧形式', [newRoute('/a'), newLegacyRoute('/a')], ['GET /a <- GET /a']],
    [
      '旧形式の後の新形式',
      [newLegacyRoute('/a/{x}'), newRoute('/a/{id}')],
      ['GET /a/{id} <- GET /a/{x}'],
    ],
    [
      '3 つ以上の重複',
      [newRoute('/a'), newRoute('/b'), newLegacyRoute('/a'), newRoute('/a')],
      ['GET /a <- GET /a', 'GET /a <- GET /a'],
    ],
  ])('%sを、後から登録した側の問題として報告する', (_name, routes, expected) => {
    expect(
      listRouteIssues(routes).map(({ route, problem }) =>
        problem.replace(/^先に登録した (.*) と重複しています$/, `${route} <- $1`),
      ),
    ).toEqual(expected);
  });

  it('同じ登録の参照を 2 回並べても、後のほうを重複として報告する', () => {
    const route = newRoute('/a');

    expect(listRouteIssues([route, route])).toEqual([
      {
        route: 'GET /a',
        problem: '先に登録した GET /a と重複しています',
        remedy: 'どちらかを消すか、メソッドかパスを変えてください',
      },
    ]);
  });

  it.each<readonly [string, readonly RegisteredRoute[]]>([
    ['固定の文字列とパラメータ', [newRoute('/a/new'), newRoute('/a/{id}')]],
    ['メソッドだけが違う', [newRoute('/a'), newLegacyRoute('/a', 'POST')]],
    ['旧形式どうし', [newLegacyRoute('/a'), newLegacyRoute('/a')]],
  ])('%sは重複としない', (_name, routes) => {
    expect(listRouteIssues(routes)).toEqual([]);
  });
});

describe('重なるルート', () => {
  const newReorder = (later: string, earlier: string): string =>
    `GET ${later} を GET ${earlier} より先に登録するか、パスを変えてください`;
  const RENAME = 'どちらを優先するか決められないので、パスを変えてください';

  it.each<readonly [KeelRoutePath, KeelRoutePath, string]>([
    ['/a/{id}/b', '/a/new/{x}', '/a/new/b'],
    ['/a/new/{x}', '/a/{id}/b', '/a/new/b'],
    ['/{o}/a/{id}/b', '/{p}/a/new/{x}', '/{p}/a/new/b'],
    ['/{x}/b/{y}', '/a/{y}/c', '/a/b/c'],
    ['/{x}/b/', '/a/{y}/', '/a/b/'],
  ])('%s と %s の交差する重なりは、両方に届くパス %s を付けて報告する', (earlier, later, path) => {
    expect(listRouteIssues([newRoute(earlier), newRoute(later)])).toEqual([
      {
        route: `GET ${later}`,
        problem: `GET ${path} への要求が、先に登録した GET ${earlier} にも届きます`,
        remedy: RENAME,
      },
    ]);
  });

  it.each<readonly [KeelRoutePath, KeelRoutePath]>([
    ['/a/new', '/a/{id}'],
    ['/a/{id}', '/{x}/{y}'],
    ['/a/b', '/{x}/{y}'],
    ['/{o}/new', '/{p}/{id}'],
    ['/a/{id}/x', '/a/new/y'],
    ['/a/{id}', '/a/new/b'],
    ['/', '/{x}'],
    ['/a/', '/a/{x}'],
    ['/a/', '/{id}/'],
    ['/{tenant}/', '/a/{x}'],
    ['/{tenant}/', '/{x}/{y}'],
    ['/{x}//b', '/a/{y}/{z}'],
  ])('%s と %s は、どちらを先に書いても問題にしない', (left, right) => {
    expect(listRouteIssues([newRoute(left), newRoute(right)])).toEqual([]);
    expect(listRouteIssues([newRoute(right), newRoute(left)])).toEqual([]);
  });

  it.each<readonly [string, readonly RegisteredRoute[]]>([
    ['メソッドが違う交差', [newRoute('/a/{id}/b'), newMutationRoute('/a/new/{id}')]],
    ['旧形式どうし', [newLegacyRoute('/a/{id}'), newLegacyRoute('/a/new')]],
    ['旧形式の固定の文字列が先', [newLegacyRoute('/a/new'), newRoute('/a/{id}')]],
    ['パラメータの位置が空（ルートの /）', [newRoute('/{id}'), newRoute('/')]],
    ['パラメータの位置が空（末尾の /）', [newRoute('/a/{id}'), newRoute('/a/')]],
    ['空の位置とパラメータの位置が互い違い', [newRoute('/{tenant}/'), newRoute('/public/{id}')]],
    ['先の固定の文字列の位置が空', [newRoute('/{x}//b'), newRoute('/a/{id}/b')]],
  ])('%sなら問題にしない', (_name, routes) => {
    expect(listRouteIssues(routes)).toEqual([]);
  });

  it('旧形式が先の組も報告する', () => {
    expect(listRouteIssues([newLegacyRoute('/a/{id}'), newRoute('/a/new')])).toEqual([
      {
        route: 'GET /a/new',
        problem: 'GET /a/new への要求が、先に登録した GET /a/{id} に届きます',
        remedy: newReorder('/a/new', '/a/{id}'),
      },
    ]);
  });

  it('旧形式が後の組には、先に登録できる形への直し方を書く', () => {
    expect(listRouteIssues([newRoute('/a/{id}'), newLegacyRoute('/a/new')])).toEqual([
      {
        route: 'GET /a/new',
        problem: 'GET /a/new への要求が、先に登録した GET /a/{id} に届きます',
        remedy:
          'app.openapi のルートは routes の後に登録されます。keelRoute に移して先に登録するか、パスを変えてください',
      },
    ]);
  });

  it.each(['/a/*', '/*', '/a/{id?}', '/a/{id{[0-9]+}}', '/a/{id.csv}'])(
    '判定しない形の旧形式のパス %s は、どちらの順でも報告しない',
    (path) => {
      expect(listRouteIssues([newLegacyRoute(path), newRoute('/a/new')])).toEqual([]);
      expect(listRouteIssues([newRoute('/a/new'), newLegacyRoute(path)])).toEqual([]);
      expect(listRouteIssues([newRoute('/{x}/{y}'), newLegacyRoute(path)])).toEqual([]);
    },
  );

  it('同じ形のルートは、重複としてだけ報告する', () => {
    expect(
      listRouteIssues([newRoute('/a/{id}'), newRoute('/a/{key}'), newRoute('/a/new')]).map(
        ({ route, problem }) => `${route}: ${problem}`,
      ),
    ).toEqual(['GET /a/{key}: 先に登録した GET /a/{id} と重複しています']);
  });
});

describe('sortRoutesBySpecificity', () => {
  const sortPaths = (paths: readonly string[]): readonly string[] =>
    sortRoutesBySpecificity(paths.map((path) => ({ path }))).map(({ path }) => path);

  it('固定の文字列が多い順、同じ数なら左が固定の順に並べる', () => {
    const expected = ['/a/b/c', '/a/b/{z}', '/a/{y}/c', '/{x}/b/c', '/a/{y}/{z}', '/{x}/{y}/{z}'];

    expect(sortPaths(expected)).toEqual(expected);
    expect(sortPaths(expected.toReversed())).toEqual(expected);
  });

  it('同じ形のルートは、渡した順を保つ', () => {
    expect(sortPaths(['/b/{y}', '/a/{x}', '/c/{z}'])).toEqual(['/b/{y}', '/a/{x}', '/c/{z}']);
  });
});

describe('問題の一覧', () => {
  it('全ルートの全部の問題を、ルートと直し方を付けて登録の順に並べる', () => {
    expect(
      listRouteIssues([
        newRegisteredRoute('/api/b/{id}', { query: z.object({ q: z.lazy(() => z.string()) }) }),
        newRegisteredRoute('/api/ok'),
        newRegisteredRoute('/api/a', { params: newParams('id') }),
      ]),
    ).toEqual([
      {
        route: 'GET /api/b/{id}',
        problem: 'path の {id} が params にありません',
        remedy: 'path の {名前} と params のキーを一致させてください',
      },
      {
        route: 'GET /api/b/{id}',
        problem: 'query の q は、配列かどうかを判定できない ZodLazy を含みます',
        remedy: 'z.lazy と z.intersection を使わずに書いてください',
      },
      {
        route: 'GET /api/a',
        problem: 'params の id が path にありません',
        remedy: 'path の {名前} と params のキーを一致させてください',
      },
    ]);
  });

  it('定義を持たない旧形式の登録は調べない', () => {
    expect(listRouteIssues([{ method: 'GET', path: '/api/:id/*', definition: undefined }])).toEqual(
      [],
    );
  });
});
