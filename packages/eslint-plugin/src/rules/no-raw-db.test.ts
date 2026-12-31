import { Linter } from '@typescript-eslint/utils/ts-eslint';
import { describe, expect, it } from 'vitest';
import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { noRawDbRule } from './no-raw-db.ts';

const ruleTester = newRuleTester();

const REPOSITORY_FILE =
  '/repo/apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts';

ruleTester.run('no-raw-db', noRawDbRule, {
  valid: [
    ...newBypassSnippets({
      target: 'createScopedRepo(ctx.db, ctx, invoices)',
      use: (x) => `${x}.insert(data);`,
      filename: REPOSITORY_FILE,
      covers: ['wrapper', 'branch', 'await', 'alias', 'cycle', 'container'],
    }),
    {
      name: 'DB と無関係な呼び出しが循環していても停止し、エラーにならない',
      filename: REPOSITORY_FILE,
      code: 'let fn = init(); fn = fn(ctx); fn.select(); const a = b(); const b = a(); a.select(); let client = getClient(); client.transaction((t) => { client = t; return t.select(); });',
    },
    {
      name: '静的に確定した安全なキーと数値の添字は許可される',
      filename: REPOSITORY_FILE,
      code: "db['readOnlyTransaction'](ctx, fn); const KEY = 'readOnlyTransaction'; db[KEY](ctx, fn); const { [KEY]: run } = ctx.db; tx[0]; const { [0]: first } = tx;",
    },
    {
      name: '生 db ではない値への動的なキーは許可される',
      filename: REPOSITORY_FILE,
      code: 'repo[method](); const { [method]: run } = repo;',
    },
    {
      name: '生 db の有無で分岐して作った ScopedRepo は生 db とみなさない',
      filename: REPOSITORY_FILE,
      code: 'const repo = ctx.db && createScopedRepo(ctx.db, ctx, invoices); repo.insert(data);',
    },
    {
      name: '生 db を持つオブジェクトの無関係なプロパティは生 db とみなさない',
      filename: REPOSITORY_FILE,
      code: 'const box = { db: ctx.db, cache }; box.cache.delete(key); const { db: raw, ...rest } = ctx; rest.cache.delete(key);',
    },
    {
      name: 'DB ドライバではない client の query / connect / exec は許可される',
      filename: REPOSITORY_FILE,
      code: "import { QueryClient } from '@tanstack/react-query'; import { Pool } from './worker-pool.ts'; const client = new QueryClient(); client.query(key); const pool = new Pool(); pool.connect(); pattern.exec(text); const run = (client: HttpClient) => client.query('/a');",
    },
    {
      name: 'ドライバの型だけを使う宣言と、終了処理は許可される',
      filename: REPOSITORY_FILE,
      code: "import type { Pool } from 'pg'; import { types, DatabaseError } from 'pg'; export const close = (pool: Pool) => pool.end(); types.setTypeParser(1082, String); const isPg = (e) => e instanceof DatabaseError;",
    },
    {
      name: 'テストファイルではインメモリの PGlite を直接使える',
      filename: '/repo/apps/api/src/adapter/di/container.test.ts',
      code: "import { PGlite } from '@electric-sql/pglite'; const pglite = new PGlite(); const other = await PGlite.create(); await pglite.exec(statement); const insert = (client: PGlite) => client.query(text); await pglite.close();",
    },
    {
      name: 'allow オプションで許可された db クライアントは接続を生成できる',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/client.ts',
      options: [{ allow: ['apps/api/src/adapter/infrastructure/db/client.ts'] }],
      code: "import { Pool } from 'pg'; const pool = new Pool({ connectionString }); pool.query('SELECT 1');",
    },
    {
      name: 'postgres の接続の終了処理と、ドライバではない sql タグは許可される',
      filename: REPOSITORY_FILE,
      code: "import type { Sql } from 'postgres'; import { sql as fragment } from 'drizzle-orm'; export const close = (sql: Sql) => sql.end(); const one = fragment`1`; const run = (sql: Tag) => sql`SELECT 1`;",
    },
    {
      name: 'ドライバ以外の型や、ドライバの接続ではない型を付けた値は対象外',
      filename: REPOSITORY_FILE,
      code: "import type { Pool } from './worker-pool.ts'; import type { QueryResult } from 'pg'; const a = ({ query }: Pool) => query(q); const b = ({ query }: QueryResult) => query; const c = (result: import('pg').QueryResult) => result.query; const d = (pool: import('./worker-pool.ts').Pool) => pool.query(q); const e = (pool: Pool & { readonly tag: string }) => pool.query(q);",
    },
    {
      name: 'テストファイルでは PGlite の型を付けた分割代入とタグ付きテンプレートも使える',
      filename: '/repo/apps/api/src/adapter/di/container.test.ts',
      code: "import type { PGlite } from '@electric-sql/pglite'; const run = ({ query }: PGlite) => query(text); const list = (client: PGlite) => client.sql`SELECT 1`; const each = (client: import('@electric-sql/pglite').PGlite) => client.query(text);",
    },
    {
      name: 'DB ドライバの変数をスコープ内で隠した仮引数は対象外',
      filename: REPOSITORY_FILE,
      code: "import type { Pool } from 'pg'; declare const client: Pool; const run = (client) => client.query('/a');",
    },
    {
      name: 'createScopedRepo 経由のアクセスは許可される',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: "import { createScopedRepo } from '@keel/runtime'; const repo = createScopedRepo(ctx.db, ctx, invoices); repo.insert(data);",
    },
    {
      name: 'db モジュールからの型のみの import は許可される',
      filename: '/repo/apps/api/src/features/invoice/service.ts',
      code: "import type { Database } from '../../db/client.js';",
    },
    {
      name: 'allow オプションで許可されたコンポジションルートは生 db を使用できる',
      filename: '/repo/apps/api/src/index.ts',
      options: [{ allow: ['src/index.ts'] }],
      code: "import { db } from './db/client.js'; db.select().from(invoices); db.transaction(async (tx) => tx);",
    },
    {
      name: 'allow オプションでディレクトリを指定した場合は配下のファイルが許可される',
      filename: '/repo/apps/api/src/db/seed.ts',
      options: [{ allow: ['src/db/'] }],
      code: "import { db } from './client.js'; db.execute(query);",
    },
    {
      name: 'db 以外のオブジェクトへの select / update 呼び出しは許可される',
      filename: '/repo/apps/api/src/features/invoice/service.ts',
      code: 'repo.select(); state.update(next);',
    },
    {
      name: 'db/schema からの名前空間 import や drizzle-orm の演算子 import は許可される',
      filename: '/repo/apps/api/src/features/invoice/service.ts',
      code: "import * as schema from '../../db/schema.js'; import { eq, and } from 'drizzle-orm'; import { invoices } from '../../db/schema.js';",
    },
    {
      name: 'createScopedRepo の第 1 引数として db を渡すだけなら許可される',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: 'const repo = createScopedRepo(ctx.db, ctx, invoices); repo.findPage(page);',
    },
    {
      name: 'drizzle-orm ルートや *-core の名前空間 import は許可される',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "import * as orm from 'drizzle-orm'; import * as p from 'drizzle-orm/pg-core'; orm.eq(a, b);",
    },
    {
      name: 'db/index から db 以外の名前を再 export するのは許可される',
      filename: '/repo/apps/api/src/features/invoice/index.ts',
      code: "export { invoices } from '../../db/index.js';",
    },
    {
      name: 'スコープが異なる同名変数は生 db の別名として扱わない',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: 'const run = () => { const raw = ctx.db; return createScopedRepo(raw, ctx, invoices); }; const view = (raw) => raw.select();',
    },
    {
      name: 'allow オプションで許可された db クライアントは drizzle ドライバを動的 import できる',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/client.ts',
      options: [{ allow: ['apps/api/src/adapter/infrastructure/db/client.ts'] }],
      code: "const { drizzle } = await import('drizzle-orm/pglite'); export const load = () => import(`drizzle-orm/node-postgres`);",
    },
    {
      name: 'drizzle-orm の *-core やルート、無関係なモジュールの動的 import は許可される',
      filename: '/repo/apps/api/src/features/invoice/schema.ts',
      code: "const core = await import('drizzle-orm/pg-core'); const orm = await import(`drizzle-orm`); const zod = await import('zod'); const mod = await import(path);",
    },
    {
      name: 'const や連結で組み立てた *-core や db/schema の動的 import は許可される',
      filename: '/repo/apps/api/src/features/invoice/schema.ts',
      code: "const core = 'drizzle-orm/pg-core'; const a = await import(core); const b = await import('drizzle-orm/' + 'pg-core'); const c = await import(`${base}/db/schema.ts`); const d = await import(root + '/db/schema.js');",
    },
    {
      name: '関数引数で受け取ったパスの動的 import は許可される',
      filename: '/repo/apps/api/src/features/invoice/loader.ts',
      code: 'const driver = path; export const load = (driver) => import(driver); const e = await import(driver);',
    },
    {
      name: 'db(ctx) を createScopedRepo へ渡す呼び出しは許可される',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts',
      code: 'export const findClient = (db, ctx, id) => createScopedRepo(db(ctx), ctx, clientsTable).findById(id);',
    },
    {
      name: 'db.readOnlyTransaction の呼び出しは許可される',
      filename: '/repo/apps/api/src/usecase/interactors/client-interactor.ts',
      code: 'export const runInTx = (db, ctx) => db.readOnlyTransaction(ctx, (txCtx) => repo.findById(txCtx, id));',
    },
    {
      name: 'usecase 層で KeelDatabase 型のみを import するのは許可される',
      filename: '/repo/apps/api/src/usecase/interfaces/container.type.ts',
      code: "import type { KeelDatabase } from '@keel/runtime'; export type AppContainer = { readonly db: KeelDatabase };",
    },
    {
      name: 'repository 層やテストファイルで KeelDatabaseClient 型を import するのは許可される',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts',
      code: "import type { KeelDatabaseClient } from '@keel/runtime'; export type RepoDb = KeelDatabaseClient;",
    },
    {
      name: 'usecase 層のテストファイルで ScopedRepoDb 型を import するのは許可される',
      filename: '/repo/apps/api/src/usecase/interactors/client-interactor.test.ts',
      code: "import type { ScopedRepoDb } from '@keel/runtime'; export type TestDb = ScopedRepoDb;",
    },
    {
      name: 'usecase 層で @keel/runtime 名前空間から無関係な型を参照するのは許可される',
      filename: '/repo/apps/api/src/usecase/interfaces/container.type.ts',
      code: "import type * as rt from '@keel/runtime'; export type AppContainer = { readonly db: rt.KeelDatabase };",
    },
    {
      name: 'スプレッド複製で後ろのプロパティにより上書きされた query / $with は許可される',
      filename: REPOSITORY_FILE,
      code: "({ ...db, query: safe }).query.users.findMany(); const copied = { ...db, query: safe }; copied.query.users.findMany(); const { query } = { ...db, query: safe }; const txCopied = { ...tx, query: safe, $with: safeWith }; txCopied.query.users.findMany(); txCopied.$with('a');",
    },
    {
      name: 'スプレッド複製で安全な db メソッドへ差し替えた query は誤検知しない',
      filename: REPOSITORY_FILE,
      code: '({ ...db, query: db.readOnlyTransaction }).query(ctx, fn); const { query } = { ...db, query: db.readOnlyTransaction }; const helpers = { query: ctx.db.readOnlyTransaction }; helpers.query(ctx, fn);',
    },
    {
      name: 'createScopedRepo の戻り値をスプレッド複製して使うのは許可される',
      filename: REPOSITORY_FILE,
      code: '({ ...createScopedRepo(ctx.db, ctx, invoices) }).insert(data); const repo = createScopedRepo(ctx.db, ctx, invoices); const copied = { ...repo }; copied.insert(data); const { insert } = { ...repo };',
    },
    {
      name: 'DB でないオブジェクトをスプレッド複製して query / $with を参照するのは許可される',
      filename: REPOSITORY_FILE,
      code: "({ ...other }).query.users.findMany(); const copied = { ...other }; copied.query.users.findMany(); copied.$with('a'); const { query, $with } = { ...other };",
    },
    {
      name: 'DB でないオブジェクトやスプレッドで上書きした $client の参照は許可される',
      filename: REPOSITORY_FILE,
      code: "other.$client.query('select 1'); const { $client } = other; ({ ...db, $client: safe }).$client.query('select 1'); const { $client: safeClient } = { ...db, $client: safe };",
    },
  ],
  invalid: [
    ...newBypassCases({
      target: 'db',
      use: (x) => `${x}.select().from(invoices);`,
      filename: REPOSITORY_FILE,
      covers: ['wrapper', 'branch', 'await', 'alias', 'cycle', 'container'],
      except: ['cyclicMethodCall', 'cyclicCallbackParameter'],
      errors: [{ messageId: 'noRawDbCall', data: { method: 'select' } }],
    }),
    {
      name: '循環した再代入の途中で使う with と transaction もエラーになる',
      filename: REPOSITORY_FILE,
      code: 'let a = db; a = a.with(input); let b = db; b.transaction((inner) => { b = inner; });',
      errors: [
        { messageId: 'noRawDbCall', data: { method: 'with' } },
        { messageId: 'noRawDbCall', data: { method: 'transaction' } },
      ],
    },
    {
      name: '名前空間 import と動的 import の default から取り出した生 db の呼び出しはエラーになる',
      filename: REPOSITORY_FILE,
      code: "import * as dbMod from '../../db/client.ts'; dbMod.default.select(); const { default: client } = await import('../../db/client.ts'); client.insert(invoices);",
      errors: [
        { messageId: 'noRawDbImport' },
        { messageId: 'noRawDbCall', data: { method: 'select' } },
        { messageId: 'noRawDbImport' },
        { messageId: 'noRawDbCall', data: { method: 'insert' } },
      ],
    },
    {
      name: 'apply で渡した transaction コールバックの仮引数も生 db とみなす',
      filename: REPOSITORY_FILE,
      code: 'ctx.db.transaction.apply(ctx.db, [async (t) => t.select()]);',
      errors: [
        { messageId: 'noRawDbCall', data: { method: 'transaction' } },
        { messageId: 'noRawDbCall', data: { method: 'select' } },
      ],
    },
    ...newBypassCases({
      target: 'ctx.db',
      use: (x) => `${x}.select().from(invoices);`,
      filename: REPOSITORY_FILE,
      covers: ['wrapper', 'branch', 'await', 'alias', 'member', 'container'],
      errors: [{ messageId: 'noRawDbCall', data: { method: 'select' } }],
    }),
    ...newBypassCases({
      target: 'deps.db',
      args: 'ctx',
      use: (call) => `${call}.insert(invoices);`,
      filename: REPOSITORY_FILE,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container', 'invocation', 'receiver'],
      errors: [{ messageId: 'noRawDbCall', data: { method: 'insert' } }],
    }),
    ...newBypassCases({
      target: 'ctx.db',
      use: (x) => `const { select } = ${x};`,
      filename: REPOSITORY_FILE,
      covers: ['wrapper', 'branch', 'await', 'alias', 'member', 'container'],
      errors: [{ messageId: 'noRawDbCall', data: { method: 'select' } }],
    }),
    {
      name: '仮引数の分割代入で別名にした生 db の呼び出しはエラーになる',
      filename: REPOSITORY_FILE,
      code: 'export const run = ({ db: raw }) => raw.select();',
      errors: [{ messageId: 'noRawDbCall', data: { method: 'select' } }],
    },
    {
      name: 'let への再代入で受けた生 db の呼び出しはエラーになる',
      filename: REPOSITORY_FILE,
      code: 'let raw; raw = ctx.db; raw.select(); let query; ({ select: query } = ctx.db);',
      errors: [
        { messageId: 'noRawDbCall', data: { method: 'select' } },
        { messageId: 'noRawDbCall', data: { method: 'select' } },
      ],
    },
    {
      name: 'const に入れたメソッド名での呼び出しはエラーになる',
      filename: REPOSITORY_FILE,
      code: "const METHOD = 'delete'; ctx.db[METHOD](invoices);",
      errors: [{ messageId: 'noRawDbCall', data: { method: 'delete' } }],
    },
    ...[
      { code: "db[method ?? 'select']();", method: 'select' },
      { code: "db[cond ? 'select' : 'insert'](invoices);", method: 'select' },
      { code: "db[cond ? 'readOnlyTransaction' : 'insert'](invoices);", method: 'insert' },
      { code: "let m = 'select'; db[m]();", method: 'select' },
      { code: 'db[dynamicMethod]();', method: '[computed]' },
      { code: "db['sel' + 'ect']();", method: '[computed]' },
      { code: "const { [method ?? 'select']: run } = ctx.db;", method: 'select' },
      { code: 'const { [dynamicMethod]: run } = ctx.db;', method: '[computed]' },
    ].map(({ code, method }) => ({
      name: `安全な名前に確定できないキーはエラーになる: ${code}`,
      filename: REPOSITORY_FILE,
      code,
      errors: [{ messageId: 'noRawDbCall' as const, data: { method } }],
    })),
    ...newBypassCases({
      target: 'Pool',
      prelude: "import { Pool } from 'pg';",
      use: (x) => `new (${x})();`,
      filename: REPOSITORY_FILE,
      covers: ['wrapper', 'branch', 'alias', 'container'],
      errors: [{ messageId: 'noRawDriver', data: { name: 'Pool' } }],
    }),
    ...newBypassCases({
      target: 'pg.Client',
      prelude: "import * as pg from 'pg';",
      use: (x) => `new (${x})();`,
      filename: REPOSITORY_FILE,
      covers: ['wrapper', 'alias', 'member', 'container'],
      errors: [{ messageId: 'noRawDriver', data: { name: 'Client' } }],
    }),
    ...newBypassCases({
      target: 'pool',
      prelude: "import type { Pool } from 'pg'; declare const pool: Pool;",
      use: (x) => `${x}.query(text);`,
      filename: REPOSITORY_FILE,
      covers: ['wrapper', 'branch', 'await', 'alias', 'container'],
      errors: [{ messageId: 'noRawDriver', data: { name: 'query' } }],
    }),
    ...newBypassCases({
      target: 'pool.connect',
      args: 'onConnect',
      prelude: "import type { Pool } from 'pg'; declare const pool: Pool;",
      use: (call) => `${call};`,
      filename: REPOSITORY_FILE,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container', 'invocation'],
      except: ['nullishSelf'],
      errors: [{ messageId: 'noRawDriver', data: { name: 'connect' } }],
    }),
    ...[
      ["import { Pool } from 'pg'; new Pool();", 'Pool'],
      ["import { Client as C } from 'pg'; new C();", 'Client'],
      ["import pg from 'pg'; new pg.Pool();", 'Pool'],
      ["import pg from 'pg'; new pg.native.Pool();", 'native.Pool'],
      ["import PgPool from 'pg-pool'; new PgPool();", 'pg-pool'],
      ["import { PGlite } from '@electric-sql/pglite'; new PGlite();", 'PGlite'],
      ["import { PGlite } from '@electric-sql/pglite'; PGlite.create();", 'PGlite.create'],
      [
        "import { PGliteWorker } from '@electric-sql/pglite/worker'; new PGliteWorker();",
        'PGliteWorker',
      ],
      ["import postgres from 'postgres'; postgres(url);", 'postgres'],
      ["const { Pool } = await import('pg'); new Pool();", 'Pool'],
      ["const { Pool } = require('pg'); new Pool();", 'Pool'],
      ["const PgPool = require('pg-pool'); new PgPool();", 'pg-pool'],
      ["const postgres = require('postgres'); postgres(url);", 'postgres'],
      ["import * as postgres from 'postgres'; postgres(url);", 'postgres'],
    ].map(([code = '', name = '']) => ({
      name: `DB ドライバの接続の生成はエラーになる: ${code}`,
      filename: REPOSITORY_FILE,
      code,
      errors: [{ messageId: 'noRawDriver' as const, data: { name } }],
    })),
    {
      name: '生成した接続のメソッド呼び出し・取り出し・動的なキーはエラーになる',
      filename: REPOSITORY_FILE,
      code: "import { PGlite } from '@electric-sql/pglite'; const client = await PGlite.create(); client.exec(ddl); const { query } = client; client[method](); client['query'](text);",
      errors: ['PGlite.create', 'exec', 'query', '[computed]', 'query'].map((name) => ({
        messageId: 'noRawDriver' as const,
        data: { name },
      })),
    },
    {
      name: '型注釈でドライバと分かる引数・変数のメソッド呼び出しはエラーになる',
      filename: REPOSITORY_FILE,
      code: "import type { Pool, PoolClient } from 'pg'; import type * as pg from 'pg'; import type { PGlite } from '@electric-sql/pglite'; const a = (pool: Pool) => pool.query(q); const b = (client: PoolClient | null) => client?.query(q); const c = (client: pg.Client = held) => client.connect(); const d: PGlite = open(); d.exec(q);",
      errors: ['query', 'query', 'connect', 'exec'].map((name) => ({
        messageId: 'noRawDriver' as const,
        data: { name },
      })),
    },
    ...newBypassCases({
      target: 'sql',
      prelude: "import type { Sql } from 'postgres'; declare const sql: Sql;",
      use: (x) => `(${x})\`SELECT * FROM invoices\`;`,
      filename: REPOSITORY_FILE,
      covers: ['wrapper', 'branch', 'alias', 'container'],
      errors: [{ messageId: 'noRawDriver', data: { name: 'sql' } }],
    }),
    ...[
      ["import type { Sql } from 'postgres'; (sql: Sql) => sql`SELECT * FROM invoices`;", 'sql'],
      [
        "import type { TransactionSql } from 'postgres'; (tx: TransactionSql) => tx`SELECT 1`;",
        'sql',
      ],
      [
        "import type { ReservedSql } from 'postgres'; (held: ReservedSql) => held`SELECT 1`;",
        'sql',
      ],
      [
        "import type { TransactionSql } from 'postgres'; (tx: TransactionSql) => tx.unsafe(q);",
        'unsafe',
      ],
      [
        "import type { ReservedSql } from 'postgres'; (held: ReservedSql) => held.unsafe(q);",
        'unsafe',
      ],
      ["import type { Sql } from 'postgres'; (sql: Sql) => sql.reserve();", 'reserve'],
      ["import type { Sql } from 'postgres'; (sql: Sql) => sql.file('list.sql');", 'file'],
      [
        "import type { PGlite } from '@electric-sql/pglite'; (pglite: PGlite) => pglite.sql`SELECT 1`;",
        'sql',
      ],
      ["import type { Pool } from 'pg'; const run = ({ query }: Pool) => query(q);", 'query'],
      [
        "import type { Pool } from 'pg'; const run = ({ query }: Pool = held) => query(q);",
        'query',
      ],
      ["import type { Pool } from 'pg'; const { query }: Pool = open();", 'query'],
      [
        "import type { Pool } from 'pg'; (pool: Pool & { readonly tag: string }) => pool.query(q);",
        'query',
      ],
      ["import type { Pool } from 'pg'; (pool: (Pool)) => pool.query(q);", 'query'],
      ["(pool: import('pg').Pool) => pool.query(q);", 'query'],
      ["(pool: import('pg').default.Pool) => pool.query(q);", 'query'],
      ["(pool: import('pg-pool').default) => pool.query(q);", 'query'],
      ["(pool: import('pg-pool')) => pool.query(q);", 'query'],
      ["(sql: import('postgres').Sql | null) => sql?.unsafe(q);", 'unsafe'],
    ].map(([code = '', name = '']) => ({
      name: `ドライバの型が付いた値の利用は 1 件だけエラーになる: ${code}`,
      filename: REPOSITORY_FILE,
      code,
      errors: [{ messageId: 'noRawDriver' as const, data: { name } }],
    })),
    {
      name: '生成した postgres の接続のタグ付きテンプレートはエラーになる',
      filename: REPOSITORY_FILE,
      code: "import postgres from 'postgres'; const sql = postgres(url); sql`SELECT 1`;",
      errors: ['postgres', 'sql'].map((name) => ({
        messageId: 'noRawDriver' as const,
        data: { name },
      })),
    },
    {
      name: 'テストファイルでも pg の接続の生成とクエリはエラーになる',
      filename: '/repo/apps/api/src/adapter/di/container.test.ts',
      code: "import { Pool } from 'pg'; const pool = new Pool(); pool.query(text);",
      errors: ['Pool', 'query'].map((name) => ({
        messageId: 'noRawDriver' as const,
        data: { name },
      })),
    },
    {
      name: 'db という名前の接続のメソッド呼び出しは 1 件だけ報告する',
      filename: REPOSITORY_FILE,
      code: "import type { Pool } from 'pg'; declare const db: Pool; db.query(text);",
      errors: [{ messageId: 'noRawDbCall', data: { method: 'query' } }],
    },
    {
      name: '生 db の名前付き import はエラーになる',
      filename: '/repo/apps/api/src/features/invoice/service.ts',
      code: "import { db } from '../../db/client.js';",
      errors: [{ messageId: 'noRawDbImport' }],
    },
    {
      name: '生 db の別名 import とその呼び出しはどちらもエラーになる',
      filename: '/repo/apps/api/src/features/invoice/service.ts',
      code: "import { db as rawDb } from '../db/index.js'; rawDb.select().from(invoices);",
      errors: [
        { messageId: 'noRawDbImport' },
        { messageId: 'noRawDbCall', data: { method: 'select' } },
      ],
    },
    {
      name: 'db モジュールからのデフォルト import db はエラーになる',
      filename: '/repo/apps/api/src/features/invoice/service.ts',
      code: "import db from '../../db/client.js';",
      errors: [{ messageId: 'noRawDbImport' }],
    },
    {
      name: 'db.select の直接呼び出しはエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: 'db.select().from(invoices);',
      errors: [{ messageId: 'noRawDbCall', data: { method: 'select' } }],
    },
    {
      name: 'db.insert の直接呼び出しはエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: 'db.insert(invoices).values(row);',
      errors: [{ messageId: 'noRawDbCall', data: { method: 'insert' } }],
    },
    {
      name: 'db.update の直接呼び出しはエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: 'db.update(invoices).set(row);',
      errors: [{ messageId: 'noRawDbCall', data: { method: 'update' } }],
    },
    {
      name: 'db.delete の直接呼び出しはエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: 'db.delete(invoices);',
      errors: [{ messageId: 'noRawDbCall', data: { method: 'delete' } }],
    },
    {
      name: 'db.execute の直接呼び出しはエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: 'db.execute(rawQuery);',
      errors: [{ messageId: 'noRawDbCall', data: { method: 'execute' } }],
    },
    {
      name: 'db.transaction の直接呼び出しはエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: 'db.transaction(async (tx) => tx);',
      errors: [{ messageId: 'noRawDbCall', data: { method: 'transaction' } }],
    },
    {
      name: 'ctx.db.select のようなプロパティ経由の呼び出しもエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: 'ctx.db.select().from(invoices);',
      errors: [{ messageId: 'noRawDbCall', data: { method: 'select' } }],
    },
    {
      name: 'allow に一致しない類似ファイル名は許可されない',
      filename: '/repo/apps/api/src/my-index.ts',
      options: [{ allow: ['src/index.ts'] }],
      code: "import { db } from './db/client.js';",
      errors: [{ messageId: 'noRawDbImport' }],
    },
    {
      name: 'db クライアントモジュールからの任意名のデフォルト import とその呼び出しはエラーになる',
      filename: '/repo/apps/api/src/features/invoice/service.ts',
      code: "import client from '../../db/client.js'; client.select().from(invoices);",
      errors: [
        { messageId: 'noRawDbImport' },
        { messageId: 'noRawDbCall', data: { method: 'select' } },
      ],
    },
    {
      name: 'db クライアントモジュールの名前空間 import とその経由の呼び出しはエラーになる',
      filename: '/repo/apps/api/src/features/invoice/service.ts',
      code: "import * as dbMod from '../../db/client.js'; dbMod.db.select();",
      errors: [
        { messageId: 'noRawDbImport' },
        { messageId: 'noRawDbCall', data: { method: 'select' } },
      ],
    },
    {
      name: '生 db の再 export はエラーになる',
      filename: '/repo/apps/api/src/features/invoice/service.ts',
      code: "export { db as store } from '../../db/client.js';",
      errors: [{ messageId: 'noRawDbImport' }],
    },
    {
      name: 'db クライアントモジュールの export * はエラーになる',
      filename: '/repo/apps/api/src/features/invoice/service.ts',
      code: "export * from '../../db/client.js';",
      errors: [{ messageId: 'noRawDbImport' }],
    },
    {
      name: 'drizzle-orm からの drizzle ファクトリ import はエラーになる',
      filename: '/repo/apps/api/src/features/invoice/service.ts',
      code: "import { drizzle } from 'drizzle-orm/node-postgres';",
      errors: [{ messageId: 'noRawDbImport' }],
    },
    {
      name: 'Relational Queries の db.query 経由のアクセスはエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: 'ctx.db.query.invoices.findMany();',
      errors: [{ messageId: 'noRawDbCall', data: { method: 'query' } }],
    },
    {
      name: 'db.selectDistinct の直接呼び出しはエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: 'db.selectDistinct().from(invoices);',
      errors: [{ messageId: 'noRawDbCall', data: { method: 'selectDistinct' } }],
    },
    {
      name: 'db.selectDistinctOn / $count / batch / $with の直接呼び出しはエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: 'db.selectDistinctOn([invoices.id]); db.$count(invoices); db.batch([q]); db.$with(name);',
      errors: [
        { messageId: 'noRawDbCall', data: { method: 'selectDistinctOn' } },
        { messageId: 'noRawDbCall', data: { method: '$count' } },
        { messageId: 'noRawDbCall', data: { method: 'batch' } },
        { messageId: 'noRawDbCall', data: { method: '$with' } },
      ],
    },
    {
      name: '計算プロパティ db["delete"] の呼び出しはエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: "db['delete'](invoices);",
      errors: [{ messageId: 'noRawDbCall', data: { method: 'delete' } }],
    },
    {
      name: 'db.with(sq).select() はエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: 'db.with(sq).select().from(sq);',
      errors: [{ messageId: 'noRawDbCall', data: { method: 'with' } }],
    },
    {
      name: 'オプショナルチェーン越しの呼び出しはエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: '(ctx?.db).select(); ctx?.db?.insert(invoices);',
      errors: [
        { messageId: 'noRawDbCall', data: { method: 'select' } },
        { messageId: 'noRawDbCall', data: { method: 'insert' } },
      ],
    },
    {
      name: '生 db を変数に代入してからの呼び出しはエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: 'const raw = ctx.db; raw.select();',
      errors: [{ messageId: 'noRawDbCall', data: { method: 'select' } }],
    },
    {
      name: '分割代入で別名にした生 db の呼び出しはエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: 'const { db: raw } = ctx; raw.select();',
      errors: [{ messageId: 'noRawDbCall', data: { method: 'select' } }],
    },
    {
      name: '生 db からクエリメソッドを分割代入で取り出すとエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: 'const { select } = ctx.db;',
      errors: [{ messageId: 'noRawDbCall', data: { method: 'select' } }],
    },
    {
      name: '名前付き default import で受けた db クライアントとその呼び出しはエラーになる',
      filename: '/repo/apps/api/src/features/invoice/service.ts',
      code: "import { default as client } from '../../db/client.js'; client.select().from(invoices);",
      errors: [
        { messageId: 'noRawDbImport' },
        { messageId: 'noRawDbCall', data: { method: 'select' } },
      ],
    },
    {
      name: '静的な算出キーの分割代入で別名にした生 db の呼び出しはエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: "const { ['db']: raw } = ctx; raw.select();",
      errors: [{ messageId: 'noRawDbCall', data: { method: 'select' } }],
    },
    {
      name: '静的な算出キーの分割代入で生 db からクエリメソッドを取り出すとエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: "const { ['select']: sel } = ctx.db;",
      errors: [{ messageId: 'noRawDbCall', data: { method: 'select' } }],
    },
    {
      name: 'トランザクションハンドル tx の直接呼び出しはエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: 'tx.select().from(invoices);',
      errors: [{ messageId: 'noRawDbCall', data: { method: 'select' } }],
    },
    {
      name: 'ctx.tx / deps.trx のようなプロパティ経由のトランザクションハンドル呼び出しはエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: 'ctx.tx.select().from(invoices); deps.trx.insert(invoices);',
      errors: [
        { messageId: 'noRawDbCall', data: { method: 'select' } },
        { messageId: 'noRawDbCall', data: { method: 'insert' } },
      ],
    },
    {
      name: 'drizzle ファクトリの再 export はエラーになる',
      filename: '/repo/apps/api/src/infra/orm.ts',
      code: "export { drizzle } from 'drizzle-orm/node-postgres';",
      errors: [{ messageId: 'noRawDbImport' }],
    },
    {
      name: 'drizzle ドライバの export * はエラーになる',
      filename: '/repo/apps/api/src/infra/orm.ts',
      code: "export * from 'drizzle-orm/node-postgres';",
      errors: [{ messageId: 'noRawDbImport' }],
    },
    {
      name: 'drizzle ドライバの名前空間 import はエラーになる',
      filename: '/repo/apps/api/src/infra/orm.ts',
      code: "import * as pg from 'drizzle-orm/node-postgres';",
      errors: [{ messageId: 'noRawDbImport' }],
    },
    {
      name: '宣言より前に書かれた別名の呼び出しはエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: 'export const run = () => raw.select(); const raw = ctx.db;',
      errors: [{ messageId: 'noRawDbCall', data: { method: 'select' } }],
    },
    {
      name: '既定値付き分割代入で別名にした生 db の呼び出しはエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: 'const { db: raw = fallback } = ctx; raw.select();',
      errors: [{ messageId: 'noRawDbCall', data: { method: 'select' } }],
    },
    {
      name: 'ネストした分割代入で別名にした生 db の呼び出しはエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: 'const { deps: { db: raw } } = ctx; raw.select();',
      errors: [{ messageId: 'noRawDbCall', data: { method: 'select' } }],
    },
    {
      name: '別名をさらに別名にした生 db の呼び出しはエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: 'const a = ctx.db; const b = a; b.select();',
      errors: [{ messageId: 'noRawDbCall', data: { method: 'select' } }],
    },
    {
      name: '生 db を export const で公開するとエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: 'export const store = ctx.db;',
      errors: [{ messageId: 'noRawDbImport' }],
    },
    {
      name: '生 db の別名を宣言前に export するとエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: 'export { store }; const store = ctx.db;',
      errors: [{ messageId: 'noRawDbImport' }],
    },
    {
      name: 'テストファイルから drizzle ドライバを動的 import するとエラーになる',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/client-repository.test.ts',
      code: "const { drizzle } = await import('drizzle-orm/pglite');",
      errors: [{ messageId: 'noRawDbImport' }],
    },
    {
      name: 'テンプレートリテラルで drizzle ドライバを動的 import するとエラーになる',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/client-repository.test.ts',
      code: 'const a = await import(`drizzle-orm/pglite`); const b = await import(`drizzle-orm/${driver}`); const c = await import(`drizzle-orm/node-postgres${suffix}`);',
      errors: [
        { messageId: 'noRawDbImport' },
        { messageId: 'noRawDbImport' },
        { messageId: 'noRawDbImport' },
      ],
    },
    {
      name: 'db クライアントモジュールを動的 import するとエラーになる',
      filename: '/repo/apps/api/src/features/invoice/service.ts',
      code: "const { db } = await import('../../db/client.js');",
      errors: [{ messageId: 'noRawDbImport' }],
    },
    {
      name: 'allow に一致しないファイルからの動的 import はエラーになる',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/client-repository.ts',
      options: [{ allow: ['apps/api/src/adapter/infrastructure/db/client.ts'] }],
      code: "export const load = () => import('drizzle-orm/pglite');",
      errors: [{ messageId: 'noRawDbImport' }],
    },
    {
      name: 'const 変数に入れた drizzle ドライバを動的 import するとエラーになる',
      filename: '/repo/apps/api/src/features/invoice/service.ts',
      code: "const driver = 'drizzle-orm/pglite'; const { drizzle } = await import(driver); const base = 'drizzle-orm'; const nested = `${base}/node-postgres`; const alias = nested; const m = await import(alias);",
      errors: [{ messageId: 'noRawDbImport' }, { messageId: 'noRawDbImport' }],
    },
    {
      name: '文字列連結で組み立てた drizzle ドライバを動的 import するとエラーになる',
      filename: '/repo/apps/api/src/features/invoice/service.ts',
      code: "const a = await import('drizzle-orm/' + 'pglite'); const b = await import('drizzle-orm/' + driver);",
      errors: [{ messageId: 'noRawDbImport' }, { messageId: 'noRawDbImport' }],
    },
    {
      name: 'satisfies でラップした drizzle ドライバを動的 import するとエラーになる',
      filename: '/repo/apps/api/src/features/invoice/service.ts',
      code: "const { drizzle } = await import('drizzle-orm/pglite' satisfies string); const spec = `drizzle-orm/${driver}` satisfies string; const m = await import(spec);",
      errors: [{ messageId: 'noRawDbImport' }, { messageId: 'noRawDbImport' }],
    },
    {
      name: '動的な接頭辞に続く db クライアントパスを動的 import するとエラーになる',
      filename: '/repo/apps/api/src/features/invoice/service.ts',
      code: "const { db } = await import(`${base}/db/client.ts`); const b = await import(root + '/db/index.js'); const c = await import(`${base}/db`);",
      errors: [
        { messageId: 'noRawDbImport' },
        { messageId: 'noRawDbImport' },
        { messageId: 'noRawDbImport' },
      ],
    },
    {
      name: 'db(ctx) や deps.db(ctx) に対する生メソッド呼び出しとブラケット参照はエラーになる',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts',
      code: "export const a = (db, ctx) => db(ctx).select().from(clientsTable); export const b = (deps, ctx) => deps.db(ctx)['delete'](clientsTable); export const c = (deps, ctx) => deps.db(ctx)?.insert(clientsTable);",
      errors: [
        { messageId: 'noRawDbCall', data: { method: 'select' } },
        { messageId: 'noRawDbCall', data: { method: 'delete' } },
        { messageId: 'noRawDbCall', data: { method: 'insert' } },
      ],
    },
    {
      name: 'deps.db(ctx) の戻り値エイリアスや分割代入からの生メソッド取得はエラーになる',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts',
      code: 'export const del = (deps, ctx) => { const conn = deps.db(ctx); return conn.delete(clientsTable); }; export const grab = (db, ctx) => { const { select } = db(ctx); return select; };',
      errors: [
        { messageId: 'noRawDbCall', data: { method: 'delete' } },
        { messageId: 'noRawDbCall', data: { method: 'select' } },
      ],
    },
    {
      name: 'resolver 別名変数経由の呼び出し (resolver(ctx).insert) と戻り値別名はエラーになる',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts',
      code: 'export const a = (deps, ctx) => { const resolver = deps.db; return resolver(ctx).insert(clientsTable); }; export const b = (deps, ctx) => { const resolver = deps.db; const conn = resolver(ctx); return conn.update(clientsTable); };',
      errors: [
        { messageId: 'noRawDbCall', data: { method: 'insert' } },
        { messageId: 'noRawDbCall', data: { method: 'update' } },
      ],
    },
    {
      name: 'usecase 層での KeelDatabaseClient / KeelDatabaseResolver / ScopedRepoDb / ScopedRepoTransaction の import type はエラーになる',
      filename: '/repo/apps/api/src/usecase/interfaces/container.type.ts',
      code: "import type { KeelDatabaseClient, KeelDatabaseResolver as Resolver, ScopedRepoDb, ScopedRepoTransaction } from '@keel/runtime';",
      errors: [
        { messageId: 'noResolverDbInUsecase', data: { name: 'KeelDatabaseClient' } },
        { messageId: 'noResolverDbInUsecase', data: { name: 'KeelDatabaseResolver' } },
        { messageId: 'noResolverDbInUsecase', data: { name: 'ScopedRepoDb' } },
        { messageId: 'noResolverDbInUsecase', data: { name: 'ScopedRepoTransaction' } },
      ],
    },
    {
      name: 'usecase 層での @keel/runtime 名前空間・再 export・TSImportType 経由の参照はエラーになる',
      filename: '/repo/apps/api/src/usecase/interfaces/container.type.ts',
      code: "import type * as rt from '@keel/runtime'; export type { ScopedRepoDb } from '@keel/runtime'; export type A = rt.KeelDatabaseClient; export type B = import('@keel/runtime/scoped-repo').ScopedRepoTransaction;",
      errors: [
        { messageId: 'noResolverDbInUsecase', data: { name: 'ScopedRepoDb' } },
        { messageId: 'noResolverDbInUsecase', data: { name: 'KeelDatabaseClient' } },
        { messageId: 'noResolverDbInUsecase', data: { name: 'ScopedRepoTransaction' } },
      ],
    },
    {
      name: 'db.call / deps.db.apply / db.bind / resolver 別名経由の間接呼び出しと satisfies ラップはエラーになる',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts',
      code: 'export const a = (db, ctx) => db.call(undefined, ctx).select(); export const b = (deps, ctx) => deps.db.apply(deps, [ctx]).delete(clientsTable); export const c = (db, ctx) => db.bind(undefined)(ctx).insert(clientsTable); export const d = (deps, ctx) => { const r = deps.db; return r.call(undefined, ctx).select(); }; export const e = (deps, ctx) => { const r = deps.db; return r.bind(undefined)(ctx).insert(clientsTable); }; export const f = (db, ctx) => (db(ctx) satisfies unknown).select(); export const g = (deps, ctx) => { const conn = deps.db(ctx) satisfies unknown; return conn.delete(clientsTable); };',
      errors: [
        { messageId: 'noRawDbCall', data: { method: 'select' } },
        { messageId: 'noRawDbCall', data: { method: 'delete' } },
        { messageId: 'noRawDbCall', data: { method: 'insert' } },
        { messageId: 'noRawDbCall', data: { method: 'select' } },
        { messageId: 'noRawDbCall', data: { method: 'insert' } },
        { messageId: 'noRawDbCall', data: { method: 'select' } },
        { messageId: 'noRawDbCall', data: { method: 'delete' } },
      ],
    },
    {
      name: 'usecase 層で import type * as rt が型参照より後ろにある場合もエラーになる',
      filename: '/repo/apps/api/src/usecase/interfaces/container.type.ts',
      code: "export type A = rt.KeelDatabaseClient; import type * as rt from '@keel/runtime';",
      errors: [{ messageId: 'noResolverDbInUsecase', data: { name: 'KeelDatabaseClient' } }],
    },
    {
      name: 'スプレッド複製した db ハンドルからの query と $with のアクセスはエラーになる',
      filename: REPOSITORY_FILE,
      code: "({ ...db }).query.users.findMany(); const copied = { ...db }; copied.query.users.findMany(); const { query } = { ...db }; ({ ...db }).$with('cte'); const copiedWith = { ...db }; copiedWith.$with('cte'); const { $with } = { ...db };",
      errors: [
        { messageId: 'noRawDbCall', data: { method: 'query' } },
        { messageId: 'noRawDbCall', data: { method: 'query' } },
        { messageId: 'noRawDbCall', data: { method: 'query' } },
        { messageId: 'noRawDbCall', data: { method: '$with' } },
        { messageId: 'noRawDbCall', data: { method: '$with' } },
        { messageId: 'noRawDbCall', data: { method: '$with' } },
      ],
    },
    {
      name: 'スプレッド複製した tx ハンドルと transaction コールバック引数からの query と $with はエラーになる',
      filename: REPOSITORY_FILE,
      code: "({ ...tx }).query.users.findMany(); const copied = { ...tx }; copied.query.users.findMany(); const { query } = { ...tx }; ({ ...tx }).$with('cte'); const copiedWith = { ...tx }; copiedWith.$with('cte'); const { $with } = { ...tx }; db.transaction(async (t) => ({ ...t }).query.users.findMany());",
      errors: [
        { messageId: 'noRawDbCall', data: { method: 'query' } },
        { messageId: 'noRawDbCall', data: { method: 'query' } },
        { messageId: 'noRawDbCall', data: { method: 'query' } },
        { messageId: 'noRawDbCall', data: { method: '$with' } },
        { messageId: 'noRawDbCall', data: { method: '$with' } },
        { messageId: 'noRawDbCall', data: { method: '$with' } },
        { messageId: 'noRawDbCall', data: { method: 'transaction' } },
        { messageId: 'noRawDbCall', data: { method: 'query' } },
      ],
    },
    {
      name: 'スプレッド複製で後ろに置いた db や別プロパティのみ上書きした残りのメンバーと算出キーはエラーになる',
      filename: REPOSITORY_FILE,
      code: "({ query: safe, ...db }).query.users.findMany(); const { query } = { query: safe, ...db }; ({ ...db, query: safe }).$with('cte'); ({ ...ctx.db })['query'].users.findMany(); const copied = { ...db(ctx) }; copied[dynamicMethod](); const { ['query']: q } = { ...db };",
      errors: [
        { messageId: 'noRawDbCall', data: { method: 'query' } },
        { messageId: 'noRawDbCall', data: { method: 'query' } },
        { messageId: 'noRawDbCall', data: { method: '$with' } },
        { messageId: 'noRawDbCall', data: { method: 'query' } },
        { messageId: 'noRawDbCall', data: { method: '[computed]' } },
        { messageId: 'noRawDbCall', data: { method: 'query' } },
      ],
    },
    {
      name: '生 db の $client への直接参照・分割代入・ブラケット参照・別名代入はエラーになる',
      filename: REPOSITORY_FILE,
      code: "db.$client.query('select 1'); const { $client } = db; db['$client'].query('select 1'); const raw = db.$client; raw.query('select 1'); const KEY = '$client'; db[KEY].query('select 1'); const { ['$client']: c } = db;",
      errors: [
        { messageId: 'noRawDbCall', data: { method: '$client' } },
        { messageId: 'noRawDbCall', data: { method: '$client' } },
        { messageId: 'noRawDbCall', data: { method: '$client' } },
        { messageId: 'noRawDbCall', data: { method: '$client' } },
        { messageId: 'noRawDbCall', data: { method: '$client' } },
        { messageId: 'noRawDbCall', data: { method: '$client' } },
      ],
    },
    {
      name: 'スプレッド複製・tx・ctx.db・db(ctx) 経由の $client 参照もエラーになる',
      filename: REPOSITORY_FILE,
      code: "({ ...db }).$client.query('select 1'); const copied = { ...db }; copied.$client.query('select 1'); const { $client } = { ...db }; tx.$client.query('select 1'); ({ ...tx }).$client.query('select 1'); ctx.db.$client.query('select 1'); db(ctx).$client.query('select 1');",
      errors: [
        { messageId: 'noRawDbCall', data: { method: '$client' } },
        { messageId: 'noRawDbCall', data: { method: '$client' } },
        { messageId: 'noRawDbCall', data: { method: '$client' } },
        { messageId: 'noRawDbCall', data: { method: '$client' } },
        { messageId: 'noRawDbCall', data: { method: '$client' } },
        { messageId: 'noRawDbCall', data: { method: '$client' } },
        { messageId: 'noRawDbCall', data: { method: '$client' } },
      ],
    },
  ],
});

