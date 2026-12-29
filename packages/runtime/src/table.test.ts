import {
  boolean,
  getTableConfig,
  integer,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { err, ok } from 'neverthrow';
import { describe, expect, expectTypeOf, it } from 'vitest';
import type { TenantId } from './auth-context.type.ts';
import { newInvalidArgumentError } from './errors.ts';
import type { RecordId as TableRecordId } from './record-id.type.ts';
import { escapeLikePattern, keelBaseColumns, parseRecordId, parseRecordVersion } from './table.ts';
import type { KeelBaseColumnBuilders, KeelTable, RecordId, RecordVersion } from './table.type.ts';

describe('parseRecordId', () => {
  it('UUID 文字列から RecordId を作れる', () => {
    const id = '550e8400-e29b-41d4-a716-446655440000';

    expect(parseRecordId(id)).toEqual(ok(id));
  });

  it('UUID でない文字列は InvalidArgument を返す', () => {
    expect(parseRecordId('not-a-uuid')).toEqual(
      err(newInvalidArgumentError('レコード ID は UUID 形式で指定してください')),
    );
    expect(parseRecordId('')).toEqual(
      err(newInvalidArgumentError('レコード ID は UUID 形式で指定してください')),
    );
  });

  it('RecordId は TenantId や素の文字列と取り違えられない', () => {
    expectTypeOf<RecordId>().not.toExtend<TenantId>();
    expectTypeOf<string>().not.toExtend<RecordId>();
  });
});

describe('parseRecordVersion', () => {
  it('1 以上の整数から RecordVersion を作れる', () => {
    expect(parseRecordVersion(1)).toEqual(ok(1));
    expect(parseRecordVersion(10)).toEqual(ok(10));
  });

  it('0 以下・小数・NaN は InvalidArgument を返す', () => {
    expect(parseRecordVersion(0)).toEqual(
      err(newInvalidArgumentError('バージョンは1以上の整数で指定してください')),
    );
    expect(parseRecordVersion(-1)).toEqual(
      err(newInvalidArgumentError('バージョンは1以上の整数で指定してください')),
    );
    expect(parseRecordVersion(1.5)).toEqual(
      err(newInvalidArgumentError('バージョンは1以上の整数で指定してください')),
    );
    expect(parseRecordVersion(Number.NaN)).toEqual(
      err(newInvalidArgumentError('バージョンは1以上の整数で指定してください')),
    );
  });

  it('RecordVersion は素の数値と取り違えられない', () => {
    expectTypeOf<number>().not.toExtend<RecordVersion>();
  });
});

describe('escapeLikePattern', () => {
  it('LIKE のワイルドカード % と _ をバックスラッシュでエスケープする', () => {
    expect(escapeLikePattern('100%')).toBe('100\\%');
    expect(escapeLikePattern('user_name')).toBe('user\\_name');
    expect(escapeLikePattern('%_%')).toBe('\\%\\_\\%');
  });

  it('エスケープ文字のバックスラッシュ自体を先にエスケープし二重エスケープしない', () => {
    expect(escapeLikePattern('C:\\path')).toBe('C:\\\\path');
    expect(escapeLikePattern('\\%')).toBe('\\\\\\%');
  });

  it('ワイルドカードを含まない文字列と空文字列はそのまま返す', () => {
    expect(escapeLikePattern('請求書 2026-12')).toBe('請求書 2026-12');
    expect(escapeLikePattern('')).toBe('');
  });
});

describe('keelBaseColumns', () => {
  it('呼び出しごとに 6 つの基底カラムの新しいビルダーを返す', () => {
    const first = keelBaseColumns('items');
    const second = keelBaseColumns('items');

    expect(Object.keys(first).sort()).toEqual(
      ['createdAt', 'deletedAt', 'id', 'tenantId', 'updatedAt', 'version'].sort(),
    );
    expect(first.id).not.toBe(second.id);
    expect(first.tenantId).not.toBe(second.tenantId);
  });

  it('テーブル名を省いた呼び出しは引数の型を満たさない', () => {
    expectTypeOf<['items']>().toExtend<Parameters<typeof keelBaseColumns>>();
    expectTypeOf<[]>().not.toExtend<Parameters<typeof keelBaseColumns>>();
  });

  const sampleTable = pgTable('sample_items', {
    ...keelBaseColumns('sample_items'),
    name: text('name').notNull(),
  });

  it('公開された基底カラムビルダー型を戻り値型として持つ', () => {
    expectTypeOf(keelBaseColumns('sample_items')).toEqualTypeOf<
      KeelBaseColumnBuilders<'sample_items'>
    >();
  });

  it('KeelTable 制約を満たし、推論される行型にブランド型が付く', () => {
    expectTypeOf(sampleTable).toExtend<KeelTable>();
    expectTypeOf<(typeof sampleTable)['$inferSelect']['id']>().toEqualTypeOf<
      TableRecordId<'sample_items'>
    >();
    expectTypeOf<(typeof sampleTable)['$inferSelect']['tenantId']>().toEqualTypeOf<TenantId>();
    expectTypeOf<(typeof sampleTable)['$inferSelect']['version']>().toEqualTypeOf<RecordVersion>();
    expectTypeOf<(typeof sampleTable)['$inferSelect']['createdAt']>().toEqualTypeOf<Date>();
    expectTypeOf<(typeof sampleTable)['$inferSelect']['updatedAt']>().toEqualTypeOf<Date>();
    expectTypeOf<(typeof sampleTable)['$inferSelect']['deletedAt']>().toEqualTypeOf<Date | null>();
  });

  it('基底カラムの型・NOT NULL・ブランドが崩れたテーブルは KeelTable を満たさない', () => {
    const base = keelBaseColumns('items');
    const nullableTenant = pgTable('nullable_tenant', {
      ...base,
      tenantId: text('tenant_id').$type<TenantId>(),
    });
    const unbrandedTenant = pgTable('unbranded_tenant', {
      ...base,
      tenantId: text('tenant_id').notNull(),
    });
    const numericTenant = pgTable('numeric_tenant', {
      ...base,
      tenantId: integer('tenant_id').notNull(),
    });
    const unbrandedVersion = pgTable('unbranded_version', {
      ...base,
      version: integer('version').notNull().default(1),
    });
    const textCreatedAt = pgTable('text_created_at', {
      ...base,
      createdAt: text('created_at').notNull(),
    });
    const notNullDeletedAt = pgTable('not_null_deleted_at', {
      ...base,
      deletedAt: timestamp('deleted_at', { withTimezone: true }).notNull(),
    });
    const booleanDeletedAt = pgTable('boolean_deleted_at', {
      ...base,
      deletedAt: boolean('deleted_at'),
    });

    expectTypeOf(nullableTenant).not.toExtend<KeelTable>();
    expectTypeOf(unbrandedTenant).not.toExtend<KeelTable>();
    expectTypeOf(numericTenant).not.toExtend<KeelTable>();
    expectTypeOf(unbrandedVersion).not.toExtend<KeelTable>();
    expectTypeOf(textCreatedAt).not.toExtend<KeelTable>();
    expectTypeOf(notNullDeletedAt).not.toExtend<KeelTable>();
    expectTypeOf(booleanDeletedAt).not.toExtend<KeelTable>();
  });

  it('id が主キーでない、または既定値を持たないテーブルは KeelTable を満たさない', () => {
    const base = keelBaseColumns('items');
    const idWithoutDefault = pgTable('id_without_default', {
      ...base,
      id: uuid('id').primaryKey().$type<TableRecordId<'items'>>(),
    });
    const idWithoutPrimaryKey = pgTable('id_without_primary_key', {
      ...base,
      id: uuid('id').defaultRandom().notNull().$type<TableRecordId<'items'>>(),
    });

    expectTypeOf(idWithoutDefault).not.toExtend<KeelTable>();
    expectTypeOf(idWithoutPrimaryKey).not.toExtend<KeelTable>();
  });

  it('6 つの基底カラムが想定した SQL カラム名・NOT NULL・既定値を持つ', () => {
    const config = getTableConfig(sampleTable);
    const byName = new Map(config.columns.map((column) => [column.name, column]));

    const idCol = byName.get('id');
    expect(idCol?.columnType).toBe('PgUUID');
    expect(idCol?.notNull).toBe(true);
    expect(idCol?.primary).toBe(true);
    expect(idCol?.hasDefault).toBe(true);

    const tenantIdCol = byName.get('tenant_id');
    expect(tenantIdCol?.columnType).toBe('PgText');
    expect(tenantIdCol?.notNull).toBe(true);
    expect(tenantIdCol?.hasDefault).toBe(false);

    const versionCol = byName.get('version');
    expect(versionCol?.columnType).toBe('PgInteger');
    expect(versionCol?.notNull).toBe(true);
    expect(versionCol?.hasDefault).toBe(true);
    expect(versionCol?.default).toBe(1);

    const createdAtCol = byName.get('created_at');
    expect(createdAtCol?.columnType).toBe('PgTimestamp');
    expect(createdAtCol?.getSQLType()).toBe('timestamp with time zone');
    expect(createdAtCol?.notNull).toBe(true);
    expect(createdAtCol?.hasDefault).toBe(true);

    const updatedAtCol = byName.get('updated_at');
    expect(updatedAtCol?.columnType).toBe('PgTimestamp');
    expect(updatedAtCol?.getSQLType()).toBe('timestamp with time zone');
    expect(updatedAtCol?.notNull).toBe(true);
    expect(updatedAtCol?.hasDefault).toBe(true);

    const deletedAtCol = byName.get('deleted_at');
    expect(deletedAtCol?.columnType).toBe('PgTimestamp');
    expect(deletedAtCol?.getSQLType()).toBe('timestamp with time zone');
    expect(deletedAtCol?.notNull).toBe(false);
    expect(deletedAtCol?.hasDefault).toBe(false);
  });
});
