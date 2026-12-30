import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { noRawRouteRegistrationRule } from './no-raw-route-registration.ts';

const ruleTester = newRuleTester();

const FILE = '/repo/apps/api/src/app.ts';

const IMPORT_APP = "import { createKeelApp, type KeelApp } from '@keel/runtime/http';";
const CREATE_APP = `${IMPORT_APP} const app = createKeelApp({ reportInternalError });`;
const TYPED_APP = `${IMPORT_APP} declare const app: KeelApp<Role>;`;
const IMPORT_CREATE_APP = "import { createApp } from './create-app.ts'; const app = createApp();";

const ROUTE = [{ messageId: 'rawRouteRegistration' }] as const;
const DOCUMENT = [{ messageId: 'rawDocument' }] as const;
const MIDDLEWARE = [{ messageId: 'rawMiddleware' }] as const;
const MEMBER = [{ messageId: 'disallowedMember' }] as const;

const HANDLER_METHODS = ['get', 'post', 'put', 'patch', 'delete', 'options', 'all'] as const;

ruleTester.run('no-raw-route-registration (アプリまでたどれる受け手)', noRawRouteRegistrationRule, {
  valid: [
    ...newBypassSnippets({
      target: 'app.openapi',
      args: 'listRoute, handler',
      prelude: CREATE_APP,
      use: (call) => `${call};`,
      filename: FILE,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container', 'invocation', 'receiver'],
    }),
    {
      name: 'fetch と request は使える',
      filename: FILE,
      code: `${CREATE_APP} serve({ fetch: app.fetch, port }); const { fetch, openapi: register } = app; const res = await app.request('/api/health'); res.headers.get('x-id'); (await app.fetch(req)).headers.delete('x-id');`,
    },
    {
      name: 'routes を渡して作り、つなげて openapi を呼べる',
      filename: FILE,
      code: `${IMPORT_APP} export const app = createKeelApp({ reportInternalError, routes: [healthRoute] }).openapi(listRoute, handler).openapi(meRoute, handler);`,
    },
    {
      name: 'アプリを引数として渡せる',
      filename: FILE,
      code: `${CREATE_APP} registerClientRoutes(app, container); mountKeelQaResetRoute(app, { keelEnv }); extractOpenApiEndpoints(app, config);`,
    },
    {
      name: '同じ型名でも、アプリの型でなければ対象外',
      filename: FILE,
      code: "import type { Hono } from './mountain.type.ts'; type Box = { readonly item: Item }; export const read = (box: Box, map: Map<string, Hono>) => [box.item.use(), map.get(key), map.size];",
    },
    ...[
      "import type { Hono } from './mountain.type.ts'; export const read = (peak: Hono) => peak.height;",
      "import type { KeelApp } from './custom.type.ts'; export const read = (app: KeelApp) => app.height;",
      "import type { OpenAPIHono } from 'hono-like'; export const read = (app: OpenAPIHono) => app.height;",
      "import type { KeelApp } from '@keel/runtime-like'; export const read = (app: KeelApp) => app.height;",
      "import type { Hono } from 'hono-like'; export const read = (app: Hono) => app.height;",
      "import type { Hono } from '@keel/runtime'; export const read = (app: Hono) => app.height;",
      "import type * as hono from 'hono'; export const read = (x: hono.Hono.Sub) => x.height;",
      "import { Hono } from './mountain.ts'; export const read = () => new Hono().height;",
      "import { OpenAPIHono } from './mountain.ts'; export const read = () => new OpenAPIHono().height;",
      "import { createKeelApp } from './custom.ts'; export const read = () => createKeelApp().height;",
      "import { createKeelApp } from './custom.ts'; export const read = (app: ReturnType<typeof createKeelApp>) => app.height;",
      "import type * as ns from './other.ts'; export const read = (x: ns.Sub.Hono) => x.height;",
      "import type * as hono from 'hono'; export const read = (x: hono.Sub.Hono) => x.height;",
      "import type * as http from '@keel/runtime/http'; export const read = (x: ReturnType<typeof http.sub.createKeelApp>) => x.height;",
    ].map((code) => ({ name: `アプリのモジュール由来でない同名: ${code}`, filename: FILE, code })),
    {
      name: '内側のスコープの型が、アプリの型別名を隠す',
      filename: FILE,
      code: `${IMPORT_APP} type App = KeelApp; export const make = () => { type App = Item; return (app: App) => app.height; };`,
    },
    ...[
      '/repo/apps/api/src/app.test.ts',
      '/repo/apps/api/src/app.type.ts',
      '/repo/apps/web/src/app.ts',
      '/repo/packages/runtime/src/http.ts',
    ].map((filename) => ({
      name: `対象外のファイル ${filename}`,
      filename,
      code: `${CREATE_APP} app.get('/api/x', handler); app.use('*', mw);`,
    })),
  ],
  invalid: [
    ...HANDLER_METHODS.map((method) => ({
      name: `app.${method} で直接登録する`,
      filename: FILE,
      code: `${CREATE_APP} app.${method}('/api/x', handler);`,
      errors: ROUTE,
    })),
    ...[
      "app.on('GET', '/api/x', handler);",
      "app.route('/api', other);",
      "app.mount('/legacy', legacy.fetch);",
      "app.basePath('/api');",
      'app.get(handler);',
      'app.get(HEALTH_PATH, handler);',
      'export const register = app.post;',
    ].map((code) => ({ name: code, filename: FILE, code: `${CREATE_APP} ${code}`, errors: ROUTE })),
    ...['doc', 'doc31'].map((method) => ({
      name: `app.${method} で文書を配る`,
      filename: FILE,
      code: `${CREATE_APP} app.${method}('/doc', { openapi: '3.0.0', info });`,
      errors: DOCUMENT,
    })),
    ...['onError', 'notFound', 'getOpenAPIDocument', 'routes', 'unknownMember'].map((member) => ({
      name: `許可していないメンバー ${member}`,
      filename: FILE,
      code: `${CREATE_APP} export const held = app.${member};`,
      errors: MEMBER,
    })),
    {
      name: '静的に決まらないキー',
      filename: FILE,
      code: `${CREATE_APP} app[method]('/api/x', handler);`,
      errors: MEMBER,
    },
    {
      name: 'routes を渡した createKeelApp の後の app.use(*)',
      filename: FILE,
      code: `${IMPORT_APP} const app = createKeelApp({ auth, reportInternalError, routes: [healthRoute, meRoute] }); app.use('*', authMiddleware); export { app };`,
      errors: MIDDLEWARE,
    },
    {
      name: 'routes を変数で渡した createKeelApp の後の app.use(*)',
      filename: FILE,
      code: `${IMPORT_APP} const options = { auth, reportInternalError, routes }; const app = createKeelApp(options); app.use('/*', authMiddleware); export { app };`,
      errors: MIDDLEWARE,
    },
    {
      name: 'routes を渡した createKeelApp に直接 .use(*) をつなぐ',
      filename: FILE,
      code: `${IMPORT_APP} export const app = createKeelApp({ auth, reportInternalError, routes: [healthRoute] }).use('*', authMiddleware);`,
      errors: MIDDLEWARE,
    },
    {
      name: 'パス単位の認可を app.use で足す',
      filename: FILE,
      code: `${CREATE_APP} app.use('/api/admin/*', requireRole(['admin']));`,
      errors: MIDDLEWARE,
    },
    ...newBypassCases({
      target: 'app.get',
      args: 'HEALTH_PATH, handler',
      prelude: CREATE_APP,
      use: (call) => `${call};`,
      filename: FILE,
      covers: [
        'wrapper',
        'branch',
        'await',
        'alias',
        'cycle',
        'member',
        'container',
        'invocation',
        'receiver',
      ],
      except: ['nullishSelf'],
      errors: ROUTE,
    }),
    ...newBypassCases({
      target: 'app',
      prelude: CREATE_APP,
      use: (x) => `${x}.use(mw);`,
      filename: FILE,
      covers: ['wrapper', 'branch', 'await', 'alias', 'cycle', 'container'],
      except: ['cyclicMethodCall', 'cyclicCallbackParameter'],
      errors: MIDDLEWARE,
    }),
    ...newBypassCases({
      target: 'app',
      prelude: TYPED_APP,
      use: (x) => `${x}.use(mw);`,
      filename: FILE,
      covers: ['wrapper', 'branch', 'await', 'alias', 'container'],
      errors: MIDDLEWARE,
    }),
    ...newBypassCases({
      target: 'http.createKeelApp',
      args: '{ reportInternalError }',
      prelude: "import * as http from '@keel/runtime/http';",
      use: (call) => `const app = ${call}; app.use(mw);`,
      filename: FILE,
      covers: ['wrapper', 'branch', 'await', 'alias', 'cycle', 'member', 'container', 'invocation'],
      errors: MIDDLEWARE,
    }),
    ...newBypassCases({
      target: 'app.openapi',
      args: 'listRoute, handler',
      prelude: CREATE_APP,
      use: (call) => `const chained = ${call}; chained.use(mw);`,
      filename: FILE,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container', 'invocation', 'receiver'],
      errors: MIDDLEWARE,
    }),
    {
      name: '候補のどちらもアプリのメソッド',
      filename: FILE,
      code: `${CREATE_APP} (app.get ?? app.get)(HEALTH_PATH, handler);`,
      errors: [...ROUTE, ...ROUTE],
    },
    {
      name: 'つないだ登録はそれぞれ報告する',
      filename: FILE,
      code: `${CREATE_APP} app.get('/a', handler).post('/b', handler);`,
      errors: [...ROUTE, ...ROUTE],
    },
    ...[
      "import { createKeelApp as newApp } from '@keel/runtime/http'; const app = newApp({}); app.use(mw);",
      "import { OpenAPIHono } from '@hono/zod-openapi'; const app = new OpenAPIHono(); app.use(mw);",
      "import { Hono as App } from 'hono/tiny'; new App().use(mw);",
      "import * as hono from 'hono'; const app = new hono.Hono(); app.use(mw);",
      "import type { KeelApp as App } from '@keel/runtime/http'; export const register = (app: App<Role>) => { app.use(mw); };",
      "import type * as http from '@keel/runtime/http'; export const register = (app: http.KeelApp) => { app.use(mw); };",
      "import type { OpenAPIHono } from '@hono/zod-openapi'; export const register = (app: OpenAPIHono<Env>) => { app.use(mw); };",
      "import type { Hono } from 'hono'; export const register = (app: Hono | undefined) => { app?.use(mw); };",
      `${IMPORT_APP} export const register = (app: Readonly<KeelApp>) => { app.use(mw); };`,
      `${IMPORT_APP} export const register = (app: ReturnType<typeof createKeelApp>) => { app.use(mw); };`,
      `${IMPORT_APP} export const register = <TApp extends KeelApp>(app: TApp) => { app.use(mw); };`,
      `${IMPORT_APP} type App = KeelApp<Role>; export const register = (app: App) => { app.use(mw); };`,
      `${IMPORT_APP} type App = KeelApp; export const make = () => { const App = 1; return (app: App) => { app.use(mw); }; };`,
      `${IMPORT_APP} export const make = () => { const Readonly = 1; return (app: Readonly<KeelApp>) => { app.use(mw); }; };`,
      `${IMPORT_APP} type App = KeelApp; export const make = (App: number) => (app: App) => { app.use(mw); };`,
      `${IMPORT_APP} type App = KeelApp; export const make = () => { function App() {} return (app: App) => { app.use(mw); }; };`,
      "import type { KeelApp } from '@keel/runtime'; export const register = (app: KeelApp) => { app.use(mw); };",
      `${IMPORT_APP} export const register = (app: KeelApp = fallback) => { app.use(mw); };`,
      `${IMPORT_APP} export const register = ({ app }: { readonly app: KeelApp }) => { app.use(mw); };`,
      `${IMPORT_APP} export const register = ({ app: held = fallback }: { readonly app?: KeelApp }) => { held.use(mw); };`,
      `${IMPORT_APP} export const register = (deps: { readonly app: KeelApp }) => { deps.app.use(mw); };`,
      `${IMPORT_APP} const { app }: { readonly app: KeelApp } = deps; app.use(mw);`,
      `${IMPORT_APP} const { app = fallback }: { readonly app?: KeelApp } = deps; app.use(mw);`,
      `${IMPORT_APP} export const register = ({ use }: KeelApp) => { use(mw); };`,
      `${IMPORT_APP} export const register = ({ app: { use } }: { readonly app: KeelApp }) => { use(mw); };`,
      `${IMPORT_APP} const { use }: KeelApp = newApp(); use(mw);`,
      `${CREATE_APP} let use = fallback; ({ use } = app); use(mw);`,
      `${CREATE_APP} let use = fallback; use = app.use; use(mw);`,
      `${CREATE_APP} fallback.use.call(app, mw);`,
      `${CREATE_APP} Hono.prototype.use.apply(app, [mw]);`,
    ].map((code) => ({ name: code, filename: FILE, code, errors: MIDDLEWARE })),
    {
      name: '分割代入の残余でまとめて取り出す',
      filename: FILE,
      code: `${CREATE_APP} export const { openapi, ...rest } = app;`,
      errors: MEMBER,
    },
    {
      name: 'スプレッドで複製する',
      filename: FILE,
      code: `${CREATE_APP} const copied = { ...app }; copied.get('/api/x', handler);`,
      errors: MEMBER,
    },
    ...['/repo/apps/api/src/__qa/qa-app.ts', '/repo/apps/api/src/qa-main.ts'].map((filename) => ({
      name: `QA のファイルも対象 ${filename}`,
      filename,
      code: `${CREATE_APP} app.post('/__qa/seed', handler);`,
      errors: ROUTE,
    })),
  ],
});

