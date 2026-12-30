const TEST_ONLY = ['@electric-sql/pglite', 'drizzle-kit', 'vitest'];

const web = [
  '@keel/runtime',
  '@keel/ui',
  '@tanstack/react-query',
  '@tanstack/react-router',
  '@tanstack/react-table',
  'neverthrow',
  'react',
  'react-dom',
  'zod',
];

const api = [
  '@electric-sql/pglite',
  '@hono/node-server',
  '@hono/zod-openapi',
  '@keel/runtime',
  'drizzle-orm',
  'hono',
  'neverthrow',
  'pg',
  'zod',
];

const shared = ['@keel/runtime', 'neverthrow', 'zod'];

const withTestOnly = (packages) => [...new Set([...packages, ...TEST_ONLY])];

module.exports = {
  web,
  'web-test': withTestOnly(web),
  api,
  'api-test': withTestOnly(api),
  shared,
  'shared-test': withTestOnly(shared),
  e2e: ['@keel/e2e', '@playwright/test', 'zod'],
  config: [
    '@keel/config',
    '@tanstack/router-plugin',
    '@vitejs/plugin-react',
    'drizzle-kit',
    'vite',
  ],
};
