import tsParser from '@typescript-eslint/parser';
import { RuleTester } from '@typescript-eslint/rule-tester';
import { afterAll, describe, it } from 'vitest';
import { requireIdempotencyUniqueIndexRule } from './require-idempotency-unique-index.ts';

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

ruleTester.run('require-idempotency-unique-index', requireIdempotencyUniqueIndexRule, {
  valid: [
    {
      name: 'keelIdempotencyColumns と正しい部分ユニークインデックスがあるテーブルは許可される',
      filename: 'apps/api/src/adapter/infrastructure/db/schema.ts',
      code: "import { keelBaseColumns, keelIdempotencyColumns } from '@keel/runtime/table'; import { isNull } from 'drizzle-orm'; import { pgTable, uniqueIndex } from 'drizzle-orm/pg-core'; export const idempotencyKeysTable = pgTable('idempotency_keys', { ...keelBaseColumns(), ...keelIdempotencyColumns() }, (t) => [uniqueIndex('idempotency_keys_active_unique_idx').on(t.tenantId, t.idempotencyScope, t.idempotencyKey).where(isNull(t.deletedAt))]);",
    },
    {
      name: 'keelIdempotencyColumns を展開しない通常テーブルは対象外',
      filename: 'apps/api/src/adapter/infrastructure/db/schema.ts',
      code: "import { keelBaseColumns } from '@keel/runtime/table'; import { pgTable, text } from 'drizzle-orm/pg-core'; export const clientsTable = pgTable('clients', { ...keelBaseColumns(), companyName: text('company_name').notNull() });",
    },
    {
      name: 'ブロック本体・分割代入・別名 import でも正しい定義は許可される',
      filename: 'apps/api/src/adapter/infrastructure/db/schema.ts',
      code: "import { keelIdempotencyColumns as idemCols } from '@keel/runtime'; import { isNull as isColNull } from 'drizzle-orm'; import * as pg from 'drizzle-orm/pg-core'; export const t = pg.pgTable('idempotency_keys', { ...idemCols() }, ({ tenantId, idempotencyScope, idempotencyKey, deletedAt }) => { return [pg.uniqueIndex('idx').on(tenantId, idempotencyScope, idempotencyKey).where(isColNull(deletedAt))]; });",
    },
    {
      name: 'db/schema.ts 以外のファイルは対象外',
      filename: 'apps/api/src/adapter/infrastructure/db/other.ts',
      code: "import { keelIdempotencyColumns } from '@keel/runtime/table'; import { pgTable } from 'drizzle-orm/pg-core'; export const idempotencyKeysTable = pgTable('idempotency_keys', { ...keelIdempotencyColumns() });",
    },
    {
      name: '複数インデックス・pgSchema().table・pgTableCreator・カラムコールバックの正常定義は許可される',
      filename: 'apps/api/src/adapter/infrastructure/db/schema.ts',
      code: "import { keelBaseColumns, keelIdempotencyColumns } from '@keel/runtime/table'; import { isNull } from 'drizzle-orm'; import { index, pgSchema, pgTable, pgTableCreator, uniqueIndex } from 'drizzle-orm/pg-core'; const appSchema = pgSchema('app'); const createTable = pgTableCreator((n) => n); export const a = pgTable('a', () => ({ ...keelBaseColumns(), ...keelIdempotencyColumns() }), (t) => [index('a_tenant_idx').on(t.tenantId), uniqueIndex('a_active_idx').on(t.tenantId, t.idempotencyScope, t.idempotencyKey).where(isNull(t.deletedAt))]); export const b = appSchema.table('b', { ...keelBaseColumns(), ...keelIdempotencyColumns() }, (t) => [uniqueIndex('b_active_idx').on(t.tenantId, t.idempotencyScope, t.idempotencyKey).where(isNull(t.deletedAt))]); export const c = createTable('c', { ...keelBaseColumns(), ...keelIdempotencyColumns() }, (t) => [uniqueIndex('c_active_idx').on(t.tenantId, t.idempotencyScope, t.idempotencyKey).where(isNull(t.deletedAt))]);",
    },
  ],
  invalid: [
    {
      name: 'extraConfig が欠落しているとエラーになる',
      filename: 'apps/api/src/adapter/infrastructure/db/schema.ts',
      code: "import { keelBaseColumns, keelIdempotencyColumns } from '@keel/runtime/table'; import { pgTable } from 'drizzle-orm/pg-core'; export const idempotencyKeysTable = pgTable('idempotency_keys', { ...keelBaseColumns(), ...keelIdempotencyColumns() });",
      errors: [{ messageId: 'missingIdempotencyUniqueIndex' }],
    },
    {
      name: '.where(isNull(t.deletedAt)) が欠落しているとエラーになる',
      filename: 'apps/api/src/adapter/infrastructure/db/schema.ts',
      code: "import { keelBaseColumns, keelIdempotencyColumns } from '@keel/runtime/table'; import { pgTable, uniqueIndex } from 'drizzle-orm/pg-core'; export const idempotencyKeysTable = pgTable('idempotency_keys', { ...keelBaseColumns(), ...keelIdempotencyColumns() }, (t) => [uniqueIndex('idempotency_keys_unique_idx').on(t.tenantId, t.idempotencyScope, t.idempotencyKey)]);",
      errors: [{ messageId: 'missingIdempotencyUniqueIndex' }],
    },
    {
      name: 'index() を uniqueIndex() の代わりに使うとエラーになる',
      filename: 'apps/api/src/adapter/infrastructure/db/schema.ts',
      code: "import { keelBaseColumns, keelIdempotencyColumns } from '@keel/runtime/table'; import { isNull } from 'drizzle-orm'; import { index, pgTable } from 'drizzle-orm/pg-core'; export const idempotencyKeysTable = pgTable('idempotency_keys', { ...keelBaseColumns(), ...keelIdempotencyColumns() }, (t) => [index('idempotency_keys_idx').on(t.tenantId, t.idempotencyScope, t.idempotencyKey).where(isNull(t.deletedAt))]);",
      errors: [{ messageId: 'missingIdempotencyUniqueIndex' }],
    },
    {
      name: '列が不足・順序違いだとエラーになる',
      filename: 'apps/api/src/adapter/infrastructure/db/schema.ts',
      code: "import { keelBaseColumns, keelIdempotencyColumns } from '@keel/runtime/table'; import { isNull } from 'drizzle-orm'; import { pgTable, uniqueIndex } from 'drizzle-orm/pg-core'; export const a = pgTable('a', { ...keelBaseColumns(), ...keelIdempotencyColumns() }, (t) => [uniqueIndex('a_idx').on(t.idempotencyScope, t.idempotencyKey).where(isNull(t.deletedAt))]); export const b = pgTable('b', { ...keelBaseColumns(), ...keelIdempotencyColumns() }, (t) => [uniqueIndex('b_idx').on(t.idempotencyScope, t.tenantId, t.idempotencyKey).where(isNull(t.deletedAt))]);",
      errors: [
        { messageId: 'missingIdempotencyUniqueIndex' },
        { messageId: 'missingIdempotencyUniqueIndex' },
      ],
    },
    {
      name: 'const 変数展開・名前空間 import・外部ヘルパー extraConfig・間接 .call はエラーになる',
      filename: 'apps/api/src/adapter/infrastructure/db/schema.ts',
      code: "import * as rt from '@keel/runtime/table'; import { pgTable } from 'drizzle-orm/pg-core'; const cols = rt.keelIdempotencyColumns(); export const a = pgTable('a', { ...cols }, buildIndexes); export const b = rt.keelIdempotencyColumns.call(rt);",
      errors: [
        { messageId: 'missingIdempotencyUniqueIndex' },
        { messageId: 'missingIdempotencyUniqueIndex' },
      ],
    },
    {
      name: '別モジュール由来の偽 uniqueIndex / isNull は許可されない',
      filename: 'apps/api/src/adapter/infrastructure/db/schema.ts',
      code: "import { keelIdempotencyColumns } from '@keel/runtime/table'; import { isNull } from './fake-orm'; import { pgTable } from 'drizzle-orm/pg-core'; import { uniqueIndex } from './fake-pg'; export const a = pgTable('a', { ...keelIdempotencyColumns() }, (t) => [uniqueIndex('a_idx').on(t.tenantId, t.idempotencyScope, t.idempotencyKey).where(isNull(t.deletedAt))]);",
      errors: [{ messageId: 'missingIdempotencyUniqueIndex' }],
    },
    {
      name: '空分割代入＋外部 alias およびネスト分割代入の誤一致は許可されない',
      filename: 'apps/api/src/adapter/infrastructure/db/schema.ts',
      code: "import { keelIdempotencyColumns } from '@keel/runtime/table'; import { isNull } from 'drizzle-orm'; import { pgTable, uniqueIndex } from 'drizzle-orm/pg-core'; export const a = pgTable('a', { ...keelIdempotencyColumns() }, ({}) => { const alias = globalThis; return [uniqueIndex('a_idx').on(alias.tenantId, alias.idempotencyScope, alias.idempotencyKey).where(isNull(alias.deletedAt))]; }); export const b = pgTable('b', { ...keelIdempotencyColumns() }, ({ nested: { tenantId, idempotencyScope, idempotencyKey, deletedAt } }) => [uniqueIndex('b_idx').on(tenantId, idempotencyScope, idempotencyKey).where(isNull(deletedAt))]);",
      errors: [
        { messageId: 'missingIdempotencyUniqueIndex' },
        { messageId: 'missingIdempotencyUniqueIndex' },
      ],
    },
    {
      name: 'ブロック本体 extraConfig の早期 return [] は許可されない',
      filename: 'apps/api/src/adapter/infrastructure/db/schema.ts',
      code: "import { keelIdempotencyColumns } from '@keel/runtime/table'; import { isNull } from 'drizzle-orm'; import { pgTable, uniqueIndex } from 'drizzle-orm/pg-core'; export const a = pgTable('a', { ...keelIdempotencyColumns() }, (t) => { if (skip) { return []; } return [uniqueIndex('a_idx').on(t.tenantId, t.idempotencyScope, t.idempotencyKey).where(isNull(t.deletedAt))]; });",
      errors: [{ messageId: 'missingIdempotencyUniqueIndex' }],
    },
    {
      name: 'Object.assign・ラッパー関数・三項演算子経由の keelIdempotencyColumns() 展開はエラーになる',
      filename: 'apps/api/src/adapter/infrastructure/db/schema.ts',
      code: "import { keelBaseColumns, keelIdempotencyColumns } from '@keel/runtime/table'; import { pgTable } from 'drizzle-orm/pg-core'; export const a = pgTable('a', { ...keelBaseColumns(), ...Object.assign({}, keelIdempotencyColumns()) }); const makeCols = () => keelIdempotencyColumns(); export const b = pgTable('b', { ...keelBaseColumns(), ...makeCols() }); export const c = pgTable('c', { ...keelBaseColumns(), ...(flag ? keelIdempotencyColumns() : {}) });",
      errors: [
        { messageId: 'missingIdempotencyUniqueIndex' },
        { messageId: 'missingIdempotencyUniqueIndex' },
        { messageId: 'missingIdempotencyUniqueIndex' },
      ],
    },
    {
      name: '誤った where 述語・旧オブジェクト形式 extraConfig・各テーブル生成経路の欠落はエラーになる',
      filename: 'apps/api/src/adapter/infrastructure/db/schema.ts',
      code: "import { keelIdempotencyColumns } from '@keel/runtime/table'; import { isNotNull, isNull } from 'drizzle-orm'; import { pgSchema, pgTable, pgTableCreator, uniqueIndex } from 'drizzle-orm/pg-core'; const appSchema = pgSchema('app'); const createTable = pgTableCreator((n) => n); export const a = pgTable('a', { ...keelIdempotencyColumns() }, (t) => [uniqueIndex('a_idx').on(t.tenantId, t.idempotencyScope, t.idempotencyKey).where(isNull(t.id))]); export const b = pgTable('b', { ...keelIdempotencyColumns() }, (t) => [uniqueIndex('b_idx').on(t.tenantId, t.idempotencyScope, t.idempotencyKey).where(isNotNull(t.deletedAt))]); export const c = pgTable('c', { ...keelIdempotencyColumns() }, (t) => ({ idx: uniqueIndex('c_idx').on(t.tenantId, t.idempotencyScope, t.idempotencyKey).where(isNull(t.deletedAt)) })); export const d = appSchema.table('d', { ...keelIdempotencyColumns() }); export const e = createTable('e', { ...keelIdempotencyColumns() }); export const f = pgTable('f', () => ({ ...keelIdempotencyColumns() }));",
      errors: [
        { messageId: 'missingIdempotencyUniqueIndex' },
        { messageId: 'missingIdempotencyUniqueIndex' },
        { messageId: 'missingIdempotencyUniqueIndex' },
        { messageId: 'missingIdempotencyUniqueIndex' },
        { messageId: 'missingIdempotencyUniqueIndex' },
        { messageId: 'missingIdempotencyUniqueIndex' },
      ],
    },
  ],
});
