import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { noLateWildcardMiddlewareRule } from './no-late-wildcard-middleware.ts';

const ruleTester = newRuleTester();

const apiAppFile = '/repo/apps/api/src/app.ts';

ruleTester.run('no-late-wildcard-middleware', noLateWildcardMiddlewareRule, {
  valid: [
    ...newBypassSnippets({
      target: 'app.use',
      args: "'*', authMiddleware",
      prelude: 'const app = createHono();',
      use: (call) => `${call}; registerInvoiceRoutes(app);`,
      filename: apiAppFile,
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
    }),
    ...newBypassSnippets({
      target: 'app.use',
      args: "'/api/specific', auditMiddleware",
      prelude: 'const app = createHono();',
      use: (call) => `registerInvoiceRoutes(app); ${call};`,
      filename: apiAppFile,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container', 'invocation', 'receiver'],
    }),
    {
      name: '退避した bind でパスを限定した use は、ルート登録の後でも許可される',
      filename: apiAppFile,
      code: "const app = createHono(); registerInvoiceRoutes(app); const applySpecific = app.use.bind(app, '/api/specific'); applySpecific(auditMiddleware);",
    },
    {
      name: 'this に渡した別インスタンスにルートが無ければ、間接呼び出しの use も許可される',
      filename: apiAppFile,
      code: "const api = createHono(); registerInvoiceRoutes(api); const app = createHono(); api.use.call(app, '*', authMiddleware); const applyFirst = api.use.bind(app, '*', authMiddleware); applyFirst();",
    },
    {
      name: '同じファクトリから作った別インスタンスは、ルート登録済みとみなさない',
      filename: apiAppFile,
      code: "const api = hono.createApp(); registerInvoiceRoutes(api); const app = hono.createApp(); app.use('*', authMiddleware); app.route('/api', api);",
    },
    ...['api.openapi(healthRoute, healthHandler);', "api.route('/sub', subRouter);"].map(
      (registration) => ({
        name: `同じファクトリから作った別インスタンスは、${registration} の後でもルート登録済みとみなさない`,
        filename: apiAppFile,
        code: `const api = hono.createApp(); ${registration} const app = hono.createApp(); app.use('*', authMiddleware); app.route('/api', api);`,
      }),
    ),
    {
      name: 'ルート未登録のインスタンスに app.get(path, handler) からつないだ use は許可される',
      filename: apiAppFile,
      code: "const api = createHono(); registerInvoiceRoutes(api); const app = createHono(); app.get('/health', healthHandler).use('*', authMiddleware);",
    },
    {
      name: 'this の候補がどれもルート未登録のインスタンスなら、分岐していても許可される',
      filename: apiAppFile,
      code: "const api = createHono(); registerInvoiceRoutes(api); const app = createHono(); const sub = createHono(); api.use.call(enabled ? app : sub, '*', authMiddleware);",
    },
    {
      name: 'パス省略の app.use(mw) もルート登録より前なら許可される',
      filename: apiAppFile,
      code: 'const app = createHono(); app.use(authMiddleware); registerInvoiceRoutes(app);',
    },
    {
      name: '別インスタンス（サブルーター）へのルート登録後に親 app へ先頭のワイルドカードミドルウェアを付けるのは許可される',
      filename: apiAppFile,
      code: "const api = createHono(); registerInvoiceRoutes(api); const app = createHono(); app.use('*', requestIdMiddleware); app.route('/api', api);",
    },
    {
      name: '別インスタンスにルートを登録した後で新しいインスタンスに use を呼ぶのは許可される',
      filename: apiAppFile,
      code: "const app = createHono(); registerInvoiceRoutes(app); const sub = createHono(); sub.use('*', authMiddleware); sub.use(auditMiddleware);",
    },
    {
      name: 'if ブロック内でルート登録より前に app.use を呼ぶ場合は許可される',
      filename: apiAppFile,
      code: "const app = createHono(); if (config.auditEnabled) { app.use('*', auditMiddleware); } registerInvoiceRoutes(app);",
    },
    {
      name: "ルート登録より前に app.use('*', ...) や app.use('/*', ...) を登録する場合は許可される",
      filename: apiAppFile,
      code: "import { OpenAPIHono } from '@hono/zod-openapi'; export const createApp = () => { const app = new OpenAPIHono(); app.use('*', requestIdMiddleware); app.use('/*', authMiddleware); registerInvoiceRoutes(app); app.openapi(healthRoute, healthHandler); app.route('/api/clients', clientRouter); return app; };",
    },
    {
      name: "ルート登録の後でもワイルドカード ('*' / '/*') 以外の特定パスへの app.use('/api/specific', ...) は許可される",
      filename: apiAppFile,
      code: "import { OpenAPIHono } from '@hono/zod-openapi'; const app = new OpenAPIHono(); app.use('*', authMiddleware); registerInvoiceRoutes(app); app.use('/api/specific', auditMiddleware); app.use('/api/admin/*', adminAuditMiddleware);",
    },
    {
      name: 'メソッドチェーンでも app.use がルート登録より先に呼ばれていれば許可される',
      filename: apiAppFile,
      code: "import { OpenAPIHono } from '@hono/zod-openapi'; export const app = new OpenAPIHono().use('*', authMiddleware).openapi(healthRoute, healthHandler).route('/api/invoices', invoiceRouter);",
    },
    {
      name: 'Zod スキーマの .openapi メタデータ呼び出しの後に app.use ワイルドカードを呼んでも誤検知しない',
      filename: '/repo/apps/api/src/adapter/presentation/app.mts',
      code: "import { OpenAPIHono, z } from '@hono/zod-openapi'; const HealthSchema = z.object({ ok: z.boolean() }).openapi('Health'); const app = new OpenAPIHono(); app.use('*', authMiddleware); registerInvoiceRoutes(app);",
    },
    {
      name: '別々の関数スコープ（BlockStatement）間ではルート登録状態が漏れない',
      filename: apiAppFile,
      code: "const setupFirst = () => { const a = createHono(); registerInvoiceRoutes(a); return a; }; const setupSecond = () => { const b = createHono(); b.use('*', authMiddleware); registerClientRoutes(b); return b; };",
    },
    {
      name: 'ルート登録と無関係なローカル関数呼び出しの後に app.use ワイルドカードを呼んでも許可される',
      filename: apiAppFile,
      code: "const app = createHono(); initializeContainer(app); registerMetricsCollector(app); app.use('*', authMiddleware); registerInvoiceRoutes(app);",
    },
    ...[
      "(enabled ? app : sub).use('*', authMiddleware);",
      "(enabled ? sub.use : noop)('*', authMiddleware);",
      "({ use: sub.use }).use('*', authMiddleware);",
    ].map((late) => ({
      name: `どの分岐もルート登録済みのインスタンスを指さない ${late} は許可される`,
      filename: apiAppFile,
      code: `const api = createHono(); registerInvoiceRoutes(api); const app = createHono(); const sub = createHono(); ${late}`,
    })),
    {
      name: 'テストファイル (*.test.ts / *.spec.ts) や型ファイル (*.type.ts) は対象外',
      filename: '/repo/apps/api/src/app.test.ts',
      code: "const app = createHono(); registerInvoiceRoutes(app); app.use('*', authMiddleware);",
    },
    {
      name: 'apps/api/src 以外のファイル（apps/web や packages）は対象外',
      filename: '/repo/apps/web/src/app.ts',
      code: "const app = createRouter(); registerClientRoutes(app); app.use('*', middleware);",
    },
    {
      name: 'JSX のあるファイルで React から得た値を通しても、余分に報告しない',
      filename: '/repo/apps/api/src/app.tsx',
      code: "import React from 'react'; const app = React.useContext(AppContext); registerInvoiceRoutes(app); app.use('/api/specific', auditMiddleware); export const View = () => <i />;",
    },
  ],
  invalid: [
    ...newBypassCases({
      target: 'app.use',
      args: "'*', authMiddleware",
      prelude: 'const app = createHono();',
      use: (call) => `registerInvoiceRoutes(app); ${call};`,
      filename: apiAppFile,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container', 'invocation', 'receiver'],
      errors: [{ messageId: 'lateWildcardMiddleware' }],
    }),
    ...newBypassCases({
      target: 'app.openapi',
      args: 'healthRoute, healthHandler',
      prelude: 'const app = createHono();',
      use: (call) => `${call}; app.use('*', authMiddleware);`,
      filename: apiAppFile,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container', 'invocation', 'receiver'],
      errors: [{ messageId: 'lateWildcardMiddleware' }],
    }),
    ...newBypassCases({
      target: 'routes.registerInvoiceRoutes',
      args: 'app',
      prelude: 'const app = createHono();',
      use: (call) => `${call}; app.use('*', authMiddleware);`,
      filename: apiAppFile,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container', 'invocation'],
      errors: [{ messageId: 'lateWildcardMiddleware' }],
    }),
    ...newBypassCases({
      target: "'*'",
      prelude: 'const app = createHono();',
      use: (x) => `registerInvoiceRoutes(app); app.use(${x}, authMiddleware);`,
      filename: apiAppFile,
      covers: ['wrapper', 'alias', 'container'],
      errors: [{ messageId: 'lateWildcardMiddleware' }],
    }),
    ...[
      "OpenAPIHono.prototype.use.call(app, '*', authMiddleware);",
      "OpenAPIHono.prototype.use.apply(app, ['*', authMiddleware]);",
      "OpenAPIHono.prototype.use.bind(app)('*', authMiddleware);",
      "Reflect.apply(OpenAPIHono.prototype.use, app, ['*', authMiddleware]);",
      "sub.use.call(app, '*', authMiddleware);",
      "sub.use.call(readApp(), '*', authMiddleware);",
      "sub.use.call(container.readApp(), '*', authMiddleware);",
      "sub.use.call(enabled ? sub : readApp(), '*', authMiddleware);",
      "sub.use.call(readApp() ?? sub, '*', authMiddleware);",
      "sub.use.call(app.onError(handleError), '*', authMiddleware);",
      "sub.use.call(container.get('app'), '*', authMiddleware);",
      "const configured = app.get('/health', healthHandler); configured.use('*', authMiddleware);",
      "const configured = app.onError(handleError); configured.use('*', authMiddleware);",
      'sub.use.call(...callArguments);',
    ].map((late) => ({
      name: `this でルート登録済みのインスタンス（または不明な値）を渡す ${late} はエラーになる`,
      filename: apiAppFile,
      code: `const app = createHono(); registerInvoiceRoutes(app); const sub = createHono(); ${late}`,
      errors: [{ messageId: 'lateWildcardMiddleware' as const }],
    })),
    ...[
      'OpenAPIHono.prototype.openapi.call(app, healthRoute, healthHandler);',
      'const register = app.openapi.bind(app, healthRoute, healthHandler); register();',
      "const register = app.route.bind(app, '/api/invoices', invoiceRouter); register();",
      'const alias = app; registerInvoiceRoutes(alias);',
      'const box = { app }; registerInvoiceRoutes(box.app);',
      'registerInvoiceRoutes(container.readApp());',
      'registerInvoiceRoutes(enabled ? sub : readApp());',
      'const register = registerInvoiceRoutes.bind(undefined, app); register();',
      'let register = fallback; register = registerInvoiceRoutes; register(app);',
    ].map((registration) => ({
      name: `${registration} もルート登録とみなし、後置の use はエラーになる`,
      filename: apiAppFile,
      code: `const app = createHono(); ${registration} app.use('*', authMiddleware);`,
      errors: [{ messageId: 'lateWildcardMiddleware' as const }],
    })),
    ...[
      "(enabled ? sub : readApp()).use('*', authMiddleware);",
      "(readApp() ?? sub).use('*', authMiddleware);",
      "(enabled ? sub : container.readApp()).use('*', authMiddleware);",
      "(enabled ? sub.use : readApp().use)('*', authMiddleware);",
    ].map((late) => ({
      name: `ルート登録済みかもしれない不明な値を分岐に含む ${late} はエラーになる`,
      filename: apiAppFile,
      code: `const app = createHono(); registerInvoiceRoutes(app); const sub = createHono(); ${late}`,
      errors: [{ messageId: 'lateWildcardMiddleware' as const }],
    })),
    ...[
      '(enabled ? sub : readApp()).openapi(healthRoute, healthHandler);',
      "(enabled ? sub : readApp()).route('/sub', subRouter);",
    ].map((registration) => ({
      name: `不明な値を分岐に含む ${registration} は、どのインスタンスへのルート登録ともみなす`,
      filename: apiAppFile,
      code: `const app = createHono(); const sub = createHono(); ${registration} app.use('*', authMiddleware);`,
      errors: [{ messageId: 'lateWildcardMiddleware' as const }],
    })),
    ...['tsx', 'js', 'jsx', 'mjs', 'cjs'].map((extension) => ({
      name: `.${extension} のファイルでもルート登録後のワイルドカードミドルウェアはエラーになる`,
      filename: `/repo/apps/api/src/app.${extension}`,
      code: "const app = createHono(); registerInvoiceRoutes(app); app.use('*', authMiddleware);",
      errors: [{ messageId: 'lateWildcardMiddleware' as const }],
    })),
    {
      name: 'ルート登録の戻り値を別の変数・再代入で受け取ってから use を呼んでも検出される',
      filename: apiAppFile,
      code: "const a = () => { const invoices = registerInvoiceRoutes(deps); invoices.use('*', authMiddleware); }; const b = () => { const app = createHono(); const withHealth = app.openapi(healthRoute, healthHandler); withHealth.use(authMiddleware); }; const c = () => { let target = createHono(); target = registerClientRoutes(deps); target.use('*', authMiddleware); }; const d = () => { const app = createHono(); registerInvoiceRoutes(app); const alias = app; alias.use('*', authMiddleware); };",
      errors: [
        { messageId: 'lateWildcardMiddleware' },
        { messageId: 'lateWildcardMiddleware' },
        { messageId: 'lateWildcardMiddleware' },
        { messageId: 'lateWildcardMiddleware' },
      ],
    },
    {
      name: "mountKeelQaResetRoute 等の mount*Route 呼び出しの後に app.use('*', ...) を呼ぶとエラーになる",
      filename: apiAppFile,
      code: "const app = createHono(); mountKeelQaResetRoute(app, opts); app.use('*', authMiddleware);",
      errors: [{ messageId: 'lateWildcardMiddleware' }],
    },
    {
      name: 'ルート登録の後のパス省略 app.use(mw)・スプレッド引数の app.use も検出される',
      filename: apiAppFile,
      code: "const a = () => { const app = createHono(); registerInvoiceRoutes(app); app.use(authMiddleware); }; const b = () => { const app = createHono(); app.openapi(healthRoute, healthHandler); app.use(requireAuth(), auditMiddleware); }; const c = () => { const app = createHono(); app.route('/api', subRouter); app.use(...middlewares); };",
      errors: [
        { messageId: 'lateWildcardMiddleware' },
        { messageId: 'lateWildcardMiddleware' },
        { messageId: 'lateWildcardMiddleware' },
      ],
    },
    {
      name: '同一ブロックに複数インスタンスがあっても、ルート登録済みのインスタンスへの後置 use は検出される',
      filename: apiAppFile,
      code: "const api = createHono(); registerInvoiceRoutes(api); const app = createHono(); app.use('*', requestIdMiddleware); app.route('/api', api); app.use('*', authMiddleware); api.use('/*', auditMiddleware);",
      errors: [{ messageId: 'lateWildcardMiddleware' }, { messageId: 'lateWildcardMiddleware' }],
    },
    {
      name: 'if 文の分岐内外でのルート登録状態が引き継がれて検出される（重複報告しない）',
      filename: apiAppFile,
      code: "const a = () => { const app = createHono(); registerInvoiceRoutes(app); if (config.auditEnabled) { app.use('*', auditMiddleware); } }; const b = () => { const app = createHono(); if (config.legacy) { registerLegacyRoutes(app); } else if (config.beta) { app.use(betaMiddleware); } app.use('*', authMiddleware); };",
      errors: [{ messageId: 'lateWildcardMiddleware' }, { messageId: 'lateWildcardMiddleware' }],
    },
    {
      name: "BlockStatement 内で register*Routes(...) の後に app.use('*', ...) を呼ぶとエラーになる",
      filename: apiAppFile,
      code: "export const createApp = () => { const app = createHono(); registerInvoiceRoutes(app); app.use('*', authMiddleware); return app; };",
      errors: [{ messageId: 'lateWildcardMiddleware' }],
    },
    {
      name: "Program トップレベルで *.openapi(...) の後に app.use('/*', ...) を呼ぶとエラーになる",
      filename: apiAppFile,
      code: "const app = createHono(); app.openapi(healthRoute, healthHandler); app.use('/*', authMiddleware);",
      errors: [{ messageId: 'lateWildcardMiddleware' }],
    },
    {
      name: "*.route(...) の後に app.use('*', ...) を呼ぶとエラーになる",
      filename: '/repo/apps/api/src/main.cts',
      code: "const app = createHono(); app.route('/api/invoices', invoiceRouter); app.use('*', authMiddleware);",
      errors: [{ messageId: 'lateWildcardMiddleware' }],
    },
    {
      name: "ブラケット記法 app['use'] や式なしテンプレートリテラル `*` / `/*` でも検出される",
      filename: apiAppFile,
      code: "const app = createHono(); app['openapi'](healthRoute, healthHandler); app['use']('*', corsMiddleware); app[`use`](`/*`, authMiddleware);",
      errors: [{ messageId: 'lateWildcardMiddleware' }, { messageId: 'lateWildcardMiddleware' }],
    },
    {
      name: '別名 import・名前空間 import・ブラケット記法の register*Routes の後でも検出される',
      filename: apiAppFile,
      code: "import { registerInvoiceRoutes as mountInvoices } from './adapter/presentation/routes/invoices.ts'; import * as ClientRoutes from './adapter/presentation/routes/clients.ts'; const a = () => { const app = createHono(); mountInvoices(app); app.use('*', authMiddleware); }; const b = () => { const app = createHono(); ClientRoutes.registerClientRoutes(app); app.use('/*', authMiddleware); }; const c = () => { const app = createHono(); ClientRoutes['registerClientRoutes'](app); app.use('*', authMiddleware); };",
      errors: [
        { messageId: 'lateWildcardMiddleware' },
        { messageId: 'lateWildcardMiddleware' },
        { messageId: 'lateWildcardMiddleware' },
      ],
    },
    {
      name: '分割代入・定数退避・メソッドチェーンによるバイパスも検出される',
      filename: apiAppFile,
      code: "import * as InvoiceRoutes from './adapter/presentation/routes/invoices.ts'; const { registerInvoiceRoutes: mount } = InvoiceRoutes; const WILDCARD = '*'; const USE_KEY = 'use'; const a = () => { const app = createHono(); mount(app); app[USE_KEY](WILDCARD, authMiddleware); }; const b = () => { const app = createHono(); const { use } = app; app.route('/api', subRouter); use('/*', authMiddleware); }; const c = () => { const app = createHono(); return app.openapi(listRoute, handler).use('*', authMiddleware); };",
      errors: [
        { messageId: 'lateWildcardMiddleware' },
        { messageId: 'lateWildcardMiddleware' },
        { messageId: 'lateWildcardMiddleware' },
      ],
    },
  ],
});
