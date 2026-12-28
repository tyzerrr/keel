import { describe, expect, it } from 'vitest';
import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { noReexportGuardedApiRule } from './no-reexport-guarded-api.ts';

const ruleTester = newRuleTester();

const filename = '/repo/packages/shared/src/index.ts';

const newErrors = (...apis: readonly (readonly [source: string, name: string])[]) =>
  apis.map(([source, name]) => ({
    messageId: 'noReexportGuardedApi' as const,
    data: { source, name },
  }));

ruleTester.run('no-reexport-guarded-api', noReexportGuardedApiRule, {
  valid: [
    ...newBypassSnippets({
      target: 'orm.eq',
      prelude: "import * as orm from 'drizzle-orm';",
      use: (x) => `export const api = ${x};`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container', 'cycle'],
    }),
    {
      name: '共有パッケージからのブランド型スキーマの再 export は許可される',
      filename,
      code: "export { TenantIdSchema, UserIdSchema } from '@keel/runtime/auth-context';",
    },
    {
      name: '型だけの再 export は許可される',
      filename,
      code: "export type { Hono } from 'hono'; export { type Pool } from 'pg'; import type { QueryClient } from '@tanstack/react-query'; import { type OpenAPIHono } from '@hono/zod-openapi'; export type { QueryClient }; export { type OpenAPIHono };",
    },
    {
      name: '監視対象ではない名前の再 export は許可される',
      filename,
      code: "export { z } from '@hono/zod-openapi'; export { eq, and } from 'drizzle-orm'; export { useQuery } from '@tanstack/react-query'; export { ok, err } from 'neverthrow'; export { newMoney } from '@keel/runtime/money';",
    },
    {
      name: '名前が前方一致するだけの別パッケージや相対パスは対象外',
      filename,
      code: "export { Hono } from 'hono-extras'; export { Pool } from 'pg-promise'; export { createRoute } from './create-route.ts'; export { sql } from 'drizzle-orm-helpers';",
    },
    {
      name: '監視対象の API を呼び出した結果の export は許可される',
      filename,
      code: "import { createRoute, OpenAPIHono } from '@hono/zod-openapi'; import { QueryClient } from '@tanstack/react-query'; import { sql } from 'drizzle-orm'; export const listRoute = createRoute({}); export const app = new OpenAPIHono(); export const deps = { queryClient: new QueryClient(), now: sql`now()` }; export default createRoute({});",
    },
    {
      name: 'export しない別名は対象外',
      filename,
      code: "import { createRoute } from '@hono/zod-openapi'; const route = createRoute; const api = { createRoute }; route({}); api.createRoute({});",
    },
    {
      name: '同名のローカル関数や、監視対象を隠した仮引数は対象外',
      filename,
      code: "import { sql } from 'drizzle-orm'; const createRoute = () => 1; export { createRoute }; export const run = (sql) => { const held = sql; return held; };",
    },
    {
      name: '監視対象の API が持つプロパティの export は再 export とみなさない',
      filename,
      code: "import { sql } from 'drizzle-orm'; export const join = sql.join;",
    },
    {
      name: '互いに参照し合うオブジェクトの export でも停止する',
      filename,
      code: 'let a = { held: 1 }; let b = { a }; a = { b }; export { a, b };',
    },
  ],
  invalid: [
    ...newBypassCases({
      target: 'createRoute',
      prelude: "import { createRoute } from '@hono/zod-openapi';",
      use: (x) => `export const api = ${x};`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'container', 'cycle'],
      errors: newErrors(['@hono/zod-openapi', 'createRoute']),
    }),
    ...newBypassCases({
      target: 'orm.sql',
      prelude: "import * as orm from 'drizzle-orm';",
      use: (x) => `export const api = { query: ${x} };`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container'],
      errors: newErrors(['drizzle-orm', 'sql']),
    }),
    ...newBypassCases({
      target: 'requireRole',
      prelude: "import { requireRole } from '@keel/runtime/http';",
      use: (x) => `const guard = ${x}; export { guard as allow };`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'container'],
      errors: newErrors(['@keel/runtime/http', 'requireRole']),
    }),
    ...[
      ['@hono/zod-openapi', 'createRoute'],
      ['@hono/zod-openapi', 'OpenAPIHono'],
      ['hono', 'Hono'],
      ['hono/cors', 'cors'],
      ['drizzle-orm', 'sql'],
      ['drizzle-orm/node-postgres', 'drizzle'],
      ['drizzle-orm', 'like'],
      ['drizzle-orm', 'ilike'],
      ['drizzle-orm', 'notLike'],
      ['drizzle-orm', 'notIlike'],
      ['pg', 'Pool'],
      ['pg-pool', 'default'],
      ['@electric-sql/pglite', 'PGlite'],
      ['postgres', 'default'],
      ['@tanstack/react-query', 'QueryClient'],
      ['@tanstack/react-query', 'useMutation'],
      ['@tanstack/react-query', 'mutationOptions'],
      ['@tanstack/query-core', 'QueryClient'],
      ['@tanstack/query-core', 'MutationObserver'],
      ['@keel/runtime/http', 'requireRole'],
      ['@keel/runtime/http', 'requireIdempotency'],
      ['@keel/runtime/http', 'publicRoute'],
      ['@keel/runtime/http', 'createKeelApp'],
      ['neverthrow', 'safeTry'],
    ].flatMap(([source = '', name = '']) => [
      {
        name: `${source} の ${name} の直接の再 export はエラーになる`,
        filename,
        code: `export { ${name} as renamed } from '${source}';`,
        errors: newErrors([source, name]),
      },
      {
        name: `${source} の ${name} を import してからの再 export はエラーになる`,
        filename,
        code: `import { ${name} as held } from '${source}'; export { held };`,
        errors: newErrors([source, name]),
      },
    ]),
    {
      name: '文字列リテラルの名前で書いた再 export もエラーになる',
      filename,
      code: "export { 'createRoute' as 'make' } from '@hono/zod-openapi';",
      errors: newErrors(['@hono/zod-openapi', 'createRoute']),
    },
    {
      name: '型と混ざった再 export では値だけがエラーになる',
      filename,
      code: "export { type Context, Hono } from 'hono';",
      errors: newErrors(['hono', 'Hono']),
    },
    {
      name: 'default import とそのプロパティの再 export はエラーになる',
      filename,
      code: "import pg from 'pg'; import orm from 'drizzle-orm'; export { pg }; export const Pool = pg.Pool; export const query = orm.sql;",
      errors: newErrors(['pg', 'default'], ['pg', 'Pool'], ['drizzle-orm', 'sql']),
    },
    {
      name: '分割代入しながらの export と、動的 import からの export はエラーになる',
      filename,
      code: "import * as api from '@hono/zod-openapi'; export const { createRoute, z } = api; export const { Hono } = await import('hono');",
      errors: newErrors(['@hono/zod-openapi', 'createRoute'], ['hono', 'Hono']),
    },
    {
      name: 'default export とオブジェクト・配列に詰めた export はエラーになる',
      filename,
      code: "import { createRoute, OpenAPIHono } from '@hono/zod-openapi'; import { sql } from 'drizzle-orm'; export default createRoute; export const api = { http: { OpenAPIHono }, tools: [sql] };",
      errors: newErrors(
        ['@hono/zod-openapi', 'createRoute'],
        ['@hono/zod-openapi', 'OpenAPIHono'],
        ['drizzle-orm', 'sql'],
      ),
    },
    {
      name: '監視対象のモジュールの名前空間をオブジェクトに詰めた export はエラーになる',
      filename,
      code: "import * as orm from 'drizzle-orm'; export const box = { orm }; export const spread = { ...orm };",
      errors: newErrors(['drizzle-orm', '*'], ['drizzle-orm', '*']),
    },
    {
      name: 'あとから代入した let の export はエラーになる',
      filename,
      code: "import { useMutation } from '@tanstack/react-query'; export let mutate; mutate = useMutation;",
      errors: newErrors(['@tanstack/react-query', 'useMutation']),
    },
    {
      name: 'bind した API の export はエラーになる',
      filename,
      code: "import { createKeelApp } from '@keel/runtime/http'; export const createApp = createKeelApp.bind(null);",
      errors: newErrors(['@keel/runtime/http', 'createKeelApp']),
    },
  ],
});

describe('no-reexport-guarded-api のエラーメッセージ', () => {
  it('使うファイルでの直接 import を案内する', () => {
    expect(noReexportGuardedApiRule.meta.messages.noReexportGuardedApi).toContain(
      "使うファイルで '{{source}}' から直接 import してください",
    );
  });
});