ruleTester.run('no-raw-route-registration (たどれない受け手)', noRawRouteRegistrationRule, {
  valid: [
    {
      name: '引数が 1 つの取り出しや削除',
      filename: FILE,
      code: "map.get('/api/x'); headers.get('x'); set.delete('/api/x'); c.get('ctx'); await Promise.all(tasks); z.object({}).options; path.route('/x');",
    },
    {
      name: '第 1 引数がパスで始まらない呼び出し',
      filename: FILE,
      code: "repository.delete(ctx, id); cache.get('clients', load); cache.get(`clients/${id}`, load); index.on(t.tenantId, t.updatedAt); process.on('SIGTERM', shutdown); emitter.on('file', '/var/log/app.log'); counter.get(1 + 2, load);",
    },
    {
      name: 'メソッド名がルートの登録ではない呼び出し',
      filename: FILE,
      code: "path.join('/api', name); logger.info('/api/x', details); get('/api/x', handler); handlers[name](...args); handlers[name]('GET', input);",
    },
    {
      name: '自分を参照する変数でも停止する',
      filename: FILE,
      code: "let prefix = base; prefix = `${prefix}/x`; prefix = prefix + '/y'; cache.get(prefix, load); let held = held; held.use(mw);",
    },
  ],
  invalid: [
    ...[...HANDLER_METHODS, 'route', 'mount'].map((method) => ({
      name: `${method} にパスとハンドラーを渡す`,
      filename: FILE,
      code: `${IMPORT_CREATE_APP} app.${method}('/api/x', handler);`,
      errors: ROUTE,
    })),
    ...[
      "createApp().get('*', handler);",
      "deps.app.get('/api/x', handler);",
      "app.get('/api/x', ...handlers);",
      'app.get(`/api/${name}`, handler);',
      "const BASE = '/api'; app.get(`${BASE}/x`, handler);",
      "const BASE = '/api'; app.get(BASE + '/x', handler);",
      "const PATHS = { x: '/api/x' }; app.get(PATHS.x, handler);",
      "let path = fallback; path = '/api/x'; app.get(path, handler);",
      "app.get(enabled ? '/a' : name, handler);",
      "app.on('GET', '/api/x', handler);",
      "app.on(['GET', 'POST'], ['/a', '/b'], handler);",
      "app.on('GET', '/api/x', authMiddleware, handler);",
      'app.get(...routeArguments);',
      "app.on('GET', ...rest);",
      'app.get.apply(app, routeArguments);',
      "export const register = ({ get }) => { get('/api/x', handler); };",
      "app[method]('/api/x', handler);",
    ].map((code) => ({
      name: code,
      filename: FILE,
      code: `${IMPORT_CREATE_APP} ${code}`,
      errors: ROUTE,
    })),
    {
      name: 'たどれない受け手の use',
      filename: FILE,
      code: `${IMPORT_CREATE_APP} app.use('*', mw);`,
      errors: MIDDLEWARE,
    },
    {
      name: 'たどれない受け手の doc',
      filename: FILE,
      code: `${IMPORT_CREATE_APP} app.doc('/doc', { openapi: '3.0.0', info });`,
      errors: DOCUMENT,
    },
    ...newBypassCases({
      target: 'app.get',
      args: "'/api/x', handler",
      prelude: IMPORT_CREATE_APP,
      use: (call) => `${call};`,
      filename: FILE,
      covers: [
        'wrapper',
        'branch',
        'await',
        'alias',
        'cycle',
        'member',
        'container',
        'invocation',
        'receiver',
      ],
      errors: ROUTE,
    }),
    ...newBypassCases({
      target: 'app',
      prelude: IMPORT_CREATE_APP,
      use: (x) => `${x}.get('/api/x', handler);`,
      filename: FILE,
      covers: ['wrapper', 'branch', 'await', 'alias', 'cycle', 'container', 'copy'],
      errors: ROUTE,
    }),
  ],
});
