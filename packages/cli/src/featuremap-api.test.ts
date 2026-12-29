import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FeatureApiEndpointSchema } from './featuremap.type.ts';
import { extractApiEndpoints } from './featuremap-api.ts';
import { newTsProject } from './featuremap-ast.ts';

const tempDirs: string[] = [];

const createTempProject = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'keel-fm-api-'));
  tempDirs.push(dir);
  return dir;
};

const writeFeatureFile = (
  apiRoot: string,
  feature: string,
  fileName: string,
  content: string,
): void => {
  mkdirSync(join(apiRoot, 'src/features', feature), { recursive: true });
  writeFileSync(join(apiRoot, 'src/features', feature, fileName), content);
};

const newApiRoot = (): string => join(createTempProject(), 'apps', 'api');

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('extractApiEndpoints', () => {
  it('変数定義とインラインの createRoute からエンドポイントとロールを抽出しソートする', () => {
    const apiRoot = newApiRoot();
    writeFeatureFile(
      apiRoot,
      'invoice',
      'routes.ts',
      `
const updateInvoiceRoute = createRoute({
  method: 'patch',
  path: '/api/invoices/{id}',
  middleware: [requireRole(['admin', 'accounting'])],
});
app.openapi(updateInvoiceRoute, () => {});

app.openapi(
  createRoute({
    method: 'get',
    path: '/api/invoices',
    middleware: [wrap(requireRole(['admin', 'viewer', 'admin']))],
  }),
  () => {},
);
`,
    );
    writeFeatureFile(
      apiRoot,
      'customer',
      'routes.ts',
      `
const listCustomersRoute = createRoute({
  method: 'get',
  path: '/api/customers',
});
app.openapi(listCustomersRoute, () => {});
`,
    );

    const endpoints = extractApiEndpoints(newTsProject(), apiRoot)._unsafeUnwrap();

    for (const endpoint of endpoints) {
      expect(FeatureApiEndpointSchema.safeParse(endpoint).success).toBe(true);
    }
    expect(endpoints).toEqual([
      { method: 'GET', path: '/api/customers', roles: [], feature: 'customer' },
      { method: 'GET', path: '/api/invoices', roles: ['admin', 'viewer'], feature: 'invoice' },
      {
        method: 'PATCH',
        path: '/api/invoices/{id}',
        roles: ['accounting', 'admin'],
        feature: 'invoice',
      },
    ]);
  });

  it('createRoute の middleware に書かれた requireRole のロールを抽出する', () => {
    const apiRoot = newApiRoot();
    writeFeatureFile(
      apiRoot,
      'invoice',
      'routes.ts',
      `
const updateInvoiceRoute = createRoute({
  method: 'patch',
  path: '/api/invoices/{id}',
  middleware: [requireRole(['admin', 'accounting'])],
});
app.openapi(updateInvoiceRoute, () => {});
`,
    );

    expect(extractApiEndpoints(newTsProject(), apiRoot)._unsafeUnwrap()).toEqual([
      {
        method: 'PATCH',
        path: '/api/invoices/{id}',
        roles: ['accounting', 'admin'],
        feature: 'invoice',
      },
    ]);
  });

  it('satisfies 付きの createRoute と requireRole 引数からロールを抽出する', () => {
    const apiRoot = newApiRoot();
    writeFeatureFile(
      apiRoot,
      'invoice',
      'routes.ts',
      `
const updateInvoiceRoute = createRoute({
  method: 'patch',
  path: '/api/invoices/{id}',
  middleware: [requireRole(['admin'] satisfies readonly string[])],
} satisfies RouteConfig);
app.openapi(updateInvoiceRoute, () => {});
app.openapi(
  createRoute({
    method: 'get',
    path: '/api/invoices',
    middleware: requireRole(['viewer'] satisfies readonly string[]),
  } satisfies RouteConfig),
  () => {},
);
`,
    );

    expect(extractApiEndpoints(newTsProject(), apiRoot)._unsafeUnwrap()).toEqual([
      { method: 'GET', path: '/api/invoices', roles: ['viewer'], feature: 'invoice' },
      { method: 'PATCH', path: '/api/invoices/{id}', roles: ['admin'], feature: 'invoice' },
    ]);
  });

  it('handler と hook を渡した zod-openapi の登録から createRoute の middleware のロールを抽出する', () => {
    const apiRoot = newApiRoot();
    writeFeatureFile(
      apiRoot,
      'invoice',
      'routes.ts',
      `
app.openapi(
  createRoute({ method: 'get', path: '/api/x', middleware: [requireRole(['admin'])] }),
  (c) => c.json({}),
  (result, c) => undefined,
);
`,
    );

    expect(extractApiEndpoints(newTsProject(), apiRoot)._unsafeUnwrap()).toEqual([
      { method: 'GET', path: '/api/x', roles: ['admin'], feature: 'invoice' },
    ]);
  });

  it('別名 import と名前空間経由の requireRole からロールを抽出する', () => {
    const apiRoot = newApiRoot();
    writeFeatureFile(
      apiRoot,
      'invoice',
      'routes.ts',
      `
import { requireRole as rr } from '@keel/auth';
import * as auth from '@keel/auth';
app.openapi(createRoute({ method: 'patch', path: '/api/x', middleware: [rr(['admin'])] }), () => {});
app.openapi(createRoute({ method: 'get', path: '/api/x', middleware: [auth.requireRole(['viewer'])] }), () => {});
app.openapi(createRoute({ method: 'post', path: '/api/x', middleware: [auth['requireRole'](['accounting'])] }), () => {});
`,
    );

    expect(extractApiEndpoints(newTsProject(), apiRoot)._unsafeUnwrap()).toEqual([
      { method: 'GET', path: '/api/x', roles: ['viewer'], feature: 'invoice' },
      { method: 'PATCH', path: '/api/x', roles: ['admin'], feature: 'invoice' },
      { method: 'POST', path: '/api/x', roles: ['accounting'], feature: 'invoice' },
    ]);
  });

  it('app.openapi に登録されていない createRoute は出力しない', () => {
    const apiRoot = newApiRoot();
    writeFeatureFile(
      apiRoot,
      'invoice',
      'routes.ts',
      `
const draftRoute = createRoute({ method: 'post', path: '/api/drafts' });
const listInvoicesRoute = createRoute({ method: 'get', path: '/api/invoices' });
app.openapi(listInvoicesRoute, () => {});
`,
    );

    expect(extractApiEndpoints(newTsProject(), apiRoot)._unsafeUnwrap()).toEqual([
      { method: 'GET', path: '/api/invoices', roles: [], feature: 'invoice' },
    ]);
  });

  it('Zod スキーマの .openapi() メタデータ指定はルート登録として扱わない', () => {
    const apiRoot = newApiRoot();
    writeFeatureFile(
      apiRoot,
      'invoice',
      'routes.ts',
      `
const Invoice = z.object({}).openapi('Invoice');
const Note = z.object({}).openapi('Note', { description: 'note' });
const Params = z.object({ id: z.string().openapi({ example: '1' }) });
const route = createRoute({ method: 'get', path: '/api/invoices/{id}', request: { params: Params } });
app.openapi(route, (c) => c.json({}));
`,
    );

    expect(extractApiEndpoints(newTsProject(), apiRoot)._unsafeUnwrap()).toEqual([
      { method: 'GET', path: '/api/invoices/{id}', roles: [], feature: 'invoice' },
    ]);
  });

  it('別ファイルから import した createRoute を解決する', () => {
    const apiRoot = newApiRoot();
    writeFeatureFile(
      apiRoot,
      'invoice',
      'openapi.ts',
      `
export const updateInvoiceRoute = createRoute({
  method: 'patch',
  path: '/api/invoices/{id}',
  middleware: [requireRole(['admin'])],
});
`,
    );
    writeFeatureFile(
      apiRoot,
      'invoice',
      'routes.ts',
      `
import { updateInvoiceRoute } from './openapi.js';
app.openapi(updateInvoiceRoute, () => {});
`,
    );

    expect(extractApiEndpoints(newTsProject(), apiRoot)._unsafeUnwrap()).toEqual([
      { method: 'PATCH', path: '/api/invoices/{id}', roles: ['admin'], feature: 'invoice' },
    ]);
  });

  it('ロールの記述順が異なっても同一の出力になる', () => {
    const extractWith = (roles: string): unknown => {
      const apiRoot = newApiRoot();
      writeFeatureFile(
        apiRoot,
        'invoice',
        'routes.ts',
        `app.openapi(createRoute({ method: 'get', path: '/api/invoices', middleware: [requireRole(${roles})] }), () => {});`,
      );
      return extractApiEndpoints(newTsProject(), apiRoot)._unsafeUnwrap();
    };

    expect(extractWith("['viewer', 'admin']")).toEqual(extractWith("['admin', 'viewer']"));
  });

  it('同一パスのエンドポイントを method と feature のコードポイント順で並べる', () => {
    const apiRoot = newApiRoot();
    writeFeatureFile(
      apiRoot,
      'b',
      'routes.ts',
      `app.openapi(createRoute({ method: 'get', path: '/api/x' }), () => {});`,
    );
    writeFeatureFile(
      apiRoot,
      'a',
      'routes.ts',
      `
app.openapi(createRoute({ method: 'post', path: '/api/x' }), () => {});
app.openapi(createRoute({ method: 'get', path: '/api/x' }), () => {});
app.openapi(createRoute({ method: 'get', path: '/api/x-y' }), () => {});
app.openapi(createRoute({ method: 'get', path: '/api/X' }), () => {});
`,
    );

    const endpoints = extractApiEndpoints(newTsProject(), apiRoot)._unsafeUnwrap();

    expect(endpoints.map((e) => `${e.feature} ${e.method} ${e.path}`)).toEqual([
      'a GET /api/X',
      'a GET /api/x',
      'b GET /api/x',
      'a POST /api/x',
      'a GET /api/x-y',
    ]);
  });

  it('ブラケット記法の app["openapi"](...) からもエンドポイントとロールを抽出する', () => {
    const apiRoot = newApiRoot();
    writeFeatureFile(
      apiRoot,
      'invoice',
      'routes.ts',
      `
const listRoute = createRoute({
  method: 'get',
  path: '/api/invoices',
  middleware: [requireRole(['admin'])],
});
app['openapi'](listRoute, () => {});
`,
    );

    expect(extractApiEndpoints(newTsProject(), apiRoot)._unsafeUnwrap()).toEqual([
      { method: 'GET', path: '/api/invoices', roles: ['admin'], feature: 'invoice' },
    ]);
  });

  it('括弧で囲んだ app.openapi の呼び出しからも抽出する', () => {
    const apiRoot = newApiRoot();
    writeFeatureFile(
      apiRoot,
      'invoice',
      'routes.ts',
      `
(app.openapi)(createRoute({ method: 'get', path: '/api/a', middleware: [requireRole(['admin'])] }), () => {});
(app['openapi'] satisfies unknown)(createRoute({ method: 'get', path: '/api/b' }), () => {});
app?.openapi(createRoute({ method: 'get', path: '/api/c' }), () => {});
`,
    );

    expect(extractApiEndpoints(newTsProject(), apiRoot)._unsafeUnwrap()).toEqual([
      { method: 'GET', path: '/api/a', roles: ['admin'], feature: 'invoice' },
      { method: 'GET', path: '/api/b', roles: [], feature: 'invoice' },
      { method: 'GET', path: '/api/c', roles: [], feature: 'invoice' },
    ]);
  });

  it('OpenAPI 文書の設定に書く openapi のキーや型の参照は、登録として扱わない', () => {
    const apiRoot = newApiRoot();
    writeFeatureFile(
      apiRoot,
      'invoice',
      'routes.ts',
      `
const openapi = '3.0.0';
app.doc('/doc', { openapi, info });
app.doc('/doc', { openapi: '3.0.0', info });
type Register = typeof app.openapi;
type Method = KeelApp['openapi'];
handlers[name](payload, () => {});
const { info: docInfo, ...openapi } = doc;
({ info: docInfo, ...openapi } = doc);
for (const item of [{ openapi: '3.0.0' }]) { use(item); }
for (const key in { openapi: '3.0.0' }) { use(key); }
app.doc('/doc', ...[{ openapi: '3.0.0', info }]);
`,
    );

    expect(extractApiEndpoints(newTsProject(), apiRoot)._unsafeUnwrap()).toEqual([]);
  });

  it.each([
    ['分割代入', 'const { openapi } = app; openapi(route, handler);'],
    ['別名への分割代入', 'const { openapi: register } = app; register(route, handler);'],
    [
      '文字列キーの分割代入',
      `const { 'openapi': register, ['openapi']: other } = app; register(route, handler);`,
    ],
    ['引数の分割代入', 'const mount = ({ openapi }: App) => openapi(route, handler);'],
    ['代入式の分割代入', 'let openapi; ({ openapi } = app); openapi(route, handler);'],
    [
      '別名への代入式の分割代入',
      'let register; ({ nested: { openapi: register } } = apps); register(route, handler);',
    ],
    [
      'for...of の左辺の分割代入',
      'let openapi; for ({ openapi } of [app]) { openapi(route, handler); }',
    ],
    [
      'for...of の左辺でのプロパティへの分割代入',
      'for ({ openapi: box.register } of [app]) { box.register(route, handler); }',
    ],
    [
      'for...in の左辺の分割代入',
      'let openapi; for ({ openapi } in apps) { openapi(route, handler); }',
    ],
    [
      '配列の残余要素の中の分割代入',
      '([...{ 0: { openapi: box.register } }] = [app]); box.register(route, handler);',
    ],
    ['変数への代入', 'const register = app.openapi; register(route, handler);'],
    [
      'ブラケット記法での変数への代入',
      `const register = app['openapi']; register(route, handler);`,
    ],
    ['bind', 'const register = app.openapi.bind(app); register(route, handler);'],
    ['call', 'app.openapi.call(app, route, handler);'],
    ['apply', 'app.openapi.apply(app, [route, handler]);'],
    ['Reflect.apply', 'Reflect.apply(app.openapi, app, [route, handler]);'],
    ['カンマ演算子', '(0, app.openapi)(route, handler);'],
    ['条件式', '(enabled ? app.openapi : noop)(route, handler);'],
    ['動的なキー', `const key = 'openapi'; app[key](route, handler);`],
  ])('app.openapi を直接呼ばない登録（%s）は、読み飛ばさずエラーにする', (_name, registration) => {
    const apiRoot = newApiRoot();
    writeFeatureFile(
      apiRoot,
      'invoice',
      'routes.ts',
      `const route = createRoute({ method: 'get', path: '/api/x', middleware: [requireRole(['admin'])] });
${registration}`,
    );

    const error = extractApiEndpoints(newTsProject(), apiRoot)._unsafeUnwrapErr();

    expect(error.kind).toBe('InvalidArgument');
    expect(error.message).toContain('invoice/routes.ts');
    expect(error.message).toContain('app.openapi(route, handler) の形で直接呼び出してください');
  });

  it.each([
    ['解決できないルート参照', `app.openapi(unknownRoute, () => {});`],
    ['ブラケット記法での解決できないルート参照', `app['openapi'](unknownRoute, () => {});`],
    ['app.openapi へのスプレッド引数', `app.openapi(...routeArgs);`],
    [
      'app.openapi のハンドラ位置へのスプレッド引数',
      `const r = createRoute({ method: 'get', path: '/api/x' }); app.openapi(r, ...handlers);`,
    ],
    [
      'ハンドラ欠落の createRoute 登録',
      `app.openapi(createRoute({ method: 'get', path: '/api/x' }));`,
    ],
    [
      'ハンドラ欠落の変数参照による createRoute 登録',
      `const r = createRoute({ method: 'get', path: '/api/x' }); app.openapi(r);`,
    ],
    ['プロパティアクセスによるルート参照', `app.openapi(routes.update, () => {});`],
    [
      '定数参照の requireRole',
      `const WRITE_ROLES = ['admin'];
app.openapi(createRoute({ method: 'get', path: '/api/x', middleware: [requireRole(WRITE_ROLES)] }), () => {});`,
    ],
    [
      '非リテラル要素を含む requireRole',
      `app.openapi(createRoute({ method: 'get', path: '/api/x', middleware: [requireRole(['admin', role])] }), () => {});`,
    ],
    [
      '空配列の requireRole',
      `app.openapi(createRoute({ method: 'get', path: '/api/x', middleware: [requireRole([])] }), () => {});`,
    ],
    [
      'middleware 内の定数参照の requireRole',
      `app.openapi(createRoute({ method: 'get', path: '/api/x', middleware: [requireRole(ROLES)] }), () => {});`,
    ],
    ['非静的な path', `app.openapi(createRoute({ method: 'get', path: buildPath() }), () => {});`],
    [
      '識別子で渡した middleware 配列',
      `const adminMiddleware = [requireRole(['admin'])];
app.openapi(createRoute({ method: 'patch', path: '/api/x', middleware: adminMiddleware }), () => {});`,
    ],
    [
      'middleware 配列内の変数参照',
      `const adminGuard = requireRole(['admin']);
app.openapi(createRoute({ method: 'patch', path: '/api/x', middleware: [adminGuard] }), () => {});`,
    ],
    [
      'middleware 配列内のスプレッド',
      `const guards = [requireRole(['admin'])];
app.openapi(createRoute({ method: 'patch', path: '/api/x', middleware: [...guards] }), () => {});`,
    ],
    [
      'middleware の省略記法',
      `const middleware = [requireRole(['admin'])];
app.openapi(createRoute({ method: 'patch', path: '/api/x', middleware }), () => {});`,
    ],
    [
      'createRoute 設定オブジェクトのスプレッド',
      `const protectedBase = { middleware: [requireRole(['admin'])] };
app.openapi(createRoute({ method: 'patch', path: '/api/x', ...protectedBase }), () => {});`,
    ],
    [
      'app.openapi の引数に直接渡した requireRole',
      `app.openapi(createRoute({ method: 'patch', path: '/api/x' }), requireRole(['admin']), () => {});`,
    ],
    [
      'app.openapi の hook 位置に渡した requireRole',
      `app.openapi(createRoute({ method: 'patch', path: '/api/x' }), (c) => c.json({}), requireRole(['admin']));`,
    ],
    [
      'route・handler・hook を超える app.openapi の引数',
      `app.openapi(createRoute({ method: 'patch', path: '/api/x' }), adminGuard, (c) => c.json({}), (result, c) => undefined);`,
    ],
    [
      '別名 import した requireRole の定数参照',
      `import { requireRole as rr } from '@keel/auth';
app.openapi(createRoute({ method: 'patch', path: '/api/x', middleware: [rr(ROLES)] }), () => {});`,
    ],
    [
      'middleware の計算プロパティ名',
      `const adminGuard = requireRole(['admin']);
app.openapi(createRoute({ method: 'patch', path: '/api/x', ['middleware']: [adminGuard] }), () => {});`,
    ],
    [
      'middleware の getter',
      `app.openapi(createRoute({ method: 'patch', path: '/api/x', get middleware() { return [requireRole(['admin'])]; } }), () => {});`,
    ],
  ])('%s は InvalidArgument エラーを返す', (_name, source) => {
    const apiRoot = newApiRoot();
    writeFeatureFile(apiRoot, 'invoice', 'routes.ts', source);

    const error = extractApiEndpoints(newTsProject(), apiRoot)._unsafeUnwrapErr();

    expect(error.kind).toBe('InvalidArgument');
    expect(error.message).toContain('routes.ts');
  });

  it('apps/api が存在しない場合は空配列を返す', () => {
    const cwd = createTempProject();

    expect(extractApiEndpoints(newTsProject(), join(cwd, 'apps', 'api'))._unsafeUnwrap()).toEqual(
      [],
    );
  });
});
