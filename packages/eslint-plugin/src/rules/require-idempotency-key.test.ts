import { RuleTester } from '@typescript-eslint/rule-tester';
import tsParser from '@typescript-eslint/parser';
import { afterAll, describe, it } from 'vitest';
import { requireIdempotencyKeyRule } from './require-idempotency-key.ts';

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tsParser,
    ecmaVersion: 2022,
    sourceType: 'module',
  },
});

const ROUTE_FILE = '/repo/apps/api/src/adapter/presentation/routes/clients.ts';

ruleTester.run('require-idempotency-key', requireIdempotencyKeyRule, {
  valid: [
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
