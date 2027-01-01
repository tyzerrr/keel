import { describe, expect, it } from 'vitest';
import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { staticApiRouteRule } from './static-api-route.ts';

const ruleTester = newRuleTester();

const filename = '/repo/apps/api/src/adapter/presentation/routes/clients.ts';

const jsxFilename = '/repo/apps/api/src/adapter/presentation/routes/clients.tsx';

const imports =
  "import { keelMutationRoute, keelPublicRoute, keelRoute } from '@keel/runtime/http';";

const namespaceImport = "import * as http from '@keel/runtime/http';";

const config =
  "{ method: 'get', path: '/api/clients', access: ['admin'], request: {}, response, handler }";

ruleTester.run('static-api-route', staticApiRouteRule, {
  valid: [
    {
      name: '静的な keelPublicRoute / keelRoute / keelMutationRoute は許可される',
      filename,
      code: `${imports} export const routes = [keelPublicRoute({ method: 'get', path: '/api/health', request: {}, response, handler }), keelRoute(${config}), keelMutationRoute({ 'method': 'post', path: \`/api/clients\`, 'access': ['admin'] as const, handler() {} } satisfies Config)];`,
    },
    {
      name: '別名 import・名前空間 import・import されていない定義も静的なら許可される',
      filename,
      code: `import { keelRoute as kr } from '@keel/runtime/http'; ${namespaceImport} kr(${config}); http.keelRoute(${config}); http['keelRoute'](${config}); keelPublicRoute({ method: 'get', path: '/api/a' });`,
    },
    {
      name: '@keel/runtime/http 以外から import した同名の関数は対象外',
      filename,
      code: "import { keelRoute } from './other.ts'; const define = keelRoute; define(config); keelRoute(config);",
    },
    ...newBypassSnippets({
      target: 'keelRoute',
      args: 'options',
      prelude: "import { keelRoute } from './other.ts';",
      use: (call) => `export const route = ${call};`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container', 'invocation'],
    }),
    {
      name: '@keel/runtime/http 以外の名前空間・default・名前付き import から取り出した同名の関数は対象外',
      filename,
      code: "import * as Other from './other.ts'; import OtherDefault from './other.ts'; import { routing } from './other.ts'; Other.keelRoute(options); const { keelRoute } = Other; const { keelRoute: kr } = OtherDefault; const { keelRoute: kr2 } = routing;",
    },
    {
      name: 'ローカルで定義した同名の関数は対象外',
      filename,
      code: 'const keelRoute = (options: object) => options; export const route = keelRoute(options);',
    },
    {
      name: 'as const の設定オブジェクトとロール配列は許可される',
      filename,
      code: `${imports} export const route = keelRoute({ method: 'get' as const, path: '/api/a', access: ['admin'] as const } as const);`,
    },
    {
      name: '大文字の method や 0 式のテンプレート、satisfies は許可される',
      filename,
      code: `${imports} export const a = keelMutationRoute({ method: 'POST', path: \`/api/a\`, access: ['admin'] satisfies string[] } satisfies object); export const b = keelMutationRoute({ method: \`patch\` satisfies string, path: '/api/a/{id}', access: [\`admin\`] });`,
    },
    {
      name: '省略可能な呼び出しと型引数つきの呼び出しでも、直接呼び出す定義は許可される',
      filename,
      code: `${imports} export const a = keelRoute?.(${config}); export const b = keelMutationRoute<Config>(${config});`,
    },
    {
      name: '引数の分割代入で受け取った同名の関数は対象外',
      filename,
      code: `${imports} export const define = ({ keelRoute }: Deps) => keelRoute(options);`,
    },
    {
      name: 'typeof による型の参照と、名前付きの再 export は許可される',
      filename,
      code: `${imports} type Define = typeof keelRoute; export { keelRoute as define }; export { keelMutationRoute } from '@keel/runtime/http';`,
    },
    {
      name: '自作の requireRole の呼び出しと別名は対象外',
      filename,
      code: "import { requireRole } from './guard.ts'; const guard = requireRole; app.use(requireRole(ROLES)); app.use(auth.requireRole([])); app.openapi(route, requireRole('admin'), handler); export const role = guard(ROLES);",
    },
    {
      name: '@hono/zod-openapi の createRoute の定義は対象外',
      filename,
      code: "import { createRoute } from '@hono/zod-openapi'; import * as OpenApi from '@hono/zod-openapi'; const define = createRoute; export const a = createRoute({ ...base, method, path, middleware }); export const b = OpenApi.createRoute(options); export const c = define(options);",
    },
    {
      name: 'JSX のあるファイルで React から得た値を通しても、余分に報告しない',
      filename: jsxFilename,
      code: "import React from 'react'; const routing = React.useContext(RoutingContext); routing.keelRoute(options); React.keelRoute(options); const define = React.useCallback(routing.keelRoute, []); define(options); export const View = () => <i />;",
    },
  ],
  invalid: [
    ...['keelPublicRoute', 'keelRoute', 'keelMutationRoute'].flatMap((name) => [
      ...newBypassCases({
        target: name,
        args: config,
        prelude: imports,
        use: (call) => `export const route = ${call};`,
        filename,
        covers: ['wrapper', 'branch', 'alias', 'cycle', 'container', 'invocation'],
        except: ['nullishSelf', 'optionalCall'],
        errors: [{ messageId: 'aliasedReference' as const, data: { name } }],
      }),
      ...newBypassCases({
        target: `http.${name}`,
        args: config,
        prelude: namespaceImport,
        use: (call) => `export const route = ${call};`,
        filename,
        covers: ['wrapper', 'branch', 'alias', 'member', 'container', 'invocation'],
        except: ['nullishSelf', 'optionalCall', 'bracketKey', 'templateKey'],
        errors: [{ messageId: 'aliasedReference' as const, data: { name } }],
      }),
      ...newBypassCases({
        target: `http.${name}`,
        args: 'config',
        prelude: namespaceImport,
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
        errors: [{ messageId: 'invalidRouteConfig' as const, data: { name } }],
      }),
      ...[
        `const [define] = [${name}]; define(${config});`,
        `const defines = [${name}]; defines[0](${config});`,
        `const readDefine = () => ${name}; readDefine()(${config});`,
        `function readDefine() { return ${name}; } readDefine()(${config});`,
        `compose(${name})(${config});`,
        `((define = ${name}) => define(${config}))();`,
        `const { define = ${name} } = options; define(${config});`,
        `const KEY = 'define'; const held = { [KEY]: ${name} };`,
        `held.define = ${name}; held.define(${config});`,
        `(${name} as const)(${config});`,
        `export default ${name};`,
      ].map((code) => ({
        name: `${name} を直接呼び出さないとエラーになる: ${code}`,
        filename,
        code: `${imports} ${code}`,
        errors: [{ messageId: 'aliasedReference' as const, data: { name } }],
      })),
      {
        name: `名前空間 import から分割代入した ${name} はエラーになる`,
        filename,
        code: `${namespaceImport} const { ${name} } = http; const { ${name}: define } = http satisfies object; const { '${name}': quoted } = http;`,
        errors: [
          { messageId: 'aliasedReference' as const, data: { name } },
          { messageId: 'aliasedReference' as const, data: { name } },
          { messageId: 'aliasedReference' as const, data: { name } },
        ],
      },
      {
        name: `${name} の設定が静的でないとエラーになる`,
        filename,
        code: `${imports} ${name}(config); ${name}(newConfig()); ${name}(); ${name}({ ...base }); ${name}({ ['method']: 'get' }); ${name}({ [key]: 'get' }); ${name}({ method: m, path: '/api/a', access: ['admin'] }); ${name}({ method: 'get', path, access: ['admin'] });`,
        errors: [
          { messageId: 'invalidRouteConfig' as const, data: { name } },
          { messageId: 'invalidRouteConfig' as const, data: { name } },
          { messageId: 'invalidRouteConfig' as const, data: { name } },
          { messageId: 'dynamicRouteConfig' as const, data: { name } },
          { messageId: 'dynamicRouteConfig' as const, data: { name } },
          { messageId: 'dynamicRouteConfig' as const, data: { name } },
          { messageId: 'invalidMethod' as const, data: { name } },
          { messageId: 'invalidPath' as const, data: { name } },
        ],
      },
      ...[
        '',
        'method: httpMethod',
        'method: `${m}`',
        "method: ''",
        "method: 'fetch'",
        'method',
        "method() { return 'get'; }",
        "get method() { return 'get'; }",
      ].map((method) => ({
        name: `${name} の method が「${method}」だとエラーになる`,
        filename,
        code: `${imports} ${name}({ path: '/api/a', access: ['admin'], ${method} });`,
        errors: [{ messageId: 'invalidMethod' as const, data: { name } }],
      })),
      ...[
        '',
        'path: API_PATH',
        'path: `/api/${id}`',
        "path: '  '",
        'path',
        "path() { return '/api/a'; }",
        "get path() { return '/api/a'; }",
      ].map((path) => ({
        name: `${name} の path が「${path}」だとエラーになる`,
        filename,
        code: `${imports} ${name}({ method: 'get', access: ['admin'], ${path} });`,
        errors: [{ messageId: 'invalidPath' as const, data: { name } }],
      })),
      {
        name: `${name} を定義関数で包んだり map で作ったりして path を引数で渡すとエラーになる`,
        filename,
        code: `${imports} const newRoute = (path: '/api/x') => ${name}({ method: 'get', path, access: ['admin'] }); export const routes = ['/api/x', '/api/y'].map((path) => ${name}({ method: 'get', path, access: ['admin'] }));`,
        errors: [
          { messageId: 'invalidPath' as const, data: { name } },
          { messageId: 'invalidPath' as const, data: { name } },
        ],
      },
      {
        name: `別名 import した ${name} も検査される`,
        filename,
        code: `import { ${name} as define } from '@keel/runtime/http'; define(config); define.call(undefined, ${config}); const held = [define];`,
        errors: [
          { messageId: 'invalidRouteConfig' as const, data: { name } },
          { messageId: 'aliasedReference' as const, data: { name } },
          { messageId: 'aliasedReference' as const, data: { name } },
        ],
      },
      {
        name: `import されていない ${name} も検査される`,
        filename,
        code: `export const route = ${name}(config);`,
        errors: [{ messageId: 'invalidRouteConfig' as const, data: { name } }],
      },
      {
        name: `省略可能な呼び出しの ${name} も設定を検査される`,
        filename,
        code: `${imports} ${name}?.(config);`,
        errors: [{ messageId: 'invalidRouteConfig' as const, data: { name } }],
      },
      {
        name: `JSX のあるファイルで React から得た値を通しても、${name} の別名と動的な設定を見落とさない`,
        filename: jsxFilename,
        code: `import React from 'react'; ${imports} let define = ${name}; define = define ?? React.useContext(RouteContext); define(${config}); ${name}(React.useContext(ConfigContext)); export const View = () => <i />;`,
        errors: [
          { messageId: 'aliasedReference' as const, data: { name } },
          { messageId: 'invalidRouteConfig' as const, data: { name } },
        ],
      },
      {
        name: `JSX のあるファイルで React という名前の名前空間から取り出した ${name} を見落とさない`,
        filename: jsxFilename,
        code: `import * as React from '@keel/runtime/http'; const define = React.${name}; define(${config}); export const View = () => <i />;`,
        errors: [{ messageId: 'aliasedReference' as const, data: { name } }],
      },
    ]),
    {
      name: 'method・path・access がどれも不正なら、すべて報告される',
      filename,
      code: `${imports} keelRoute({ method: m, path: p, access: a });`,
      errors: [
        { messageId: 'invalidMethod', data: { name: 'keelRoute' } },
        { messageId: 'invalidPath', data: { name: 'keelRoute' } },
        { messageId: 'invalidAccess', data: { name: 'keelRoute' } },
      ],
    },
    ...['keelRoute', 'keelMutationRoute'].flatMap((name) =>
      [
        '',
        'access: ROLES',
        'access: []',
        "access: 'admin'",
        "access: 'public'",
        'access: [ADMIN]',
        'access: [...roles]',
        "access: ['']",
        'access: [`${role}`]',
        "access: [, 'admin']",
        'access',
        "access() { return ['admin']; }",
        "get access() { return ['admin']; }",
      ].map((access) => ({
        name: `${name} の access が「${access}」だとエラーになる`,
        filename,
        code: `${imports} ${name}({ method: 'get', path: '/api/a', ${access} });`,
        errors: [{ messageId: 'invalidAccess' as const, data: { name } }],
      })),
    ),
  ],
});

describe('static-api-route のメッセージ', () => {
  const { messages } = staticApiRouteRule.meta;

  it('ルートの関数の別名には、設定オブジェクトを渡す例を案内する', () => {
    expect(messages.aliasedReference).toContain(
      "{{name}}({ method: 'get', path: '/api/invoices', ... })",
    );
  });
});
