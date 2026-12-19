import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { extractApiEndpoints } from './featuremap-api.js';
import { newTsProject } from './featuremap-ast.js';
import { FeatureApiEndpointSchema } from './featuremap.type.js';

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
});
app.openapi(updateInvoiceRoute, requireRole(['admin', 'accounting']), () => {});

app.openapi(
  createRoute({ method: 'get', path: '/api/invoices' }),
  wrap(requireRole(['admin', 'viewer', 'admin'])),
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
  createRoute({ method: 'get', path: '/api/invoices' } satisfies RouteConfig),
  requireRole(['viewer'] satisfies readonly string[]),
  () => {},
);
`,
    );

    expect(extractApiEndpoints(newTsProject(), apiRoot)._unsafeUnwrap()).toEqual([
      { method: 'GET', path: '/api/invoices', roles: ['viewer'], feature: 'invoice' },
      { method: 'PATCH', path: '/api/invoices/{id}', roles: ['admin'], feature: 'invoice' },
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
        `app.openapi(createRoute({ method: 'get', path: '/api/invoices' }), requireRole(${roles}), () => {});`,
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

  it.each([
    ['解決できないルート参照', `app.openapi(unknownRoute, () => {});`],
    ['プロパティアクセスによるルート参照', `app.openapi(routes.update, () => {});`],
    [
      '定数参照の requireRole',
      `const WRITE_ROLES = ['admin'];
app.openapi(createRoute({ method: 'get', path: '/api/x' }), requireRole(WRITE_ROLES), () => {});`,
    ],
    [
      '非リテラル要素を含む requireRole',
      `app.openapi(createRoute({ method: 'get', path: '/api/x' }), requireRole(['admin', role]), () => {});`,
    ],
    [
      '空配列の requireRole',
      `app.openapi(createRoute({ method: 'get', path: '/api/x' }), requireRole([]), () => {});`,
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
      'app.openapi に変数参照で渡したミドルウェア',
      `const adminGuard = requireRole(['admin']);
app.openapi(createRoute({ method: 'patch', path: '/api/x' }), adminGuard, () => {});`,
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

    expect(
      extractApiEndpoints(newTsProject(), join(cwd, 'apps', 'api'))._unsafeUnwrap(),
    ).toEqual([]);
  });
});
