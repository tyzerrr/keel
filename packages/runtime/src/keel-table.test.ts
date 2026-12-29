import { PGlite } from '@electric-sql/pglite';
import { getTableColumns, is, SQL } from 'drizzle-orm';
import {
  getTableConfig,
  index,
  integer,
  PgDialect,
  pgTable,
  type PgTable,
  type PgTableExtraConfigValue,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { afterAll, beforeAll, beforeEach, describe, expect, expectTypeOf, it } from 'vitest';
import type { TenantId, UserId } from './auth-context.type.ts';
import {
  keelIdempotencyColumns,
  keelIdempotencyTable,
  keelTable,
  optionalTenantRef,
  optionalTenantSelfRef,
  tenantRef,
} from './table.ts';
import type { AnyTableRecordId, RecordId } from './record-id.type.ts';
import type {
  KeelIdempotencyTable,
  KeelIdempotencyTableColumns,
  KeelTable,
  KeelTableColumns,
  KeelTableDomainColumns,
  KeelTableExtraConfig,
  KeelTenantRefBrand,
  RecordVersion,
} from './table.type.ts';

type ColumnsParameter<TColumns extends KeelTableDomainColumns> = Parameters<
  typeof keelTable<'items', TColumns>
>[1];

const CLIENT_A = '00000000-0000-4000-8000-00000000000a';

const CLIENT_B = '00000000-0000-4000-8000-00000000000b';

const DEPARTMENT_ROOT = '00000000-0000-4000-8000-0000000000d1';

const DEPARTMENT_CHILD = '00000000-0000-4000-8000-0000000000d2';

const MISSING_ID = '00000000-0000-4000-8000-00000000000f';

const dialect = new PgDialect();

const renderSql = (value: SQL): string => dialect.sqlToQuery(value.inlineParams()).sql;

const renderDefault = (value: unknown): string =>
  value === undefined
    ? ''
    : ` DEFAULT ${is(value, SQL) ? renderSql(value) : JSON.stringify(value)}`;

const quoteNames = (columns: readonly { readonly name: string }[]): string =>
  columns.map((column) => `"${column.name}"`).join(', ');

const renderCreateTable = (table: PgTable): string => {
  const config = getTableConfig(table);
  return `CREATE TABLE "${config.name}" (${[
    ...config.columns.map(
      (column) =>
        `"${column.name}" ${column.getSQLType()}${column.primary ? ' PRIMARY KEY' : ''}${
          column.notNull ? ' NOT NULL' : ''
        }${renderDefault(column.default)}`,
    ),
    ...config.uniqueConstraints.map(
      (constraint) => `CONSTRAINT "${constraint.name}" UNIQUE (${quoteNames(constraint.columns)})`,
    ),
    ...config.foreignKeys.map((constraint) => {
      const { columns, foreignColumns, foreignTable } = constraint.reference();
      return `CONSTRAINT "${constraint.getName()}" FOREIGN KEY (${quoteNames(columns)}) REFERENCES "${getTableConfig(foreignTable).name}" (${quoteNames(foreignColumns)})`;
    }),
  ].join(', ')});`;
};

const readForeignKeys = (table: PgTable) =>
  getTableConfig(table).foreignKeys.map((constraint) => {
    const { columns, foreignColumns, foreignTable } = constraint.reference();
    return {
      name: constraint.getName(),
      columns: columns.map((column) => column.name),
      foreignTable: getTableConfig(foreignTable).name,
      foreignColumns: foreignColumns.map((column) => column.name),
    };
  });

const readIndexes = (table: PgTable) =>
  getTableConfig(table).indexes.map(({ config }) => ({
    name: config.name,
    unique: config.unique,
    columns: config.columns.map((column) => ('name' in column ? column.name : null)),
    where: config.where === undefined ? null : renderSql(config.where),
  }));

const renderCreateIndexes = (table: PgTable): string =>
  readIndexes(table)
    .map(
      (item) =>
        `CREATE ${item.unique ? 'UNIQUE ' : ''}INDEX "${item.name}" ON "${getTableConfig(table).name}" (${item.columns
          .map((name) => `"${name}"`)
          .join(', ')})${item.where === null ? '' : ` WHERE ${item.where}`};`,
    )
    .join('\n');

const clientsTable = keelTable('clients', { companyName: text('company_name').notNull() }, (t) => [
  index('clients_tenant_updated_idx').on(t.tenantId, t.updatedAt, t.companyName),
]);

const invoicesTable = keelTable(
  'invoices',
  {
    clientId: tenantRef(clientsTable, 'client_id'),
    billingClientId: tenantRef(clientsTable, 'billing_client_id'),
    total: integer('total').notNull(),
  },
  (t) => [index('invoices_tenant_client_idx').on(t.tenantId, t.clientId)],
);

const projectsTable = keelTable('projects', {
  clientId: optionalTenantRef(clientsTable, 'client_id'),
});

const departmentsTable = keelTable('departments', {
  parentId: optionalTenantSelfRef('departments', 'parent_id'),
});

const idempotencyKeysTable = keelIdempotencyTable('idempotency_keys');

const PGLITE_STARTUP_TIMEOUT_MS = 60_000;

let client: PGlite;

beforeAll(async () => {
  client = new PGlite();
  await client.waitReady;
  await client.exec(renderCreateTable(idempotencyKeysTable));
  await client.exec(renderCreateIndexes(idempotencyKeysTable));
  await client.exec(renderCreateTable(clientsTable));
  await client.exec(renderCreateTable(invoicesTable));
  await client.exec(renderCreateTable(projectsTable));
  await client.exec(renderCreateTable(departmentsTable));
  await client.exec(renderCreateIndexes(invoicesTable));
  await client.exec(renderCreateIndexes(projectsTable));
  await client.exec(renderCreateIndexes(departmentsTable));
}, PGLITE_STARTUP_TIMEOUT_MS);

afterAll(async () => {
  if (client !== undefined && !client.closed) {
    await client.close();
  }
});

describe('keelTable', () => {
  it('基本カラムと業務カラムを持ち、作成・更新日時には DB の既定値を付けない', () => {
    const columns = getTableConfig(clientsTable).columns.map((column) => ({
      name: column.name,
      type: column.getSQLType(),
      notNull: column.notNull,
      primary: column.primary,
      hasDefault: column.hasDefault,
    }));

    expect(columns.toSorted((a, b) => a.name.localeCompare(b.name))).toEqual([
      { name: 'company_name', type: 'text', notNull: true, primary: false, hasDefault: false },
      {
        name: 'created_at',
        type: 'timestamp with time zone',
        notNull: true,
        primary: false,
        hasDefault: false,
      },
      {
        name: 'deleted_at',
        type: 'timestamp with time zone',
        notNull: false,
        primary: false,
        hasDefault: false,
      },
      { name: 'id', type: 'uuid', notNull: true, primary: true, hasDefault: true },
      { name: 'tenant_id', type: 'text', notNull: true, primary: false, hasDefault: false },
      {
        name: 'updated_at',
        type: 'timestamp with time zone',
        notNull: true,
        primary: false,
        hasDefault: false,
      },
      { name: 'version', type: 'integer', notNull: true, primary: false, hasDefault: true },
    ]);
  });

  it('extra を渡さなくても (tenant_id, id) の一意制約を付ける', () => {
    const itemsTable = keelTable('items', { name: text('name') });

    expect(
      getTableConfig(itemsTable).uniqueConstraints.map((constraint) => ({
        name: constraint.name,
        columns: constraint.columns.map((column) => column.name),
      })),
    ).toEqual([{ name: 'items_tenant_id_id_unique', columns: ['tenant_id', 'id'] }]);
  });

  it('extra で追加したインデックスと (tenant_id, id) の一意制約が両方残る', () => {
    const config = getTableConfig(clientsTable);

    expect(config.indexes.map((item) => item.config.name)).toEqual(['clients_tenant_updated_idx']);
    expect(config.uniqueConstraints.map((constraint) => constraint.name)).toEqual([
      'clients_tenant_id_id_unique',
    ]);
  });

  it('テーブル名をリテラル型で保持し、KeelTable 制約を満たす', () => {
    expectTypeOf(clientsTable).toExtend<KeelTable>();
    expectTypeOf<(typeof clientsTable)['_']['name']>().toEqualTypeOf<'clients'>();
    expectTypeOf<(typeof clientsTable)['$inferSelect']>().toEqualTypeOf<{
      companyName: string;
      id: RecordId<'clients'>;
      tenantId: TenantId;
      version: RecordVersion;
      createdAt: Date;
      updatedAt: Date;
      deletedAt: Date | null;
    }>();
  });

  it('作成・更新日時を省いた行は INSERT の型を満たさない', () => {
    expectTypeOf<{
      tenantId: TenantId;
      companyName: string;
      createdAt: Date;
      updatedAt: Date;
    }>().toExtend<(typeof clientsTable)['$inferInsert']>();
    expectTypeOf<{
      tenantId: TenantId;
      companyName: string;
      updatedAt: Date;
    }>().not.toExtend<(typeof clientsTable)['$inferInsert']>();
    expectTypeOf<{
      tenantId: TenantId;
      companyName: string;
      createdAt: Date;
    }>().not.toExtend<(typeof clientsTable)['$inferInsert']>();
  });

  it('基本カラムを上書きするカラム定義は引数の型を満たさない', () => {
    const domainColumns = { name: text('name') };
    const id = { id: uuid('id') };
    const tenantId = { tenantId: text('tenant_id') };
    const version = { version: text('version') };
    const createdAt = { createdAt: timestamp('created_at', { withTimezone: true }).defaultNow() };
    const updatedAt = { updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow() };
    const deletedAt = {
      ...domainColumns,
      deletedAt: timestamp('deleted_at', { withTimezone: true }),
    };

    expectTypeOf(domainColumns).toExtend<ColumnsParameter<typeof domainColumns>>();
    expectTypeOf(id).not.toExtend<ColumnsParameter<typeof id>>();
    expectTypeOf(tenantId).not.toExtend<ColumnsParameter<typeof tenantId>>();
    expectTypeOf(version).not.toExtend<ColumnsParameter<typeof version>>();
    expectTypeOf(createdAt).not.toExtend<ColumnsParameter<typeof createdAt>>();
    expectTypeOf(updatedAt).not.toExtend<ColumnsParameter<typeof updatedAt>>();
    expectTypeOf(deletedAt).not.toExtend<ColumnsParameter<typeof deletedAt>>();
  });

  it('基本カラムの SQL 名を別名のプロパティで使うカラム定義は引数の型を満たさない', () => {
    const id = { legacyId: uuid('id') };
    const tenantId = { ownerTenant: text('tenant_id').notNull() };
    const version = { revision: integer('version').notNull() };
    const createdAt = { created_at: timestamp('created_at', { withTimezone: true }).defaultNow() };
    const updatedAt = { modifiedAt: timestamp('updated_at', { withTimezone: true }) };
    const deletedAt = {
      name: text('name'),
      removedAt: timestamp('deleted_at', { withTimezone: true }),
    };

    expectTypeOf(id).not.toExtend<ColumnsParameter<typeof id>>();
    expectTypeOf(tenantId).not.toExtend<ColumnsParameter<typeof tenantId>>();
    expectTypeOf(version).not.toExtend<ColumnsParameter<typeof version>>();
    expectTypeOf(createdAt).not.toExtend<ColumnsParameter<typeof createdAt>>();
    expectTypeOf(updatedAt).not.toExtend<ColumnsParameter<typeof updatedAt>>();
    expectTypeOf(deletedAt).not.toExtend<ColumnsParameter<typeof deletedAt>>();
  });

  it('名前を省いてキーが基本カラムの SQL 名になるカラム定義は引数の型を満たさない', () => {
    const id = { id: uuid() };
    const tenantId = { tenant_id: text().notNull() };
    const version = { version: integer() };
    const createdAt = { created_at: timestamp({ withTimezone: true }) };
    const updatedAt = { updated_at: timestamp({ withTimezone: true }) };
    const deletedAt = { deleted_at: timestamp({ withTimezone: true }) };

    expectTypeOf(id).not.toExtend<ColumnsParameter<typeof id>>();
    expectTypeOf(tenantId).not.toExtend<ColumnsParameter<typeof tenantId>>();
    expectTypeOf(version).not.toExtend<ColumnsParameter<typeof version>>();
    expectTypeOf(createdAt).not.toExtend<ColumnsParameter<typeof createdAt>>();
    expectTypeOf(updatedAt).not.toExtend<ColumnsParameter<typeof updatedAt>>();
    expectTypeOf(deletedAt).not.toExtend<ColumnsParameter<typeof deletedAt>>();
  });

  it('SQL 名やキーがリテラルに決まらないカラム定義は引数の型を満たさない', () => {
    const readName = (name: string): string => name;
    const readPrefixedName = (name: string): `tenant_${string}` => `tenant_${name}`;
    const dynamicName = { note: text(readName('tenant_id')) };
    const prefixedName = { note: text(readPrefixedName('id')) };
    const dynamicKey: Record<string, ReturnType<typeof text>> = { tenant_id: text() };

    expectTypeOf(dynamicName).not.toExtend<ColumnsParameter<typeof dynamicName>>();
    expectTypeOf(prefixedName).not.toExtend<ColumnsParameter<typeof prefixedName>>();
    expectTypeOf(dynamicKey).not.toExtend<ColumnsParameter<typeof dynamicKey>>();
  });

  it('基本カラムの SQL 名と重ならないカラム定義は引数の型を満たす', () => {
    const named = { companyName: text('company_name').notNull() };
    const keyAsName = { note: text(), owner_tenant_id: text() };
    const empty = {};
    const references = {
      clientId: tenantRef(clientsTable, 'client_id'),
      ownerId: optionalTenantRef(clientsTable, 'owner_id'),
      parentId: optionalTenantSelfRef('items', 'parent_id'),
    };
    const idempotency = keelIdempotencyColumns();

    expectTypeOf(named).toExtend<ColumnsParameter<typeof named>>();
    expectTypeOf(keyAsName).toExtend<ColumnsParameter<typeof keyAsName>>();
    expectTypeOf(empty).toExtend<ColumnsParameter<typeof empty>>();
    expectTypeOf(references).toExtend<ColumnsParameter<typeof references>>();
    expectTypeOf(idempotency).toExtend<ColumnsParameter<typeof idempotency>>();
  });

  it('参照カラムの SQL 名に基本カラムの SQL 名を使うと引数の型を満たさない', () => {
    const required = { owner: tenantRef(clientsTable, 'tenant_id') };
    const optional = { owner: optionalTenantRef(clientsTable, 'id') };
    const selfRef = { parent: optionalTenantSelfRef('items', 'deleted_at') };

    expectTypeOf(required).not.toExtend<ColumnsParameter<typeof required>>();
    expectTypeOf(optional).not.toExtend<ColumnsParameter<typeof optional>>();
    expectTypeOf(selfRef).not.toExtend<ColumnsParameter<typeof selfRef>>();
  });

  it('tenantRef 系を通らない RecordId 型のカラム定義は引数の型を満たさない', () => {
    const required = { clientId: uuid('client_id').notNull().$type<RecordId<'clients'>>() };
    const optional = { clientId: uuid('client_id').$type<RecordId<'clients'>>() };
    const textColumn = { clientId: text('client_id').notNull().$type<RecordId<'clients'>>() };
    const nullable = { clientId: uuid('client_id').$type<RecordId<'clients'> | null>() };
    const anyTableName = { x: uuid('x').$type<RecordId<string>>() };
    const anyTable = { x: uuid('x').$type<AnyTableRecordId>() };

    expectTypeOf(required).not.toExtend<ColumnsParameter<typeof required>>();
    expectTypeOf(optional).not.toExtend<ColumnsParameter<typeof optional>>();
    expectTypeOf(textColumn).not.toExtend<ColumnsParameter<typeof textColumn>>();
    expectTypeOf(nullable).not.toExtend<ColumnsParameter<typeof nullable>>();
    expectTypeOf(anyTableName).not.toExtend<ColumnsParameter<typeof anyTableName>>();
    expectTypeOf(anyTable).not.toExtend<ColumnsParameter<typeof anyTable>>();
  });

  it('RecordId でない ID やブランド文字列のカラム定義は引数の型を満たす', () => {
    const tenant = { sourceTenant: text('source_tenant').notNull().$type<TenantId>() };
    const user = { createdBy: text('created_by').notNull().$type<UserId>() };
    const external = { externalToken: uuid('external_token') };

    expectTypeOf(tenant).toExtend<ColumnsParameter<typeof tenant>>();
    expectTypeOf(user).toExtend<ColumnsParameter<typeof user>>();
    expectTypeOf(external).toExtend<ColumnsParameter<typeof external>>();
  });

  it('extra は読み取り専用の配列を返せる', () => {
    type ItemsExtraConfig = KeelTableExtraConfig<'items', Record<never, never>>;

    expectTypeOf<readonly PgTableExtraConfigValue[]>().toExtend<ReturnType<ItemsExtraConfig>>();
  });
});

describe('tenantRef', () => {
  it('参照カラムごとに (tenant_id, 列) から (tenant_id, id) への複合外部キーを張る', () => {
    expect(readForeignKeys(invoicesTable)).toEqual([
      {
        name: 'invoices_client_id_tenant_fk',
        columns: ['tenant_id', 'client_id'],
        foreignTable: 'clients',
        foreignColumns: ['tenant_id', 'id'],
      },
      {
        name: 'invoices_billing_client_id_tenant_fk',
        columns: ['tenant_id', 'billing_client_id'],
        foreignTable: 'clients',
        foreignColumns: ['tenant_id', 'id'],
      },
    ]);
  });

  it('参照を持つテーブルにも (tenant_id, id) の一意制約と extra のインデックスが残る', () => {
    const config = getTableConfig(invoicesTable);

    expect(config.uniqueConstraints.map((constraint) => constraint.name)).toEqual([
      'invoices_tenant_id_id_unique',
    ]);
    expect(config.indexes.map((item) => item.config.name)).toEqual([
      'invoices_client_id_tenant_idx',
      'invoices_billing_client_id_tenant_idx',
      'invoices_tenant_client_idx',
    ]);
  });

  it('参照カラムは NOT NULL の uuid で、参照先テーブルの ID 型を持つ', () => {
    expect(invoicesTable.clientId.getSQLType()).toBe('uuid');
    expect(invoicesTable.clientId.notNull).toBe(true);
    expectTypeOf(invoicesTable).toExtend<KeelTable>();
    expectTypeOf<(typeof invoicesTable)['$inferSelect']['clientId']>().toEqualTypeOf<
      RecordId<'clients'>
    >();
  });

  it('参照カラムには、参照先のテーブルの ID だけを代入できる', () => {
    type InvoiceClientId = (typeof invoicesTable)['$inferInsert']['clientId'];
    type ProjectClientId = (typeof projectsTable)['$inferInsert']['clientId'];
    type DepartmentParentId = (typeof departmentsTable)['$inferInsert']['parentId'];

    expectTypeOf<RecordId<'clients'>>().toExtend<InvoiceClientId>();
    expectTypeOf<RecordId<'clients'>>().toExtend<ProjectClientId>();
    expectTypeOf<RecordId<'departments'>>().toExtend<DepartmentParentId>();
    expectTypeOf<RecordId<'invoices'>>().not.toExtend<InvoiceClientId>();
    expectTypeOf<RecordId<'invoices'>>().not.toExtend<ProjectClientId>();
    expectTypeOf<RecordId<'clients'>>().not.toExtend<DepartmentParentId>();
    expectTypeOf<RecordId<string>>().not.toExtend<InvoiceClientId>();
    expectTypeOf<string>().not.toExtend<InvoiceClientId>();
  });

  it('テナントを持たないテーブルは参照先の型を満たさない', () => {
    const countriesTable = pgTable('countries', {
      id: uuid('id').defaultRandom().primaryKey().$type<RecordId<'countries'>>(),
    });

    expectTypeOf(clientsTable).toExtend<Parameters<typeof tenantRef>[0]>();
    expectTypeOf(countriesTable).not.toExtend<Parameters<typeof tenantRef>[0]>();
  });

  it('返すカラムビルダーは、参照や型を変えられるメソッドを公開しない', () => {
    const builder = tenantRef(clientsTable, 'client_id');

    expectTypeOf<keyof typeof builder>().toEqualTypeOf<'_' | keyof KeelTenantRefBrand>();
  });
});

describe('optionalTenantRef', () => {
  it('NULL を許す uuid カラムに、tenantRef と同じ複合外部キーを張る', () => {
    expect(projectsTable.clientId.getSQLType()).toBe('uuid');
    expect(projectsTable.clientId.notNull).toBe(false);
    expect(readForeignKeys(projectsTable)).toEqual([
      {
        name: 'projects_client_id_tenant_fk',
        columns: ['tenant_id', 'client_id'],
        foreignTable: 'clients',
        foreignColumns: ['tenant_id', 'id'],
      },
    ]);
  });

  it('行の型は参照先テーブルの ID か null になり、INSERT では省略できる', () => {
    expectTypeOf(projectsTable).toExtend<KeelTable>();
    expectTypeOf<
      (typeof projectsTable)['$inferSelect']['clientId']
    >().toEqualTypeOf<RecordId<'clients'> | null>();
    expectTypeOf<(typeof projectsTable)['$inferInsert']['clientId']>().toEqualTypeOf<
      RecordId<'clients'> | null | undefined
    >();
  });

  it('テナントを持たないテーブルは参照先の型を満たさない', () => {
    const countriesTable = pgTable('countries', {
      id: uuid('id').defaultRandom().primaryKey().$type<RecordId<'countries'>>(),
    });

    expectTypeOf(clientsTable).toExtend<Parameters<typeof optionalTenantRef>[0]>();
    expectTypeOf(countriesTable).not.toExtend<Parameters<typeof optionalTenantRef>[0]>();
  });

  it('返すカラムビルダーは、参照や型を変えられるメソッドを公開しない', () => {
    const builder = optionalTenantRef(clientsTable, 'client_id');

    expectTypeOf<keyof typeof builder>().toEqualTypeOf<'_' | keyof KeelTenantRefBrand>();
  });
});

describe('optionalTenantSelfRef', () => {
  it('NULL を許す uuid カラムに、定義中のテーブル自身への複合外部キーを張る', () => {
    expect(departmentsTable.parentId.getSQLType()).toBe('uuid');
    expect(departmentsTable.parentId.notNull).toBe(false);
    expect(readForeignKeys(departmentsTable)).toEqual([
      {
        name: 'departments_parent_id_tenant_fk',
        columns: ['tenant_id', 'parent_id'],
        foreignTable: 'departments',
        foreignColumns: ['tenant_id', 'id'],
      },
    ]);
  });

  it('行の型は自分のテーブルの ID か null になる', () => {
    type Department = (typeof departmentsTable)['$inferSelect'];

    expectTypeOf(departmentsTable).toExtend<KeelTable>();
    expectTypeOf<Department['id']>().toEqualTypeOf<RecordId<'departments'>>();
    expectTypeOf<Department['parentId']>().toEqualTypeOf<RecordId<'departments'> | null>();
  });

  it('定義中のテーブルと違う名前の自己参照は、keelTable の引数の型を満たさない', () => {
    const own = { parentId: optionalTenantSelfRef('items', 'parent_id') };
    const other = { parentId: optionalTenantSelfRef('departments', 'parent_id') };

    expectTypeOf(own).toExtend<ColumnsParameter<typeof own>>();
    expectTypeOf(other).not.toExtend<ColumnsParameter<typeof other>>();
  });

  it('返すカラムビルダーは、参照や型を変えられるメソッドを公開しない', () => {
    const builder = optionalTenantSelfRef('departments', 'parent_id');

    expectTypeOf<keyof typeof builder>().toEqualTypeOf<
      '_' | 'keelSelfRefTable' | keyof KeelTenantRefBrand
    >();
  });
});

describe('参照カラムの索引', () => {
  it.each([
    ['tenantRef', invoicesTable, ['client_id', 'billing_client_id']],
    ['optionalTenantRef', projectsTable, ['client_id']],
    ['optionalTenantSelfRef', departmentsTable, ['parent_id']],
  ])('%s の参照カラムごとに (tenant_id, 列) の索引を付ける', (_label, table, columnNames) => {
    const tableName = getTableConfig(table).name;

    expect(readIndexes(table)).toEqual(
      expect.arrayContaining(
        columnNames.map((columnName) => ({
          name: `${tableName}_${columnName}_tenant_idx`,
          unique: false,
          columns: ['tenant_id', columnName],
          where: null,
        })),
      ),
    );
  });

  it('参照カラムを持たないテーブルには索引を足さない', () => {
    expect(readIndexes(keelTable('items', { clientId: uuid('client_id') }))).toEqual([]);
  });
});

describe('keelIdempotencyTable', () => {
  it('論理削除されていない行だけを対象に、テナント・スコープ・キーの一意インデックスを付ける', () => {
    expect(readIndexes(idempotencyKeysTable)).toEqual([
      {
        name: 'idempotency_keys_active_unique_idx',
        unique: true,
        columns: ['tenant_id', 'idempotency_scope', 'idempotency_key'],
        where: '"idempotency_keys"."deleted_at" is null',
      },
    ]);
  });

  it('基本カラムと冪等キーのカラムだけを持ち、KeelIdempotencyTable 制約を満たす', () => {
    expect(Object.keys(getTableColumns(idempotencyKeysTable)).toSorted()).toEqual([
      'createdAt',
      'deletedAt',
      'id',
      'idempotencyKey',
      'idempotencyScope',
      'requestHash',
      'responseBody',
      'responseStatus',
      'status',
      'tenantId',
      'updatedAt',
      'version',
    ]);
    expectTypeOf(idempotencyKeysTable).toExtend<KeelIdempotencyTable>();
    expectTypeOf<(typeof idempotencyKeysTable)['_']['name']>().toEqualTypeOf<'idempotency_keys'>();
    expectTypeOf<keyof (typeof idempotencyKeysTable)['$inferSelect']>().toEqualTypeOf<
      keyof KeelTableColumns | keyof KeelIdempotencyTableColumns
    >();
  });
});

describe('keelIdempotencyTable を適用した DB', () => {
  beforeEach(async () => {
    await client.exec('ROLLBACK; TRUNCATE idempotency_keys RESTART IDENTITY CASCADE;');
  });

  const insertKey = (tenantId: string, scope: string, key: string, onConflict = '') =>
    client.query(
      `INSERT INTO idempotency_keys
         (tenant_id, idempotency_scope, idempotency_key, request_hash, status, created_at, updated_at)
       VALUES ($1, $2, $3, 'hash', 'in_progress', '2026-01-02T03:04:05Z', '2026-01-02T03:04:05Z')
       ${onConflict}
       RETURNING version`,
      [tenantId, scope, key],
    );

  it('有効な行と同じテナント・スコープ・キーの INSERT を拒否する', async () => {
    await insertKey('tenant-a', 'POST /clients', 'key-1');

    await expect(insertKey('tenant-a', 'POST /clients', 'key-1')).rejects.toMatchObject({
      code: '23505',
      constraint: 'idempotency_keys_active_unique_idx',
    });
  });

  it('テナント・スコープ・キーのどれかが違えば別の行として受け付ける', async () => {
    await insertKey('tenant-a', 'POST /clients', 'key-1');

    expect((await insertKey('tenant-b', 'POST /clients', 'key-1')).rows).toEqual([{ version: 1 }]);
    expect((await insertKey('tenant-a', 'POST /invoices', 'key-1')).rows).toEqual([{ version: 1 }]);
    expect((await insertKey('tenant-a', 'POST /clients', 'key-2')).rows).toEqual([{ version: 1 }]);
  });

  it('論理削除した行と同じキーは取り直せる', async () => {
    await insertKey('tenant-a', 'POST /clients', 'key-1');
    await client.exec(`UPDATE idempotency_keys SET deleted_at = '2026-01-02T03:04:06Z'`);

    expect((await insertKey('tenant-a', 'POST /clients', 'key-1')).rows).toEqual([{ version: 1 }]);
  });

  it('ストアが使う ON CONFLICT の対象として一意インデックスが選ばれる', async () => {
    const onConflict = `ON CONFLICT (tenant_id, idempotency_scope, idempotency_key)
      WHERE deleted_at IS NULL DO NOTHING`;
    await insertKey('tenant-a', 'POST /clients', 'key-1', onConflict);

    expect((await insertKey('tenant-a', 'POST /clients', 'key-1', onConflict)).rows).toEqual([]);
  });
});

describe('keelTable を適用した DB', () => {
  beforeEach(async () => {
    await client.exec(`
      ROLLBACK;
      TRUNCATE invoices, projects, departments, clients RESTART IDENTITY CASCADE;
      INSERT INTO clients (id, tenant_id, company_name, created_at, updated_at) VALUES
        ('${CLIENT_A}', 'tenant-a', 'A 社', '2026-01-02T03:04:05Z', '2026-01-02T03:04:05Z'),
        ('${CLIENT_B}', 'tenant-b', 'B 社', '2026-01-02T03:04:05Z', '2026-01-02T03:04:05Z');
    `);
  });

  it('時刻を明示した INSERT は ID とバージョンだけを DB の既定値で補う', async () => {
    const inserted = await client.query(
      `INSERT INTO clients (tenant_id, company_name, created_at, updated_at)
       VALUES ('tenant-a', 'A 社', '2026-01-02T03:04:05Z', '2026-01-02T03:04:05Z')
       RETURNING *`,
    );

    expect(inserted.rows).toEqual([
      {
        id: expect.stringMatching(/^[0-9a-f-]{36}$/),
        tenant_id: 'tenant-a',
        version: 1,
        created_at: new Date('2026-01-02T03:04:05.000Z'),
        updated_at: new Date('2026-01-02T03:04:05.000Z'),
        deleted_at: null,
        company_name: 'A 社',
      },
    ]);
  });

  it('作成日時を省いた INSERT は NOT NULL 違反になり、DB の時計で補われない', async () => {
    await expect(
      client.query(
        `INSERT INTO clients (tenant_id, company_name, updated_at) VALUES ('tenant-a', 'B 社', '2026-01-02T03:04:05Z')`,
      ),
    ).rejects.toMatchObject({ code: '23502', column: 'created_at' });
  });

  const insertInvoice = (tenantId: string, clientId: string, billingClientId: string) =>
    client.query(
      `INSERT INTO invoices (tenant_id, client_id, billing_client_id, total, created_at, updated_at)
       VALUES ($1, $2, $3, 100, '2026-01-02T03:04:05Z', '2026-01-02T03:04:05Z')
       RETURNING tenant_id, client_id`,
      [tenantId, clientId, billingClientId],
    );

  it('同じテナントの行への参照は受け付ける', async () => {
    const inserted = await insertInvoice('tenant-a', CLIENT_A, CLIENT_A);

    expect(inserted.rows).toEqual([{ tenant_id: 'tenant-a', client_id: CLIENT_A }]);
  });

  it('別テナントの行を参照する INSERT を、どの参照カラムでも拒否する', async () => {
    await expect(insertInvoice('tenant-b', CLIENT_A, CLIENT_B)).rejects.toMatchObject({
      code: '23503',
      constraint: 'invoices_client_id_tenant_fk',
    });
    await expect(insertInvoice('tenant-b', CLIENT_B, CLIENT_A)).rejects.toMatchObject({
      code: '23503',
      constraint: 'invoices_billing_client_id_tenant_fk',
    });
  });

  it('参照先を別テナントの行へ付け替える UPDATE を拒否する', async () => {
    await insertInvoice('tenant-b', CLIENT_B, CLIENT_B);

    await expect(
      client.query(`UPDATE invoices SET client_id = $1 WHERE tenant_id = 'tenant-b'`, [CLIENT_A]),
    ).rejects.toMatchObject({ code: '23503', constraint: 'invoices_client_id_tenant_fk' });
  });

  const insertProject = (tenantId: string, clientId: string | null) =>
    client.query(
      `INSERT INTO projects (tenant_id, client_id, created_at, updated_at)
       VALUES ($1, $2, '2026-01-02T03:04:05Z', '2026-01-02T03:04:05Z')
       RETURNING tenant_id, client_id`,
      [tenantId, clientId],
    );

  it('任意の参照は、NULL と同じテナントの行を受け付ける', async () => {
    expect((await insertProject('tenant-a', null)).rows).toEqual([
      { tenant_id: 'tenant-a', client_id: null },
    ]);
    expect((await insertProject('tenant-a', CLIENT_A)).rows).toEqual([
      { tenant_id: 'tenant-a', client_id: CLIENT_A },
    ]);
  });

  it.each([
    ['別テナントの行', CLIENT_B],
    ['存在しない行', MISSING_ID],
  ])('任意の参照でも、%s の ID を拒否する', async (_label, clientId) => {
    await expect(insertProject('tenant-a', clientId)).rejects.toMatchObject({
      code: '23503',
      constraint: 'projects_client_id_tenant_fk',
    });
  });

  it('NULL の任意の参照を、別テナントの行へ付け替える UPDATE を拒否する', async () => {
    await insertProject('tenant-a', null);

    await expect(
      client.query('UPDATE projects SET client_id = $1', [CLIENT_B]),
    ).rejects.toMatchObject({ code: '23503', constraint: 'projects_client_id_tenant_fk' });
  });

  const insertDepartment = (tenantId: string, id: string, parentId: string | null) =>
    client.query(
      `INSERT INTO departments (id, tenant_id, parent_id, created_at, updated_at)
       VALUES ($1, $2, $3, '2026-01-02T03:04:05Z', '2026-01-02T03:04:05Z')
       RETURNING id, parent_id`,
      [id, tenantId, parentId],
    );

  it('自己参照は、親のない根の行と、同じテナントの親を持つ行を受け付ける', async () => {
    expect((await insertDepartment('tenant-a', DEPARTMENT_ROOT, null)).rows).toEqual([
      { id: DEPARTMENT_ROOT, parent_id: null },
    ]);
    expect((await insertDepartment('tenant-a', DEPARTMENT_CHILD, DEPARTMENT_ROOT)).rows).toEqual([
      { id: DEPARTMENT_CHILD, parent_id: DEPARTMENT_ROOT },
    ]);
  });

  it.each([
    ['別テナントの行', DEPARTMENT_ROOT],
    ['存在しない行', MISSING_ID],
    ['別テーブルの行', CLIENT_B],
  ])('自己参照でも、%s の ID を拒否する', async (_label, parentId) => {
    await insertDepartment('tenant-a', DEPARTMENT_ROOT, null);

    await expect(insertDepartment('tenant-b', DEPARTMENT_CHILD, parentId)).rejects.toMatchObject({
      code: '23503',
      constraint: 'departments_parent_id_tenant_fk',
    });
  });

  it('利用側が同じ列の索引を別名で定義していても、両方の索引を作れる', async () => {
    const indexes = await client.query(
      `SELECT indexname FROM pg_indexes
       WHERE tablename = 'invoices' AND indexdef LIKE '%(tenant_id, client_id)'
       ORDER BY indexname`,
    );

    expect(indexes.rows).toEqual([
      { indexname: 'invoices_client_id_tenant_idx' },
      { indexname: 'invoices_tenant_client_idx' },
    ]);
  });
});
