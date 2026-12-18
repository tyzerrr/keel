import tsParser from '@typescript-eslint/parser';
import { RuleTester } from '@typescript-eslint/rule-tester';
import { afterAll, describe, it } from 'vitest';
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
  ],
});
