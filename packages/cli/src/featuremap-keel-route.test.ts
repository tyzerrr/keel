import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { InvalidArgumentError } from '@keel/runtime';
import type { Result } from 'neverthrow';
import { afterEach, describe, expect, it } from 'vitest';
import type { ApiExtraction } from './featuremap.type.ts';
import { extractApiEndpointsWithDiagnostics } from './featuremap-api.ts';
import { newTsProject } from './featuremap-ast.ts';

const FEATURE_ROUTES = 'apps/api/src/features/clients/routes.ts';

const tempDirs: string[] = [];

const extract = (
  files: Readonly<Record<string, string>>,
): Result<ApiExtraction, InvalidArgumentError> => {
  const cwd = mkdtempSync(join(tmpdir(), 'keel-fm-route-'));
  tempDirs.push(cwd);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), content);
  }
  return extractApiEndpointsWithDiagnostics(newTsProject(), cwd);
};

const extractRoutesFile = (content: string): Result<ApiExtraction, InvalidArgumentError> =>
  extract({ [FEATURE_ROUTES]: content });

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const LIST_CONFIG = `{
  method: 'get',
  path: '/api/clients',
  access: ['viewer', 'admin'],
  request: {},
  response: { status: 200, description: '一覧', schema },
  handler: ({ ctx }) => listClients(ctx),
}`;

const LIST_ENDPOINT = {
  method: 'GET',
  path: '/api/clients',
  roles: ['admin', 'viewer'],
  feature: 'clients',
};

const IMPORT = "import { keelRoute } from '@keel/runtime/http';";

