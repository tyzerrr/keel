import tsParser from '@typescript-eslint/parser';
import { RuleTester } from '@typescript-eslint/rule-tester';
import { afterAll, describe, expect, it } from 'vitest';
import { requireKeelBaseColumnsRule } from './require-keel-base-columns.ts';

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

const filename = '/repo/apps/api/src/adapter/infrastructure/db/schema.ts';

const pgCore = "import { pgTable, text, uuid } from 'drizzle-orm/pg-core';";

const keelTable = "import { keelBaseColumns } from '@keel/runtime/table';";

const imports = `${pgCore} ${keelTable}`;

ruleTester.run('require-keel-base-columns', requireKeelBaseColumnsRule, {
  valid: [
    {
      name: 'テーブル名を渡した keelBaseColumns() の展開も許可される',
      filename,
      code: `${pgCore} ${keelTable} export const invoices = pgTable('invoices', { ...keelBaseColumns('invoices'), title: text('title').notNull() });`,
    },
    {
      name: '@keel/runtime/table の keelBaseColumns() を展開した pgTable は許可される',
      filename,
      code: `${imports} export const invoices = pgTable('invoices', { ...keelBaseColumns(), title: text('title').notNull() });`,
    },
    {
      name: '@keel/runtime から import した keelBaseColumns() も許可される',
      filename,
      code: `${pgCore} import { keelBaseColumns } from '@keel/runtime'; export const invoices = pgTable('invoices', { ...keelBaseColumns(), title: text('title') });`,
    },
    {
      name: '別名 import した keelBaseColumns も許可される',
      filename,
      code: `${pgCore} import { keelBaseColumns as base } from '@keel/runtime/table'; export const invoices = pgTable('invoices', { ...base(), title: text('title') });`,
    },
    {
      name: '名前空間 import とブラケット記法の keelBaseColumns も許可される',
      filename,
      code: `${pgCore} import * as runtime from '@keel/runtime'; export const a = pgTable('a', { ...runtime.keelBaseColumns(), title: text('title') }); export const b = pgTable('b', { ...runtime['keelBaseColumns'](), title: text('title') });`,
    },
    {
      name: 'const に 1 度だけ代入した keelBaseColumns() の展開は許可される',
      filename,
      code: `${imports} const base = keelBaseColumns(); export const invoices = pgTable('invoices', { ...base, title: text('title') });`,
    },
    {
      name: '展開が先頭でなくても固有カラムだけなら許可される',
      filename,
      code: `${imports} export const invoices = pgTable('invoices', { title: text('title'), ...keelBaseColumns(), memo: text('memo') });`,
    },
    {
      name: '第 3 引数 (インデックス定義) があっても許可される',
      filename,
      code: `${imports} export const invoices = pgTable('invoices', { ...keelBaseColumns(), title: text('title') }, (table) => [index('title_idx').on(table.title)]);`,
    },
    {
      name: 'satisfies で包んだカラム定義と展開も許可される',
      filename,
      code: `${imports} export const invoices = pgTable('invoices', { ...(keelBaseColumns() satisfies object), title: text('title') } satisfies object);`,
    },
    {
      name: 'カラムビルダーのコールバック形式でも展開していれば許可される',
      filename,
      code: `${imports} export const a = pgTable('a', (t) => ({ ...keelBaseColumns(), title: t.text('title') })); export const b = pgTable('b', (t) => { return { ...keelBaseColumns(), title: t.text('title') }; });`,
    },
    {
      name: '別名・名前空間・ブラケット・分割代入の pgTable も展開していれば許可される',
      filename,
      code: `import { pgTable as table } from 'drizzle-orm/pg-core'; import * as pg from 'drizzle-orm/pg-core'; ${keelTable} const { pgTable: destructured } = pg; export const a = table('a', { ...keelBaseColumns() }); export const b = pg.pgTable('b', { ...keelBaseColumns() }); export const c = pg['pgTable']('c', { ...keelBaseColumns() }); export const d = destructured('d', { ...keelBaseColumns() });`,
    },
    {
      name: 'pgSchema().table と pgTableCreator も展開していれば許可される',
      filename,
      code: `import { pgSchema, pgTableCreator } from 'drizzle-orm/pg-core'; ${keelTable} const billing = pgSchema('billing'); const createTable = pgTableCreator((name) => name); export const a = billing.table('a', { ...keelBaseColumns() }); export const b = createTable('b', { ...keelBaseColumns() });`,
    },
    {
      name: '展開の前に書いた基底カラム名は展開で上書きされるため許可される',
      filename,
      code: `${imports} export const invoices = pgTable('invoices', { id: text('id'), ...keelBaseColumns(), title: text('title') });`,
    },
    {
      name: '基底カラムと名前が似ているだけの固有カラムは許可される',
      filename,
      code: `${imports} export const invoices = pgTable('invoices', { ...keelBaseColumns(), clientId: text('client_id'), issuedAt: text('issued_at'), [dynamicKey]: text('dynamic') });`,
    },
    {
      name: 'drizzle-orm/pg-core 以外から import した pgTable は対象外',
      filename,
      code: "import { pgTable } from './fake-table.ts'; import * as fake from './fake-table.ts'; export const a = pgTable('a', { id: 1 }); export const b = fake.pgTable('b', { id: 1 });",
    },
    {
      name: 'ローカル定義の pgTable は対象外',
      filename,
      code: "const pgTable = (name: string, columns: object) => ({ name, columns }); export const a = pgTable('a', { id: 1 });",
    },
    {
      name: '関数引数として受け取った同名の pgTable は対象外',
      filename,
      code: "export const build = (pgTable: (name: string, columns: object) => object) => pgTable('a', { id: 1 });",
    },
    {
      name: 'drizzle 以外のオブジェクトの table / pgTable メソッドは対象外',
      filename,
      code: `${imports} const registry = { table: (name: string, columns: object) => columns, pgTable: (name: string, columns: object) => columns }; registry.table('a', { id: 1 }); registry.pgTable('a', { id: 1 });`,
    },
    {
      name: 'pgTable を呼び出さない参照や型注釈は対象外',
      filename,
      code: `${imports} export type Table = ReturnType<typeof pgTable>; export const names = { pgTable: 'pgTable' };`,
    },
    {
      name: 'pgTable 以外の drizzle 関数呼び出しは対象外',
      filename,
      code: "import { pgEnum, text } from 'drizzle-orm/pg-core'; export const status = pgEnum('status', ['draft', 'sent']); export const col = text('title');",
    },
    {
      name: 'db/schema.ts 以外のファイルは対象外',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts',
      code: `${pgCore} export const temp = pgTable('temp', { id: uuid('id') });`,
    },
    {
      name: 'db/schema.test.ts は対象外',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/schema.test.ts',
      code: `${pgCore} export const temp = pgTable('temp', { id: uuid('id') });`,
    },
    {
      name: 'db/schema.spec.ts は対象外',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/schema.spec.ts',
      code: `${pgCore} export const temp = pgTable('temp', { id: uuid('id') });`,
    },
    {
      name: 'db ディレクトリ直下でない schema.ts は対象外',
      filename: '/repo/apps/api/src/domain/schema.ts',
      code: `${pgCore} export const temp = pgTable('temp', { id: uuid('id') });`,
    },
    {
      name: 'my-db/schema.ts のように境界が異なるパスは対象外',
      filename: '/repo/apps/api/src/my-db/schema.ts',
      code: `${pgCore} export const temp = pgTable('temp', { id: uuid('id') });`,
    },
  ],
  invalid: [
    {
      name: 'id / tenantId を手書きした pgTable はエラーになる',
      filename,
      code: `${pgCore} export const invoices = pgTable('invoices', { id: uuid('id').primaryKey(), tenantId: text('tenant_id').notNull(), title: text('title') });`,
      errors: [{ messageId: 'missingBaseColumns' }],
    },
    {
      name: '固有カラムだけで基底カラムのない pgTable はエラーになる',
      filename,
      code: `${imports} export const invoices = pgTable('invoices', { title: text('title') });`,
      errors: [{ messageId: 'missingBaseColumns' }],
    },
    {
      name: '相対パス先頭の db/schema.ts でも検出される',
      filename: 'db/schema.ts',
      code: `${pgCore} export const invoices = pgTable('invoices', { title: text('title') });`,
      errors: [{ messageId: 'missingBaseColumns' }],
    },
    {
      name: 'Windows パス区切りの db\\schema.ts でも検出される',
      filename: 'C:\\repo\\apps\\api\\src\\adapter\\infrastructure\\db\\schema.ts',
      code: `${pgCore} export const invoices = pgTable('invoices', { title: text('title') });`,
      errors: [{ messageId: 'missingBaseColumns' }],
    },
    {
      name: 'db/schema.mts と db/schema.cts でも検出される',
      filename: '/repo/apps/api/src/db/schema.mts',
      code: `${pgCore} export const invoices = pgTable('invoices', { title: text('title') });`,
      errors: [{ messageId: 'missingBaseColumns' }],
    },
    {
      name: 'db/schema.cts でも検出される',
      filename: '/repo/apps/api/src/db/schema.cts',
      code: `${pgCore} export const invoices = pgTable('invoices', { title: text('title') });`,
      errors: [{ messageId: 'missingBaseColumns' }],
    },
    {
      name: '別名 import した pgTable でもエラーになる',
      filename,
      code: "import { pgTable as table, text } from 'drizzle-orm/pg-core'; export const invoices = table('invoices', { title: text('title') });",
      errors: [{ messageId: 'missingBaseColumns' }],
    },
    {
      name: '名前空間 import の pgTable でもエラーになる',
      filename,
      code: "import * as pg from 'drizzle-orm/pg-core'; export const invoices = pg.pgTable('invoices', { title: pg.text('title') });",
      errors: [{ messageId: 'missingBaseColumns' }],
    },
    {
      name: 'ブラケット記法の pgTable でもエラーになる',
      filename,
      code: "import * as pg from 'drizzle-orm/pg-core'; export const a = pg['pgTable']('a', { title: pg.text('title') }); export const b = pg[`pgTable`]('b', { title: pg.text('title') });",
      errors: [{ messageId: 'missingBaseColumns' }, { messageId: 'missingBaseColumns' }],
    },
    {
      name: '名前空間から分割代入した pgTable でもエラーになる',
      filename,
      code: "import * as pg from 'drizzle-orm/pg-core'; const { pgTable } = pg; const { pgTable: table } = pg; export const a = pgTable('a', { title: pg.text('title') }); export const b = table('b', { title: pg.text('title') });",
      errors: [{ messageId: 'missingBaseColumns' }, { messageId: 'missingBaseColumns' }],
    },
    {
      name: '変数へ代入した pgTable でもエラーになる',
      filename,
      code: `${pgCore} import * as pg from 'drizzle-orm/pg-core'; const table = pgTable; const again = table; const member = pg.pgTable; export const a = again('a', { title: text('title') }); export const b = member('b', { title: text('title') });`,
      errors: [{ messageId: 'missingBaseColumns' }, { messageId: 'missingBaseColumns' }],
    },
    {
      name: 'サブパスから import した pgTable でもエラーになる',
      filename,
      code: "import { pgTable } from 'drizzle-orm/pg-core/table'; export const a = pgTable('a', { title: 1 });",
      errors: [{ messageId: 'missingBaseColumns' }],
    },
    {
      name: '動的 import から取り出した pgTable でもエラーになる',
      filename,
      code: "const { pgTable } = await import('drizzle-orm/pg-core'); const pg = await import('drizzle-orm/pg-core'); export const a = pgTable('a', { title: 1 }); export const b = pg.pgTable('b', { title: 1 });",
      errors: [{ messageId: 'missingBaseColumns' }, { messageId: 'missingBaseColumns' }],
    },
    {
      name: 'import されていない pgTable もエラーになる',
      filename,
      code: "export const a = pgTable('a', { title: 1 });",
      errors: [{ messageId: 'missingBaseColumns' }],
    },
    {
      name: 'pgSchema().table と pgTableCreator でもエラーになる',
      filename,
      code: "import { pgSchema, pgTableCreator, text } from 'drizzle-orm/pg-core'; const billing = pgSchema('billing'); const createTable = pgTableCreator((name) => name); export const a = billing.table('a', { title: text('title') }); export const b = createTable('b', { title: text('title') }); export const c = pgSchema('x').table('c', { title: text('title') }); export const d = pgTableCreator((name) => name)('d', { title: text('title') });",
      errors: [
        { messageId: 'missingBaseColumns' },
        { messageId: 'missingBaseColumns' },
        { messageId: 'missingBaseColumns' },
        { messageId: 'missingBaseColumns' },
      ],
    },
    {
      name: '.call / .apply / .bind 経由の pgTable はエラーになる',
      filename,
      code: `${imports} export const a = pgTable.call(null, 'a', { ...keelBaseColumns() }); export const b = pgTable.apply(null, ['b', { ...keelBaseColumns() }]); export const c = pgTable.bind(null)('c', { ...keelBaseColumns() });`,
      errors: [
        { messageId: 'missingBaseColumns' },
        { messageId: 'missingBaseColumns' },
        { messageId: 'missingBaseColumns' },
      ],
    },
    {
      name: 'カンマ式・オプショナル呼び出し・型アサーション経由の pgTable でもエラーになる',
      filename,
      code: `${pgCore} import * as pg from 'drizzle-orm/pg-core'; export const a = (0, pgTable)('a', { title: text('title') }); export const b = pgTable?.('b', { title: text('title') }); export const c = pg?.pgTable('c', { title: text('title') }); export const d = (pgTable satisfies unknown)('d', { title: text('title') });`,
      errors: [
        { messageId: 'missingBaseColumns' },
        { messageId: 'missingBaseColumns' },
        { messageId: 'missingBaseColumns' },
        { messageId: 'missingBaseColumns' },
      ],
    },
    {
      name: 'コールバック引数で keelBaseColumns を隠すとエラーになる',
      filename,
      code: `${imports} export const a = pgTable('a', (keelBaseColumns) => ({ ...keelBaseColumns(), title: text('title') }));`,
      errors: [{ messageId: 'missingBaseColumns' }],
    },
    {
      name: 'カラム定義を変数経由で渡すとエラーになる',
      filename,
      code: `${imports} const columns = { ...keelBaseColumns(), title: text('title') }; export const invoices = pgTable('invoices', columns);`,
      errors: [{ messageId: 'missingBaseColumns' }],
    },
    {
      name: 'カラム定義を省略・スプレッド引数で渡すとエラーになる',
      filename,
      code: `${imports} export const a = pgTable('a'); export const b = pgTable(...args);`,
      errors: [{ messageId: 'missingBaseColumns' }, { messageId: 'missingBaseColumns' }],
    },
    {
      name: 'keelBaseColumns() 以外のスプレッドだけではエラーになる',
      filename,
      code: `${imports} const shared = { title: text('title') }; export const invoices = pgTable('invoices', { ...shared, ...other() });`,
      errors: [{ messageId: 'missingBaseColumns' }],
    },
    {
      name: 'keelBaseColumns をスプレッドせずプロパティ値として使うとエラーになる',
      filename,
      code: `${imports} export const invoices = pgTable('invoices', { base: keelBaseColumns(), title: text('title') });`,
      errors: [{ messageId: 'missingBaseColumns' }],
    },
    {
      name: '呼び出さずに関数自体を展開するとエラーになる',
      filename,
      code: `${imports} export const invoices = pgTable('invoices', { ...keelBaseColumns, title: text('title') });`,
      errors: [{ messageId: 'missingBaseColumns' }],
    },
    {
      name: '条件付きで展開するとエラーになる',
      filename,
      code: `${imports} export const invoices = pgTable('invoices', { ...(flag ? keelBaseColumns() : {}), title: text('title') });`,
      errors: [{ messageId: 'missingBaseColumns' }],
    },
    {
      name: '@keel/runtime 以外から import した keelBaseColumns ではエラーになる',
      filename,
      code: `${pgCore} import { keelBaseColumns } from './fake-columns.ts'; import * as fake from './fake-columns.ts'; export const a = pgTable('a', { ...keelBaseColumns() }); export const b = pgTable('b', { ...fake.keelBaseColumns() });`,
      errors: [{ messageId: 'missingBaseColumns' }, { messageId: 'missingBaseColumns' }],
    },
    {
      name: 'ローカル定義・未 import の keelBaseColumns ではエラーになる',
      filename,
      code: `${pgCore} const keelBaseColumns = () => ({}); export const a = pgTable('a', { ...keelBaseColumns() }); export const b = pgTable('b', { ...missingBaseColumns() });`,
      errors: [{ messageId: 'missingBaseColumns' }, { messageId: 'missingBaseColumns' }],
    },
    {
      name: '@keel/runtime の別 export を展開してもエラーになる',
      filename,
      code: `${pgCore} import { parseRecordId as keelBaseColumns } from '@keel/runtime'; export const a = pgTable('a', { ...keelBaseColumns() });`,
      errors: [{ messageId: 'missingBaseColumns' }],
    },
    {
      name: 'let 代入や 2 段以上の変数経由の展開はエラーになる',
      filename,
      code: `${imports} let mutable = keelBaseColumns(); const first = keelBaseColumns(); const second = first; export const a = pgTable('a', { ...mutable }); export const b = pgTable('b', { ...second });`,
      errors: [{ messageId: 'missingBaseColumns' }, { messageId: 'missingBaseColumns' }],
    },
    {
      name: 'コールバック形式でも展開が無ければエラーになる',
      filename,
      code: `${imports} export const a = pgTable('a', (t) => ({ title: t.text('title') })); export const b = pgTable('b', (t) => { const columns = { ...keelBaseColumns() }; return columns; });`,
      errors: [{ messageId: 'missingBaseColumns' }, { messageId: 'missingBaseColumns' }],
    },
    {
      name: '展開の後ろで基底カラムを上書きするとエラーになる',
      filename,
      code: `${imports} export const invoices = pgTable('invoices', { ...keelBaseColumns(), id: text('id'), 'tenantId': text('tenant_id'), ['deletedAt']: text('deleted_at'), title: text('title') });`,
      errors: [
        { messageId: 'overriddenBaseColumn', data: { name: 'id' } },
        { messageId: 'overriddenBaseColumn', data: { name: 'tenantId' } },
        { messageId: 'overriddenBaseColumn', data: { name: 'deletedAt' } },
      ],
    },
    {
      name: '後ろで再度展開しても、その後の上書きはエラーになる',
      filename,
      code: `${imports} export const invoices = pgTable('invoices', { ...keelBaseColumns(), id: text('id'), ...keelBaseColumns(), tenantId: text('tenant_id') });`,
      errors: [{ messageId: 'overriddenBaseColumn', data: { name: 'tenantId' } }],
    },
    {
      name: 'version / createdAt / updatedAt の上書きもエラーになる',
      filename,
      code: `${imports} const base = keelBaseColumns(); export const invoices = pgTable('invoices', { ...base, version: text('version'), createdAt: text('created_at'), updatedAt: text('updated_at') });`,
      errors: [
        { messageId: 'overriddenBaseColumn', data: { name: 'version' } },
        { messageId: 'overriddenBaseColumn', data: { name: 'createdAt' } },
        { messageId: 'overriddenBaseColumn', data: { name: 'updatedAt' } },
      ],
    },
  ],
});

describe('require-keel-base-columns messages', () => {
  it('import 元と修正例を含む', () => {
    const message = requireKeelBaseColumnsRule.meta.messages.missingBaseColumns;
    expect(message).toContain('...keelBaseColumns()');
    expect(message).toContain("import { keelBaseColumns } from '@keel/runtime/table'");
    expect(message).toContain("pgTable('invoices', { ...keelBaseColumns(),");
  });

  it('上書き禁止の理由と代替を含む', () => {
    const message = requireKeelBaseColumnsRule.meta.messages.overriddenBaseColumn;
    expect(message).toContain('{{name}}');
    expect(message).toContain('...keelBaseColumns()');
  });
});
