import tsParser from '@typescript-eslint/parser';
import { RuleTester } from '@typescript-eslint/rule-tester';
import { afterAll, describe, it } from 'vitest';
import { staticApiRouteRule } from './static-api-route.js';

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tsParser,
    ecmaVersion: 2023,
    sourceType: 'module',
  },
});

const filename = '/repo/apps/api/src/features/invoice/routes.ts';

const imports =
  "import { createRoute, OpenAPIHono } from '@hono/zod-openapi'; import { requireRole } from '../../middleware/auth.js';";

ruleTester.run('static-api-route', staticApiRouteRule, {
  valid: [
    {
      name: '静的な method / path / middleware を持つ createRoute は許可される',
      filename,
      code: `${imports} export const listRoute = createRoute({ method: 'get', path: '/api/invoices', middleware: [requireRole(['admin', 'accounting'])], responses: { 200: { description: 'ok' } } }); const app = new OpenAPIHono(); app.openapi(listRoute, (c) => c.json([]));`,
    },
    {
      name: 'middleware を省略した createRoute は許可される',
      filename,
      code: `${imports} export const healthRoute = createRoute({ method: 'get', path: '/api/health', responses: {} });`,
    },
    {
      name: '大文字の method や 0 式のテンプレート、文字列キー、satisfies は許可される',
      filename,
      code: "import { createRoute } from '@hono/zod-openapi'; export const a = createRoute({ 'method': 'POST', path: `/api/invoices`, middleware: [requireRole(['admin'] satisfies string[])] } satisfies object); export const b = createRoute({ method: `patch` satisfies string, path: '/api/invoices/{id}' });",
    },
    {
      name: '別名 import と名前空間 import の createRoute も静的なら許可される',
      filename,
      code: "import { createRoute as cr } from '@hono/zod-openapi'; import * as OpenApi from '@hono/zod-openapi'; export const a = cr({ method: 'delete', path: '/api/invoices/{id}' }); export const b = OpenApi.createRoute({ method: 'put', path: '/api/invoices/{id}', middleware: [requireRole(['admin']), audit()] }); export const c = OpenApi['createRoute']({ method: 'get', path: '/api/a' });",
    },
    {
      name: 'import されていない createRoute も静的なら許可される',
      filename,
      code: "export const route = createRoute({ method: 'get', path: '/api/invoices' });",
    },
    {
      name: '別名 import やメンバー経由の requireRole も静的な配列なら許可される',
      filename,
      code: "import { createRoute } from '@hono/zod-openapi'; import { requireRole as role } from '../../middleware/auth.js'; export const a = createRoute({ method: 'get', path: '/api/a', middleware: [role(['admin']), auth.requireRole(['viewer']), auth['requireRole'](['accounting'])] });",
    },
    {
      name: '@hono/zod-openapi 以外から import した createRoute は対象外',
      filename: '/repo/apps/web/src/router.ts',
      code: "import { createRoute } from '@tanstack/react-router'; import * as Router from '@tanstack/react-router'; export const route = createRoute({ getParentRoute: () => root, path: '/invoices' }); export const other = Router.createRoute(options); const createRouteLocal = createRoute;",
    },
    {
      name: 'ローカル定義の createRoute は対象外',
      filename,
      code: 'const createRoute = (options: object) => options; export const route = createRoute(options);',
    },
    {
      name: '@hono/zod-openapi 以外の import から分割代入した createRoute は対象外',
      filename,
      code: "import * as Router from '@tanstack/react-router'; import RouterDefault from '@tanstack/react-router'; import { routing } from '@tanstack/react-router'; const { createRoute } = Router; const { createRoute: cr } = RouterDefault; const { createRoute: cr2 } = routing;",
    },
    {
      name: 'app.openapi のルート引数側に書いた createRoute と requireRole は許可される',
      filename,
      code: `${imports} app.openapi(createRoute({ method: 'get', path: '/api/a', middleware: [requireRole(['admin'])] }), (c) => c.json({}));`,
    },
    {
      name: 'openapi 以外のメソッドの引数や、文字列パスの openapi 呼び出しの引数に渡した requireRole は対象外',
      filename,
      code: `${imports} app.use('/api/*', requireRole(['admin'])); app.get('/api/a', requireRole(['admin']), (c) => c.json({})); doc.openapi('/api/a', requireRole(['admin']));`,
    },
    {
      name: 'requireRole の定義と createRoute / requireRole の名前付き再 export は許可される',
      filename: '/repo/apps/api/src/middleware/auth.ts',
      code: "export const requireRole = (roles: readonly string[]) => createMiddleware(roles); export { createRoute } from '@hono/zod-openapi'; const guard = requireRole(['admin']); export { guard };",
    },
  ],
  invalid: [
    {
      name: 'createRoute にオブジェクトリテラル以外を渡すとエラーになる',
      filename,
      code: `${imports} const config = { method: 'get', path: '/api/a' }; export const a = createRoute(config); export const b = createRoute(buildConfig()); export const c = createRoute();`,
      errors: [
        { messageId: 'invalidRouteConfig' },
        { messageId: 'invalidRouteConfig' },
        { messageId: 'invalidRouteConfig' },
      ],
    },
    {
      name: 'createRoute の設定にスプレッドや計算プロパティ名を使うとエラーになる',
      filename,
      code: `${imports} export const a = createRoute({ ...base, method: 'get', path: '/api/a' }); export const b = createRoute({ [key]: 'get', path: '/api/b' }); export const c = createRoute({ ['method']: 'get', path: '/api/c' });`,
      errors: [
        { messageId: 'dynamicRouteConfig' },
        { messageId: 'dynamicRouteConfig' },
        { messageId: 'dynamicRouteConfig' },
      ],
    },
    {
      name: 'method が無い・動的・HTTP メソッドでない場合はエラーになる',
      filename,
      code: `${imports} export const a = createRoute({ path: '/api/a' }); export const b = createRoute({ method: httpMethod, path: '/api/b' }); export const c = createRoute({ method: \`\${m}\`, path: '/api/c' }); export const d = createRoute({ method: '', path: '/api/d' }); export const e = createRoute({ method: 'fetch', path: '/api/e' });`,
      errors: [
        { messageId: 'invalidMethod' },
        { messageId: 'invalidMethod' },
        { messageId: 'invalidMethod' },
        { messageId: 'invalidMethod' },
        { messageId: 'invalidMethod' },
      ],
    },
    {
      name: 'method を省略記法・メソッド・ゲッターで書くとエラーになる',
      filename,
      code: `${imports} const method = 'get'; export const a = createRoute({ method, path: '/api/a' }); export const b = createRoute({ method() { return 'get'; }, path: '/api/b' }); export const c = createRoute({ get method() { return 'get'; }, path: '/api/c' });`,
      errors: [
        { messageId: 'invalidMethod' },
        { messageId: 'invalidMethod' },
        { messageId: 'invalidMethod' },
      ],
    },
    {
      name: 'path が無い・動的・空・省略記法の場合はエラーになる',
      filename,
      code: `${imports} const path = '/api/x'; export const a = createRoute({ method: 'get' }); export const b = createRoute({ method: 'get', path: API_PATH }); export const c = createRoute({ method: 'get', path: \`/api/\${id}\` }); export const d = createRoute({ method: 'get', path: '  ' }); export const e = createRoute({ method: 'get', path });`,
      errors: [
        { messageId: 'invalidPath' },
        { messageId: 'invalidPath' },
        { messageId: 'invalidPath' },
        { messageId: 'invalidPath' },
        { messageId: 'invalidPath' },
      ],
    },
    {
      name: 'method と path の両方が不正なら両方報告される',
      filename,
      code: `${imports} export const a = createRoute({ method: m, path: p });`,
      errors: [{ messageId: 'invalidMethod' }, { messageId: 'invalidPath' }],
    },
    {
      name: 'middleware が配列リテラルでない・省略記法・メソッドの場合はエラーになる',
      filename,
      code: `${imports} const middleware = [requireRole(['admin'])]; export const a = createRoute({ method: 'get', path: '/api/a', middleware: mw }); export const b = createRoute({ method: 'get', path: '/api/b', middleware: requireRole(['admin']) }); export const c = createRoute({ method: 'get', path: '/api/c', middleware }); export const d = createRoute({ method: 'get', path: '/api/d', middleware() { return []; } }); export const e = createRoute({ method: 'get', path: '/api/e', get middleware() { return []; } });`,
      errors: [
        { messageId: 'invalidMiddleware' },
        { messageId: 'invalidMiddleware' },
        { messageId: 'invalidMiddleware' },
        { messageId: 'invalidMiddleware' },
        { messageId: 'invalidMiddleware' },
      ],
    },
    {
      name: 'middleware 配列の要素にスプレッド・識別子・空要素を使うとエラーになる',
      filename,
      code: `${imports} export const a = createRoute({ method: 'get', path: '/api/a', middleware: [...shared, requireRole(['admin'])] }); export const b = createRoute({ method: 'get', path: '/api/b', middleware: [authMiddleware, requireRole] }); export const c = createRoute({ method: 'get', path: '/api/c', middleware: [, audit()] });`,
      errors: [
        { messageId: 'invalidMiddlewareItem' },
        { messageId: 'invalidMiddlewareItem' },
        { messageId: 'invalidMiddlewareItem' },
        { messageId: 'invalidMiddlewareItem' },
      ],
    },
    {
      name: '別名 import や名前空間経由の createRoute も検査される',
      filename,
      code: "import { createRoute as cr } from '@hono/zod-openapi'; import * as OpenApi from '@hono/zod-openapi'; export const a = cr(config); export const b = OpenApi.createRoute({ method: m, path: '/api/b' }); export const c = OpenApi['createRoute']({ ...base });",
      errors: [
        { messageId: 'invalidRouteConfig' },
        { messageId: 'invalidMethod' },
        { messageId: 'dynamicRouteConfig' },
      ],
    },
    {
      name: 'import されていない createRoute も検査される',
      filename,
      code: 'export const route = createRoute(config);',
      errors: [{ messageId: 'invalidRouteConfig' }],
    },
    {
      name: 'requireRole に配列リテラル以外・空配列・単独の文字列を渡すとエラーになる',
      filename,
      code: `${imports} export const a = createRoute({ method: 'get', path: '/api/a', middleware: [requireRole(ROLES), requireRole([]), requireRole('admin'), requireRole()] });`,
      errors: [
        { messageId: 'invalidRoles' },
        { messageId: 'invalidRoles' },
        { messageId: 'invalidRoles' },
        { messageId: 'invalidRoles' },
      ],
    },
    {
      name: 'requireRole の配列に識別子・スプレッド・空文字・動的テンプレート・空要素を含めるとエラーになる',
      filename,
      code: `${imports} export const a = createRoute({ method: 'get', path: '/api/a', middleware: [requireRole([ROLE_ADMIN]), requireRole([...roles]), requireRole(['']), requireRole([\`\${r}\`]), requireRole([, 'admin'])] });`,
      errors: [
        { messageId: 'invalidRoles' },
        { messageId: 'invalidRoles' },
        { messageId: 'invalidRoles' },
        { messageId: 'invalidRoles' },
        { messageId: 'invalidRoles' },
      ],
    },
    {
      name: '別名 import・メンバー経由の requireRole も検査される',
      filename,
      code: "import { requireRole as role } from '../../middleware/auth.js'; app.use(role(ROLES)); app.use(auth.requireRole([])); app.use(auth['requireRole']('admin'));",
      errors: [
        { messageId: 'invalidRoles' },
        { messageId: 'invalidRoles' },
        { messageId: 'invalidRoles' },
      ],
    },
    {
      name: 'requireRole を app.openapi の引数に渡すとエラーになる',
      filename,
      code: `${imports} app.openapi(listRoute, requireRole(['admin']), (c) => c.json([])); app.openapi(route, (c) => c.json([]), compose(requireRole(['viewer']))); app.openapi(route, async (c) => { await requireRole(['admin'])(c); return c.json([]); });`,
      errors: [
        { messageId: 'requireRoleInOpenapi' },
        { messageId: 'requireRoleInOpenapi' },
        { messageId: 'requireRoleInOpenapi' },
      ],
    },
    {
      name: "ブラケット記法の app['openapi'] の引数に requireRole を渡してもエラーになる",
      filename,
      code: `${imports} app['openapi'](listRoute, requireRole(['admin']), handler); app[\`openapi\`](listRoute, requireRole(['viewer']), handler);`,
      errors: [{ messageId: 'requireRoleInOpenapi' }, { messageId: 'requireRoleInOpenapi' }],
    },
    {
      name: 'app.openapi の引数で requireRole に動的な配列を渡すと両方報告される',
      filename,
      code: `${imports} app.openapi(listRoute, requireRole(ROLES), handler);`,
      errors: [{ messageId: 'invalidRoles' }, { messageId: 'requireRoleInOpenapi' }],
    },
    {
      name: 'createRoute や requireRole を変数へ代入するとエラーになる',
      filename,
      code: "import { createRoute } from '@hono/zod-openapi'; import * as OpenApi from '@hono/zod-openapi'; import { requireRole } from '../../middleware/auth.js'; const cr = createRoute; const cr2 = OpenApi.createRoute; const guard = requireRole; const guard2 = auth.requireRole satisfies unknown;",
      errors: [
        { messageId: 'aliasedReference', data: { name: 'createRoute' } },
        { messageId: 'aliasedReference', data: { name: 'createRoute' } },
        { messageId: 'aliasedReference', data: { name: 'requireRole' } },
        { messageId: 'aliasedReference', data: { name: 'requireRole' } },
      ],
    },
    {
      name: '@hono/zod-openapi の名前空間 import から分割代入した createRoute はエラーになる',
      filename,
      code: "import * as HonoOpenApi from '@hono/zod-openapi'; const { createRoute } = HonoOpenApi; const { createRoute: cr } = HonoOpenApi satisfies object;",
      errors: [
        { messageId: 'aliasedReference', data: { name: 'createRoute' } },
        { messageId: 'aliasedReference', data: { name: 'createRoute' } },
      ],
    },
    {
      name: 'createRoute や requireRole を分割代入で取り出すとエラーになる',
      filename,
      code: "import * as OpenApi from '@hono/zod-openapi'; const { createRoute } = OpenApi; const { createRoute: cr } = OpenApi; const { requireRole: role } = auth; const { 'requireRole': role2 } = auth;",
      errors: [
        { messageId: 'aliasedReference', data: { name: 'createRoute' } },
        { messageId: 'aliasedReference', data: { name: 'createRoute' } },
        { messageId: 'aliasedReference', data: { name: 'requireRole' } },
        { messageId: 'aliasedReference', data: { name: 'requireRole' } },
      ],
    },
  ],
});