describe('新形式のルート定義の読み取り', () => {
  it('keelPublicRoute / keelRoute / keelMutationRoute と app.openapi を同じ一覧に抽出する', () => {
    const extraction = extractRoutesFile(`
import { keelMutationRoute, keelPublicRoute, keelRoute } from '@keel/runtime/http';
export const listClients = keelRoute(${LIST_CONFIG});
export const health = keelPublicRoute({ method: 'get', path: '/api/health', request: {}, response, handler });
export const createClient = keelMutationRoute({
  method: 'post', path: '/api/clients', access: ['admin'], request: {}, response, handler,
});
app.openapi(
  createRoute({ method: 'delete', path: '/api/clients/{id}', middleware: [requireRole(['admin'])] }),
  handler,
);
`)._unsafeUnwrap();

    expect(extraction.allApis).toEqual([
      LIST_ENDPOINT,
      { method: 'POST', path: '/api/clients', roles: ['admin'], feature: 'clients' },
      { method: 'DELETE', path: '/api/clients/{id}', roles: ['admin'], feature: 'clients' },
      { method: 'GET', path: '/api/health', roles: [], feature: 'clients' },
    ]);
    expect(extraction.authMissing).toEqual([]);
  });

  it.each([
    ['import の別名', `import { keelRoute as kr } from '@keel/runtime/http'; kr(${LIST_CONFIG});`],
    [
      '名前空間 import',
      `import * as http from '@keel/runtime/http'; http.keelRoute(${LIST_CONFIG});`,
    ],
    [
      '名前空間の文字列キー',
      `import * as http from '@keel/runtime/http'; http['keelRoute'](${LIST_CONFIG});`,
    ],
    ['括弧', `${IMPORT} (keelRoute)((${LIST_CONFIG}));`],
    ['satisfies', `${IMPORT} keelRoute(${LIST_CONFIG} satisfies Config);`],
    ['型引数', `${IMPORT} keelRoute<Role, Req, Res>(${LIST_CONFIG});`],
    ['配列の要素', `${IMPORT} export const routes = [keelRoute(${LIST_CONFIG})];`],
    [
      'as const のロール配列',
      `${IMPORT} keelRoute(${LIST_CONFIG.replace("['viewer', 'admin']", "['viewer', 'admin'] as const")});`,
    ],
    [
      '引用符付きのキー',
      `${IMPORT} keelRoute(${LIST_CONFIG.replace('method:', "'method':").replace('access:', "'access':")});`,
    ],
    ['型としての参照', `${IMPORT} type F = typeof keelRoute; keelRoute(${LIST_CONFIG});`],
    [
      '別名と同名のプロパティ',
      `import { keelRoute as kr } from '@keel/runtime/http'; const x = { kr: 1 }; use(x.kr); kr(${LIST_CONFIG});`,
    ],
  ])('%s で書いた定義を読み取る', (_label, content) => {
    expect(extractRoutesFile(content)._unsafeUnwrap().allApis).toEqual([LIST_ENDPOINT]);
  });

  it.each([
    ['変数への代入', `${IMPORT} const define = keelRoute; define(${LIST_CONFIG});`],
    ['同名の変数への代入', `const keelRoute = http.route; keelRoute(${LIST_CONFIG});`],
    [
      '名前空間からの分割代入',
      `import * as http from '@keel/runtime/http'; const { keelRoute: define } = http; define(${LIST_CONFIG});`,
    ],
    [
      '文字列キーの分割代入',
      `import * as http from '@keel/runtime/http'; const { ['keelRoute']: define } = http; define(${LIST_CONFIG});`,
    ],
    [
      '名前空間の動的なキー',
      `import * as http from '@keel/runtime/http'; http[name](${LIST_CONFIG});`,
    ],
    [
      '名前空間の変数への代入',
      `import * as http from '@keel/runtime/http'; const h = http; h[name](${LIST_CONFIG});`,
    ],
    ['bind', `${IMPORT} keelRoute.bind(null)(${LIST_CONFIG});`],
    ['call', `${IMPORT} keelRoute.call(null, ${LIST_CONFIG});`],
    ['apply', `${IMPORT} keelRoute.apply(null, [${LIST_CONFIG}]);`],
    ['Reflect.apply', `${IMPORT} Reflect.apply(keelRoute, null, [${LIST_CONFIG}]);`],
    ['高階関数への受け渡し', `${IMPORT} [${LIST_CONFIG}].map(keelRoute);`],
    ['条件式', `${IMPORT} (flag ? keelRoute : other)(${LIST_CONFIG});`],
    ['カンマ式', `${IMPORT} (0, keelRoute)(${LIST_CONFIG});`],
    ['オブジェクトへの格納', `${IMPORT} const api = { keelRoute }; api.define(${LIST_CONFIG});`],
    [
      '別名のオブジェクトへの格納',
      `import { keelRoute as kr } from '@keel/runtime/http'; const api = { kr }; use(api);`,
    ],
    [
      '別名の変数への代入',
      `import { keelRoute as kr } from '@keel/runtime/http'; const define = kr;`,
    ],
    ['再エクスポート', `export { keelRoute as define } from '@keel/runtime/http';`],
  ])('%s を経由した定義は読み飛ばさずにエラーを返す', (_label, content) => {
    const error = extractRoutesFile(content)._unsafeUnwrapErr();

    expect(error.kind).toBe('InvalidArgument');
    expect(error.message).toContain('clients/routes.ts');
    expect(error.message).toContain('直接呼び出してください');
  });

  it.each([
    ['変数の設定', `${IMPORT} keelRoute(config);`, 'オブジェクトリテラル'],
    ['引数のスプレッド', `${IMPORT} keelRoute(...args);`, 'オブジェクトリテラル'],
    ['引数なし', `${IMPORT} keelRoute();`, 'オブジェクトリテラル'],
    ['スプレッド構文', `${IMPORT} keelRoute({ ...base, method: 'get' });`, 'スプレッド構文'],
    [
      '計算プロパティ名',
      `${IMPORT} keelRoute(${LIST_CONFIG.replace('method:', "['method']:")});`,
      '計算プロパティ名',
    ],
    [
      '後ろの省略記法による上書き',
      `${IMPORT} keelRoute(${LIST_CONFIG.replace('request:', 'access, request:')});`,
      '省略記法',
    ],
    [
      '変数の path',
      `${IMPORT} keelRoute(${LIST_CONFIG.replace("'/api/clients'", 'PATH')});`,
      'method と path は文字列リテラル',
    ],
    [
      '変数の method',
      `${IMPORT} keelRoute(${LIST_CONFIG.replace("'get'", 'METHOD')});`,
      'method と path は文字列リテラル',
    ],
    [
      '変数の access',
      `${IMPORT} keelRoute(${LIST_CONFIG.replace("['viewer', 'admin']", 'ROLES')});`,
      'access は空でない文字列リテラル配列',
    ],
    [
      '要素が変数の access',
      `${IMPORT} keelRoute(${LIST_CONFIG.replace("'viewer'", 'VIEWER')});`,
      'access は空でない文字列リテラル配列',
    ],
    [
      '空の access',
      `${IMPORT} keelRoute(${LIST_CONFIG.replace("['viewer', 'admin']", '[]')});`,
      'access は空でない文字列リテラル配列',
    ],
    [
      'access の無い定義',
      `${IMPORT} keelRoute(${LIST_CONFIG.replace("access: ['viewer', 'admin'],", '')});`,
      'access は空でない文字列リテラル配列',
    ],
  ])('静的に読めない%sはエラーを返す', (_label, content, expected) => {
    const error = extractRoutesFile(content)._unsafeUnwrapErr();

    expect(error.message).toContain('clients/routes.ts');
    expect(error.message).toContain(expected);
  });
});

