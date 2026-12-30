import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

const allowlistPath = fileURLToPath(
  new URL('../presets/dependency-allowlist.cjs', import.meta.url),
);

const AllowlistSchema = z.record(z.string(), z.array(z.string()));

const loadAllowlist = (): z.infer<typeof AllowlistSchema> => {
  const { stdout } = spawnSync(
    process.execPath,
    ['-e', 'process.stdout.write(JSON.stringify(require(process.argv[1])))', allowlistPath],
    { encoding: 'utf8' },
  );
  return AllowlistSchema.parse(JSON.parse(stdout));
};

const WEB = [
  '@keel/runtime',
  '@keel/ui',
  '@tanstack/react-query',
  '@tanstack/react-router',
  '@tanstack/react-table',
  'neverthrow',
  'react',
  'react-dom',
  'zod',
] as const;
const API = [
  '@electric-sql/pglite',
  '@hono/node-server',
  '@hono/zod-openapi',
  '@keel/runtime',
  'drizzle-orm',
  'hono',
  'neverthrow',
  'pg',
  'zod',
] as const;
const SHARED = ['@keel/runtime', 'neverthrow', 'zod'] as const;
const TEST_ONLY = ['@electric-sql/pglite', 'drizzle-kit', 'vitest'] as const;

const EXPECTED_ALLOWLIST: Readonly<Record<string, readonly string[]>> = {
  web: WEB,
  'web-test': [...WEB, ...TEST_ONLY],
  api: API,
  'api-test': [...new Set([...API, ...TEST_ONLY])],
  shared: SHARED,
  'shared-test': [...SHARED, ...TEST_ONLY],
  e2e: ['@keel/e2e', '@playwright/test', 'zod'],
  config: [
    '@keel/config',
    '@tanstack/router-plugin',
    '@vitejs/plugin-react',
    'drizzle-kit',
    'vite',
  ],
};

describe('外部パッケージの一覧', () => {
  const allowlist = loadAllowlist();

  it('区分の一覧が固定されている', () => {
    expect(Object.keys(allowlist).toSorted()).toEqual(Object.keys(EXPECTED_ALLOWLIST).toSorted());
  });

  it.each(Object.entries(EXPECTED_ALLOWLIST))(
    '%s で通すパッケージが固定されていて、重複がない',
    (scope, packages) => {
      expect(allowlist[scope]?.toSorted()).toEqual(packages.toSorted());
    },
  );
});
