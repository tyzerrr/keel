import tsParser from '@typescript-eslint/parser';
import { RuleTester } from '@typescript-eslint/rule-tester';
import { afterAll, describe, it } from 'vitest';
import { noRawDbRule } from './no-raw-db.js';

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

ruleTester.run('no-raw-db', noRawDbRule, {
  valid: [
    {
      name: 'createScopedRepo 経由のアクセスは許可される',
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: "import { createScopedRepo } from '@keel/runtime'; const repo = createScopedRepo(ctx); repo.insert(data);",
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
  ],
  invalid: [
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
      errors: [{ messageId: 'noRawDbImport' }, { messageId: 'noRawDbCall', data: { method: 'select' } }],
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
      options: [{ allow: ['index.ts'] }],
      code: "import { db } from './db/client.js';",
      errors: [{ messageId: 'noRawDbImport' }],
    },
  ],
});