const linter = new Linter({ configType: 'flat', cwd: '/repo' });

const lintWithAllow = (allow: readonly string[]) =>
  linter.verify(
    'export const value = 1;',
    {
      files: ['**/*.ts'],
      plugins: { keel: { rules: { 'no-raw-db': noRawDbRule } } },
      rules: { 'keel/no-raw-db': ['error', { allow }] },
    },
    '/repo/apps/api/src/index.ts',
  );

describe('no-raw-db の allow オプション', () => {
  it.each([
    ['/'],
    ['src'],
    ['src/'],
    ['index.ts'],
    ['../src/db/'],
    ['/repo/apps/'],
    ['api/src/'],
    ['apps/api/'],
    ['api/src/features/'],
  ])('広域パターン %s はスキーマで拒否される', (pattern) => {
    expect(() => lintWithAllow([pattern])).toThrow(/should match pattern/);
  });

  it.each([['src/index.ts'], ['src/db/'], ['apps/api/src/db/'], ['apps/api/src/db/client.ts']])(
    '限定パターン %s は受理される',
    (pattern) => {
      expect(lintWithAllow([pattern])).toEqual([]);
    },
  );
});

describe('no-raw-db のエラーメッセージ', () => {
  it.each([['noRawDbImport'], ['noRawDbCall'], ['noRawDriver']] as const)(
    '%s は現行の createScopedReader(tx, table) / createScopedRepo(tx, table) を案内し、旧 3 引数形を含まない',
    (messageId) => {
      const message = noRawDbRule.meta.messages[messageId];
      expect(message).toContain('@keel/runtime');
      expect(message).toContain('readOnlyTransaction');
      expect(message).toContain('readWriteTransaction');
      expect(message).toContain('RoTxContext');
      expect(message).toContain('RwTxContext');
      expect(message).toContain('createScopedReader(tx, table)');
      expect(message).toContain('createScopedRepo(tx, table)');
      expect(message).not.toContain('createScopedRepo(db, ctx, table)');
    },
  );
});
