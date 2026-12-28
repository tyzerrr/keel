import { PGlite } from '@electric-sql/pglite';
import { is, SQL } from 'drizzle-orm';
import {
  getTableConfig,
  index,
  PgDialect,
  type PgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { afterAll, beforeAll, describe, expect, expectTypeOf, it } from 'vitest';
import type { TenantId } from './auth-context.type.ts';
import { keelTable } from './table.ts';
import type { KeelTable, KeelTableDomainColumns, RecordId, RecordVersion } from './table.type.ts';

type ColumnsParameter<TColumns extends KeelTableDomainColumns> = Parameters<
  typeof keelTable<'items', TColumns>
>[1];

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
  ].join(', ')});`;
};

const clientsTable = keelTable('clients', { companyName: text('company_name').notNull() }, (t) => [
  index('clients_tenant_updated_idx').on(t.tenantId, t.updatedAt, t.companyName),
]);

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
      id: RecordId;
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
});

describe('keelTable を適用した DB', () => {
  const client = new PGlite();

  beforeAll(async () => {
    await client.exec(renderCreateTable(clientsTable));
  });

  afterAll(async () => {
    await client.close();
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
});
