import { describe, expect, it } from 'vitest';
import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { noPhysicalDeleteRule } from './no-physical-delete.ts';

const ruleTester = newRuleTester();

const REPOSITORY_FILE = '/repo/apps/api/src/features/invoice/repository.ts';

const DB_CLIENT_FILE = '/repo/apps/api/src/adapter/infrastructure/db/client.ts';

ruleTester.run('no-physical-delete', noPhysicalDeleteRule, {
  valid: [
    ...newBypassSnippets({
      target: 'cache.delete',
      args: 'key',
      use: (call) => `${call};`,
      filename: REPOSITORY_FILE,
      covers: [
        'wrapper',
        'branch',
        'alias',
        'cycle',
        'member',
        'container',
        'invocation',
        'receiver',
      ],
    }),
    ...newBypassSnippets({
      target: 'createScopedRepo(ctx.db, ctx, invoices)',
      use: (x) => `${x}.delete(id);`,
      filename: REPOSITORY_FILE,
      covers: ['wrapper', 'branch', 'await', 'alias', 'cycle', 'container'],
    }),
    {
      name: 'DB と無関係なビルダーが自身の with や戻り値で再代入されていても停止し、エラーにならない',
      filename: REPOSITORY_FILE,
      code: "let q = createBuilder(); q = q.with(cte); q.delete(id); const run = (p) => { p = p.with(cte); p.delete(id); }; let r = createRunner(); r = r.with(cte); r.execute('DELETE FROM invoices'); let f = getFn(); f = f(ctx); f.delete(id); let x; x.transaction((t) => { x = t; t.delete(id); });",
    },
    {
      name: '同じビルダーへ with を何度も再代入していても、現実的な時間で判定が終わる',
      filename: REPOSITORY_FILE,
      code: `let q = createBuilder(); ${'q = q.with(cte); '.repeat(30)} q.delete(id);`,
    },
    {
      name: '呼び出していない with の bind は CTE ビルダーとみなさない',
      filename: REPOSITORY_FILE,
      code: 'const fn = db.with.bind(db); fn.delete(invoices);',
    },
    {
      name: '物理削除を含まない SQL を束縛した execute は許可される',
      filename: REPOSITORY_FILE,
      code: "const run = db.execute.bind(db, 'SELECT 1'); await run();",
    },
    {
      name: 'scopedRepo の softDelete 呼び出しは許可される',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: 'repo.softDelete(id, version);',
    },
    {
      name: 'Map や Set など DB 以外のオブジェクトの delete は許可される',
      filename: '/repo/apps/api/src/features/invoice/service.ts',
      code: 'cache.delete(key); selectedIds.delete(id);',
    },
    {
      name: '__qa 配下ではテスト初期化用の物理削除が許可される',
      filename: '/repo/apps/api/src/__qa/seed.ts',
      code: 'db.delete(invoices);',
    },
    {
      name: 'seed ファイルではテストデータ初期化用の物理削除が許可される',
      filename: '/repo/apps/api/src/seed.ts',
      code: 'db.delete(invoices); sql`DELETE FROM invoices`;',
    },
    {
      name: 'SELECT や UPDATE を含む sql テンプレートは許可される',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: 'sql`SELECT * FROM invoices WHERE deleted_at IS NULL`; sql`UPDATE invoices SET deleted_at = NOW() WHERE id = ${id}`;',
    },
    {
      name: 'sql 以外のタグ付きテンプレートリテラルは対象外',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: 'describeText`DELETE FROM invoices`;',
    },
    {
      name: 'db/seed ディレクトリ配下の seed スクリプトでは物理削除が許可される',
      filename: '/repo/apps/api/src/db/seed/index.ts',
      code: 'db.delete(invoices);',
    },
    {
      name: 'scripts 配下の seed スクリプトでは物理削除が許可される',
      filename: '/repo/apps/api/scripts/seed.ts',
      code: 'db.delete(invoices);',
    },
    {
      name: 'drizzle-orm 以外から import した sql 別名タグは対象外',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: "import { sql as s } from './fake-sql.js'; s`DELETE FROM invoices`;",
    },
    {
      name: 'DB ハンドル由来でないローカル変数の delete は許可される',
      filename: '/repo/apps/api/src/features/invoice/service.ts',
      code: 'const conn = createCache(); conn.delete(key);',
    },
    {
      name: 'transaction 以外のコールバック引数の delete は許可される',
      filename: '/repo/apps/api/src/features/invoice/service.ts',
      code: 'items.forEach((t) => t.delete(key));',
    },
    {
      name: '先行する transaction の引数名と同名の別スコープ引数の delete は許可される',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: 'const run = () => db.transaction(async (t) => t.update(x)); const f = (ids) => ids.forEach((t) => t.delete(1));',
    },
    {
      name: '別関数で DB ハンドル由来になった変数名と同名のローカル変数の delete は許可される',
      filename: '/repo/apps/api/src/features/invoice/service.ts',
      code: 'const g = () => { const conn = ctx.db; return conn; }; const h = () => { const conn = createCache(); conn.delete(key); };',
    },
    {
      name: 'SQL 文字列リテラル内の TRUNCATE や DELETE FROM は許可される',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: "sql`SELECT * FROM audit_logs WHERE action = 'TRUNCATE' OR action = 'DELETE FROM'`;",
    },
    {
      name: 'DELETE FROM を含まない sql.raw や db.execute は許可される',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: "sql.raw(`SELECT * FROM ${table}`); db.execute('SELECT 1');",
    },
  ],
  invalid: [
    ...newBypassCases({
      target: 'ctx.db',
      use: (x) => `${x}.delete(invoices);`,
      filename: REPOSITORY_FILE,
      covers: ['wrapper', 'branch', 'await', 'alias', 'cycle', 'member', 'container'],
      errors: [{ messageId: 'noPhysicalDelete' }],
    }),
    {
      name: '分岐の片方だけが生 db から始まる with の再代入もエラーになる',
      filename: REPOSITORY_FILE,
      code: 'let q; if (cond) { q = q.with(cte2); } else { q = db.with(cte1); } q.delete(invoices);',
      errors: [{ messageId: 'noPhysicalDelete' }],
    },
    {
      name: '物理削除の SQL を束縛した execute は、変数や分岐へ退避しても渡してもエラーになる',
      filename: REPOSITORY_FILE,
      code: "const run = db.execute.bind(db, 'DELETE FROM users'); await run(); (enabled ? db.execute.bind(db, 'TRUNCATE users') : fallback)(); retry(db.execute.bind(db, 'DELETE FROM users'));",
      errors: [
        { messageId: 'noRawSqlDelete' },
        { messageId: 'noRawSqlDelete' },
        { messageId: 'noRawSqlDelete' },
      ],
    },
    ...newBypassCases({
      target: 'db.delete',
      args: 'invoices',
      use: (call) => `${call};`,
      filename: DB_CLIENT_FILE,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container', 'invocation', 'receiver'],
      errors: [{ messageId: 'noPhysicalDelete' }],
    }),
    ...newBypassCases({
      target: 'deps.db',
      args: 'ctx',
      use: (call) => `${call}.delete(invoices);`,
      filename: DB_CLIENT_FILE,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container', 'invocation', 'receiver'],
      errors: [{ messageId: 'noPhysicalDelete' }],
    }),
    ...newBypassCases({
      target: 'db.execute',
      args: "'DELETE FROM invoices'",
      use: (call) => `${call};`,
      filename: DB_CLIENT_FILE,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container', 'invocation', 'receiver'],
      errors: [{ messageId: 'noRawSqlDelete' }],
    }),
    ...newBypassCases({
      target: 'orm.sql',
      prelude: "import * as orm from 'drizzle-orm';",
      use: (x) => `${x}.raw('DELETE FROM invoices');`,
      filename: REPOSITORY_FILE,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container'],
      errors: [{ messageId: 'noRawSqlDelete' }],
    }),
    ...newBypassCases({
      target: 's',
      prelude: "import { sql as s } from 'drizzle-orm';",
      use: (x) => `${x}\`DELETE FROM invoices\`;`,
      filename: REPOSITORY_FILE,
      covers: ['wrapper', 'branch', 'alias', 'container'],
      errors: [{ messageId: 'noRawSqlDelete' }],
    }),
    ...newBypassCases({
      target: "'DELETE FROM invoices'",
      use: (x) => `db.execute(${x});`,
      filename: REPOSITORY_FILE,
      covers: ['wrapper', 'branch', 'alias', 'container'],
      errors: [{ messageId: 'noRawSqlDelete' }],
    }),
    {
      name: '分割代入・ラップした transaction の任意名引数の delete もエラーになる',
      filename: REPOSITORY_FILE,
      code: '(0, ctx.db).transaction(async (t) => (t satisfies unknown).delete(invoices)); export const run = ({ db: raw }) => raw.delete(invoices);',
      errors: [{ messageId: 'noPhysicalDelete' }, { messageId: 'noPhysicalDelete' }],
    },
    {
      name: 'db.delete の呼び出しはエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: 'db.delete(invoices);',
      errors: [{ messageId: 'noPhysicalDelete' }],
    },
    {
      name: 'tx.delete の呼び出しはエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: 'tx.delete(invoices);',
      errors: [{ messageId: 'noPhysicalDelete' }],
    },
    {
      name: 'database.delete / drizzle.delete / trx.delete もエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: 'database.delete(invoices); drizzle.delete(invoices); trx.delete(invoices);',
      errors: [
        { messageId: 'noPhysicalDelete' },
        { messageId: 'noPhysicalDelete' },
        { messageId: 'noPhysicalDelete' },
      ],
    },
    {
      name: 'ctx.db.delete のようなプロパティ経由の物理削除もエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: 'ctx.db.delete(invoices);',
      errors: [{ messageId: 'noPhysicalDelete' }],
    },
    {
      name: 'sql タグ付きテンプレート内の DELETE FROM はエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: 'sql`DELETE FROM invoices WHERE id = ${id}`;',
      errors: [{ messageId: 'noRawSqlDelete' }],
    },
    {
      name: '文字列リテラルの値を含む DELETE FROM もエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: "sql`DELETE FROM audit_logs WHERE action = 'TRUNCATE' AND note = '${note}'`;",
      errors: [{ messageId: 'noRawSqlDelete' }],
    },
    {
      name: '小文字や改行を含む DELETE FROM の sql テンプレートもエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: 'sql`delete\n  from invoices where tenant_id = ${tenantId}`;',
      errors: [{ messageId: 'noRawSqlDelete' }],
    },
    {
      name: 'sql.raw に DELETE FROM を渡す呼び出しもエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: "sql.raw('DELETE FROM invoices');",
      errors: [{ messageId: 'noRawSqlDelete' }],
    },
    {
      name: 'features 配下の seed-scenario ディレクトリは除外されない',
      filename: '/repo/apps/api/src/features/seed-scenario/repository.ts',
      code: 'db.delete(invoices);',
      errors: [{ messageId: 'noPhysicalDelete' }],
    },
    {
      name: 'features 配下の seed.ts は除外されない',
      filename: '/repo/apps/api/src/features/invoice/seed.ts',
      code: 'db.delete(invoices);',
      errors: [{ messageId: 'noPhysicalDelete' }],
    },
    {
      name: 'routes 配下の seeds.ts は除外されない',
      filename: '/repo/apps/api/src/routes/seeds.ts',
      code: 'db.delete(invoices);',
      errors: [{ messageId: 'noPhysicalDelete' }],
    },
    {
      name: 'seed-cleanup.ts のような seed 接頭辞ファイルは除外されない',
      filename: '/repo/apps/api/src/seed-cleanup.ts',
      code: 'db.delete(invoices);',
      errors: [{ messageId: 'noPhysicalDelete' }],
    },
    {
      name: 'ブラケット記法 db["delete"] による物理削除もエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: "db['delete'](invoices);",
      errors: [{ messageId: 'noPhysicalDelete' }],
    },
    {
      name: '式を埋め込んだテンプレートリテラルの sql.raw もエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: "sql.raw(`DELETE FROM invoices WHERE id = '${id}'`);",
      errors: [{ messageId: 'noRawSqlDelete' }],
    },
    {
      name: '文字列連結の sql.raw もエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: "sql.raw('DELETE FROM ' + table);",
      errors: [{ messageId: 'noRawSqlDelete' }],
    },
    {
      name: 'sql の別名 import によるタグもエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: "import { sql as s } from 'drizzle-orm'; s`DELETE FROM invoices`;",
      errors: [{ messageId: 'noRawSqlDelete' }],
    },
    {
      name: 'sql の別名 import による raw もエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: "import { sql as s } from 'drizzle-orm'; s.raw('DELETE FROM invoices');",
      errors: [{ messageId: 'noRawSqlDelete' }],
    },
    {
      name: 'drizzle-orm の名前空間 import による sql タグもエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: "import * as orm from 'drizzle-orm'; orm.sql`DELETE FROM invoices`;",
      errors: [{ messageId: 'noRawSqlDelete' }],
    },
    {
      name: 'TRUNCATE を含む sql テンプレートもエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: 'sql`TRUNCATE TABLE invoices`;',
      errors: [{ messageId: 'noRawSqlDelete' }],
    },
    {
      name: 'db.execute に DELETE FROM を渡す呼び出しもエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: "db.execute('DELETE FROM invoices');",
      errors: [{ messageId: 'noRawSqlDelete' }],
    },
    {
      name: 'db.with(cte).delete もエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: 'db.with(cte).delete(invoices);',
      errors: [{ messageId: 'noPhysicalDelete' }],
    },
    {
      name: 'transaction コールバックの任意名引数の delete もエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: 'db.transaction(async (t) => t.delete(invoices));',
      errors: [{ messageId: 'noPhysicalDelete' }],
    },
    {
      name: 'ctx.db を代入した変数の delete もエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: 'const conn = ctx.db; conn.delete(invoices);',
      errors: [{ messageId: 'noPhysicalDelete' }],
    },
    {
      name: 'ctx から分割代入した db 別名の delete もエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: 'const { db: conn } = ctx; conn.delete(invoices);',
      errors: [{ messageId: 'noPhysicalDelete' }],
    },
    {
      name: 'db の別名 import の delete もエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: "import { db as client } from '../../db/client.js'; client.delete(invoices);",
      errors: [{ messageId: 'noPhysicalDelete' }],
    },
    {
      name: 'JSX のあるファイルで React から得た値を通しても見逃さない',
      filename: '/repo/apps/web/src/features/invoices/InvoicePage.tsx',
      code: "import React from 'react'; const db = React.useContext(DbContext); db.execute('DELETE FROM invoices'); export const View = () => <i />;",
      errors: [{ messageId: 'noRawSqlDelete' }],
    },
  ],
});

describe('no-physical-delete のエラーメッセージ', () => {
  it('物理削除のメッセージは代替 API の scopedRepo.softDelete() を案内する', () => {
    expect(noPhysicalDeleteRule.meta.messages.noPhysicalDelete).toContain(
      'scopedRepo.softDelete()',
    );
  });

  it('SQL 物理削除のメッセージは TRUNCATE も禁止対象として示し代替 API を案内する', () => {
    expect(noPhysicalDeleteRule.meta.messages.noRawSqlDelete).toContain('TRUNCATE');
    expect(noPhysicalDeleteRule.meta.messages.noRawSqlDelete).toContain('scopedRepo.softDelete()');
  });
});
