import tsParser from '@typescript-eslint/parser';
import { RuleTester } from '@typescript-eslint/rule-tester';
import { afterAll, describe, expect, it } from 'vitest';
import { noPhysicalDeleteRule } from './no-physical-delete.js';

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tsParser,
    ecmaVersion: 2023,
    sourceType: 'module',
  },
});

ruleTester.run('no-physical-delete', noPhysicalDeleteRule, {
  valid: [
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
      errors: [
        { messageId: 'noRawSqlDelete' },
      ],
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
      errors: [
        { messageId: 'noPhysicalDelete' },
      ],
    },
    {
      name: 'features 配下の seed.ts は除外されない',
      filename: '/repo/apps/api/src/features/invoice/seed.ts',
      code: 'db.delete(invoices);',
      errors: [
        { messageId: 'noPhysicalDelete' },
      ],
    },
    {
      name: 'routes 配下の seeds.ts は除外されない',
      filename: '/repo/apps/api/src/routes/seeds.ts',
      code: 'db.delete(invoices);',
      errors: [
        { messageId: 'noPhysicalDelete' },
      ],
    },
    {
      name: 'seed-cleanup.ts のような seed 接頭辞ファイルは除外されない',
      filename: '/repo/apps/api/src/seed-cleanup.ts',
      code: 'db.delete(invoices);',
      errors: [
        { messageId: 'noPhysicalDelete' },
      ],
    },
    {
      name: 'ブラケット記法 db["delete"] による物理削除もエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: "db['delete'](invoices);",
      errors: [
        { messageId: 'noPhysicalDelete' },
      ],
    },
    {
      name: '式を埋め込んだテンプレートリテラルの sql.raw もエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: "sql.raw(`DELETE FROM invoices WHERE id = '${id}'`);",
      errors: [
        { messageId: 'noRawSqlDelete' },
      ],
    },
    {
      name: '文字列連結の sql.raw もエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: "sql.raw('DELETE FROM ' + table);",
      errors: [
        { messageId: 'noRawSqlDelete' },
      ],
    },
    {
      name: 'sql の別名 import によるタグもエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: "import { sql as s } from 'drizzle-orm'; s`DELETE FROM invoices`;",
      errors: [
        { messageId: 'noRawSqlDelete' },
      ],
    },
    {
      name: 'sql の別名 import による raw もエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: "import { sql as s } from 'drizzle-orm'; s.raw('DELETE FROM invoices');",
      errors: [
        { messageId: 'noRawSqlDelete' },
      ],
    },
    {
      name: 'drizzle-orm の名前空間 import による sql タグもエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: "import * as orm from 'drizzle-orm'; orm.sql`DELETE FROM invoices`;",
      errors: [
        { messageId: 'noRawSqlDelete' },
      ],
    },
    {
      name: 'TRUNCATE を含む sql テンプレートもエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: 'sql`TRUNCATE TABLE invoices`;',
      errors: [
        { messageId: 'noRawSqlDelete' },
      ],
    },
    {
      name: 'db.execute に DELETE FROM を渡す呼び出しもエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: "db.execute('DELETE FROM invoices');",
      errors: [
        { messageId: 'noRawSqlDelete' },
      ],
    },
    {
      name: 'db.with(cte).delete もエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: 'db.with(cte).delete(invoices);',
      errors: [
        { messageId: 'noPhysicalDelete' },
      ],
    },
    {
      name: 'transaction コールバックの任意名引数の delete もエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: 'db.transaction(async (t) => t.delete(invoices));',
      errors: [
        { messageId: 'noPhysicalDelete' },
      ],
    },
    {
      name: 'ctx.db を代入した変数の delete もエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: 'const conn = ctx.db; conn.delete(invoices);',
      errors: [
        { messageId: 'noPhysicalDelete' },
      ],
    },
    {
      name: 'ctx から分割代入した db 別名の delete もエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: 'const { db: conn } = ctx; conn.delete(invoices);',
      errors: [
        { messageId: 'noPhysicalDelete' },
      ],
    },
    {
      name: 'db の別名 import の delete もエラーになる',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: "import { db as client } from '../../db/client.js'; client.delete(invoices);",
      errors: [
        { messageId: 'noPhysicalDelete' },
      ],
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
    expect(noPhysicalDeleteRule.meta.messages.noRawSqlDelete).toContain(
      'scopedRepo.softDelete()',
    );
  });
});