describe('新形式のルート定義の置き場所', () => {
  it('adapter/presentation/routes のファイル名を feature として読み取る', () => {
    const extraction = extract({
      'apps/api/src/adapter/presentation/routes/clients.ts': `${IMPORT} keelRoute(${LIST_CONFIG});`,
    })._unsafeUnwrap();

    expect(extraction.allApis).toEqual([LIST_ENDPOINT]);
  });

  it.each([
    'apps/api/src/app.ts',
    'apps/api/src/features/clients/handlers.ts',
    'apps/api/src/lib/define-route.tsx',
  ])('一覧の読み取り対象ではない %s の定義はエラーを返す', (path) => {
    const error = extract({
      [path]: `${IMPORT} export const list = keelRoute(${LIST_CONFIG});`,
    })._unsafeUnwrapErr();

    expect(error.message).toContain(path);
    expect(error.message).toContain('features/**/routes.ts');
  });

  it.each(['apps/api/src/app.test.ts', 'apps/api/src/app.type.ts', 'apps/api/src/__qa/routes.ts'])(
    'アプリのルートにならない %s は対象にしない',
    (path) => {
      const extraction = extract({
        [path]: `${IMPORT} keelRoute(${LIST_CONFIG});`,
      })._unsafeUnwrap();

      expect(extraction.allApis).toEqual([]);
    },
  );

  it.each([
    ['動的なキー', 'export const hidden = http[name]({});', 'http[name]'],
    ['変数への代入', 'const h = http; h[name]({});', 'h = http'],
    ['分割代入', 'const { [name]: define } = http; define({});', '= http'],
    ['変数の再エクスポート', 'export const h = http;', 'h = http'],
    ['名前の再エクスポート', 'export { http };', 'http'],
    ['既定の再エクスポート', 'export default http;', 'export default http'],
    ['関数への受け渡し', 'register(http);', 'register(http)'],
    ['スプレッド構文', 'export const api = { ...http };', '...http'],
  ])(
    '一覧の読み取り対象ではないファイルで、名前空間 import を%sで使うとエラーを返す',
    (_label, content, expected) => {
      const error = extract({
        'apps/api/src/lib/http.ts': `import * as http from '@keel/runtime/http'; ${content}`,
      })._unsafeUnwrapErr();

      expect(error.kind).toBe('InvalidArgument');
      expect(error.message).toContain('apps/api/src/lib/http.ts');
      expect(error.message).toContain('http.xxx の形で直接参照してください');
      expect(error.message).toContain(expected);
    },
  );

  it('app.ts の名前空間 import を、静的なメンバーと型の参照に使ってもエラーにしない', () => {
    const extraction = extract({
      'apps/api/src/app.ts': `
import * as http from '@keel/runtime/http';
export const app = http.createKeelApp({ routes });
export const other = http['createKeelApp']({ routes });
export type App = http.KeelApp;
export type Http = typeof http;
`,
      [FEATURE_ROUTES]: `${IMPORT} export const list = keelRoute(${LIST_CONFIG});`,
    })._unsafeUnwrap();

    expect(extraction.allApis).toEqual([LIST_ENDPOINT]);
  });
});

