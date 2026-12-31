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
      name: '監視対象のモジュールから、監視対象ではない名前だけを取り出した export は許可される',
      filename,
      code: "import * as orm from 'drizzle-orm'; export const { eq, and: both } = orm; export const [or] = [orm.or]; export const { asc } = await import('drizzle-orm'); export const desc = (await import('drizzle-orm')).desc;",
    },
    {
      name: '監視対象ではないモジュールの名前空間と動的 import、静的に決まらない動的 import は対象外',
      filename,
      code: "import * as money from '@keel/runtime/money'; export const { held } = { held: money }; export const lazy = import('./lazy.ts'); export const load = import(target);",
    },
    {
      name: '監視対象のモジュールの型だけの名前空間は対象外',
      filename,
      code: "import type * as orm from 'drizzle-orm'; export { orm };",
    },
    {
      name: '@keel/runtime/archive の型だけの再 export は対象外（import の縛りが止める）',
      filename,
      code: "export type { ScopedArchiveRow } from '@keel/runtime/archive'; export type * from '@keel/runtime/archive';",
    },
    {
      name: 'アーカイブの口を呼び出した結果を使う関数の export は許可される',
      filename,
      code: "import { createScopedArchiveReader } from '@keel/runtime/archive'; export const countAll = (tx) => createScopedArchiveReader(tx, t).countWithDeleted();",
    },
    {
      name: 'スコープつきの口を呼び出すだけの薄い関数と、呼び出した結果を使う関数の export は許可される',
      filename,
      code: "import { createScopedReader, createScopedRepo } from '@keel/runtime'; export const open = (tx, table) => createScopedReader(tx, table); export const countClients = (tx) => createScopedReader(tx, clientsTable).count(); export function insertClient(tx, row) { return createScopedRepo(tx, clientsTable).insert(row); }",
    },
    {
      name: '@keel/runtime の監視対象ではない名前と型の再 export は許可される',
      filename,
      code: "export { buildPaginatedResponse, type RoTxContext } from '@keel/runtime'; export type { ScopedReader } from '@keel/runtime'; import * as keel from '@keel/runtime'; export const newMoney = keel.newMoney;",
    },
    {
      name: '別モジュールの同名の口の再 export は対象外',
      filename,
      code: "export { createScopedReader } from './scoped-repo.ts'; export { createScopedRepo } from '@keel/runtime-extras';",
    },
    {
      name: 'ほかの監視対象モジュールの export * は no-export-all に任せる',
      filename,
      code: "export * from 'hono'; export * as orm from 'drizzle-orm';",
    },
    {
      name: '@keel/runtime の export * も no-export-all に任せる',
      filename,
      code: "export * from '@keel/runtime';",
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
      ['@keel/runtime', 'createScopedReader'],
      ['@keel/runtime', 'createScopedRepo'],
      ['@keel/runtime/archive', 'createScopedArchiveReader'],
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
    ...newBypassCases({
      target: 'createScopedArchiveReader',
      prelude: "import { createScopedArchiveReader } from '@keel/runtime/archive';",
      use: (x) => `export const openArchive = ${x};`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'container', 'cycle'],
      errors: newErrors(['@keel/runtime/archive', 'createScopedArchiveReader']),
    }),
    ...newBypassCases({
      target: 'keel.createScopedReader',
      prelude: "import * as keel from '@keel/runtime';",
      use: (x) => `export const openReader = ${x};`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container', 'cycle'],
      errors: newErrors(['@keel/runtime', 'createScopedReader']),
    }),
    {
      name: 'リポジトリの口を別名で再 export すると、口ごとにエラーになる',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/scoped.ts',
      code: "export { createScopedReader as openReader } from '@keel/runtime'; import { createScopedRepo } from '@keel/runtime'; export const openRepo = createScopedRepo;",
      errors: newErrors(
        ['@keel/runtime', 'createScopedReader'],
        ['@keel/runtime', 'createScopedRepo'],
      ),
    },
    {
      name: '@keel/runtime の口をオブジェクトと配列に詰めた export と、名前空間の export はエラーになる',
      filename,
      code: "import { createScopedReader, createScopedRepo } from '@keel/runtime'; import * as keel from '@keel/runtime'; export const db = { open: createScopedReader }; export const tools = [createScopedRepo]; export { keel };",
      errors: newErrors(
        ['@keel/runtime', 'createScopedReader'],
        ['@keel/runtime', 'createScopedRepo'],
        ['@keel/runtime', '*'],
      ),
    },
    ...[
      ['export *', "export * from '@keel/runtime/archive';"],
      ['名前空間つきの export *', "export * as archive from '@keel/runtime/archive';"],
      [
        '名前空間 import の export',
        "import * as archive from '@keel/runtime/archive'; export { archive };",
      ],
    ].map(([form, code]) => ({
      name: `@keel/runtime/archive をまるごと再 export するとエラーになる: ${form}`,
      filename,
      code: code ?? '',
      errors: newErrors(['@keel/runtime/archive', '*']),
    })),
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
    ...[
      {
        form: 'オブジェクトの分割代入で取り出した名前空間',
        code: "import * as api from '@hono/zod-openapi'; export const { held } = { held: api };",
        source: '@hono/zod-openapi',
      },
      {
        form: '配列の分割代入で取り出した名前空間',
        code: "import * as api from '@hono/zod-openapi'; export const [held] = [api];",
        source: '@hono/zod-openapi',
      },
      {
        form: '分割代入の既定値にした名前空間',
        code: "import * as api from '@hono/zod-openapi'; export const { held = api } = {};",
        source: '@hono/zod-openapi',
      },
      {
        form: 'あとから let へ代入した名前空間',
        code: "import * as api from '@hono/zod-openapi'; export let held; held = api;",
        source: '@hono/zod-openapi',
      },
      {
        form: '動的 import の Promise',
        code: "export const pglite = import('drizzle-orm/pglite');",
        source: 'drizzle-orm/pglite',
      },
      {
        form: 'await した動的 import',
        code: "export const pglite = await import('drizzle-orm/pglite');",
        source: 'drizzle-orm/pglite',
      },
      {
        form: 'オブジェクトに詰めた動的 import',
        code: "export const box = { pglite: import('drizzle-orm/pglite') };",
        source: 'drizzle-orm/pglite',
      },
      {
        form: 'スプレッドした動的 import',
        code: "export const spread = { ...(await import('drizzle-orm/pglite')) };",
        source: 'drizzle-orm/pglite',
      },
    ].map(({ form, code, source }) => ({
      name: `${form} の export はエラーになる`,
      filename,
      code,
      errors: newErrors([source, '*']),
    })),
    {
      name: '名前空間そのものの export と default export はエラーになる',
      filename,
      code: "import * as orm from 'drizzle-orm'; export { orm }; export default orm;",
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
