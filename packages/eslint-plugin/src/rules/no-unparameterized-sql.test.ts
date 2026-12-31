import { describe, expect, it } from 'vitest';
import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { noUnparameterizedSqlRule } from './no-unparameterized-sql.ts';

const ruleTester = newRuleTester();

const APP_FILE = '/repo/apps/api/src/adapter/infrastructure/db/invoice-repository.ts';
const QA_FILE = '/repo/apps/api/src/__qa/reset.ts';

const SQL_IMPORT = "import { sql } from 'drizzle-orm';";

ruleTester.run('no-unparameterized-sql', noUnparameterizedSqlRule, {
  valid: [
    ...newBypassSnippets({
      target: 'sql',
      prelude: "import { sql } from 'other-sql';",
      use: (x) => `${x}.raw(text);`,
      filename: APP_FILE,
      covers: ['wrapper', 'branch', 'await', 'alias', 'cycle', 'container'],
    }),
    ...newBypassSnippets({
      target: 'runner.execute',
      args: "'build'",
      use: (call) => `${call};`,
      filename: APP_FILE,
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
    {
      name: 'sql タグで組み立てた SQL を束縛した execute は許可される',
      filename: APP_FILE,
      code: `${SQL_IMPORT} const run = db.execute.bind(db, sql\`SELECT 1\`); await run();`,
    },
    {
      name: 'スプレッドで写した後に raw を差し替えたオブジェクトや、別のメソッドを raw と名付けたオブジェクトは許可される',
      filename: APP_FILE,
      code: `${SQL_IMPORT} const safe = { ...sql, raw: safeFn }; safe.raw(text); const named = { raw: sql.identifier }; named.raw(name); const { raw } = { ...sql, raw: safeFn };`,
    },
    ...newBypassSnippets({
      target: 'sql',
      prelude: SQL_IMPORT,
      use: (x) => `db.execute(${x}\`SELECT 1\`);`,
      filename: APP_FILE,
      covers: ['wrapper', 'branch', 'alias', 'container'],
    }),
    {
      name: 'js のテストファイルも対象外',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/invoice-repository.test.js',
      code: "await db.execute('SELECT 1');",
    },
    {
      name: 'sql タグ付きテンプレートでパラメータをバインドした execute は許可される',
      filename: APP_FILE,
      code: "import { sql } from 'drizzle-orm'; await db.execute(sql`SELECT * FROM invoices WHERE id = ${id}`);",
    },
    {
      name: '別名 import した sql タグ付きテンプレートは許可される',
      filename: APP_FILE,
      code: "import { sql as q } from 'drizzle-orm'; await tx.execute(q`DELETE FROM sessions WHERE id = ${id}`);",
    },
    {
      name: 'クエリオブジェクト変数を execute に渡すのは許可される',
      filename: APP_FILE,
      code: 'await ctx.db.execute(query);',
    },
    {
      name: 'db ハンドル以外の execute に文字列を渡すのは許可される',
      filename: APP_FILE,
      code: "await command.execute('build'); await runner.execute(`job-${id}`);",
    },
    {
      name: 'String.raw や builder.raw は対象外',
      filename: APP_FILE,
      code: "const text = String.raw`C:\\path`; builder.raw('x'); const { raw } = String;",
    },
    {
      name: 'drizzle-orm 以外の sql.raw は対象外',
      filename: APP_FILE,
      code: "import { sql } from 'other-sql'; sql.raw('SELECT 1'); const { raw } = sql;",
    },
    {
      name: 'drizzle-orm の名前空間から sql.identifier などを使うのは許可される',
      filename: APP_FILE,
      code: "import * as orm from 'drizzle-orm'; const column = orm.sql.identifier(name); const q = orm.sql`SELECT ${column}`;",
    },
    {
      name: '__qa 配下の単一の TRUNCATE TABLE 文の sql.raw は許可される',
      filename: QA_FILE,
      code: "import { sql } from 'drizzle-orm'; await db.execute(sql.raw('TRUNCATE TABLE invoices RESTART IDENTITY CASCADE')); await db.execute(sql.raw(`TRUNCATE TABLE invoices, users`)); await db.execute(sql.raw('  truncate table invoices'));",
    },
    {
      name: '__qa 配下で sql.join と sql.identifier による動的なテーブル一覧の TRUNCATE は許可される',
      filename: QA_FILE,
      code: "import { sql } from 'drizzle-orm'; await db.execute(sql`TRUNCATE TABLE ${sql.join(tables.map((t) => sql.identifier(t)), sql`, `)} RESTART IDENTITY CASCADE`);",
    },
    {
      name: 'const に sql タグ付きテンプレートを入れて execute に渡すのは許可される',
      filename: APP_FILE,
      code: "import { sql } from 'drizzle-orm'; const q = sql`SELECT * FROM invoices WHERE id = ${id}`; await db.execute(q);",
    },
    {
      name: 'let で宣言した文字列変数を execute に渡すのは 1 ホップ解決の対象外',
      filename: APP_FILE,
      code: "let q = 'SELECT 1'; q = next; await db.execute(q);",
    },
    {
      name: 'drizzle-orm に前方一致するだけの別パッケージの sql.raw は対象外',
      filename: APP_FILE,
      code: "import { sql } from 'drizzle-orm-extra'; sql.raw('SELECT 1');",
    },
    {
      name: 'テストファイルは対象外',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/invoice-repository.test.ts',
      code: "import { sql } from 'drizzle-orm'; await db.execute('SELECT 1'); sql.raw('DROP TABLE x');",
    },
    {
      name: 'let で宣言した変数経由の execute は 1 ホップ別名として扱わない',
      filename: APP_FILE,
      code: "let conn = db; conn = other; await conn.execute('SELECT 1');",
    },
  ],
  invalid: [
    ...newBypassCases({
      target: 'sql',
      prelude: SQL_IMPORT,
      use: (x) => `${x}.raw(text);`,
      filename: APP_FILE,
      covers: ['wrapper', 'branch', 'await', 'alias', 'cycle', 'container'],
      errors: [{ messageId: 'noSqlRaw' }],
    }),
    {
      name: 'スプレッドで写した sql の raw の呼び出しと分割代入もエラーになる',
      filename: APP_FILE,
      code: `${SQL_IMPORT} const copy = { ...sql }; copy.raw(text); ({ ...sql }).raw(text); const { raw } = { ...sql }; const { raw: aliased = fallback } = copy;`,
      errors: [
        { messageId: 'noSqlRaw' },
        { messageId: 'noSqlRaw' },
        { messageId: 'noUnboundSqlRaw' },
        { messageId: 'noUnboundSqlRaw' },
      ],
    },
    {
      name: '生 SQL を束縛した execute は、変数や分岐へ退避しても渡してもエラーになる',
      filename: APP_FILE,
      code: "const run = db.execute.bind(db, `SELECT * FROM invoices WHERE id = ${id}`); await run(); (enabled ? db.execute.bind(db, 'SELECT 1') : fallback)(); retry(db.execute.bind(db, 'SELECT 1'));",
      errors: [
        { messageId: 'noRawExecuteString' },
        { messageId: 'noRawExecuteString' },
        { messageId: 'noRawExecuteString' },
      ],
    },
    ...newBypassCases({
      target: 'orm.sql',
      prelude: "import * as orm from 'drizzle-orm';",
      use: (x) => `${x}.raw(text);`,
      filename: APP_FILE,
      covers: ['wrapper', 'branch', 'await', 'alias', 'member', 'container'],
      errors: [{ messageId: 'noSqlRaw' }],
    }),
    ...newBypassCases({
      target: 'sql.raw',
      args: 'text',
      prelude: SQL_IMPORT,
      use: (call) => `${call};`,
      filename: APP_FILE,
      covers: ['wrapper', 'member'],
      except: ['destructured', 'destructuredLiteralKey', 'destructuredDefault'],
      errors: [{ messageId: 'noSqlRaw' }],
    }),
    ...newBypassCases({
      target: 'sql.raw',
      args: 'text',
      prelude: SQL_IMPORT,
      use: (call) => `${call};`,
      filename: APP_FILE,
      covers: ['alias', 'container', 'invocation'],
      except: ['optionalCall'],
      errors: [{ messageId: 'noUnboundSqlRaw' }],
    }),
    ...newBypassCases({
      target: 'sql',
      prelude: SQL_IMPORT,
      use: (x) => `const { raw } = ${x};`,
      filename: APP_FILE,
      covers: ['wrapper', 'branch', 'alias', 'container'],
      errors: [{ messageId: 'noUnboundSqlRaw' }],
    }),
    ...newBypassCases({
      target: 'db.execute',
      args: "'SELECT 1'",
      use: (call) => `${call};`,
      filename: APP_FILE,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container', 'invocation', 'receiver'],
      except: ['reassignedAlias'],
      errors: [{ messageId: 'noRawExecuteString' }],
    }),
    ...newBypassCases({
      target: 'deps.db',
      args: 'ctx',
      use: (call) => `${call}.execute('SELECT 1');`,
      filename: APP_FILE,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container', 'invocation', 'receiver'],
      except: ['reassignedAlias'],
      errors: [{ messageId: 'noRawExecuteString' }],
    }),
    ...newBypassCases({
      target: '`SELECT ${id}`',
      use: (x) => `db.execute(${x});`,
      filename: APP_FILE,
      covers: ['wrapper', 'branch', 'alias', 'container'],
      except: ['reassignedAlias'],
      errors: [{ messageId: 'noRawExecuteString' }],
    }),
    {
      name: 'オブジェクトに入れた sql と残余プロパティ経由の raw もエラーになる',
      filename: APP_FILE,
      code: `${SQL_IMPORT} const o = { sql }; o.sql.raw(x); const { join, ...rest } = sql;`,
      errors: [{ messageId: 'noSqlRaw' }, { messageId: 'noUnboundSqlRaw' }],
    },
    {
      name: 'db.execute に文字列リテラルを渡すとエラーになる',
      filename: APP_FILE,
      code: "await db.execute('SELECT * FROM invoices');",
      errors: [{ messageId: 'noRawExecuteString' }],
    },
    {
      name: 'tx.execute にテンプレートリテラルを渡すとエラーになる',
      filename: APP_FILE,
      code: 'await tx.execute(`SELECT * FROM invoices WHERE id = ${id}`);',
      errors: [{ messageId: 'noRawExecuteString' }],
    },
    {
      name: '文字列連結を渡すとエラーになる',
      filename: APP_FILE,
      code: "await trx.execute('SELECT * FROM invoices WHERE id = ' + id);",
      errors: [{ messageId: 'noRawExecuteString' }],
    },
    {
      name: 'database / drizzle ハンドルやブラケット記法でもエラーになる',
      filename: APP_FILE,
      code: "await database.execute('SELECT 1'); await drizzle['execute']('SELECT 1');",
      errors: [{ messageId: 'noRawExecuteString' }, { messageId: 'noRawExecuteString' }],
    },
    {
      name: 'ctx.db / deps.tx / app.database のようなプロパティ経由でもエラーになる',
      filename: APP_FILE,
      code: "await ctx.db.execute('SELECT 1'); await deps.tx?.execute(`DELETE FROM x`); await app.database.execute('SELECT 1');",
      errors: [
        { messageId: 'noRawExecuteString' },
        { messageId: 'noRawExecuteString' },
        { messageId: 'noRawExecuteString' },
      ],
    },
    {
      name: 'const 別名の db ハンドルでもエラーになる',
      filename: APP_FILE,
      code: "const conn = ctx.db; await conn.execute('SELECT 1');",
      errors: [{ messageId: 'noRawExecuteString' }],
    },
    {
      name: 'const 変数に入れたテンプレートリテラルを db.execute に渡すとエラーになる',
      filename: APP_FILE,
      code: 'const q = `SELECT * FROM invoices WHERE id = ${id}`; await db.execute(q);',
      errors: [{ messageId: 'noRawExecuteString' }],
    },
    {
      name: 'const 変数に入れた文字列リテラルや連結を tx.execute に渡すとエラーになる',
      filename: APP_FILE,
      code: "const q = 'SELECT 1'; await tx.execute(q); const r = ('SELECT * FROM x WHERE id = ' + id) satisfies string; await tx.execute(r);",
      errors: [{ messageId: 'noRawExecuteString' }, { messageId: 'noRawExecuteString' }],
    },
    {
      name: 'drizzle-orm/sql/sql サブパスから import した sql.raw はエラーになる',
      filename: APP_FILE,
      code: "import { sql } from 'drizzle-orm/sql/sql'; sql.raw(text);",
      errors: [{ messageId: 'noSqlRaw' }],
    },
    {
      name: '__qa 配下でも TRUNCATE TABLE に埋め込み式を含むとエラーになる',
      filename: QA_FILE,
      code: "import { sql } from 'drizzle-orm'; await db.execute(sql.raw(`TRUNCATE TABLE ${tables.join(', ')} RESTART IDENTITY CASCADE`)); sql.raw(`TRUNCATE TABLE ${c.req.query('table')}`);",
      errors: [{ messageId: 'noSqlRaw' }, { messageId: 'noSqlRaw' }],
    },
    {
      name: 'drizzle-orm の sql.raw 呼び出しはエラーになる',
      filename: APP_FILE,
      code: "import { sql } from 'drizzle-orm'; await db.execute(sql.raw(`SELECT * FROM ${table}`));",
      errors: [{ messageId: 'noSqlRaw' }],
    },
    {
      name: '別名 import した sql の raw 呼び出しはエラーになる',
      filename: APP_FILE,
      code: "import { sql as q } from 'drizzle-orm'; q.raw(text);",
      errors: [{ messageId: 'noSqlRaw' }],
    },
    {
      name: '名前空間 import のブラケット記法でもエラーになる',
      filename: APP_FILE,
      code: "import * as orm from 'drizzle-orm'; orm.sql['raw'](text); orm['sql'].raw(text);",
      errors: [{ messageId: 'noSqlRaw' }, { messageId: 'noSqlRaw' }],
    },
    {
      name: 'sql から raw を分割代入するとエラーになる',
      filename: APP_FILE,
      code: "import { sql } from 'drizzle-orm'; const { raw } = sql; raw(text);",
      errors: [{ messageId: 'noUnboundSqlRaw' }],
    },
    {
      name: 'sql.raw を変数に代入するとエラーになる',
      filename: APP_FILE,
      code: "import { sql } from 'drizzle-orm'; const r = sql.raw; r(text);",
      errors: [{ messageId: 'noUnboundSqlRaw' }],
    },
    {
      name: 'sql の別名や名前空間からの分割代入経由でもエラーになる',
      filename: APP_FILE,
      code: "import * as orm from 'drizzle-orm'; const s = orm.sql; s.raw(a); const { sql: t } = orm; t.raw(b);",
      errors: [{ messageId: 'noSqlRaw' }, { messageId: 'noSqlRaw' }],
    },
    {
      name: 'sql への動的キーアクセスはエラーになる',
      filename: APP_FILE,
      code: "import { sql } from 'drizzle-orm'; sql[method](text);",
      errors: [{ messageId: 'noUnboundSqlRaw' }],
    },
    {
      name: '__qa 以外での TRUNCATE TABLE の sql.raw はエラーになる',
      filename: APP_FILE,
      code: "import { sql } from 'drizzle-orm'; sql.raw('TRUNCATE TABLE invoices');",
      errors: [{ messageId: 'noSqlRaw' }],
    },
    {
      name: '__qa 配下でもセミコロンで複数文をつなぐとエラーになる',
      filename: QA_FILE,
      code: "import { sql } from 'drizzle-orm'; sql.raw(`TRUNCATE TABLE ${t}; DROP TABLE users`);",
      errors: [{ messageId: 'noSqlRaw' }],
    },
    {
      name: '__qa 配下でも DML キーワードを含むとエラーになる',
      filename: QA_FILE,
      code: "import { sql } from 'drizzle-orm'; sql.raw(`TRUNCATE TABLE ${t} WITH x`); sql.raw('TRUNCATE TABLE (SELECT 1)');",
      errors: [{ messageId: 'noSqlRaw' }, { messageId: 'noSqlRaw' }],
    },
    {
      name: '__qa 配下でも TRUNCATE TABLE 以外で始まるとエラーになる',
      filename: QA_FILE,
      code: "import { sql } from 'drizzle-orm'; sql.raw(`DROP TABLE ${t}`); sql.raw(statement);",
      errors: [{ messageId: 'noSqlRaw' }, { messageId: 'noSqlRaw' }],
    },
    {
      name: 'JSX のあるファイルで React から得た値を通しても見逃さない',
      filename: '/repo/apps/web/src/features/invoices/InvoicePage.tsx',
      code: "import React from 'react'; const db = React.useContext(DbContext); db.execute('SELECT 1'); export const View = () => <i />;",
      errors: [{ messageId: 'noRawExecuteString' }],
    },
  ],
});

describe('no-unparameterized-sql のエラーメッセージ', () => {
  it.each([['noRawExecuteString'], ['noSqlRaw'], ['noUnboundSqlRaw']])(
    '%s は sql タグ付きテンプレートでのバインドを案内する',
    (messageId) => {
      const messages: Readonly<Record<string, string>> = noUnparameterizedSqlRule.meta.messages;
      expect(messages[messageId]).toContain('sql`... ${value} ...`');
    },
  );
});