describe('同じメソッドとパスの重複', () => {
  const ADAPTER_ROUTES = 'apps/api/src/adapter/presentation/routes/clients.ts';
  const newKeelSource = (path: string): string =>
    `${IMPORT} keelRoute({ method: 'get', path: '${path}', access: ['admin'], request, response, handler });\n`;
  const newLegacySource = (method: string, path: string): string =>
    `app.openapi(createRoute({ method: '${method}', path: '${path}', middleware: [requireRole(['admin'])] }), handler);\n`;

  it.each([
    ['新形式どうし', newKeelSource('/api/a/{id}'), newKeelSource('/api/a/{id}')],
    ['新形式と旧形式', newKeelSource('/api/a/{id}'), newLegacySource('get', '/api/a/{id}')],
    ['旧形式どうし', newLegacySource('get', '/api/a/{id}'), newLegacySource('get', '/api/a/{id}')],
  ])('%sの重複を、両方の場所を示して拒否する', (_name, feature, adapter) => {
    expect(
      extract({ [FEATURE_ROUTES]: feature, [ADAPTER_ROUTES]: adapter })._unsafeUnwrapErr(),
    ).toMatchObject({
      kind: 'InvalidArgument',
      message: `同じメソッドとパスのルートが重複しています: GET /api/a/{id} (${ADAPTER_ROUTES}) と GET /api/a/{id} (${FEATURE_ROUTES})。どちらかを消すか、メソッドかパスを変えてください`,
    });
  });

  it('名前だけが違うパラメータと、1 つのファイルの中の重複も、1 回の失敗に並べる', () => {
    const { message } = extractRoutesFile(
      [
        newKeelSource('/api/b/{id}'),
        newLegacySource('get', '/api/b/{key}'),
        newLegacySource('delete', '/api/a'),
        newLegacySource('delete', '/api/a'),
      ].join(''),
    )._unsafeUnwrapErr();

    expect(message).toContain(
      `DELETE /api/a (${FEATURE_ROUTES}) と DELETE /api/a (${FEATURE_ROUTES})、GET /api/b/{id} (${FEATURE_ROUTES}) と GET /api/b/{key} (${FEATURE_ROUTES})。`,
    );
  });

  it('複数の機能にまたがる重複は、ファイルを読む順番によらず、パスとファイル名の順に並べる', () => {
    const alpha = 'apps/api/src/features/alpha/routes.ts';
    const beta = 'apps/api/src/features/beta/routes.ts';
    const { message } = extract({
      [beta]: newKeelSource('/api/a/{id}'),
      [alpha]: newKeelSource('/api/a/{key}'),
      [ADAPTER_ROUTES]: newKeelSource('/api/a/{key}'),
    })._unsafeUnwrapErr();

    expect(message).toContain(
      `GET /api/a/{id} (${beta}) と GET /api/a/{key} (${ADAPTER_ROUTES})、GET /api/a/{id} (${beta}) と GET /api/a/{key} (${alpha})。`,
    );
  });

  it('メソッドの違いと、固定の文字列とパラメータの違いは重複としない', () => {
    const { allApis } = extractRoutesFile(
      [
        newKeelSource('/api/a/{id}'),
        newLegacySource('delete', '/api/a/{id}'),
        newKeelSource('/api/a/new'),
      ].join(''),
    )._unsafeUnwrap();

    expect(allApis.map(({ method, path }) => `${method} ${path}`)).toEqual([
      'GET /api/a/new',
      'DELETE /api/a/{id}',
      'GET /api/a/{id}',
    ]);
  });
});
