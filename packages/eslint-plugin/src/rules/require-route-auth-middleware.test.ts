import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { requireRouteAuthMiddlewareRule } from './require-route-auth-middleware.ts';

const ruleTester = newRuleTester();

const adapterRouteFile = '/repo/apps/api/src/adapter/presentation/routes/invoices.ts';
const featureRouteFile = '/repo/apps/api/src/features/invoices/routes.ts';

const baseImports =
  "import { createRoute } from '@hono/zod-openapi'; import { publicRoute, requireRole } from '../middleware/auth.ts';";

const unguardedRoute = "{ method: 'get', path: '/api/invoices', responses: {} }";

const guardedRoute =
  "{ method: 'get', path: '/api/invoices', middleware: [requireRole(['admin'])], responses: {} }";

ruleTester.run('require-route-auth-middleware', requireRouteAuthMiddlewareRule, {
  valid: [
    ...newBypassSnippets({
      target: 'createRoute',
      args: guardedRoute,
      prelude: baseImports,
      use: (call) => `export const route = ${call};`,
      filename: adapterRouteFile,
      covers: ['wrapper', 'branch', 'alias', 'container'],
    }),
    ...newBypassSnippets({
      target: 'createRoute',
      args: "{ path: '/invoices' }",
      prelude: "import { createRoute } from '@tanstack/react-router';",
      use: (call) => `export const route = ${call};`,
      filename: adapterRouteFile,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container', 'invocation'],
    }),
    {
      name: 'let に入れた createRoute のルートを、束縛した app.openapi に渡すのは許可される',
      filename: adapterRouteFile,
      code: `${baseImports} let route = createRoute(${guardedRoute}); const register = app.openapi.bind(app, route); register(handler);`,
    },
    {
      name: 'as const を付けたロール配列は許可される',
      filename: adapterRouteFile,
      code: `${baseImports} export const a = createRoute({ method: 'get', path: '/api/a', middleware: [requireRole(['admin'] as const)], responses: {} });`,
    },
    {
      name: 'createRoute で定義したルート（直接呼び出し・変数参照）を app.openapi に渡すのは許可される',
      filename: featureRouteFile,
      code: `${baseImports} const listRoute = createRoute({ method: 'get', path: '/api/invoices', middleware: [requireRole(['admin'])], responses: {} }); app.openapi(listRoute, (c) => c.json({}, 200)); app.openapi(createRoute({ method: 'get', path: '/api/health', middleware: [publicRoute()], responses: {} }), (c) => c.json({}, 200));`,
    },
    {
      name: 'Zod スキーマの .openapi(名前, メタ) や引数 1 個の .openapi、docs.openapi(パス, 設定) は対象外',
      filename: adapterRouteFile,
      code: "import { createRoute, z } from '@hono/zod-openapi'; import { requireRole } from '../middleware/auth.ts'; const route = createRoute({ method: 'get', path: '/api/a', middleware: [requireRole(['admin'])], responses: {} }); app.openapi(route, (c) => c.json({}, 200)); const Invoice = z.object({ id: z.string() }).openapi('Invoice', { description: 'x' }); const Id = z.string().openapi({ example: '1' }); docs.openapi('/doc', { info: { title: 'x', version: '1' } });",
    },
    {
      name: 'adapter/presentation/routes 配下で先頭要素に requireRole([...]) を指定した createRoute は許可される',
      filename: adapterRouteFile,
      code: `${baseImports} export const listInvoicesRoute = createRoute({ method: 'get', path: '/api/invoices', middleware: [requireRole(['admin', 'accounting']), auditLog()], responses: {} });`,
    },
    {
      name: 'features/**/routes.ts 配下で先頭要素に publicRoute() を指定した createRoute は許可される',
      filename: featureRouteFile,
      code: `${baseImports} export const healthRoute = createRoute({ method: 'get', path: '/api/health', middleware: [publicRoute(), rateLimit()], responses: {} });`,
    },
    {
      name: 'TSSatisfiesExpression でラップされた設定・middleware・先頭要素・ロール配列は許可される',
      filename: adapterRouteFile,
      code: `${baseImports} export const routeA = createRoute({ method: 'post', path: '/api/invoices', middleware: ([requireRole(['admin'] satisfies readonly string[]) satisfies unknown] satisfies readonly unknown[]) } satisfies Record<string, unknown>);`,
    },
    {
      name: '別名 import や名前空間 import の createRoute / requireRole / publicRoute でも先頭要素が正しければ許可される',
      filename: '/repo/apps/api/src/adapter/presentation/routes/v1/auth.mts',
      code: "import { createRoute as cr } from '@hono/zod-openapi'; import * as OpenApi from '@hono/zod-openapi'; import { requireRole as guard, publicRoute as pub } from '../../middleware/auth.ts'; import * as Auth from '../../middleware/auth.ts'; export const a = cr({ method: 'get', path: '/api/me', middleware: [guard(['viewer'])], responses: {} }); export const b = OpenApi.createRoute({ method: 'get', path: '/api/health', middleware: [pub()], responses: {} }); export const c = OpenApi['createRoute']({ method: 'get', path: '/api/ping', middleware: [Auth.publicRoute()], responses: {} }); export const d = OpenApi[`createRoute`]({ method: 'post', path: '/api/admin', middleware: [Auth['requireRole'](['admin'])], responses: {} });",
    },
    {
      name: '@hono/zod-openapi 以外から import された createRoute やローカル定義の createRoute は対象外',
      filename: adapterRouteFile,
      code: "import { createRoute } from '@tanstack/react-router'; import * as Router from '@tanstack/react-router'; const localCreateRoute = (cfg: object) => cfg; export const a = createRoute({ path: '/invoices' }); export const b = Router.createRoute({ path: '/clients' }); export const c = localCreateRoute({ method: 'get', path: '/api/x' });",
    },
    {
      name: 'import の無い未宣言の createRoute は対象外',
      filename: featureRouteFile,
      code: "export const route = createRoute({ method: 'get', path: '/api/invoices', responses: {} });",
    },
    {
      name: '__qa 配下のルートファイルは対象外',
      filename: '/repo/apps/api/src/__qa/routes.ts',
      code: `${baseImports} export const qaSeedRoute = createRoute({ method: 'post', path: '/api/__qa/seed', responses: {} });`,
    },
    {
      name: 'adapter/presentation/routes/__qa 配下のファイルも対象外',
      filename: '/repo/apps/api/src/adapter/presentation/routes/__qa/reset.ts',
      code: `${baseImports} export const qaResetRoute = createRoute({ method: 'post', path: '/api/__qa/reset', responses: {} });`,
    },
    {
      name: 'テストファイル (*.test.ts / *.spec.ts) や型ファイル (*.type.ts) は対象外',
      filename: '/repo/apps/api/src/adapter/presentation/routes/invoices.test.ts',
      code: `${baseImports} export const testRoute = createRoute({ method: 'get', path: '/api/test', responses: {} }); const pub = publicRoute;`,
    },
    {
      name: 'apps/api/src 外（keel runtime 等）の createRoute は対象外',
      filename: '/repo/packages/runtime/src/http.ts',
      code: "import { createRoute } from '@hono/zod-openapi'; const route = createRoute({ method: 'get', path: '/health', responses: {} });",
    },
    {
      name: 'ルートファイル以外の apps/api/src 配下でも認可指定付きの createRoute は許可される',
      filename: '/repo/apps/api/src/adapter/presentation/openapi/invoices.ts',
      code: "import { createRoute } from '@hono/zod-openapi'; import { requireRole } from '../middleware/auth.ts'; export const deleteInvoiceRoute = createRoute({ method: 'delete', path: '/api/invoices/{id}', middleware: [requireRole(['admin'])], responses: {} });",
    },
    {
      name: 'middleware 定義ファイルでの publicRoute の実装定義は対象外',
      filename: '/repo/apps/api/src/adapter/presentation/middleware/auth.ts',
      code: 'export const publicRoute = () => (c: unknown, next: () => Promise<void>) => next(); const alias = publicRoute;',
    },
  ],
  invalid: [
    ...newBypassCases({
      target: 'createRoute',
      args: unguardedRoute,
      prelude: baseImports,
      use: (call) => `export const route = ${call};`,
      filename: adapterRouteFile,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container', 'invocation'],
      except: ['cyclicCall'],
      errors: [{ messageId: 'missingAuthMiddleware' }],
    }),
    ...newBypassCases({
      target: 'OpenApi.createRoute',
      args: unguardedRoute,
      prelude: "import * as OpenApi from '@hono/zod-openapi';",
      use: (call) => `export const route = ${call};`,
      filename: adapterRouteFile,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container', 'invocation'],
      errors: [{ messageId: 'missingAuthMiddleware' }],
    }),
    ...newBypassCases({
      target: 'app.openapi',
      args: `${unguardedRoute}, handler`,
      use: (call) => `${call};`,
      filename: adapterRouteFile,
      covers: [
        'wrapper',
        'branch',
        'alias',
        'cycle',
        'member',
        'container',
        'invocation',
        'receiver',
      ],
      errors: [{ messageId: 'inlineOpenapiRoute' }],
    }),
    ...newBypassCases({
      target: unguardedRoute,
      use: (x) => `app.openapi(${x}, handler);`,
      filename: adapterRouteFile,
      covers: ['wrapper', 'branch', 'alias', 'container'],
      errors: [{ messageId: 'inlineOpenapiRoute' }],
    }),
    ...['tsx', 'js', 'jsx', 'mjs', 'cjs'].flatMap((extension) => [
      {
        name: `.${extension} のルートファイルでも認可指定なしの createRoute はエラーになる`,
        filename: `/repo/apps/api/src/adapter/presentation/routes/a.${extension}`,
        code: `${baseImports} export const route = createRoute(${unguardedRoute}); app.openapi(${unguardedRoute}, handler);`,
        errors: [
          { messageId: 'missingAuthMiddleware' as const },
          { messageId: 'inlineOpenapiRoute' as const },
        ],
      },
    ]),
    {
      name: 'let に代入した設定オブジェクトと app.openapi 経由でもエラーになる',
      filename: adapterRouteFile,
      code: `let cfg; cfg = ${unguardedRoute}; app.openapi(cfg, handler); let register; register = app.openapi; register(${unguardedRoute}, handler);`,
      errors: [{ messageId: 'inlineOpenapiRoute' }, { messageId: 'inlineOpenapiRoute' }],
    },
    {
      name: '設定オブジェクトだけを先に束縛した app.openapi もエラーになる',
      filename: adapterRouteFile,
      code: `const register = app.openapi.bind(app, ${unguardedRoute}); register(handler);`,
      errors: [{ messageId: 'inlineOpenapiRoute' }],
    },
    {
      name: '型表明や非 null 表明で包んだ名前空間オブジェクト経由の認可指定は認められない',
      filename: adapterRouteFile,
      code: "import { createRoute } from '@hono/zod-openapi'; import * as Auth from '../middleware/auth.ts'; export const a = createRoute({ method: 'get', path: '/api/a', middleware: [Auth!.requireRole(['admin'])], responses: {} }); export const b = createRoute({ method: 'get', path: '/api/b', middleware: [(Auth as typeof Auth).publicRoute()], responses: {} });",
      errors: [{ messageId: 'missingAuthMiddleware' }, { messageId: 'missingAuthMiddleware' }],
    },
    {
      name: 'let に代入した createRoute 経由でもエラーになる',
      filename: adapterRouteFile,
      code: `${baseImports} let route; route = createRoute; export const a = route(${unguardedRoute});`,
      errors: [{ messageId: 'missingAuthMiddleware' }],
    },
    {
      name: '型表明で包んだ認可指定は認可指定とみなされない',
      filename: adapterRouteFile,
      code: `${baseImports} export const a = createRoute({ method: 'get', path: '/api/a', middleware: [requireRole(['admin']) as never], responses: {} }); export const b = createRoute({ method: 'get', path: '/api/b', middleware: [(0, publicRoute)()], responses: {} });`,
      errors: [{ messageId: 'missingAuthMiddleware' }, { messageId: 'missingAuthMiddleware' }],
    },
    {
      name: 'ルートファイル以外（adapter/presentation 配下の別ファイル）で定義した認可指定なしの createRoute もエラーになる',
      filename: '/repo/apps/api/src/adapter/presentation/openapi/invoices.ts',
      code: "import { createRoute } from '@hono/zod-openapi'; export const deleteInvoiceRoute = createRoute({ method: 'delete', path: '/api/invoices/{id}', responses: {} });",
      errors: [{ messageId: 'missingAuthMiddleware' }],
    },
    {
      name: 'features 配下の routes 以外のファイルで定義した認可指定なしの createRoute もエラーになる',
      filename: '/repo/apps/api/src/features/invoices/service.ts',
      code: `${baseImports} export const helperRoute = createRoute({ method: 'get', path: '/api/helper', responses: {} });`,
      errors: [{ messageId: 'missingAuthMiddleware' }],
    },
    {
      name: 'createRoute.call / apply / bind による間接呼び出しもエラーになる',
      filename: adapterRouteFile,
      code: `${baseImports} export const a = createRoute.call(undefined, { method: 'get', path: '/api/a', middleware: [publicRoute()], responses: {} }); export const b = createRoute.apply(undefined, [{ method: 'get', path: '/api/b', responses: {} }]); export const c = createRoute.bind(undefined, { method: 'get', path: '/api/c', responses: {} });`,
      errors: [
        { messageId: 'missingAuthMiddleware' },
        { messageId: 'missingAuthMiddleware' },
        { messageId: 'missingAuthMiddleware' },
      ],
    },
    {
      name: 'app.openapi にルート設定オブジェクトを直接渡すとエラーになる',
      filename: featureRouteFile,
      code: `${baseImports} app.openapi({ method: 'delete', path: '/api/invoices/{id}', responses: {} }, (c) => c.json({}, 200)); app.openapi({ method: 'get', path: '/api/x', middleware: [publicRoute()], responses: {} } satisfies unknown, (c) => c.json({}, 200));`,
      errors: [{ messageId: 'inlineOpenapiRoute' }, { messageId: 'inlineOpenapiRoute' }],
    },
    {
      name: 'ブラケット記法・as / 非 null 表明・const 変数経由で app.openapi にオブジェクトを渡してもエラーになる',
      filename: adapterRouteFile,
      code: "import { publicRoute } from '../middleware/auth.ts'; const cfg = { method: 'get', path: '/api/c', responses: {} }; const aliasCfg = cfg; app.openapi({ method: 'get', path: '/api/a', responses: {} }, (c) => c.json({}, 200)); app['openapi']({ method: 'get', path: '/api/b', middleware: [publicRoute()], responses: {} } as never, (c) => c.json({}, 200)); app.openapi(cfg, (c) => c.json({}, 200)); app.openapi(aliasCfg!, (c) => c.json({}, 200));",
      errors: [
        { messageId: 'inlineOpenapiRoute' },
        { messageId: 'inlineOpenapiRoute' },
        { messageId: 'inlineOpenapiRoute' },
        { messageId: 'inlineOpenapiRoute' },
      ],
    },
    {
      name: 'middleware プロパティが省略された createRoute はエラーになる',
      filename: adapterRouteFile,
      code: `${baseImports} export const listRoute = createRoute({ method: 'get', path: '/api/invoices', responses: {} });`,
      errors: [{ messageId: 'missingAuthMiddleware' }],
    },
    {
      name: 'features/**/routes.cts でも middleware が空配列または非配列ならエラーになる',
      filename: '/repo/apps/api/src/features/billing/invoices/routes.cts',
      code: `${baseImports} export const a = createRoute({ method: 'get', path: '/api/a', middleware: [], responses: {} }); export const b = createRoute({ method: 'get', path: '/api/b', middleware: guards, responses: {} }); export const c = createRoute(routeConfig);`,
      errors: [
        { messageId: 'missingAuthMiddleware' },
        { messageId: 'missingAuthMiddleware' },
        { messageId: 'missingAuthMiddleware' },
      ],
    },
    {
      name: 'middleware の先頭要素が requireRole / publicRoute 以外（第 2 要素以降に置いた場合を含む）はエラーになる',
      filename: adapterRouteFile,
      code: `${baseImports} export const a = createRoute({ method: 'get', path: '/api/a', middleware: [auditLog(), requireRole(['admin'])], responses: {} }); export const b = createRoute({ method: 'get', path: '/api/b', middleware: [rateLimit(), publicRoute()], responses: {} }); export const c = createRoute({ method: 'get', path: '/api/c', middleware: [...sharedGuards, requireRole(['admin'])], responses: {} });`,
      errors: [
        { messageId: 'missingAuthMiddleware' },
        { messageId: 'missingAuthMiddleware' },
        { messageId: 'missingAuthMiddleware' },
      ],
    },
    {
      name: 'requireRole や publicRoute を呼び出さず関数参照のまま渡した場合や引数が不正な場合はエラーになる',
      filename: featureRouteFile,
      code: `${baseImports} export const a = createRoute({ method: 'get', path: '/api/a', middleware: [requireRole], responses: {} }); export const b = createRoute({ method: 'get', path: '/api/b', middleware: [publicRoute], responses: {} }); export const c = createRoute({ method: 'get', path: '/api/c', middleware: [requireRole([])], responses: {} }); export const d = createRoute({ method: 'get', path: '/api/d', middleware: [publicRoute('unexpected')], responses: {} });`,
      errors: [
        { messageId: 'missingAuthMiddleware' },
        { messageId: 'missingAuthMiddleware' },
        { messageId: 'missingAuthMiddleware' },
        { messageId: 'missingAuthMiddleware' },
      ],
    },
    {
      name: '別名 import・名前空間 import・ブラケット記法・分割代入経由の createRoute バイパスも検出される',
      filename: adapterRouteFile,
      code: "import { createRoute as cr } from '@hono/zod-openapi'; import * as OpenApi from '@hono/zod-openapi'; const { createRoute: destructuredCr } = OpenApi; const aliasedCr = cr; export const a = cr({ method: 'get', path: '/api/a', responses: {} }); export const b = OpenApi.createRoute({ method: 'get', path: '/api/b', responses: {} }); export const c = OpenApi['createRoute']({ method: 'get', path: '/api/c', responses: {} }); export const d = OpenApi[`createRoute`]({ method: 'get', path: '/api/d', responses: {} }); export const e = destructuredCr({ method: 'get', path: '/api/e', responses: {} }); export const f = aliasedCr({ method: 'get', path: '/api/f', responses: {} });",
      errors: [
        { messageId: 'missingAuthMiddleware' },
        { messageId: 'missingAuthMiddleware' },
        { messageId: 'missingAuthMiddleware' },
        { messageId: 'missingAuthMiddleware' },
        { messageId: 'missingAuthMiddleware' },
        { messageId: 'missingAuthMiddleware' },
      ],
    },
    {
      name: '計算キー・省略記法・後続スプレッドで middleware を偽装または上書きするバイパスもエラーになる',
      filename: adapterRouteFile,
      code: `${baseImports} const middleware = [publicRoute()]; export const a = createRoute({ method: 'get', path: '/api/a', ['middleware']: [publicRoute()], responses: {} }); export const b = createRoute({ method: 'get', path: '/api/b', middleware, responses: {} }); export const c = createRoute({ method: 'get', path: '/api/c', middleware: [publicRoute()], ...overrideConfig }); export const d = createRoute({ method: 'get', path: '/api/d', middleware: [publicRoute()], middleware: [] });`,
      errors: [
        { messageId: 'missingAuthMiddleware' },
        { messageId: 'missingAuthMiddleware' },
        { messageId: 'missingAuthMiddleware' },
        { messageId: 'missingAuthMiddleware' },
      ],
    },
    {
      name: 'ローカル定義の偽 publicRoute / requireRole や無関係な別名 import では認可指定とみなされない',
      filename: adapterRouteFile,
      code: "import { createRoute } from '@hono/zod-openapi'; import { noop as requireRole } from '../middleware/noop.ts'; const localGuard = { publicRoute: () => noop }; const fakePublic = () => noop; export const a = createRoute({ method: 'get', path: '/api/a', middleware: [requireRole(['admin'])], responses: {} }); export const b = createRoute({ method: 'get', path: '/api/b', middleware: [localGuard.publicRoute()], responses: {} }); export const c = createRoute({ method: 'get', path: '/api/c', middleware: [fakePublic()], responses: {} });",
      errors: [
        { messageId: 'missingAuthMiddleware' },
        { messageId: 'missingAuthMiddleware' },
        { messageId: 'missingAuthMiddleware' },
      ],
    },
    {
      name: 'publicRoute の変数代入エイリアスはエラーになる',
      filename: adapterRouteFile,
      code: "import { publicRoute } from '../middleware/auth.ts'; import { publicRoute as pub } from '../middleware/other.ts'; import * as Auth from '../middleware/auth.ts'; const p1 = publicRoute; const p2 = pub; const p3 = Auth.publicRoute; const p4 = Auth['publicRoute'] satisfies unknown;",
      errors: [
        { messageId: 'aliasedPublicRoute' },
        { messageId: 'aliasedPublicRoute' },
        { messageId: 'aliasedPublicRoute' },
        { messageId: 'aliasedPublicRoute' },
      ],
    },
    {
      name: 'publicRoute の分割代入（別名・文字列キー・計算キー・ネスト）もエラーになる',
      filename: featureRouteFile,
      code: "import * as Auth from '../../middleware/auth.ts'; const { publicRoute } = Auth; const { publicRoute: pub } = Auth; const { 'publicRoute': pub2 } = Auth; const { ['publicRoute']: pub3 } = Auth; const { nested: { publicRoute: pub4 } } = container;",
      errors: [
        { messageId: 'aliasedPublicRoute' },
        { messageId: 'aliasedPublicRoute' },
        { messageId: 'aliasedPublicRoute' },
        { messageId: 'aliasedPublicRoute' },
        { messageId: 'aliasedPublicRoute' },
      ],
    },
  ],
});
