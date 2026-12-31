import { describe, expect, it } from 'vitest';
import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { staticApiRouteRule } from './static-api-route.ts';

const ruleTester = newRuleTester();

const filename = '/repo/apps/api/src/features/invoice/routes.ts';

const imports =
  "import { createRoute, OpenAPIHono } from '@hono/zod-openapi'; import { requireRole } from '../../middleware/auth.js';";

const keelRouteFilename = '/repo/apps/api/src/adapter/presentation/routes/clients.ts';

const keelImports =
  "import { keelMutationRoute, keelPublicRoute, keelRoute } from '@keel/runtime/http';";

const keelConfig =
  "{ method: 'get', path: '/api/clients', access: ['admin'], request: {}, response, handler }";

ruleTester.run('static-api-route', staticApiRouteRule, {
  valid: [
    {
      name: '静的な keelPublicRoute / keelRoute / keelMutationRoute は許可される',
      filename: keelRouteFilename,
      code: `${keelImports} export const routes = [keelPublicRoute({ method: 'get', path: '/api/health', request: {}, response, handler }), keelRoute(${keelConfig}), keelMutationRoute({ 'method': 'post', path: \`/api/clients\`, 'access': ['admin'] as const, handler() {} } satisfies Config)];`,
    },
    {
      name: '別名 import・名前空間 import・import されていない新形式の定義も静的なら許可される',
      filename: keelRouteFilename,
      code: `import { keelRoute as kr } from '@keel/runtime/http'; import * as http from '@keel/runtime/http'; kr(${keelConfig}); http.keelRoute(${keelConfig}); http['keelRoute'](${keelConfig}); keelPublicRoute({ method: 'get', path: '/api/a' });`,
    },
    {
      name: '@keel/runtime/http 以外から import した同名の関数は対象外',
      filename: keelRouteFilename,
      code: "import { keelRoute } from './other.ts'; const define = keelRoute; define(config); keelRoute(config);",
    },
    ...newBypassSnippets({
      target: 'createRoute',
      args: 'options',
      prelude: "import { createRoute } from '@tanstack/react-router';",
      use: (call) => `export const route = ${call};`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container', 'invocation'],
    }),
    {
      name: 'as const のロール配列と設定オブジェクトは許可される',
      filename,
      code: `${imports} export const a = createRoute({ method: 'get' as const, path: '/api/a', middleware: [requireRole(['admin'] as const)] } as const);`,
    },
    {
      name: '同じ名前のまま requireRole を持つオブジェクトは許可される',
      filename,
      code: `${imports} export const auth = { requireRole }; app.use(auth.requireRole(['admin']));`,
    },
    {
      name: '同名のプロパティへの受け渡しと、requireRole への代入・再 export・型の参照は許可される',
      filename,
      code: `${imports} const KEY = 'requireRole'; export const held = { requireRole: auth.requireRole, nested: { 'requireRole': requireRole } }; auth.requireRole = newGuard; auth[KEY] = newGuard; type Guard = typeof requireRole; type AuthGuard = typeof auth.requireRole; export { requireRole as guard };`,
    },
    {
      name: '省略可能な呼び出しと型引数つきの呼び出しでも、直接呼び出す requireRole は許可される',
      filename,
      code: `${imports} app.use(requireRole?.(['admin'])); app.use(auth?.requireRole(['admin'])); app.use(requireRole<Role>(['admin'] satisfies Role[]));`,
    },
    {
      name: 'ローカルで定義する requireRole と、別の名前で import した requireRole ではない関数は許可される',
      filename,
      code: "import { newGuard as requireRole } from './guard.ts'; const guard = requireRole; export const setup = () => { let requireRole = null; requireRole = newGuard; requireRole ??= newGuard; requireRole(['admin']); };",
    },
    {
      name: 'typeof による型の参照と、引数の分割代入で受け取る requireRole は許可される',
      filename,
      code: `${imports} type Define = typeof createRoute; export const define = ({ requireRole }: Deps) => requireRole(['admin']);`,
    },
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
    ...['keelPublicRoute', 'keelRoute', 'keelMutationRoute'].flatMap((name) => [
      ...newBypassCases({
        target: name,
        args: keelConfig,
        prelude: keelImports,
        use: (call) => `export const route = ${call};`,
        filename: keelRouteFilename,
        covers: ['wrapper', 'branch', 'alias', 'cycle', 'container', 'invocation'],
        except: ['nullishSelf', 'optionalCall'],
        errors: [{ messageId: 'aliasedReference' as const, data: { name } }],
      }),
      ...newBypassCases({
        target: `http.${name}`,
        args: keelConfig,
        prelude: "import * as http from '@keel/runtime/http';",
        use: (call) => `export const route = ${call};`,
        filename: keelRouteFilename,
        covers: ['alias', 'member', 'container', 'invocation'],
        except: ['optionalCall', 'bracketKey', 'templateKey'],
        errors: [{ messageId: 'aliasedReference' as const, data: { name } }],
      }),
      {
        name: `${name} の設定が静的でないとエラーになる`,
        filename: keelRouteFilename,
        code: `${keelImports} ${name}(config); ${name}(); ${name}({ ...base }); ${name}({ ['method']: 'get' }); ${name}({ method: m, path: '/api/a', access: ['admin'] }); ${name}({ method: 'get', path, access: ['admin'] });`,
        errors: [
          { messageId: 'invalidRouteConfig' as const, data: { name } },
          { messageId: 'invalidRouteConfig' as const, data: { name } },
          { messageId: 'dynamicRouteConfig' as const, data: { name } },
          { messageId: 'dynamicRouteConfig' as const, data: { name } },
          { messageId: 'invalidMethod' as const, data: { name } },
          { messageId: 'invalidPath' as const, data: { name } },
        ],
      },
    ]),
    {
      name: 'ルートの関数と requireRole の別名は、それぞれの専用メッセージで報告する',
      filename: keelRouteFilename,
      code: `${imports} ${keelImports} const guard = requireRole; const { requireRole: role } = auth; const define = keelRoute; const create = createRoute;`,
      errors: [
        { messageId: 'aliasedRequireRole' },
        { messageId: 'aliasedRequireRole' },
        { messageId: 'aliasedReference', data: { name: 'keelRoute' } },
        { messageId: 'aliasedReference', data: { name: 'createRoute' } },
      ],
    },
    ...['keelRoute', 'keelMutationRoute'].flatMap((name) =>
      [
        '',
        'access: ROLES',
        'access: []',
        "access: 'admin'",
        'access: [ADMIN]',
        'access: [...roles]',
        "access: ['']",
        'access',
        "get access() { return ['admin']; }",
      ].map((access) => ({
        name: `${name} の access が「${access}」だとエラーになる`,
        filename: keelRouteFilename,
        code: `${keelImports} ${name}({ method: 'get', path: '/api/a', ${access} });`,
        errors: [{ messageId: 'invalidAccess' as const, data: { name } }],
      })),
    ),
    ...newBypassCases({
      target: 'createRoute',
      args: "{ method: 'get', path: '/api/invoices' }",
      prelude: imports,
      use: (call) => `export const route = ${call};`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container', 'invocation'],
      except: ['nullishSelf', 'optionalCall'],
      errors: [{ messageId: 'aliasedReference', data: { name: 'createRoute' } }],
    }),
    ...newBypassCases({
      target: 'OpenApi.createRoute',
      args: "{ method: 'get', path: '/api/invoices' }",
      prelude: "import * as OpenApi from '@hono/zod-openapi';",
      use: (call) => `export const route = ${call};`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container', 'invocation'],
      except: ['nullishSelf', 'optionalCall', 'bracketKey', 'templateKey'],
      errors: [{ messageId: 'aliasedReference', data: { name: 'createRoute' } }],
    }),
    ...newBypassCases({
      target: 'OpenApi.createRoute',
      args: 'config',
      prelude: "import * as OpenApi from '@hono/zod-openapi';",
      use: (call) => `export const route = ${call};`,
      filename,
      covers: ['member'],
      except: [
        'constKey',
        'optionalMember',
        'destructured',
        'destructuredLiteralKey',
        'destructuredDefault',
      ],
      errors: [{ messageId: 'invalidRouteConfig' }],
    }),
    ...['ROLES', "['admin']"].flatMap((args) => [
      ...newBypassCases({
        target: 'requireRole',
        args,
        prelude: imports,
        use: (call) => `app.use(${call});`,
        filename,
        covers: ['wrapper', 'branch', 'alias', 'cycle', 'container', 'invocation'],
        except: ['nullishSelf', 'optionalCall'],
        errors: [{ messageId: 'aliasedRequireRole' as const }],
      }),
      ...newBypassCases({
        target: 'auth.requireRole',
        args,
        use: (call) => `app.use(${call});`,
        filename,
        covers: ['wrapper', 'branch', 'alias', 'member', 'container', 'invocation', 'receiver'],
        except: ['nullishSelf', 'optionalCall', 'bracketKey', 'templateKey'],
        errors: [{ messageId: 'aliasedRequireRole' as const }],
      }),
    ]),
    ...[
      "const bound = requireRole.bind(undefined, ['admin']); createRoute({ method: 'get', path: '/api/a', middleware: [bound()] });",
      'const bound = requireRole.bind(undefined, ROLES); export { bound };',
      'const [guard] = [requireRole]; app.use(guard(ROLES));',
      'const guards = [requireRole]; app.use(guards[0](ROLES));',
      'const getGuard = () => requireRole; app.use(getGuard()(ROLES));',
      "function getGuard() { return requireRole; } app.use(getGuard()(['admin']));",
      "app.use(compose(requireRole)(['admin']));",
      "app.use(((role = requireRole) => role(['admin']))());",
      "const { guard = requireRole } = options; app.use(guard(['admin']));",
      "const auth = { guard: requireRole }; app.use(auth.guard(['admin']));",
      "const KEY = 'requireRole'; const auth = { [KEY]: requireRole };",
      "const auth = { requireRole: enabled ? requireRole : fallback }; app.use(auth.requireRole(['admin']));",
      "auth.guard = requireRole; app.use(auth.guard(['admin']));",
      "app.use((requireRole as const)(['admin']));",
      'export default requireRole;',
    ].map((code) => ({
      name: `requireRole を直接呼び出さないとエラーになる: ${code}`,
      filename,
      code: `${imports} ${code}`,
      errors: [{ messageId: 'aliasedRequireRole' as const }],
    })),
    {
      name: '別名 import した requireRole も、直接呼び出さないとエラーになる',
      filename,
      code: "import { requireRole as role } from '../../middleware/auth.js'; app.use(role.call(undefined, ['admin'])); const guards = [role];",
      errors: [{ messageId: 'aliasedRequireRole' }, { messageId: 'aliasedRequireRole' }],
    },
    {
      name: 'createRoute の呼び出し側に as const を付けたり、変数のキーで参照したりするとエラーになる',
      filename,
      code: "import * as OpenApi from '@hono/zod-openapi'; const KEY = 'createRoute'; (OpenApi.createRoute as const)({ method: 'get', path: '/api/a' }); OpenApi[KEY]({ method: 'get', path: '/api/a' });",
      errors: [
        { messageId: 'aliasedReference', data: { name: 'createRoute' } },
        { messageId: 'aliasedReference', data: { name: 'createRoute' } },
      ],
    },
    {
      name: '省略可能な呼び出しの requireRole も引数を検査される',
      filename,
      code: `${imports} app.use(requireRole?.(ROLES)); app.use(auth?.requireRole([])); app.use(auth.requireRole?.('admin'));`,
      errors: [
        { messageId: 'invalidRoles' },
        { messageId: 'invalidRoles' },
        { messageId: 'invalidRoles' },
      ],
    },
    ...newBypassCases({
      target: 'app.openapi',
      args: "listRoute, requireRole(['admin'])",
      prelude: imports,
      use: (call) => `${call};`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container', 'invocation', 'receiver'],
      errors: [{ messageId: 'requireRoleInOpenapi' }],
    }),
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
        { messageId: 'aliasedRequireRole' },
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
        { messageId: 'aliasedRequireRole' },
        { messageId: 'aliasedRequireRole' },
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
        { messageId: 'aliasedRequireRole' },
        { messageId: 'aliasedRequireRole' },
      ],
    },
  ],
});

describe('static-api-route のメッセージ', () => {
  const { messages } = staticApiRouteRule.meta;

  it('requireRole の別名には、keelRoute 系の access 指定へ移す案内を出す', () => {
    expect(messages.aliasedRequireRole).toContain('@keel/runtime/http');
    expect(messages.aliasedRequireRole).toContain('keelRoute');
    expect(messages.aliasedRequireRole).toContain('keelMutationRoute');
    expect(messages.aliasedRequireRole).toContain('createKeelApp');
    expect(messages.aliasedRequireRole).toContain("access: ['admin']");
    expect(messages.aliasedRequireRole).not.toContain('requireRole');
    expect(messages.aliasedRequireRole).not.toContain('{{name}}');
  });

  it('ルートの関数の別名には、設定オブジェクトを渡す例を案内する', () => {
    expect(messages.aliasedReference).toContain(
      "{{name}}({ method: 'get', path: '/api/invoices', ... })",
    );
  });
});
