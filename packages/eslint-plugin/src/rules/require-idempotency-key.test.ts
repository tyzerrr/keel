import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { requireIdempotencyKeyRule } from './require-idempotency-key.ts';

const ruleTester = newRuleTester();

const ROUTE_FILE = '/repo/apps/api/src/adapter/presentation/routes/clients.ts';

const baseImports =
  "import { createRoute } from '@hono/zod-openapi'; import { requireIdempotency, requireRole } from '@keel/runtime/http';";

const unguardedRoute =
  "{ method: 'post', path: '/api/clients', middleware: [requireRole(['admin'])], responses: {} }";

const guardedRoute =
  "{ method: 'post', path: '/api/clients', middleware: [requireRole(['admin']), requireIdempotency()], responses: {} }";

ruleTester.run('require-idempotency-key', requireIdempotencyKeyRule, {
  valid: [
    ...newBypassSnippets({
      target: 'createRoute',
      args: guardedRoute,
      prelude: baseImports,
      use: (call) => `export const route = ${call};`,
      filename: ROUTE_FILE,
      covers: ['wrapper', 'branch', 'alias', 'container'],
    }),
    ...newBypassSnippets({
      target: 'createRoute',
      args: unguardedRoute,
      prelude: "import { createRoute } from '@tanstack/react-router';",
      use: (call) => `export const route = ${call};`,
      filename: ROUTE_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container', 'invocation'],
    }),
    {
      name: 'const に入れた読み取りメソッドは対象外',
      filename: ROUTE_FILE,
      code: `${baseImports} const METHOD = 'get'; export const a = createRoute({ method: METHOD, path: '/api/clients', middleware: [requireRole(['admin'])], responses: {} });`,
    },
    {
      filename: ROUTE_FILE,
      code: `
        import { createRoute } from '@hono/zod-openapi';
        import { requireRole } from '@keel/runtime/http';
        export const listRoute = createRoute({
          method: 'get',
          path: '/api/clients',
          middleware: [requireRole(['admin'])],
          responses: {},
        });
      `,
    },
    {
      filename: ROUTE_FILE,
      code: `
        import { createRoute } from '@hono/zod-openapi';
        import { requireIdempotency, requireRole } from '@keel/runtime/http';
        export const createClientRoute = createRoute({
          method: 'post',
          path: '/api/clients',
          middleware: [requireRole(['admin']), requireIdempotency()],
          responses: {},
        });
      `,
    },
    {
      filename: ROUTE_FILE,
      code: `
        import { createRoute } from '@hono/zod-openapi';
        import * as keelHttp from '@keel/runtime/http';
        export const patchClientRoute = createRoute({
          method: 'patch',
          path: '/api/clients/{id}',
          middleware: [keelHttp.requireRole(['admin']), keelHttp.requireIdempotency()],
          responses: {},
        });
      `,
    },
    {
      filename: ROUTE_FILE,
      code: `
        import { createRoute } from '@hono/zod-openapi';
        import { requireIdempotency as guardIdempotency, requireRole } from '@keel/runtime/http';
        export const deleteClientRoute = createRoute({
          method: 'delete',
          path: '/api/clients/{id}',
          middleware: [requireRole(['admin']), guardIdempotency()],
          responses: {},
        });
      `,
    },
    {
      filename: '/repo/apps/api/src/__qa/routes.ts',
      code: `
        import { createRoute } from '@hono/zod-openapi';
        export const qaRoute = createRoute({ method: 'post', path: '/__qa/reset', responses: {} });
      `,
    },
    {
      filename: '/repo/apps/api/src/adapter/presentation/routes/clients.test.ts',
      code: `
        import { createRoute } from '@hono/zod-openapi';
        export const testRoute = createRoute({ method: 'post', path: '/api/clients', responses: {} });
      `,
    },
  ],
  invalid: [
    ...newBypassCases({
      target: 'createRoute',
      args: unguardedRoute,
      prelude: baseImports,
      use: (call) => `export const route = ${call};`,
      filename: ROUTE_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container', 'invocation'],
      errors: [{ messageId: 'missingIdempotencyMiddleware' }],
    }),
    ...newBypassCases({
      target: 'OpenApi.createRoute',
      args: unguardedRoute,
      prelude: "import * as OpenApi from '@hono/zod-openapi';",
      use: (call) => `export const route = ${call};`,
      filename: ROUTE_FILE,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container', 'invocation'],
      errors: [{ messageId: 'missingIdempotencyMiddleware' }],
    }),
    ...newBypassCases({
      target: "'post'",
      prelude: baseImports,
      use: (x) =>
        `export const route = createRoute({ method: ${x}, path: '/api/clients', middleware: [requireRole(['admin'])], responses: {} });`,
      filename: ROUTE_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container'],
      errors: [{ messageId: 'missingIdempotencyMiddleware' }],
    }),
    ...newBypassCases({
      target: 'keelHttp.requireIdempotency',
      prelude: "import * as keelHttp from '@keel/runtime/http';",
      use: (x) => `const guard = ${x};`,
      filename: ROUTE_FILE,
      covers: ['wrapper', 'branch'],
      errors: [{ messageId: 'aliasedRequireIdempotency' }],
    }),
    {
      name: '分岐や別名で偽物が混ざり得る名前空間の requireIdempotency() は冪等性ガードとみなされない',
      filename: ROUTE_FILE,
      code: `import { createRoute } from '@hono/zod-openapi'; import * as keelHttp from '@keel/runtime/http'; const http = enabled ? keelHttp : fake; export const a = createRoute({ method: 'post', path: '/api/a', middleware: [keelHttp.requireRole(['admin']), http.requireIdempotency()], responses: {} }); export const b = createRoute({ method: 'post', path: '/api/b', middleware: [keelHttp.requireRole(['admin']), (keelHttp ?? fake).requireIdempotency()], responses: {} });`,
      errors: [
        { messageId: 'missingIdempotencyMiddleware' },
        { messageId: 'missingIdempotencyMiddleware' },
      ],
    },
    {
      name: '型表明で包んだ requireIdempotency() は冪等性ガードとみなされない',
      filename: ROUTE_FILE,
      code: `${baseImports} export const a = createRoute({ method: 'post', path: '/api/clients', middleware: [requireRole(['admin']), requireIdempotency() as never], responses: {} });`,
      errors: [{ messageId: 'missingIdempotencyMiddleware' }],
    },
    {
      filename: ROUTE_FILE,
      code: `
        import { createRoute } from '@hono/zod-openapi';
        import { requireRole } from '@keel/runtime/http';
        export const createClientRoute = createRoute({
          method: 'post',
          path: '/api/clients',
          middleware: [requireRole(['admin'])],
          responses: {},
        });
      `,
      errors: [{ messageId: 'missingIdempotencyMiddleware' }],
    },
    {
      filename: ROUTE_FILE,
      code: `
        import { createRoute } from '@hono/zod-openapi';
        import { requireRole } from '@keel/runtime/http';
        export const putClientRoute = createRoute({
          method: 'put',
          path: '/api/clients/{id}',
          middleware: [requireRole(['admin'])],
          responses: {},
        });
      `,
      errors: [{ messageId: 'missingIdempotencyMiddleware' }],
    },
    {
      filename: ROUTE_FILE,
      code: `
        import { createRoute } from '@hono/zod-openapi';
        import { requireIdempotency, requireRole } from '@keel/runtime/http';
        export const createClientRoute = createRoute({
          method: 'post',
          path: '/api/clients',
          middleware: [requireIdempotency(), requireRole(['admin'])],
          responses: {},
        });
      `,
      errors: [{ messageId: 'idempotencyBeforeAuth' }],
    },
    {
      filename: ROUTE_FILE,
      code: `
        import { createRoute } from '@hono/zod-openapi';
        import { requireIdempotency, requireRole } from '@keel/runtime/http';
        const idem = requireIdempotency;
        export const createClientRoute = createRoute({
          method: 'post',
          path: '/api/clients',
          middleware: [requireRole(['admin']), idem()],
          responses: {},
        });
      `,
      errors: [
        { messageId: 'aliasedRequireIdempotency' },
        { messageId: 'missingIdempotencyMiddleware' },
      ],
    },
    {
      filename: ROUTE_FILE,
      code: `
        import * as keelHttp from '@keel/runtime/http';
        const { requireIdempotency: idem } = keelHttp;
        void idem;
      `,
      errors: [{ messageId: 'aliasedRequireIdempotency' }],
    },
    {
      filename: ROUTE_FILE,
      code: `
        import { createRoute } from '@hono/zod-openapi';
        export const r = createRoute.call(null, { method: 'post', path: '/api/clients', responses: {} });
      `,
      errors: [{ messageId: 'missingIdempotencyMiddleware' }],
    },
    {
      filename: ROUTE_FILE,
      code: `
        import { createRoute } from '@hono/zod-openapi';
        import { requireIdempotency, requireRole } from '@keel/runtime/http';
        export const createClientRoute = createRoute({
          method: 'patch',
          path: '/api/clients/{id}',
          middleware: [requireRole(['admin']), requireIdempotency.call(null)],
          responses: {},
        });
      `,
      errors: [
        { messageId: 'missingIdempotencyMiddleware' },
        { messageId: 'missingIdempotencyMiddleware' },
      ],
    },
    {
      filename: '/repo/apps/api/src/adapter/presentation/routes/clients.tsx',
      code: `
        import { createRoute } from '@hono/zod-openapi';
        import { requireRole } from '@keel/runtime/http';
        export const createClientRoute = createRoute({
          method: 'post',
          path: '/api/clients',
          middleware: [requireRole(['admin'])],
          responses: {},
        });
      `,
      errors: [{ messageId: 'missingIdempotencyMiddleware' }],
    },
    {
      filename: ROUTE_FILE,
      code: `
        import { createRoute } from '@hono/zod-openapi';
        export const createClientRoute = createRoute({
          method: 'post',
          path: '/api/clients',
          responses: {},
        });
      `,
      errors: [{ messageId: 'missingIdempotencyMiddleware' }],
    },
    {
      filename: ROUTE_FILE,
      code: `
        import { createRoute } from '@hono/zod-openapi';
        export const createClientRoute = createRoute({
          method: 'post',
          path: '/api/clients',
          middleware: middlewares,
          responses: {},
        });
      `,
      errors: [{ messageId: 'missingIdempotencyMiddleware' }],
    },
    {
      filename: ROUTE_FILE,
      code: `
        import { createRoute } from '@hono/zod-openapi';
        import { requireIdempotency, requireRole } from '@keel/runtime/http';
        export const createClientRoute = createRoute({
          method: 'post',
          path: '/api/clients',
          middleware: [requireRole(['admin']), requireIdempotency.apply(null, [])],
          responses: {},
        });
      `,
      errors: [
        { messageId: 'missingIdempotencyMiddleware' },
        { messageId: 'missingIdempotencyMiddleware' },
      ],
    },
    {
      filename: ROUTE_FILE,
      code: `
        import { createRoute } from '@hono/zod-openapi';
        import { requireIdempotency, requireRole } from '@keel/runtime/http';
        export const createClientRoute = createRoute({
          method: 'delete',
          path: '/api/clients/{id}',
          middleware: [requireRole(['admin']), requireIdempotency.bind(null)()],
          responses: {},
        });
      `,
      errors: [
        { messageId: 'missingIdempotencyMiddleware' },
        { messageId: 'missingIdempotencyMiddleware' },
      ],
    },
  ],
});
