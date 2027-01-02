import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { PGlite } from '@electric-sql/pglite';
import { escapeLikePattern } from '@keel/runtime';
import { asc, desc, eq, ilike, or, type SQL, sql, TransactionRollbackError } from 'drizzle-orm';
import { integer, jsonb, pgTable, text } from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/pglite';
import { err, errAsync, ok, okAsync, type ResultAsync } from 'neverthrow';
import { afterAll, beforeAll, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { z } from 'zod';
import { createScopedArchiveReader } from './archive.ts';
import { parseTenantId, parseUserId } from './auth-context.ts';
import type { AuthClaims, AuthContext } from './auth-context.type.ts';
import {
  newAbortedError,
  newAlreadyExistsError,
  newFailedPreconditionError,
  newInternalError,
  newInvalidArgumentError,
  newNotFoundError,
  newUnavailableError,
} from './errors.ts';
import type {
  FailedPreconditionError,
  InternalError,
  InvalidArgumentError,
  UnavailableError,
} from './errors.type.ts';
import { ApiErrorResponseSchema } from './http-error.type.ts';
import { createMemoryIdempotencyStore, IDEMPOTENCY_KEY_HEADER } from './idempotency.ts';
import { IdempotencyLeaseDurationMsSchema } from './idempotency.type.ts';
import { createKeelApp } from './keel-app.ts';
import { keelMutationRoute, keelRoute } from './keel-route.ts';
import { parsePaginationQuery } from './pagination.ts';
import { parseRecordId } from './record-id.ts';
import type { RecordId } from './record-id.type.ts';
import {
  createKeelDatabase,
  createScopedReader,
  createScopedRepo,
  createUnavailableKeelDatabase,
  mapDatabaseError,
  mapTransactionError,
  mapWriteDatabaseError,
  newScopedReader,
  parseMaxRows,
} from './scoped-repo.ts';
import type { MaxRows, ScopedTableIdGuard } from './scoped-repo.type.ts';
import { keelBaseColumns, keelTable, parseRecordVersion, tenantRef } from './table.ts';
import type { KeelTable, RecordVersion } from './table.type.ts';
import { openTx } from './tx-context.ts';
import type { RoTxContext, RwTxContext, TxExecutor } from './tx-context.type.ts';
import { validateZodSchema } from './validate-zod-schema.ts';

const invoicesTable = keelTable('invoices', {
  title: text('title').notNull(),
  amount: integer('amount').notNull(),
});

const lineItemsTable = keelTable('line_items', {
  invoiceId: tenantRef(invoicesTable, 'invoice_id'),
  quantity: integer('quantity').notNull(),
});

const documentsTable = keelTable('documents', {
  title: text('title').notNull(),
  metadata: jsonb('metadata').notNull(),
});

const authContext = (tenant: string): AuthContext<'admin'> => ({
  tenantId: parseTenantId(tenant)._unsafeUnwrap(),
  userId: parseUserId('user_1')._unsafeUnwrap(),
  role: 'admin',
});

const createInvoicesTableSql = `
  CREATE TABLE invoices (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id text NOT NULL,
    version integer NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz,
    title text NOT NULL,
    amount integer NOT NULL,
    UNIQUE (tenant_id, title)
  );
`;

const createLineItemsTableSql = `
  CREATE TABLE line_items (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id text NOT NULL,
    version integer NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz,
    invoice_id uuid NOT NULL REFERENCES invoices (id),
    quantity integer NOT NULL CONSTRAINT line_items_quantity_positive CHECK (quantity > 0)
  );
`;

const createDocumentsTableSql = `
  CREATE TABLE documents (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id text NOT NULL,
    version integer NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz,
    title text NOT NULL,
    metadata jsonb NOT NULL
  );
`;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const ID_TENANT_A_1 = '11111111-1111-4111-8111-111111111111';
const ID_TENANT_A_2 = '22222222-2222-4222-8222-222222222222';
const ID_TENANT_A_3 = '33333333-3333-4333-8333-333333333333';
const ID_TENANT_A_DELETED = '44444444-4444-4444-8444-444444444444';
const ID_TENANT_B_1 = '55555555-5555-4555-8555-555555555555';
const ID_MISSING = '99999999-9999-4999-8999-999999999999';

const recordId = (value: string): RecordId<'invoices'> =>
  parseRecordId('invoices', value)._unsafeUnwrap();
const lineItemId = (value: string): RecordId<'line_items'> =>
  parseRecordId('line_items', value)._unsafeUnwrap();
const documentId = (value: string): RecordId<'documents'> =>
  parseRecordId('documents', value)._unsafeUnwrap();
const malformedInvoiceId = validateZodSchema(
  z.custom<RecordId<'invoices'>>(() => true),
  'not-a-uuid',
)._unsafeUnwrap();
const recordVersion = (value: number): RecordVersion => parseRecordVersion(value)._unsafeUnwrap();

const maxRows = (value: number): MaxRows => parseMaxRows(value)._unsafeUnwrap();

const firstPage = parsePaginationQuery({})._unsafeUnwrap();

const FIXED_NOW = new Date('2026-01-01T00:00:00.000Z');
const fixedClock = { now: () => FIXED_NOW };

const openRepo = <TTable extends KeelTable>(
  tenant: string,
  table: TTable & ScopedTableIdGuard<TTable>,
  executor: TxExecutor = drizzle(client),
) =>
  createScopedRepo<TTable>(
    openTx(authContext(tenant), 'readWrite', { executor, ...fixedClock }).tx,
    table,
  );

const PGLITE_STARTUP_TIMEOUT_MS = 60_000;

let client: PGlite;

beforeAll(async () => {
  client = new PGlite();
  await client.waitReady;
  await client.exec(createInvoicesTableSql);
  await client.exec(createLineItemsTableSql);
  await client.exec(createDocumentsTableSql);
}, PGLITE_STARTUP_TIMEOUT_MS);

afterAll(async () => {
  if (client !== undefined && !client.closed) {
    await client.close();
  }
});

describe('mapDatabaseError', () => {
  it('接続障害を示す Node エラーコードは Unavailable に変換する', () => {
    expect(mapDatabaseError({ code: 'ECONNREFUSED' })).toEqual(newUnavailableError());
    expect(mapDatabaseError({ code: 'ECONNRESET' })).toEqual(newUnavailableError());
    expect(mapDatabaseError({ code: 'ETIMEDOUT' })).toEqual(newUnavailableError());
  });

  it('PostgreSQL の接続系 SQLSTATE (08 クラス) や停止コードは Unavailable に変換する', () => {
    expect(mapDatabaseError({ code: '08006' })).toEqual(newUnavailableError());
    expect(mapDatabaseError({ code: '08001' })).toEqual(newUnavailableError());
    expect(mapDatabaseError({ code: '57P01' })).toEqual(newUnavailableError());
    expect(mapDatabaseError({ code: '57P02' })).toEqual(newUnavailableError());
    expect(mapDatabaseError({ code: '57P03' })).toEqual(newUnavailableError());
    expect(mapDatabaseError({ code: '53300' })).toEqual(newUnavailableError());
  });

  it('cause にラップされたエラーコードも読み取って Unavailable に変換する', () => {
    const wrapped = new Error('query failed', { cause: { code: '57P01' } });

    expect(mapDatabaseError(wrapped)).toEqual(newUnavailableError());
  });

  it('cause が null や文字列でもトップレベルのエラーコードで Unavailable に変換する', () => {
    expect(mapDatabaseError({ code: 'ECONNRESET', cause: null })).toEqual(newUnavailableError());
    expect(mapDatabaseError({ code: '57P01', cause: 'terminated' })).toEqual(newUnavailableError());
  });

  it('多段にラップされた cause のエラーコードも読み取って Unavailable に変換する', () => {
    const nested = new Error('drizzle', {
      cause: new Error('pool', { cause: { code: 'ECONNREFUSED' } }),
    });

    expect(mapDatabaseError(nested)).toEqual(newUnavailableError());
  });

  it('循環した cause チェーンは打ち切って Internal に変換する', () => {
    const first = new Error('first');
    const second = new Error('second', { cause: first });
    Object.defineProperty(first, 'cause', { value: second });

    expect(mapDatabaseError(first)).toEqual(newInternalError(first));
  });

  it('その他のエラーや非オブジェクトの原因は Internal に変換し原因を保持する', () => {
    const syntaxError = { code: '42601' };
    const plainError = new Error('unexpected');

    expect(mapDatabaseError(syntaxError)).toEqual(newInternalError(syntaxError));
    expect(mapDatabaseError(plainError)).toEqual(newInternalError(plainError));
    expect(mapDatabaseError('raw string')).toEqual(newInternalError('raw string'));
    expect(mapDatabaseError(null)).toEqual(newInternalError(null));
  });

  it.each(['22021', '22P05'])(
    'SQLSTATE %s は mapDatabaseError では Internal のまま保つ',
    (code) => {
      const cause = { code };

      expect(mapDatabaseError(cause)).toEqual(newInternalError(cause));
    },
  );
});

describe('mapWriteDatabaseError', () => {
  const invalidArgument = newInvalidArgumentError('入力内容を確認してください');

  it.each([
    ['23503', '外部キー制約違反'],
    ['22003', '数値の範囲外'],
    ['22P02', '不正な入力表現'],
    ['23514', 'CHECK 制約違反'],
  ])('SQLSTATE %s (%s) は InvalidArgument に変換する', (code) => {
    expect(mapWriteDatabaseError({ code })).toEqual(invalidArgument);
  });

  it.each([
    ['22021', 'UTF-8 不正バイト列 (U+0000)'],
    ['22P05', 'jsonb 非対応 Unicode エスケープ (\\u0000)'],
  ])('SQLSTATE %s (%s) は InvalidArgument に変換する', (code) => {
    expect(mapWriteDatabaseError({ code })).toEqual(invalidArgument);
    const nested = new Error('drizzle', { cause: new Error('pg', { cause: { code } }) });
    expect(mapWriteDatabaseError(nested)).toEqual(invalidArgument);
  });

  it('22021 / 22P05 の変換結果に生の DB エラー文や入力値を含めない', () => {
    const utf8Cause = {
      code: '22021',
      message: 'invalid byte sequence for encoding "UTF8": 0x00 (secret-input)',
    };
    const jsonbCause = {
      code: '22P05',
      message: 'unsupported Unicode escape sequence',
      detail: '\\u0000 cannot be converted to text. (secret-json)',
    };

    const utf8Mapped = mapWriteDatabaseError(utf8Cause);
    const jsonbMapped = mapWriteDatabaseError(jsonbCause);

    expect(utf8Mapped).toEqual(invalidArgument);
    expect(jsonbMapped).toEqual(invalidArgument);
    expect(JSON.stringify(utf8Mapped)).not.toContain('UTF8');
    expect(JSON.stringify(utf8Mapped)).not.toContain('secret-input');
    expect(JSON.stringify(jsonbMapped)).not.toContain('Unicode');
    expect(JSON.stringify(jsonbMapped)).not.toContain('secret-json');
  });

  it.each(['23503', '22003', '22P02', '23514'])(
    'cause にラップされた SQLSTATE %s も InvalidArgument に変換する',
    (code) => {
      const nested = new Error('drizzle', { cause: new Error('pg', { cause: { code } }) });

      expect(mapWriteDatabaseError(nested)).toEqual(invalidArgument);
    },
  );

  it('制約名や SQL などの生のエラー内容をメッセージに含めない', () => {
    const cause = {
      code: '23514',
      message: 'new row for relation "line_items" violates check constraint "secret_check"',
      constraint: 'secret_check',
    };

    expect(mapWriteDatabaseError(cause)).toEqual(invalidArgument);
    expect(JSON.stringify(mapWriteDatabaseError(cause))).not.toContain('secret_check');
  });

  it('一意制約違反 (23505) は引き続き AlreadyExists に変換する', () => {
    expect(mapWriteDatabaseError({ code: '23505' })).toEqual(newAlreadyExistsError());
  });

  it('接続障害は Unavailable、その他は Internal に変換する', () => {
    const syntaxError = { code: '42601' };

    expect(mapWriteDatabaseError({ code: '57P01' })).toEqual(newUnavailableError());
    expect(mapWriteDatabaseError(syntaxError)).toEqual(newInternalError(syntaxError));
  });
});

describe('parseMaxRows', () => {
  it.each([1, 500, 10_000])('1 以上 10,000 以下の整数 %d を受け入れる', (value) => {
    expect(parseMaxRows(value)._unsafeUnwrap()).toBe(value);
  });

  it.each([0, -1, 1.5, Number.NaN])('%d は InvalidArgument を返す', (value) => {
    expect(parseMaxRows(value)).toEqual(
      err(newInvalidArgumentError('読み取り上限件数は1以上の整数で指定してください')),
    );
  });

  it.each([10_001, 1_000_000_000, Number.MAX_SAFE_INTEGER, Number.POSITIVE_INFINITY])(
    '基盤の上限を超える %d は、上限の値と代わりの方法を示して InvalidArgument を返す',
    (value) => {
      expect(parseMaxRows(value)).toEqual(
        err(
          newInvalidArgumentError(
            '読み取り上限件数は10000以下で指定してください。超える場合はページ単位で処理してください',
          ),
        ),
      );
    },
  );
});

describe('テーブル別の ID', () => {
  type InvoiceRepo = ReturnType<typeof createScopedRepo<typeof invoicesTable>>;
  type LineItemReader = ReturnType<typeof createScopedReader<typeof lineItemsTable>>;
  type LineItemValues = Parameters<
    ReturnType<typeof createScopedRepo<typeof lineItemsTable>>['insert']
  >[0];

  it('findById・update・softDelete・lockById は、そのテーブルの ID を受け取る', () => {
    type InvoiceId = RecordId<'invoices'>;

    expectTypeOf<Parameters<InvoiceRepo['findById']>[0]>().toEqualTypeOf<InvoiceId>();
    expectTypeOf<Parameters<InvoiceRepo['update']>[0]>().toEqualTypeOf<InvoiceId>();
    expectTypeOf<Parameters<InvoiceRepo['softDelete']>[0]>().toEqualTypeOf<InvoiceId>();
    expectTypeOf<Parameters<InvoiceRepo['lockById']>[0]>().toEqualTypeOf<InvoiceId>();
    expectTypeOf<Parameters<LineItemReader['findById']>[0]>().toEqualTypeOf<
      RecordId<'line_items'>
    >();
  });

  it('別テーブルの ID・テーブル名のない ID・素の文字列は findById の引数の型を満たさない', () => {
    type FindByIdParameters = Parameters<InvoiceRepo['findById']>;

    expectTypeOf<[RecordId<'invoices'>]>().toExtend<FindByIdParameters>();
    expectTypeOf<[RecordId<'line_items'>]>().not.toExtend<FindByIdParameters>();
    expectTypeOf<[RecordId<string>]>().not.toExtend<FindByIdParameters>();
    expectTypeOf<[string]>().not.toExtend<FindByIdParameters>();
  });

  it('テーブル名と違う名前の ID を持つテーブルは、リポジトリの引数の型を満たさない', () => {
    const matched = pgTable('clients', { ...keelBaseColumns('clients') });
    const mismatched = pgTable('invoices', { ...keelBaseColumns('clients') });

    expectTypeOf(matched).toExtend<Parameters<typeof createScopedReader<typeof matched>>[1]>();
    expectTypeOf(matched).toExtend<Parameters<typeof createScopedRepo<typeof matched>>[1]>();
    expectTypeOf(mismatched).toExtend<KeelTable>();
    expectTypeOf(mismatched).not.toExtend<
      Parameters<typeof createScopedReader<typeof mismatched>>[1]
    >();
    expectTypeOf(mismatched).not.toExtend<
      Parameters<typeof createScopedRepo<typeof mismatched>>[1]
    >();
  });

  it('テーブル名が決まらないテーブルは、リポジトリの引数の型を満たさない', () => {
    const tableName: string = 'invoices';
    const widened = pgTable(tableName, { ...keelBaseColumns('clients') });
    const widenedBoth = pgTable(tableName, { ...keelBaseColumns(tableName) });

    expectTypeOf<Parameters<typeof createScopedReader<KeelTable>>[1]>().toBeNever();
    expectTypeOf<Parameters<typeof createScopedRepo<KeelTable>>[1]>().toBeNever();
    expectTypeOf<Parameters<typeof createScopedReader<typeof widened>>[1]>().toBeNever();
    expectTypeOf<Parameters<typeof createScopedRepo<typeof widened>>[1]>().toBeNever();
    expectTypeOf<Parameters<typeof createScopedReader<typeof widenedBoth>>[1]>().toBeNever();
    expectTypeOf<Parameters<typeof createScopedRepo<typeof widenedBoth>>[1]>().toBeNever();
  });

  it('テーブル名や ID の名前がユニオンのテーブルは、リポジトリの引数の型を満たさない', () => {
    const readUnionName = (): 'invoices' | 'clients' => 'clients';
    const unionId = pgTable('invoices', { ...keelBaseColumns(readUnionName()) });
    const unionBoth = pgTable(readUnionName(), { ...keelBaseColumns(readUnionName()) });

    expectTypeOf<Parameters<typeof createScopedReader<typeof unionId>>[1]>().toBeNever();
    expectTypeOf<Parameters<typeof createScopedRepo<typeof unionId>>[1]>().toBeNever();
    expectTypeOf<Parameters<typeof createScopedReader<typeof unionBoth>>[1]>().toBeNever();
    expectTypeOf<Parameters<typeof createScopedRepo<typeof unionBoth>>[1]>().toBeNever();
  });

  it('参照カラムへの書き込みは、参照先のテーブルの ID だけを受け取る', () => {
    expectTypeOf<{
      invoiceId: RecordId<'invoices'>;
      quantity: number;
    }>().toExtend<LineItemValues>();
    expectTypeOf<{
      invoiceId: RecordId<'line_items'>;
      quantity: number;
    }>().not.toExtend<LineItemValues>();
    expectTypeOf<{ invoiceId: string; quantity: number }>().not.toExtend<LineItemValues>();
  });

  it('読み出した行の参照カラムを、そのまま参照先テーブルの findById に渡せる', async () => {
    const invoiceRepo = openRepo('tenant_a', invoicesTable);
    const itemRepo = openRepo('tenant_a', lineItemsTable);

    const found = await invoiceRepo
      .insert({ title: 'Referenced', amount: 100 })
      .andThen((invoice) => itemRepo.insert({ invoiceId: invoice.id, quantity: 1 }))
      .andThen((item) => itemRepo.findById(item.id))
      .andThen((item) => invoiceRepo.findById(item.invoiceId));

    expect(found._unsafeUnwrap().title).toBe('Referenced');
  });
});

describe('createScopedRepo (読み取り)', () => {
  beforeEach(async () => {
    await client.exec(`
      ROLLBACK;
      TRUNCATE line_items, invoices RESTART IDENTITY CASCADE;
      INSERT INTO invoices (id, tenant_id, version, title, amount, deleted_at) VALUES
        ('${ID_TENANT_A_1}', 'tenant_a', 1, 'Alpha', 1000, NULL),
        ('${ID_TENANT_A_2}', 'tenant_a', 2, 'Beta', 2000, NULL),
        ('${ID_TENANT_A_3}', 'tenant_a', 1, 'Gamma', 3000, NULL),
        ('${ID_TENANT_A_DELETED}', 'tenant_a', 1, 'Deleted', 9999, now()),
        ('${ID_TENANT_B_1}', 'tenant_b', 1, 'OtherTenant', 5000, NULL);
    `);
  });

  describe('findById', () => {
    it('自テナントの有効な行を型付きで取得できる', async () => {
      const repoA = openRepo('tenant_a', invoicesTable);

      const result = await repoA.findById(recordId(ID_TENANT_A_1));

      expect(result.isOk()).toBe(true);
      const row = result._unsafeUnwrap();
      expect(row.id).toBe(ID_TENANT_A_1);
      expect(row.tenantId).toBe('tenant_a');
      expect(row.version).toBe(1);
      expect(row.title).toBe('Alpha');
      expect(row.amount).toBe(1000);
      expect(row.deletedAt).toBeNull();
      expectTypeOf(row.id).toEqualTypeOf<RecordId<'invoices'>>();
      expectTypeOf(row.version).toEqualTypeOf<RecordVersion>();
      expectTypeOf(row.title).toEqualTypeOf<string>();
    });

    it('別テナントの行は NotFound を返す', async () => {
      const repoB = openRepo('tenant_b', invoicesTable);

      const result = await repoB.findById(recordId(ID_TENANT_A_1));

      expect(result.isErr()).toBe(true);
      expect(result._unsafeUnwrapErr()).toEqual(newNotFoundError());
    });

    it('論理削除済みの行は NotFound を返す', async () => {
      const repoA = openRepo('tenant_a', invoicesTable);

      const result = await repoA.findById(recordId(ID_TENANT_A_DELETED));

      expect(result.isErr()).toBe(true);
      expect(result._unsafeUnwrapErr()).toEqual(newNotFoundError());
    });

    it('存在しない ID は NotFound を返す', async () => {
      const repoA = openRepo('tenant_a', invoicesTable);

      const result = await repoA.findById(recordId(ID_MISSING));

      expect(result.isErr()).toBe(true);
      expect(result._unsafeUnwrapErr()).toEqual(newNotFoundError());
    });
  });

  describe('findPage', () => {
    it('自テナントの未削除行のみを取得し、別テナント行と論理削除行を除外する', async () => {
      const repoA = openRepo('tenant_a', invoicesTable);
      const repoB = openRepo('tenant_b', invoicesTable);

      const rowsA = (
        await repoA.findPage({ orderBy: [asc(invoicesTable.amount)], pagination: firstPage })
      )._unsafeUnwrap();
      const rowsB = (await repoB.findPage({ pagination: firstPage }))._unsafeUnwrap();

      expect(rowsA.map((row) => row.title)).toEqual(['Alpha', 'Beta', 'Gamma']);
      expect(rowsB.map((row) => row.title)).toEqual(['OtherTenant']);
    });

    it('追加の where 条件と並び順・ページネーションを適用する', async () => {
      const repoA = openRepo('tenant_a', invoicesTable);

      const filtered = (
        await repoA.findPage({
          where: eq(invoicesTable.title, 'Beta'),
          pagination: firstPage,
        })
      )._unsafeUnwrap();
      expect(filtered.map((row) => row.id)).toEqual([ID_TENANT_A_2]);

      const page2 = (
        await repoA.findPage({
          orderBy: [desc(invoicesTable.amount)],
          pagination: parsePaginationQuery({ page: 2, limit: 2 })._unsafeUnwrap(),
        })
      )._unsafeUnwrap();
      expect(page2.map((row) => row.title)).toEqual(['Alpha']);
    });

    it('追加の where で別テナントの ID を指定しても取得できない', async () => {
      const repoA = openRepo('tenant_a', invoicesTable);

      const rows = (
        await repoA.findPage({
          where: eq(invoicesTable.id, recordId(ID_TENANT_B_1)),
          pagination: firstPage,
        })
      )._unsafeUnwrap();

      expect(rows).toEqual([]);
    });

    it('括弧なしの OR を含む where でも別テナント行と論理削除行を返さない', async () => {
      const repoA = openRepo('tenant_a', invoicesTable);

      const rows = (
        await repoA.findPage({
          where: sql`${invoicesTable.amount} = 1000 OR ${invoicesTable.amount} >= 5000`,
          orderBy: [asc(invoicesTable.amount)],
          pagination: firstPage,
        })
      )._unsafeUnwrap();

      expect(rows.map((row) => row.id)).toEqual([ID_TENANT_A_1]);
    });
  });

  describe('findPage (ページ境界)', () => {
    const BULK_ROW_COUNT = 25;
    const bulkIds = Array.from(
      { length: BULK_ROW_COUNT },
      (_, index) => `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
    );

    beforeEach(async () => {
      const values = [...bulkIds]
        .reverse()
        .map((id) => `('${id}', 'tenant_c', 1, 'Bulk ${id}', 500, NULL)`)
        .join(',\n');
      await client.exec(
        `INSERT INTO invoices (id, tenant_id, version, title, amount, deleted_at) VALUES ${values};`,
      );
    });

    it('指定したページの件数だけを返し、count は全件を返す', async () => {
      const repoC = openRepo('tenant_c', invoicesTable);

      const rows = (await repoC.findPage({ pagination: firstPage }))._unsafeUnwrap();
      const total = (await repoC.count())._unsafeUnwrap();

      expect(rows).toHaveLength(20);
      expect(total).toBe(BULK_ROW_COUNT);
    });

    it('pagination は必須で、引数や pagination を省略した呼び出しは型エラーになる', () => {
      const repoC = openRepo('tenant_c', invoicesTable);
      type FindPageParams = Parameters<typeof repoC.findPage>;

      expectTypeOf<[]>().not.toExtend<FindPageParams>();
      expectTypeOf<Omit<FindPageParams[0], 'pagination'>>().not.toExtend<FindPageParams[0]>();
      expectTypeOf<undefined>().not.toExtend<FindPageParams[0]['pagination']>();
    });

    it('orderBy のキーが同値でも主キーで決定的に並び、ページ間で重複や欠落がない', async () => {
      const repoC = openRepo('tenant_c', invoicesTable);
      const orderBy = [asc(invoicesTable.amount)];

      const page1 = (
        await repoC.findPage({
          orderBy,
          pagination: parsePaginationQuery({ page: 1, limit: 20 })._unsafeUnwrap(),
        })
      )._unsafeUnwrap();
      const page2 = (
        await repoC.findPage({
          orderBy,
          pagination: parsePaginationQuery({ page: 2, limit: 20 })._unsafeUnwrap(),
        })
      )._unsafeUnwrap();

      expect([...page1, ...page2].map((row) => row.id)).toEqual(bulkIds);
    });

    it('orderBy を省略しても主キー順で決定的に並ぶ', async () => {
      const repoC = openRepo('tenant_c', invoicesTable);

      const rows = (
        await repoC.findPage({
          pagination: parsePaginationQuery({ page: 1, limit: 100 })._unsafeUnwrap(),
        })
      )._unsafeUnwrap();

      expect(rows.map((row) => row.id)).toEqual(bulkIds);
    });
  });

  describe('findAllBounded', () => {
    it('max が既定のページサイズを超えていても、上限ちょうどの全件を主キー順で返す', async () => {
      const ids = Array.from(
        { length: 25 },
        (_, index) => `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
      );
      const values = [...ids]
        .reverse()
        .map((id) => `('${id}', 'tenant_c', 1, 'Bulk ${id}', 500, NULL)`)
        .join(',');
      await client.exec(
        `INSERT INTO invoices (id, tenant_id, version, title, amount, deleted_at) VALUES ${values};`,
      );
      const repoC = openRepo('tenant_c', invoicesTable);

      const rows = await repoC.findAllBounded({
        orderBy: [asc(invoicesTable.amount)],
        max: maxRows(25),
      });

      expect(rows._unsafeUnwrap().map((row) => row.id)).toEqual(ids);
    });

    it('max を 1 件でも超えると切り詰めた配列ではなく FailedPrecondition を返す', async () => {
      const repoA = openRepo('tenant_a', invoicesTable);

      const result = await repoA.findAllBounded({ max: maxRows(2) });

      expect(result).toEqual(
        err(
          newFailedPreconditionError(
            '対象データが上限の2件を超えています。条件を絞り込んでください',
          ),
        ),
      );
    });

    it('読み取りは max + 1 件で打ち切る', async () => {
      const captured: { readonly query: string; readonly params: readonly unknown[] }[] = [];
      const db = drizzle(client, {
        logger: { logQuery: (query, params) => captured.push({ query, params }) },
      });
      const repoA = openRepo('tenant_a', invoicesTable, db);

      await repoA.findAllBounded({ max: maxRows(2) });

      expect(captured).toHaveLength(1);
      expect(captured[0]?.query).toMatch(/order by "invoices"\."id" asc limit \$2$/);
      expect(captured[0]?.params).toEqual(['tenant_a', 3]);
    });

    it('別テナント行と論理削除行を返さず、上限の件数にも数えない', async () => {
      const repoA = openRepo('tenant_a', invoicesTable);

      const rows = await repoA.findAllBounded({
        where: sql`${invoicesTable.amount} = 1000 OR ${invoicesTable.amount} >= 5000`,
        max: maxRows(1),
      });

      expect(rows._unsafeUnwrap().map((row) => row.id)).toEqual([ID_TENANT_A_1]);
    });

    it('該当行がなければ空配列を返す', async () => {
      const repoA = openRepo('tenant_a', invoicesTable);

      const rows = await repoA.findAllBounded({
        where: eq(invoicesTable.title, 'Missing'),
        max: maxRows(1),
      });

      expect(rows._unsafeUnwrap()).toEqual([]);
    });

    it('max は必須で素の number を受け付けず、超過エラーが戻り値の型に現れる', () => {
      const repoA = openRepo('tenant_a', invoicesTable);
      type FindAllBounded = typeof repoA.findAllBounded;
      type Failure = ReturnType<Awaited<ReturnType<FindAllBounded>>['_unsafeUnwrapErr']>;

      expectTypeOf<[]>().not.toExtend<Parameters<FindAllBounded>>();
      expectTypeOf<Omit<Parameters<FindAllBounded>[0], 'max'>>().not.toExtend<
        Parameters<FindAllBounded>[0]
      >();
      expectTypeOf<number>().not.toExtend<Parameters<FindAllBounded>[0]['max']>();
      expectTypeOf<Failure>().toEqualTypeOf<
        FailedPreconditionError | InvalidArgumentError | UnavailableError | InternalError
      >();
    });
  });

  describe('count', () => {
    it('自テナントの未削除行のみを件数カウントする', async () => {
      const repoA = openRepo('tenant_a', invoicesTable);
      const repoB = openRepo('tenant_b', invoicesTable);

      expect((await repoA.count())._unsafeUnwrap()).toBe(3);
      expect((await repoB.count())._unsafeUnwrap()).toBe(1);
    });

    it('追加の where 条件を適用して件数を数える', async () => {
      const repoA = openRepo('tenant_a', invoicesTable);

      const total = (await repoA.count(eq(invoicesTable.title, 'Alpha')))._unsafeUnwrap();

      expect(total).toBe(1);
    });

    it('括弧なしの OR を含む where でも別テナント行と論理削除行を数えない', async () => {
      const repoA = openRepo('tenant_a', invoicesTable);

      const total = (
        await repoA.count(sql`${invoicesTable.amount} = 1000 OR ${invoicesTable.amount} >= 5000`)
      )._unsafeUnwrap();

      expect(total).toBe(1);
    });
  });

  describe('DB 障害時のエラーハンドリング', () => {
    let closedClient: PGlite;

    beforeAll(async () => {
      closedClient = new PGlite();
      await closedClient.waitReady;
      await closedClient.exec(createInvoicesTableSql);
    }, PGLITE_STARTUP_TIMEOUT_MS);

    afterAll(async () => {
      if (closedClient !== undefined && !closedClient.closed) {
        await closedClient.close();
      }
    });

    it('クローズ済みの PGlite へのクエリは reject せず Err を返す', async () => {
      const db = drizzle(closedClient);
      const repoA = openRepo('tenant_a', invoicesTable, db);
      await closedClient.close();

      const byId = await repoA.findById(recordId(ID_TENANT_A_1));
      const page = await repoA.findPage({ pagination: firstPage });
      const all = await repoA.findAllBounded({ max: maxRows(10) });
      const total = await repoA.count();

      expect(all._unsafeUnwrapErr().kind).toBe('Internal');
      expect(byId._unsafeUnwrapErr().kind).toBe('Internal');
      expect(page._unsafeUnwrapErr().kind).toBe('Internal');
      expect(total._unsafeUnwrapErr().kind).toBe('Internal');
    });
  });
});

describe('createScopedRepo (書き込み)', () => {
  beforeEach(async () => {
    await client.exec(`
      ROLLBACK;
      TRUNCATE line_items, invoices RESTART IDENTITY CASCADE;
      INSERT INTO invoices (id, tenant_id, version, title, amount, deleted_at) VALUES
        ('${ID_TENANT_A_1}', 'tenant_a', 1, 'Alpha', 1000, NULL),
        ('${ID_TENANT_A_DELETED}', 'tenant_a', 1, 'Deleted', 9999, now()),
        ('${ID_TENANT_B_1}', 'tenant_b', 1, 'OtherTenant', 5000, NULL);
    `);
  });

  describe('insert', () => {
    it('ctx のテナント ID と version 1 を自動付与して行を作成する', async () => {
      const repoA = openRepo('tenant_a', invoicesTable);

      const result = await repoA.insert({ title: 'Delta', amount: 4000 });

      expect(result.isOk()).toBe(true);
      const inserted = result._unsafeUnwrap();
      expect(inserted.tenantId).toBe('tenant_a');
      expect(inserted.version).toBe(1);
      expect(inserted.title).toBe('Delta');
      expect(inserted.amount).toBe(4000);
      expect(inserted.deletedAt).toBeNull();
      expect(inserted.createdAt).toBeInstanceOf(Date);
      expect(inserted.updatedAt).toBeInstanceOf(Date);
      expectTypeOf(inserted.id).toEqualTypeOf<RecordId<'invoices'>>();
      expectTypeOf(inserted.version).toEqualTypeOf<RecordVersion>();
      expectTypeOf<Parameters<typeof repoA.insert>[0]>().toEqualTypeOf<{
        title: string;
        amount: number;
      }>();

      const fetched = (await repoA.findById(inserted.id))._unsafeUnwrap();
      expect(fetched.title).toBe('Delta');
    });

    it('一意制約違反 (23505) のときは AlreadyExists を返す', async () => {
      const repoA = openRepo('tenant_a', invoicesTable);

      const result = await repoA.insert({ title: 'Alpha', amount: 1500 });

      expect(result.isErr()).toBe(true);
      expect(result._unsafeUnwrapErr()).toEqual(newAlreadyExistsError());
    });

    it('values に紛れた id や基底カラム・テーブル外のキーは無視して新しい ID で作成する', async () => {
      const repoB = openRepo('tenant_b', invoicesTable);
      const forged = {
        id: ID_TENANT_A_1,
        tenantId: 'tenant_a',
        version: 99,
        deletedAt: new Date(),
        unknownColumn: 'x',
        title: 'Delta',
        amount: 4000,
      };

      const result = await repoB.insert(forged);

      const inserted = result._unsafeUnwrap();
      expect(inserted.id).not.toBe(ID_TENANT_A_1);
      expect(inserted.tenantId).toBe('tenant_b');
      expect(inserted.version).toBe(1);
      expect(inserted.deletedAt).toBeNull();
      expect(inserted.title).toBe('Delta');
    });

    it.each([
      ['別テナント', ID_TENANT_B_1],
      ['自テナント', ID_TENANT_A_1],
    ])(
      'Object.assign で%sの既存 id を紛れ込ませても id を無視して新しい UUID で作成する',
      async (_label, existingId) => {
        const repoA = openRepo('tenant_a', invoicesTable);
        const repoB = openRepo('tenant_b', invoicesTable);
        const values = Object.assign({ title: 'Injected', amount: 4000 }, { id: existingId });

        const inserted = (await repoA.insert(values))._unsafeUnwrap();

        expect(inserted.id).not.toBe(existingId);
        expect(inserted.id).toMatch(UUID_PATTERN);
        expect(inserted.tenantId).toBe('tenant_a');
        expect(inserted.title).toBe('Injected');
        expect((await repoA.findById(inserted.id))._unsafeUnwrap().title).toBe('Injected');
        expect((await repoB.findById(recordId(ID_TENANT_B_1)))._unsafeUnwrap()).toMatchObject({
          tenantId: 'tenant_b',
          version: 1,
          title: 'OtherTenant',
          amount: 5000,
        });
        expect((await repoA.findById(recordId(ID_TENANT_A_1)))._unsafeUnwrap()).toMatchObject({
          tenantId: 'tenant_a',
          version: 1,
          title: 'Alpha',
          amount: 1000,
        });
      },
    );

    it('注入した時刻を createdAt と updatedAt に設定する', async () => {
      const repoA = openRepo('tenant_a', invoicesTable);

      const inserted = (await repoA.insert({ title: 'Delta', amount: 4000 }))._unsafeUnwrap();

      expect(inserted.createdAt).toEqual(FIXED_NOW);
      expect(inserted.updatedAt).toEqual(FIXED_NOW);
    });
  });

  describe('update', () => {
    it('一致するバージョンで更新すると値が反映され version が 1 増える', async () => {
      const repoA = openRepo('tenant_a', invoicesTable);

      const result = await repoA.update(recordId(ID_TENANT_A_1), recordVersion(1), {
        amount: 1500,
      });

      expect(result.isOk()).toBe(true);
      const updated = result._unsafeUnwrap();
      expect(updated.id).toBe(ID_TENANT_A_1);
      expect(updated.version).toBe(2);
      expect(updated.title).toBe('Alpha');
      expect(updated.amount).toBe(1500);
      expect(updated.updatedAt).toEqual(FIXED_NOW);
    });

    it('values に紛れた id や基底カラム・テーブル外のキーは無視する', async () => {
      const repoA = openRepo('tenant_a', invoicesTable);
      const forged = {
        id: ID_MISSING,
        tenantId: 'tenant_b',
        version: 99,
        deletedAt: new Date(),
        unknownColumn: 'x',
        amount: 1500,
      };

      const updated = (
        await repoA.update(recordId(ID_TENANT_A_1), recordVersion(1), forged)
      )._unsafeUnwrap();

      expect(updated.id).toBe(ID_TENANT_A_1);
      expect(updated.tenantId).toBe('tenant_a');
      expect(updated.version).toBe(2);
      expect(updated.deletedAt).toBeNull();
      expect(updated.amount).toBe(1500);
    });

    it('更新値は 1 つ以上の業務カラムの指定を型で要求する', () => {
      const repoA = openRepo('tenant_a', invoicesTable);

      expectTypeOf<{ amount: number }>().toExtend<Parameters<typeof repoA.update>[2]>();
      expectTypeOf<{ title: string }>().toExtend<Parameters<typeof repoA.update>[2]>();
      expectTypeOf<Record<string, never>>().not.toExtend<Parameters<typeof repoA.update>[2]>();
    });

    it('古いバージョンを指定すると Aborted を返し行を変更しない', async () => {
      const repoA = openRepo('tenant_a', invoicesTable);

      const result = await repoA.update(recordId(ID_TENANT_A_1), recordVersion(2), {
        amount: 9999,
      });

      expect(result.isErr()).toBe(true);
      expect(result._unsafeUnwrapErr()).toEqual(newAbortedError());

      const current = (await repoA.findById(recordId(ID_TENANT_A_1)))._unsafeUnwrap();
      expect(current.version).toBe(1);
      expect(current.amount).toBe(1000);
    });

    it('一意制約違反 (23505) のときは AlreadyExists を返し行を変更しない', async () => {
      await client.exec(`
        INSERT INTO invoices (id, tenant_id, version, title, amount, deleted_at) VALUES
          ('${ID_TENANT_A_2}', 'tenant_a', 1, 'Beta', 2000, NULL);
      `);
      const repoA = openRepo('tenant_a', invoicesTable);

      const result = await repoA.update(recordId(ID_TENANT_A_1), recordVersion(1), {
        title: 'Beta',
      });

      expect(result.isErr()).toBe(true);
      expect(result._unsafeUnwrapErr()).toEqual(newAlreadyExistsError());

      const current = (await repoA.findById(recordId(ID_TENANT_A_1)))._unsafeUnwrap();
      expect(current.version).toBe(1);
      expect(current.title).toBe('Alpha');
    });

    it('別テナントの行は NotFound を返し元の行を変更しない', async () => {
      const repoA = openRepo('tenant_a', invoicesTable);
      const repoB = openRepo('tenant_b', invoicesTable);

      const result = await repoB.update(recordId(ID_TENANT_A_1), recordVersion(1), {
        amount: 9999,
      });

      expect(result.isErr()).toBe(true);
      expect(result._unsafeUnwrapErr()).toEqual(newNotFoundError());

      const untouched = (await repoA.findById(recordId(ID_TENANT_A_1)))._unsafeUnwrap();
      expect(untouched.version).toBe(1);
      expect(untouched.amount).toBe(1000);
    });

    it('論理削除済みや存在しない行の更新は NotFound を返す', async () => {
      const repoA = openRepo('tenant_a', invoicesTable);

      const deletedResult = await repoA.update(recordId(ID_TENANT_A_DELETED), recordVersion(1), {
        amount: 100,
      });
      const missingResult = await repoA.update(recordId(ID_MISSING), recordVersion(1), {
        amount: 100,
      });

      expect(deletedResult._unsafeUnwrapErr()).toEqual(newNotFoundError());
      expect(missingResult._unsafeUnwrapErr()).toEqual(newNotFoundError());
    });
  });

  describe('softDelete', () => {
    it('一致するバージョンで論理削除すると deletedAt が設定され読み取りから除外される', async () => {
      const repoA = openRepo('tenant_a', invoicesTable);

      const result = await repoA.softDelete(recordId(ID_TENANT_A_1), recordVersion(1));

      expect(result.isOk()).toBe(true);
      const deleted = result._unsafeUnwrap();
      expect(deleted.id).toBe(ID_TENANT_A_1);
      expect(deleted.version).toBe(2);
      expect(deleted.deletedAt).toEqual(FIXED_NOW);
      expect(deleted.updatedAt).toEqual(FIXED_NOW);

      expect((await repoA.findById(recordId(ID_TENANT_A_1)))._unsafeUnwrapErr()).toEqual(
        newNotFoundError(),
      );
      expect((await repoA.findPage({ pagination: firstPage }))._unsafeUnwrap()).toEqual([]);
      expect((await repoA.count())._unsafeUnwrap()).toBe(0);
    });

    it('古いバージョンでの論理削除は Aborted を返し行を削除しない', async () => {
      const repoA = openRepo('tenant_a', invoicesTable);

      const result = await repoA.softDelete(recordId(ID_TENANT_A_1), recordVersion(2));

      expect(result.isErr()).toBe(true);
      expect(result._unsafeUnwrapErr()).toEqual(newAbortedError());

      const stillActive = (await repoA.findById(recordId(ID_TENANT_A_1)))._unsafeUnwrap();
      expect(stillActive.deletedAt).toBeNull();
    });

    it('別テナントの行の論理削除は NotFound を返し元の行を削除しない', async () => {
      const repoA = openRepo('tenant_a', invoicesTable);
      const repoB = openRepo('tenant_b', invoicesTable);

      const result = await repoB.softDelete(recordId(ID_TENANT_A_1), recordVersion(1));

      expect(result.isErr()).toBe(true);
      expect(result._unsafeUnwrapErr()).toEqual(newNotFoundError());

      const stillActive = (await repoA.findById(recordId(ID_TENANT_A_1)))._unsafeUnwrap();
      expect(stillActive.deletedAt).toBeNull();
    });

    it('物理削除メソッドは提供しない', () => {
      const repoA = openRepo('tenant_a', invoicesTable);

      expect('delete' in repoA).toBe(false);
    });
  });
});

describe('createScopedRepo (書き込み時の制約違反)', () => {
  const invalidArgument = newInvalidArgumentError('入力内容を確認してください');

  beforeEach(async () => {
    await client.exec(`
      ROLLBACK;
      TRUNCATE line_items, invoices RESTART IDENTITY CASCADE;
      INSERT INTO invoices (id, tenant_id, version, title, amount, deleted_at) VALUES
        ('${ID_TENANT_A_1}', 'tenant_a', 1, 'Alpha', 1000, NULL);
      INSERT INTO line_items (id, tenant_id, version, invoice_id, quantity) VALUES
        ('${ID_TENANT_A_2}', 'tenant_a', 1, '${ID_TENANT_A_1}', 1);
    `);
  });

  it.each([
    ['CHECK 制約違反 (23514)', { invoiceId: recordId(ID_TENANT_A_1), quantity: 0 }],
    ['外部キー制約違反 (23503)', { invoiceId: recordId(ID_MISSING), quantity: 1 }],
    ['integer の範囲外 (22003)', { invoiceId: recordId(ID_TENANT_A_1), quantity: 2 ** 31 }],
    ['UUID として不正な文字列 (22P02)', { invoiceId: malformedInvoiceId, quantity: 1 }],
  ])('insert で %s が起きたら InvalidArgument を返し行を作成しない', async (_label, values) => {
    const repoA = openRepo('tenant_a', lineItemsTable);

    expect(await repoA.insert(values)).toEqual(err(invalidArgument));
    expect((await repoA.count())._unsafeUnwrap()).toBe(1);
  });

  it.each([
    ['CHECK 制約違反 (23514)', { quantity: -1 }],
    ['外部キー制約違反 (23503)', { invoiceId: recordId(ID_MISSING) }],
    ['integer の範囲外 (22003)', { quantity: 2 ** 31 }],
    ['UUID として不正な文字列 (22P02)', { invoiceId: malformedInvoiceId }],
  ])('update で %s が起きたら InvalidArgument を返し行を変更しない', async (_label, values) => {
    const repoA = openRepo('tenant_a', lineItemsTable);

    expect(await repoA.update(lineItemId(ID_TENANT_A_2), recordVersion(1), values)).toEqual(
      err(invalidArgument),
    );

    expect((await repoA.findById(lineItemId(ID_TENANT_A_2)))._unsafeUnwrap()).toMatchObject({
      version: 1,
      invoiceId: ID_TENANT_A_1,
      quantity: 1,
    });
  });
});

describe('mapTransactionError', () => {
  it.each([
    ['40001', 'serialization_failure'],
    ['40P01', 'deadlock_detected'],
    ['55P03', 'lock_not_available'],
  ])('SQLSTATE %s (%s) は Aborted に変換する', (code) => {
    expect(mapTransactionError({ code })).toEqual(newAbortedError());
  });

  it('cause にラップされた競合系 SQLSTATE も Aborted に変換する', () => {
    const nested = new Error('drizzle', { cause: new Error('pg', { cause: { code: '40001' } }) });

    expect(mapTransactionError(nested)).toEqual(newAbortedError());
  });

  it('接続障害は Unavailable、その他は Internal に変換する', () => {
    const syntaxError = { code: '42601' };

    expect(mapTransactionError({ code: '57P01' })).toEqual(newUnavailableError());
    expect(mapTransactionError(syntaxError)).toEqual(newInternalError(syntaxError));
  });
});

describe('createScopedReader', () => {
  it('読み取りのメソッドだけを持つ', () => {
    const { tx } = openTx(authContext('tenant_a'), 'readOnly', {
      executor: drizzle(client),
      ...fixedClock,
    });

    expect(Object.keys(createScopedReader(tx, invoicesTable))).toEqual([
      'findById',
      'findPage',
      'findAllBounded',
      'count',
    ]);
  });
});

describe('createKeelDatabase と lockById', () => {
  const ctxA = authContext('tenant_a');

  const newDatabase = () => createKeelDatabase(drizzle(client), fixedClock);

  const countByTitle = async (title: string): Promise<number> =>
    (
      await openRepo('tenant_a', invoicesTable).count(eq(invoicesTable.title, title))
    )._unsafeUnwrap();

  const disguiseAsAuthContext = (tx: RoTxContext<'admin'>): AuthContext<'admin'> =>
    validateZodSchema(
      z.custom<AuthContext<'admin'>>(() => true),
      tx,
    )._unsafeUnwrap();

  const disguiseAsRwTxContext = (ctx: AuthClaims<'admin'>): RwTxContext<'admin'> =>
    validateZodSchema(
      z.custom<RwTxContext<'admin'>>(() => true),
      ctx,
    )._unsafeUnwrap();

  beforeEach(async () => {
    await client.exec(`
      ROLLBACK;
      TRUNCATE line_items, invoices RESTART IDENTITY CASCADE;
      INSERT INTO invoices (id, tenant_id, version, title, amount, deleted_at) VALUES
        ('${ID_TENANT_A_1}', 'tenant_a', 1, 'Alpha', 1000, NULL),
        ('${ID_TENANT_A_DELETED}', 'tenant_a', 1, 'Deleted', 9999, now()),
        ('${ID_TENANT_B_1}', 'tenant_b', 1, 'OtherTenant', 5000, NULL);
    `);
  });

  it('createUnavailableKeelDatabase は readOnlyTransaction / readWriteTransaction ともに Unavailable を返す', async () => {
    const db = createUnavailableKeelDatabase();

    expect(await db.readOnlyTransaction(ctxA, () => okAsync('unused'))).toEqual(
      err(newUnavailableError()),
    );
    expect(await db.readWriteTransaction(ctxA, () => okAsync('unused'))).toEqual(
      err(newUnavailableError()),
    );
  });

  it('readWriteTransaction が Ok を返すと複数テーブルへの全書き込みをコミットする', async () => {
    const result = await newDatabase().readWriteTransaction(ctxA, (tx) =>
      createScopedRepo(tx, invoicesTable)
        .insert({ title: 'TxInvoice', amount: 1200 })
        .andThen((invoice) =>
          createScopedRepo(tx, lineItemsTable)
            .insert({ invoiceId: invoice.id, quantity: 3 })
            .map((item) => ({ invoice, item })),
        ),
    );

    const { invoice } = result._unsafeUnwrap();
    const itemRepo = openRepo('tenant_a', lineItemsTable);
    expect(await countByTitle('TxInvoice')).toBe(1);
    expect((await itemRepo.count(eq(lineItemsTable.invoiceId, invoice.id)))._unsafeUnwrap()).toBe(
      1,
    );
  });

  it('作成時に渡した時計を、トランザクション内の書き込みに使う', async () => {
    const inserted = await newDatabase().readWriteTransaction(ctxA, (tx) =>
      createScopedRepo(tx, invoicesTable).insert({ title: 'Clock', amount: 1 }),
    );

    expect(inserted._unsafeUnwrap().createdAt).toEqual(FIXED_NOW);
    expect(inserted._unsafeUnwrap().updatedAt).toEqual(FIXED_NOW);
  });

  it('readWriteTransaction が Err を返すと先行書き込みをロールバックし Err をそのまま返す', async () => {
    const domainError = newInvalidArgumentError('明細が不正です');

    const result = await newDatabase().readWriteTransaction(ctxA, (tx) =>
      createScopedRepo(tx, invoicesTable)
        .insert({ title: 'RollbackInvoice', amount: 1500 })
        .andThen((invoice) =>
          createScopedRepo(tx, lineItemsTable)
            .insert({ invoiceId: invoice.id, quantity: 0 })
            .mapErr(() => domainError),
        ),
    );

    expect(result).toEqual(err(domainError));
    expect(await countByTitle('RollbackInvoice')).toBe(0);
  });

  it('Err 値が undefined の場合でもロールバックして err(undefined) を返す', async () => {
    const result = await newDatabase().readWriteTransaction(ctxA, (tx) =>
      createScopedRepo(tx, invoicesTable)
        .insert({ title: 'UndefinedErrInvoice', amount: 500 })
        .andThen(() => err<never, undefined>(undefined)),
    );

    expect(result).toEqual(err(undefined));
    expect(await countByTitle('UndefinedErrInvoice')).toBe(0);
  });

  it('コールバックが例外を投げたら、先行書き込みをロールバックして Internal を返す', async () => {
    const thrown = new Error('callback failure');

    const result = await newDatabase().readWriteTransaction(ctxA, (tx) =>
      createScopedRepo(tx, invoicesTable)
        .insert({ title: 'ThrownInvoice', amount: 500 })
        .map(() => {
          throw thrown;
        }),
    );

    expect(result).toEqual(err(newInternalError(thrown)));
    expect(await countByTitle('ThrownInvoice')).toBe(0);
  });

  it('スプレッドや Object.assign で複製した tx も、同じトランザクションで動きロールバックに従う', async () => {
    const result = await newDatabase().readWriteTransaction(ctxA, (tx) =>
      createScopedRepo({ ...tx }, invoicesTable)
        .insert({ title: 'Cloned1', amount: 1 })
        .andThen(() =>
          createScopedRepo(Object.assign({}, tx), invoicesTable).insert({
            title: 'Cloned2',
            amount: 1,
          }),
        )
        .andThen(() => createScopedReader(tx, invoicesTable).count())
        .andThen((visible) => errAsync({ visible })),
    );

    expect(result).toEqual(err({ visible: 3 }));
    expect(await countByTitle('Cloned1')).toBe(0);
    expect(await countByTitle('Cloned2')).toBe(0);
  });

  it('structuredClone した tx と、別テナントに差し替えた tx での書き込みは Internal で拒否する', async () => {
    const db = newDatabase();
    const { tenantId } = authContext('tenant_b');

    const cloned = await db.readWriteTransaction(ctxA, (tx) =>
      createScopedRepo(structuredClone(tx), invoicesTable).insert({ title: 'Forged', amount: 1 }),
    );
    const swapped = await db.readWriteTransaction(ctxA, (tx) =>
      createScopedRepo({ ...tx, tenantId }, invoicesTable).insert({ title: 'Forged', amount: 1 }),
    );

    expect(cloned._unsafeUnwrapErr().kind).toBe('Internal');
    expect(swapped._unsafeUnwrapErr().kind).toBe('Internal');
    const { rows } = await client.query("SELECT id FROM invoices WHERE title = 'Forged'");
    expect(rows).toEqual([]);
  });

  it('readOnlyTransaction は repeatable read / read only で読み取りを実行する', async () => {
    const capturedQueries: string[] = [];
    const db = createKeelDatabase(
      drizzle(client, { logger: { logQuery: (query) => capturedQueries.push(query) } }),
      fixedClock,
    );

    const result = await db.readOnlyTransaction(ctxA, (tx) =>
      createScopedReader(tx, invoicesTable).findById(recordId(ID_TENANT_A_1)),
    );

    expect(result._unsafeUnwrap().title).toBe('Alpha');
    expect(capturedQueries[0]?.toLowerCase()).toMatch(/repeatable read.*read only/);
  });

  it('型をすり抜けて readOnlyTransaction 内で書き込みや lockById をしても Internal で拒否する', async () => {
    const db = newDatabase();
    const inReadOnly = <TValue, TError>(
      run: (repo: ReturnType<typeof openRepo<typeof invoicesTable>>) => ResultAsync<TValue, TError>,
    ) =>
      db.readOnlyTransaction(ctxA, (tx) =>
        run(createScopedRepo(disguiseAsRwTxContext(tx), invoicesTable)),
      );
    const rejection = err(
      newInternalError(
        new Error('Write operations and row locks are not allowed inside readOnlyTransaction'),
      ),
    );
    const id = recordId(ID_TENANT_A_1);

    expect(await inReadOnly((repo) => repo.insert({ title: 'X', amount: 1 }))).toEqual(rejection);
    expect(await inReadOnly((repo) => repo.update(id, recordVersion(1), { amount: 1 }))).toEqual(
      rejection,
    );
    expect(await inReadOnly((repo) => repo.softDelete(id, recordVersion(1)))).toEqual(rejection);
    expect(await inReadOnly((repo) => repo.lockById(id))).toEqual(rejection);
  });

  it('型をすり抜けてトランザクション外の ctx を渡しても、pool に流さず Internal で拒否する', async () => {
    const repo = createScopedRepo(disguiseAsRwTxContext(ctxA), invoicesTable);
    const id = recordId(ID_TENANT_A_1);

    expect((await repo.findById(id))._unsafeUnwrapErr().kind).toBe('Internal');
    expect((await repo.findPage({ pagination: firstPage }))._unsafeUnwrapErr().kind).toBe(
      'Internal',
    );
    expect((await repo.findAllBounded({ max: maxRows(1) }))._unsafeUnwrapErr().kind).toBe(
      'Internal',
    );
    expect((await repo.count())._unsafeUnwrapErr().kind).toBe('Internal');
    expect((await repo.insert({ title: 'X', amount: 1 }))._unsafeUnwrapErr().kind).toBe('Internal');
    expect((await repo.lockById(id))._unsafeUnwrapErr().kind).toBe('Internal');
  });

  it('型をすり抜けたネスト（RO/RW の全組み合わせ・別インスタンス・複製）をすべて Internal で拒否する', async () => {
    const db = newDatabase();
    const otherDb = newDatabase();
    const never = () => okAsync('never');
    const nested = err(newInternalError(new Error('Nested transactions are not allowed')));

    expect(
      await db.readOnlyTransaction(ctxA, (tx) =>
        db.readOnlyTransaction(disguiseAsAuthContext(tx), never),
      ),
    ).toEqual(nested);
    expect(
      await db.readOnlyTransaction(ctxA, (tx) =>
        db.readWriteTransaction(disguiseAsAuthContext(tx), never),
      ),
    ).toEqual(nested);
    expect(
      await db.readWriteTransaction(ctxA, (tx) =>
        db.readOnlyTransaction(disguiseAsAuthContext(tx), never),
      ),
    ).toEqual(nested);
    expect(
      await db.readWriteTransaction(ctxA, (tx) =>
        db.readWriteTransaction(disguiseAsAuthContext({ ...tx }), never),
      ),
    ).toEqual(nested);
    expect(
      await db.readWriteTransaction(ctxA, (tx) =>
        otherDb.readWriteTransaction(disguiseAsAuthContext(tx), never),
      ),
    ).toEqual(nested);
  });

  it('drizzle のトランザクションを pool として渡された場合も、ネストとして拒否する', async () => {
    const result = await drizzle(client).transaction(async (rawTx) =>
      createKeelDatabase(rawTx, fixedClock).readWriteTransaction(ctxA, () => okAsync('never')),
    );

    expect(result).toEqual(err(newInternalError(new Error('Nested transactions are not allowed'))));
  });

  it('コミット後に持ち出した tx とリポジトリは、読み取りも書き込みも Internal で拒否する', async () => {
    const db = newDatabase();
    const escaped = await db.readWriteTransaction(ctxA, (tx) =>
      okAsync({ tx, repo: createScopedRepo(tx, invoicesTable) }),
    );
    const { tx, repo } = escaped._unsafeUnwrap();
    const settled = err(
      newInternalError(new Error('Transaction context is unknown or has already settled')),
    );

    expect(await repo.findById(recordId(ID_TENANT_A_1))).toEqual(settled);
    expect(await repo.findPage({ pagination: firstPage })).toEqual(settled);
    expect(await repo.findAllBounded({ max: maxRows(10) })).toEqual(settled);
    expect(
      await createScopedRepo(tx, invoicesTable).insert({ title: 'Leaked', amount: 1 }),
    ).toEqual(settled);
    expect(
      (
        await db.readWriteTransaction(disguiseAsAuthContext(tx), () => okAsync('never'))
      )._unsafeUnwrapErr().kind,
    ).toBe('Internal');
    expect(await countByTitle('Leaked')).toBe(0);
  });

  it('ロールバック後に持ち出した tx も Internal で拒否する', async () => {
    const rolledBack = await newDatabase().readWriteTransaction(ctxA, (tx) => errAsync({ tx }));
    const { tx } = validateZodSchema(
      z.object({ tx: z.custom<RwTxContext<'admin'>>(() => true) }),
      rolledBack._unsafeUnwrapErr(),
    )._unsafeUnwrap();

    const inserted = await createScopedRepo(tx, invoicesTable).insert({
      title: 'Leaked',
      amount: 1,
    });

    expect(inserted._unsafeUnwrapErr().kind).toBe('Internal');
    expect(await countByTitle('Leaked')).toBe(0);
  });

  it('lockById は FOR ... SQL で行をロックする', async () => {
    const capturedQueries: string[] = [];
    const db = createKeelDatabase(
      drizzle(client, { logger: { logQuery: (query) => capturedQueries.push(query) } }),
      fixedClock,
    );

    const result = await db.readWriteTransaction(ctxA, (tx) => {
      const repo = createScopedRepo(tx, invoicesTable);
      return repo
        .lockById(recordId(ID_TENANT_A_1))
        .andThen(() =>
          repo.lockById(recordId(ID_TENANT_A_1), { strength: 'share', waitMode: 'noWait' }),
        );
    });

    expect(result._unsafeUnwrap().id).toBe(ID_TENANT_A_1);
    expect(capturedQueries.some((q) => q.toLowerCase().includes('for update'))).toBe(true);
    expect(capturedQueries.some((q) => q.toLowerCase().includes('for share nowait'))).toBe(true);
  });

  it.each([
    ['別テナント', ID_TENANT_B_1],
    ['論理削除済み', ID_TENANT_A_DELETED],
    ['存在しない', ID_MISSING],
  ])('lockById は%sの行で NotFound を返す', async (_label, id) => {
    const result = await newDatabase().readWriteTransaction(ctxA, (tx) =>
      createScopedRepo(tx, invoicesTable).lockById(recordId(id)),
    );

    expect(result).toEqual(err(newNotFoundError()));
  });

  it('lockById が 55P03 (lock_not_available) を受け取ったら Aborted を返す', async () => {
    const rawDb = drizzle(client);
    const failWith = (reason: unknown): never => {
      throw reason;
    };
    const fakePool = new Proxy(rawDb, {
      get(target, prop) {
        if (prop === 'transaction') {
          return async (fn: (tx: unknown) => Promise<unknown>) => {
            const failingTx = new Proxy(target, {
              get(txTarget, txProp) {
                if (txProp === 'rollback') {
                  return (): never => failWith(new TransactionRollbackError());
                }
                if (txProp === 'select') {
                  return () => ({
                    from: () => ({
                      $dynamic: () => ({
                        where: () => ({
                          limit: () => ({
                            for: () => Promise.resolve().then(() => failWith({ code: '55P03' })),
                          }),
                        }),
                      }),
                    }),
                  });
                }
                const value: unknown = Reflect.get(txTarget, txProp, txTarget);
                return typeof value === 'function' ? value.bind(txTarget) : value;
              },
            });
            return fn(failingTx);
          };
        }
        const value: unknown = Reflect.get(target, prop, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const db = createKeelDatabase(fakePool, fixedClock);

    const result = await db.readWriteTransaction(ctxA, (tx) =>
      createScopedRepo(tx, invoicesTable).lockById(recordId(ID_TENANT_A_1), {
        waitMode: 'noWait',
      }),
    );

    expect(result).toEqual(err(newAbortedError()));
  });

  it.each(['40001', '40P01'])(
    'update / softDelete 単体および readWriteTransaction 内の insert / findById で SQLSTATE %s が Aborted に変換される',
    async (code) => {
      const rawDb = drizzle(client);
      const failWith = (reason: unknown): never => {
        throw reason;
      };
      const failingChain = () => Promise.resolve().then(() => failWith({ code }));
      const makeFailingTarget = <T extends object>(source: T): T =>
        new Proxy(source, {
          get(target, prop) {
            if (prop === 'update') {
              return () => ({
                set: () => ({
                  where: () => ({
                    returning: failingChain,
                  }),
                }),
              });
            }
            if (prop === 'insert') {
              return () => ({
                values: () => ({
                  returning: failingChain,
                }),
              });
            }
            if (prop === 'select') {
              return () => ({
                from: () => ({
                  $dynamic: () => ({
                    where: () => ({
                      limit: failingChain,
                    }),
                  }),
                }),
              });
            }
            if (prop === 'transaction') {
              return async (fn: (tx: unknown) => Promise<unknown>) =>
                fn(
                  new Proxy(target, {
                    get(txTarget, txProp) {
                      if (txProp === 'rollback') {
                        return (): never => failWith(new TransactionRollbackError());
                      }
                      if (txProp === 'update') {
                        return () => ({
                          set: () => ({
                            where: () => ({
                              returning: failingChain,
                            }),
                          }),
                        });
                      }
                      if (txProp === 'insert') {
                        return () => ({
                          values: () => ({
                            returning: failingChain,
                          }),
                        });
                      }
                      if (txProp === 'select') {
                        return () => ({
                          from: () => ({
                            $dynamic: () => ({
                              where: () => ({
                                limit: failingChain,
                              }),
                            }),
                          }),
                        });
                      }
                      const value: unknown = Reflect.get(txTarget, txProp, txTarget);
                      return typeof value === 'function' ? value.bind(txTarget) : value;
                    },
                  }),
                );
            }
            const value: unknown = Reflect.get(target, prop, target);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });

      const failingDb = makeFailingTarget(rawDb);
      const outerRepo = openRepo('tenant_a', invoicesTable, failingDb);
      expect(
        await outerRepo.update(recordId(ID_TENANT_A_1), recordVersion(1), { amount: 2000 }),
      ).toEqual(err(newAbortedError()));
      expect(await outerRepo.softDelete(recordId(ID_TENANT_A_1), recordVersion(1))).toEqual(
        err(newAbortedError()),
      );

      const db = createKeelDatabase(failingDb, fixedClock);
      expect(
        await db.readWriteTransaction(ctxA, (tx) =>
          createScopedRepo(tx, invoicesTable).insert({
            title: 'AbortInsert',
            amount: 100,
          }),
        ),
      ).toEqual(err(newAbortedError()));
      expect(
        await db.readWriteTransaction(ctxA, (tx) =>
          createScopedRepo(tx, invoicesTable).findById(recordId(ID_TENANT_A_1)),
        ),
      ).toEqual(err(newAbortedError()));
      expect(
        await db.readWriteTransaction(ctxA, (tx) =>
          createScopedRepo(tx, invoicesTable).update(recordId(ID_TENANT_A_1), recordVersion(1), {
            amount: 2000,
          }),
        ),
      ).toEqual(err(newAbortedError()));
      expect(
        await db.readWriteTransaction(ctxA, (tx) =>
          createScopedRepo(tx, invoicesTable).softDelete(recordId(ID_TENANT_A_1), recordVersion(1)),
        ),
      ).toEqual(err(newAbortedError()));
    },
  );

  it('pool.transaction が同期的に例外を投げても reject せず Internal を返す', async () => {
    const rawDb = drizzle(client);
    const syncError = new Error('sync transaction failure');
    const failingPool = new Proxy(rawDb, {
      get(target, prop) {
        if (prop === 'transaction') {
          return () => {
            throw syncError;
          };
        }
        const value: unknown = Reflect.get(target, prop, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const db = createKeelDatabase(failingPool, fixedClock);
    const result = await db.readWriteTransaction(ctxA, () => okAsync('never'));

    expect(result).toEqual(err(newInternalError(syncError)));
  });

  it('別 realm の TransactionRollbackError でも捕捉した domain エラーを返す', async () => {
    const domainError = newInvalidArgumentError('cross-realm rollback');
    const createForeignRollbackError = (): unknown =>
      runInNewContext(
        '(() => { class TransactionRollbackError extends Error {} return new TransactionRollbackError("rollback"); })()',
      );
    const foreignError = createForeignRollbackError();
    expect(foreignError instanceof Error).toBe(false);
    const rawDb = drizzle(client);
    const fakePool = new Proxy(rawDb, {
      get(target, prop) {
        if (prop === 'transaction') {
          return async (fn: (tx: unknown) => Promise<unknown>) => {
            const fakeTx = {
              rollback: (): never => {
                throw foreignError;
              },
            };
            return fn(fakeTx);
          };
        }
        const value: unknown = Reflect.get(target, prop, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    expectTypeOf(fakePool).not.toBeAny();
    const db = createKeelDatabase(fakePool, fixedClock);

    const result = await db.readWriteTransaction(ctxA, () => errAsync(domainError));

    expect(result).toEqual(err(domainError));
  });
});

describe('U+0000 を含む入力のエラー変換 (22021 / 22P05)', () => {
  const invalidArgument = newInvalidArgumentError('入力内容を確認してください');
  const ctxA = authContext('tenant_a');
  const newDatabase = () => createKeelDatabase(drizzle(client), fixedClock);

  const openReader = <TTable extends KeelTable>(
    tenant: string,
    table: TTable & ScopedTableIdGuard<TTable>,
    executor: TxExecutor = drizzle(client),
  ) =>
    createScopedReader<TTable>(
      openTx(authContext(tenant), 'readOnly', { executor, ...fixedClock }).tx,
      table,
    );

  beforeEach(async () => {
    await client.exec(`
      ROLLBACK;
      TRUNCATE documents, line_items, invoices RESTART IDENTITY CASCADE;
      INSERT INTO invoices (id, tenant_id, version, title, amount, deleted_at) VALUES
        ('${ID_TENANT_A_1}', 'tenant_a', 1, 'Alpha', 1000, NULL);
      INSERT INTO documents (id, tenant_id, version, title, metadata, deleted_at) VALUES
        ('${ID_TENANT_A_2}', 'tenant_a', 1, 'DocAlpha', '{"note":"ok"}'::jsonb, NULL);
    `);
  });

  it('text カラムへの insert / update に U+0000 を渡すと InvalidArgument を返し行を変更しない', async () => {
    const repoA = openRepo('tenant_a', invoicesTable);

    const inserted = await repoA.insert({ title: 'a\u0000b', amount: 2000 });
    const updated = await repoA.update(recordId(ID_TENANT_A_1), recordVersion(1), {
      title: 'a\u0000b',
    });

    expect(inserted).toEqual(err(invalidArgument));
    expect(updated).toEqual(err(invalidArgument));
    expect((await repoA.count())._unsafeUnwrap()).toBe(1);
    expect((await repoA.findById(recordId(ID_TENANT_A_1)))._unsafeUnwrap()).toMatchObject({
      version: 1,
      title: 'Alpha',
    });
  });

  it('検索条件 (ilike) に U+0000 を渡すと findPage / findAllBounded / count が InvalidArgument を返す', async () => {
    const readerA = openReader('tenant_a', invoicesTable);
    const pattern = `%${escapeLikePattern('a\u0000b')}%`;
    const where = ilike(invoicesTable.title, pattern);

    expect(await readerA.findPage({ where, pagination: firstPage })).toEqual(err(invalidArgument));
    expect(await readerA.findAllBounded({ where, max: maxRows(10) })).toEqual(err(invalidArgument));
    expect(await readerA.count(where)).toEqual(err(invalidArgument));
  });

  it('jsonb カラムへの \\u0000 書き込みと検索条件が 22P05 で InvalidArgument を返し行を変更しない', async () => {
    const repoA = openRepo('tenant_a', documentsTable);
    const readerA = openReader('tenant_a', documentsTable);
    const nulPayload = { note: 'a\u0000b' };
    const jsonbWhere = sql`${documentsTable.metadata} @> ${JSON.stringify(nulPayload)}::jsonb`;

    const inserted = await repoA.insert({ title: 'NulDoc', metadata: nulPayload });
    const updated = await repoA.update(documentId(ID_TENANT_A_2), recordVersion(1), {
      metadata: nulPayload,
    });
    const page = await readerA.findPage({ where: jsonbWhere, pagination: firstPage });
    const bounded = await readerA.findAllBounded({ where: jsonbWhere, max: maxRows(10) });
    const total = await readerA.count(jsonbWhere);

    expect(inserted).toEqual(err(invalidArgument));
    expect(updated).toEqual(err(invalidArgument));
    expect(page).toEqual(err(invalidArgument));
    expect(bounded).toEqual(err(invalidArgument));
    expect(total).toEqual(err(invalidArgument));
    expect((await repoA.count())._unsafeUnwrap()).toBe(1);
    expect((await repoA.findById(documentId(ID_TENANT_A_2)))._unsafeUnwrap()).toMatchObject({
      version: 1,
      metadata: { note: 'ok' },
    });
  });

  it('読み取り側では既存の SQLSTATE (22P02 / 22003) の扱いを変えず Internal を返す', async () => {
    const readerA = openReader('tenant_a', invoicesTable);

    const invalidSyntax = await readerA.findPage({
      where: sql`${invoicesTable.id} = ${'not-a-uuid'}::uuid`,
      pagination: firstPage,
    });
    const outOfRange = await readerA.count(sql`${invoicesTable.amount} = ${2 ** 31}`);

    expect(invalidSyntax._unsafeUnwrapErr().kind).toBe('Internal');
    expect(outOfRange._unsafeUnwrapErr().kind).toBe('Internal');
  });

  it('readWriteTransaction 内で 22021 / 22P05 が起きるとロールバックされ後続トランザクションが正常に処理される', async () => {
    const db = newDatabase();

    const failedText = await db.readWriteTransaction(ctxA, (tx) => {
      const repo = createScopedRepo(tx, invoicesTable);
      return repo
        .insert({ title: 'RolledBackText', amount: 100 })
        .andThen(() => repo.insert({ title: 'a\u0000b', amount: 200 }));
    });

    const failedJsonb = await db.readWriteTransaction(ctxA, (tx) => {
      const invoiceRepo = createScopedRepo(tx, invoicesTable);
      const docRepo = createScopedRepo(tx, documentsTable);
      return invoiceRepo
        .insert({ title: 'RolledBackJsonb', amount: 100 })
        .andThen(() => docRepo.insert({ title: 'BadDoc', metadata: { note: 'a\u0000b' } }));
    });

    const recovered = await db.readWriteTransaction(ctxA, (tx) =>
      createScopedRepo(tx, invoicesTable).insert({ title: 'RecoveredAfterNul', amount: 300 }),
    );

    expect(failedText).toEqual(err(invalidArgument));
    expect(failedJsonb).toEqual(err(invalidArgument));
    expect(recovered._unsafeUnwrap().title).toBe('RecoveredAfterNul');

    const titles = (
      await db.readOnlyTransaction(ctxA, (tx) =>
        createScopedReader(tx, invoicesTable).findPage({
          orderBy: [asc(invoicesTable.title)],
          pagination: firstPage,
        }),
      )
    )
      ._unsafeUnwrap()
      .map((row) => row.title);
    expect(titles).toEqual(['Alpha', 'RecoveredAfterNul']);
  });

  it('readOnlyTransaction 内で U+0000 検索が失敗しても後続の読み書きトランザクションが正常に処理される', async () => {
    const db = newDatabase();

    const failedRead = await db.readOnlyTransaction(ctxA, (tx) =>
      createScopedReader(tx, invoicesTable).findPage({
        where: ilike(invoicesTable.title, `%${escapeLikePattern('a\u0000b')}%`),
        pagination: firstPage,
      }),
    );
    const nextRead = await db.readOnlyTransaction(ctxA, (tx) =>
      createScopedReader(tx, invoicesTable).findPage({ pagination: firstPage }),
    );
    const nextWrite = await db.readWriteTransaction(ctxA, (tx) =>
      createScopedRepo(tx, invoicesTable).insert({ title: 'AfterReadNul', amount: 400 }),
    );

    expect(failedRead).toEqual(err(invalidArgument));
    expect(nextRead._unsafeUnwrap().map((row) => row.title)).toEqual(['Alpha']);
    expect(nextWrite._unsafeUnwrap().title).toBe('AfterReadNul');
  });

  it('HTTP 経由で U+0000 を含む書き込み・検索・jsonb 登録を送ると 400 を返し reportInternalError を呼ばない', async () => {
    const db = newDatabase();
    const reportInternalError = vi.fn();
    const createInvoiceBody = z.object({ title: z.string(), amount: z.number().int() }).strict();
    const createDocumentBody = z
      .object({ title: z.string(), metadata: z.object({ note: z.string() }).strict() })
      .strict();

    const app = createKeelApp<'admin'>({
      reportInternalError,
      authenticate: () => ctxA,
      db,
      idempotencyStore: createMemoryIdempotencyStore({
        leaseDurationMs: IdempotencyLeaseDurationMsSchema.parse(600_000),
      }),
      routes: [
        keelMutationRoute({
          method: 'post',
          path: '/api/invoices',
          access: ['admin'],
          request: { body: createInvoiceBody },
          response: { status: 204, description: 'created' },
          handler: ({ tx, input: { body } }) => {
            const repo = createScopedRepo(tx, invoicesTable);
            return repo
              .insert({ title: `tx-before-${body.amount}`, amount: 1 })
              .andThen(() => repo.insert(body))
              .map(() => undefined);
          },
        }),
        keelMutationRoute({
          method: 'post',
          path: '/api/documents',
          access: ['admin'],
          request: { body: createDocumentBody },
          response: { status: 204, description: 'created' },
          handler: ({ tx, input: { body } }) =>
            createScopedRepo(tx, documentsTable)
              .insert(body)
              .map(() => undefined),
        }),
        keelRoute({
          method: 'get',
          path: '/api/invoices',
          access: ['admin'],
          request: { query: z.object({ q: z.string() }).strict() },
          response: {
            status: 200,
            description: 'invoices',
            schema: z
              .object({
                items: z.array(z.object({ title: z.string() }).strict()),
                total: z.number(),
              })
              .strict(),
          },
          handler: ({ ctx, input: { query } }) => {
            const where = ilike(invoicesTable.title, `%${escapeLikePattern(query.q)}%`);
            return db.readOnlyTransaction(ctx, (tx) => {
              const reader = createScopedReader(tx, invoicesTable);
              return reader
                .findPage({ where, orderBy: [asc(invoicesTable.title)], pagination: firstPage })
                .andThen((rows) =>
                  reader
                    .count(where)
                    .map((total) => ({ items: rows.map(({ title }) => ({ title })), total })),
                );
            });
          },
        }),
      ],
    })._unsafeUnwrap();
    const get = async (path: string) => app.fetch(new Request(`http://localhost${path}`));
    const post = async (path: string, body: unknown) =>
      app.fetch(
        new Request(`http://localhost${path}`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            [IDEMPOTENCY_KEY_HEADER]: JSON.stringify(body).replaceAll(/[^a-zA-Z0-9]/g, '-'),
          },
          body: JSON.stringify(body),
        }),
      );

    const expectedBadRequest = {
      error: {
        code: 'INVALID_ARGUMENT',
        message: '入力内容を確認してください',
        fieldErrors: [],
        retryable: false,
      },
    };

    const postTextRes = await post('/api/invoices', { title: 'a\u0000b', amount: 250 });
    expect(postTextRes.status).toBe(400);
    const postTextBody = validateZodSchema(
      ApiErrorResponseSchema,
      await postTextRes.json(),
    )._unsafeUnwrap();
    expect(postTextBody).toEqual(expectedBadRequest);
    expect(JSON.stringify(postTextBody)).not.toContain('22021');
    expect(JSON.stringify(postTextBody)).not.toContain('UTF8');

    const getSearchRes = await get('/api/invoices?q=a%00b');
    expect(getSearchRes.status).toBe(400);
    expect(
      validateZodSchema(ApiErrorResponseSchema, await getSearchRes.json())._unsafeUnwrap(),
    ).toEqual(expectedBadRequest);

    const postJsonbRes = await post('/api/documents', {
      title: 'DocBad',
      metadata: { note: 'a\u0000b' },
    });
    expect(postJsonbRes.status).toBe(400);
    expect(
      validateZodSchema(ApiErrorResponseSchema, await postJsonbRes.json())._unsafeUnwrap(),
    ).toEqual(expectedBadRequest);

    expect(reportInternalError).not.toHaveBeenCalled();

    const followUpPost = await post('/api/invoices', { title: 'NormalInvoice', amount: 500 });
    expect(followUpPost.status).toBe(204);

    const followUpGet = await get('/api/invoices?q=NormalInvoice');
    expect(followUpGet.status).toBe(200);
    const followUpData = validateZodSchema(
      z.object({
        items: z.array(z.object({ title: z.string() })),
        total: z.number(),
      }),
      await followUpGet.json(),
    )._unsafeUnwrap();
    expect(followUpData.total).toBe(1);
    expect(followUpData.items.map((item) => item.title)).toEqual(['NormalInvoice']);

    const rolledBackCheck = await get('/api/invoices?q=tx-before-250');
    expect(rolledBackCheck.status).toBe(200);
    const rolledBackData = validateZodSchema(
      z.object({ items: z.array(z.unknown()), total: z.number() }),
      await rolledBackCheck.json(),
    )._unsafeUnwrap();
    expect(rolledBackData.total).toBe(0);
    expect(reportInternalError).not.toHaveBeenCalled();
  });
});

describe('newScopedReader が読む行の範囲', () => {
  type ReadScope = Parameters<typeof newScopedReader>[2];

  const collectReaderSql = async (scope?: ReadScope): Promise<readonly string[]> => {
    const queries: string[] = [];
    const executor = drizzle(client, { logger: { logQuery: (query) => queries.push(query) } });
    const { tx } = openTx(authContext('tenant_a'), 'readOnly', { executor, ...fixedClock });
    const reader = newScopedReader(tx, invoicesTable, scope);
    const where = eq(invoicesTable.amount, 1);

    await reader.findById(recordId(ID_TENANT_A_1));
    await reader.findPage({ where, pagination: firstPage });
    await reader.findAllBounded({ where, max: maxRows(5) });
    await reader.count(where);
    await reader.count();
    return queries.map((query) => query.slice(query.indexOf(' from ')));
  };

  it("'withDeleted' の 4 つの口は、どれもテナントの条件だけを付け、追加の where を括弧で囲む", async () => {
    const tenant = '"invoices"."tenant_id" = $1';
    expect(await collectReaderSql('withDeleted')).toEqual([
      ` from "invoices" where (${tenant} and ("invoices"."id" = $2)) limit $3`,
      ` from "invoices" where (${tenant} and ("invoices"."amount" = $2)) order by "invoices"."id" asc limit $3`,
      ` from "invoices" where (${tenant} and ("invoices"."amount" = $2)) order by "invoices"."id" asc limit $3`,
      ` from "invoices" where (${tenant} and ("invoices"."amount" = $2))`,
      ` from "invoices" where ${tenant}`,
    ]);
  });

  it("'active' を明示した SQL は、省略した SQL と同じになる", async () => {
    const explicit = await collectReaderSql('active');
    expect(explicit).toHaveLength(5);
    expect(explicit).toEqual(await collectReaderSql());
  });

  it('条件を作る関数と、2 つの値以外の文字列は、型で渡せない', () => {
    expectTypeOf<ReadScope>().toEqualTypeOf<'active' | 'withDeleted' | undefined>();
    expectTypeOf<() => undefined>().not.toExtend<ReadScope>();
    expectTypeOf<(table: KeelTable) => ReturnType<typeof eq>>().not.toExtend<ReadScope>();
    expectTypeOf<'all'>().not.toExtend<ReadScope>();
  });
});

describe('通常の読む口が発行する SQL', () => {
  it('4 つの口は、どれもテナントの条件と未削除の条件を付け、追加の where を括弧で囲む', async () => {
    const queries: string[] = [];
    const executor = drizzle(client, { logger: { logQuery: (query) => queries.push(query) } });
    const { tx } = openTx(authContext('tenant_a'), 'readOnly', { executor, ...fixedClock });
    const reader = createScopedReader(tx, invoicesTable);
    const where = eq(invoicesTable.amount, 1);

    await reader.findById(recordId(ID_TENANT_A_1));
    await reader.findPage({ where, pagination: firstPage });
    await reader.findAllBounded({ where, max: maxRows(5) });
    await reader.count(where);
    await reader.count();

    const active = '"invoices"."tenant_id" = $1 and "invoices"."deleted_at" is null';
    expect(queries.map((query) => query.slice(query.indexOf(' from ')))).toEqual([
      ` from "invoices" where (${active} and ("invoices"."id" = $2)) limit $3`,
      ` from "invoices" where (${active} and ("invoices"."amount" = $2)) order by "invoices"."id" asc limit $3`,
      ` from "invoices" where (${active} and ("invoices"."amount" = $2)) order by "invoices"."id" asc limit $3`,
      ` from "invoices" where (${active} and ("invoices"."amount" = $2))`,
      ` from "invoices" where (${active})`,
    ]);
  });
});

describe('createScopedArchiveReader（アーカイブの口）', () => {
  const ID_TENANT_B_DELETED = '66666666-6666-4666-8666-666666666666';
  const ID_TENANT_A_LAST = '77777777-7777-4777-8777-777777777777';
  const DELETED_AT = new Date('2025-12-01T09:30:00.000Z');

  const openReadOnlyTx = (tenant: string): RoTxContext<'admin'> =>
    openTx(authContext(tenant), 'readOnly', { executor: drizzle(client), ...fixedClock }).tx;

  const openArchive = (tenant: string) =>
    createScopedArchiveReader(openReadOnlyTx(tenant), invoicesTable);

  const listPageIds = async (tenant: string, where?: SQL): Promise<readonly string[]> => {
    const rows = await openArchive(tenant).findPageWithDeleted({
      ...(where === undefined ? {} : { where }),
      pagination: firstPage,
    });
    return rows
      ._unsafeUnwrap()
      .map((entry) => (entry.kind === 'active' ? entry.row.id : entry.deletedRow.id));
  };

  beforeEach(async () => {
    await client.exec(`
      ROLLBACK;
      TRUNCATE line_items, invoices RESTART IDENTITY CASCADE;
      INSERT INTO invoices (id, tenant_id, title, amount, deleted_at) VALUES
        ('${ID_TENANT_A_1}', 'tenant_a', 'A-active', 1, NULL),
        ('${ID_TENANT_A_DELETED}', 'tenant_a', 'A-deleted', 1, '${DELETED_AT.toISOString()}'),
        ('${ID_TENANT_A_LAST}', 'tenant_a', 'A-last', 1, NULL),
        ('${ID_TENANT_B_1}', 'tenant_b', 'B-active', 1, NULL),
        ('${ID_TENANT_B_DELETED}', 'tenant_b', 'B-deleted', 1, '${DELETED_AT.toISOString()}');
    `);
  });

  it('findByIdWithDeleted は、削除済みの行を deletedAt を外に出した kind: deleted で返す', async () => {
    const found = (
      await openArchive('tenant_a').findByIdWithDeleted(recordId(ID_TENANT_A_DELETED))
    )._unsafeUnwrap();

    expect(found).toEqual({
      kind: 'deleted',
      deletedAt: DELETED_AT,
      deletedRow: expect.objectContaining({ id: ID_TENANT_A_DELETED, title: 'A-deleted' }),
    });
    expect(found).not.toHaveProperty('deletedRow.deletedAt');
    expect(found).not.toHaveProperty('row');
  });

  it('findByIdWithDeleted は、有効な行を通常の口と同じ行のまま kind: active で返す', async () => {
    const row = (
      await createScopedReader(openReadOnlyTx('tenant_a'), invoicesTable).findById(
        recordId(ID_TENANT_A_1),
      )
    )._unsafeUnwrap();

    expect(await openArchive('tenant_a').findByIdWithDeleted(recordId(ID_TENANT_A_1))).toEqual(
      ok({ kind: 'active', row }),
    );
  });

  it.each([
    ['他テナントの削除済みの行', ID_TENANT_B_DELETED],
    ['他テナントの有効な行', ID_TENANT_B_1],
    ['存在しない行', ID_MISSING],
  ])('findByIdWithDeleted は、%s を NotFound にする', async (_label, id) => {
    expect(await openArchive('tenant_a').findByIdWithDeleted(recordId(id))).toEqual(
      err(newNotFoundError()),
    );
  });

  it('findPageWithDeleted は、自テナントの有効な行と削除済みの行だけを、最後に id の順で返す', async () => {
    const entries = (
      await openArchive('tenant_a').findPageWithDeleted({
        orderBy: [asc(invoicesTable.amount)],
        pagination: firstPage,
      })
    )._unsafeUnwrap();

    expect(
      entries.map((entry) =>
        entry.kind === 'active'
          ? [entry.kind, entry.row.title]
          : [entry.kind, entry.deletedRow.title],
      ),
    ).toEqual([
      ['active', 'A-active'],
      ['deleted', 'A-deleted'],
      ['active', 'A-last'],
    ]);
  });

  it('findPageWithDeleted は、並び順とページの指定に従う', async () => {
    const entries = (
      await openArchive('tenant_a').findPageWithDeleted({
        orderBy: [desc(invoicesTable.title)],
        pagination: parsePaginationQuery({ page: '2', limit: '1' })._unsafeUnwrap(),
      })
    )._unsafeUnwrap();

    expect(entries).toEqual([
      expect.objectContaining({
        kind: 'deleted',
        deletedRow: expect.objectContaining({ title: 'A-deleted' }),
      }),
    ]);
  });

  it('countWithDeleted は、自テナントの削除済みを含む件数を返し、他テナントの行を数えない', async () => {
    const archive = openArchive('tenant_a');
    const reader = createScopedReader(openReadOnlyTx('tenant_a'), invoicesTable);

    expect((await archive.countWithDeleted())._unsafeUnwrap()).toBe(3);
    expect(
      (await archive.countWithDeleted(eq(invoicesTable.title, 'A-deleted')))._unsafeUnwrap(),
    ).toBe(1);
    expect((await reader.count())._unsafeUnwrap()).toBe(2);
  });

  it.each([
    ['or(…)', or(eq(invoicesTable.title, 'A-deleted'), eq(invoicesTable.title, 'B-deleted'))],
    [
      '括弧のない生の OR',
      sql`${invoicesTable.title} = 'A-deleted' OR ${invoicesTable.title} = 'B-deleted'`,
    ],
  ])('where に %s を足しても、テナントの条件は外れない', async (_label, where) => {
    expect(await listPageIds('tenant_a', where)).toEqual([ID_TENANT_A_DELETED]);
    expect((await openArchive('tenant_a').countWithDeleted(where))._unsafeUnwrap()).toBe(1);
  });

  it('読み取りのエラーは、通常の口と同じ形に変換する', async () => {
    const where = eq(invoicesTable.title, 'a\u0000b');
    const archive = openArchive('tenant_a');
    const invalidArgument = err(newInvalidArgumentError('入力内容を確認してください'));

    expect(await archive.findPageWithDeleted({ where, pagination: firstPage })).toEqual(
      invalidArgument,
    );
    expect(await archive.countWithDeleted(where)).toEqual(invalidArgument);
  });

  it('読み書きトランザクションの中で論理削除した行を、同じ tx で読める', async () => {
    const db = createKeelDatabase(drizzle(client), fixedClock);
    const id = recordId(ID_TENANT_A_1);

    const found = await db.readWriteTransaction(authContext('tenant_a'), (tx) =>
      createScopedRepo(tx, invoicesTable)
        .softDelete(id, recordVersion(1))
        .andThen(() => createScopedArchiveReader(tx, invoicesTable).findByIdWithDeleted(id)),
    );

    expect(found._unsafeUnwrap()).toEqual(
      expect.objectContaining({ kind: 'deleted', deletedAt: FIXED_NOW }),
    );
  });

  it('終わったトランザクションの tx では読めない', async () => {
    const { tx, settle } = openTx(authContext('tenant_a'), 'readOnly', {
      executor: drizzle(client),
      ...fixedClock,
    });
    settle();

    const result = await createScopedArchiveReader(tx, invoicesTable).countWithDeleted();

    expect(result._unsafeUnwrapErr().kind).toBe('Internal');
  });

  it('読む口は 3 つだけで、書き込みと上限つき全件読み取りの口を持たない', () => {
    expect(Object.keys(openArchive('tenant_a')).toSorted()).toEqual([
      'countWithDeleted',
      'findByIdWithDeleted',
      'findPageWithDeleted',
    ]);
  });

  it('削除済みの条件を外すのはアーカイブの口だけで、通常の口の SQL は変えない', async () => {
    const queries: string[] = [];
    const executor = drizzle(client, { logger: { logQuery: (query) => queries.push(query) } });
    const { tx } = openTx(authContext('tenant_a'), 'readOnly', { executor, ...fixedClock });
    const where = eq(invoicesTable.amount, 1);

    await createScopedReader(tx, invoicesTable).count(where);
    await createScopedArchiveReader(tx, invoicesTable).countWithDeleted(where);

    expect(queries).toEqual([
      'select count(*) from "invoices" where ("invoices"."tenant_id" = $1 and "invoices"."deleted_at" is null and ("invoices"."amount" = $2))',
      'select count(*) from "invoices" where ("invoices"."tenant_id" = $1 and ("invoices"."amount" = $2))',
    ]);
  });
});

describe('Lean オラクル照合 (createScopedRepo + createScopedReader + PGlite)', () => {
  const ORACLE_BIN_PATH = resolve(
    dirname(fileURLToPath(import.meta.url)),
    '../../../formal/.lake/build/bin/keel-formal-oracle',
  );
  const ORACLE_MAX_BUFFER_BYTES = 64 * 1024 * 1024;
  const ORACLE_TIMEOUT_MS = 60_000;

  type OracleScopedOp =
    | {
        readonly actorTenant: number;
        readonly op: 'insert';
        readonly id: number;
        readonly payload: number;
      }
    | {
        readonly actorTenant: number;
        readonly op: 'update';
        readonly id: number;
        readonly expectedVersion: number;
        readonly newPayload: number;
      }
    | {
        readonly actorTenant: number;
        readonly op: 'softDelete';
        readonly id: number;
        readonly expectedVersion: number;
      };

  type OracleScopedTrace = {
    readonly ops: readonly OracleScopedOp[];
    readonly observations: readonly { readonly readerTenant: number; readonly queryId: number }[];
  };

  const OracleScopedRowSchema = z
    .object({
      id: z.number().int().nonnegative(),
      tenant: z.number().int().nonnegative(),
      payload: z.number().int().nonnegative(),
      version: z.number().int().nonnegative(),
    })
    .strict();

  type OracleScopedRow = z.infer<typeof OracleScopedRowSchema>;

  const OracleScopedResponseSchema = z
    .object({
      ok: z.literal(true),
      constants: z.record(z.string(), z.string()),
      parseMoney: z.array(z.unknown()),
      unitPriceAndQuantity: z.array(z.unknown()),
      addMoney: z.array(z.unknown()),
      multiplyMoney: z.array(z.unknown()),
      sumMoney: z.array(z.unknown()),
      calcTax: z.array(z.unknown()),
      calcTotalWithTax: z.array(z.unknown()),
      invoiceTotalWithTax: z.array(z.unknown()),
      qaVerdict: z.array(z.unknown()),
      openApiAccess: z.array(z.unknown()),
      scopedRepoTrace: z.array(z.array(OracleScopedRowSchema.nullable()).readonly()).readonly(),
    })
    .strict();

  const buildPostgresScopedTraces = (): readonly OracleScopedTrace[] =>
    Array.from({ length: 72 }, (_, index): OracleScopedTrace => {
      const tA = (index % 3) + 1;
      const tB = ((index + 1) % 3) + 1;
      const id1 = index * 3 + 1;
      const id2 = index * 3 + 2;
      const id3 = index * 3 + 3;
      const mode = index % 4;

      if (mode === 0) {
        return {
          ops: [
            { actorTenant: tA, op: 'insert', id: id1, payload: 100 + index },
            { actorTenant: tB, op: 'update', id: id1, expectedVersion: 1, newPayload: 999 },
            { actorTenant: tB, op: 'softDelete', id: id1, expectedVersion: 1 },
            { actorTenant: tA, op: 'update', id: id1, expectedVersion: 1, newPayload: 200 + index },
            { actorTenant: tA, op: 'update', id: id1, expectedVersion: 1, newPayload: 300 + index },
          ],
          observations: [
            { readerTenant: tA, queryId: id1 },
            { readerTenant: tB, queryId: id1 },
          ],
        };
      }
      if (mode === 1) {
        return {
          ops: [
            { actorTenant: tA, op: 'insert', id: id1, payload: 50 + index },
            { actorTenant: tA, op: 'update', id: id1, expectedVersion: 1, newPayload: 60 + index },
            { actorTenant: tA, op: 'softDelete', id: id1, expectedVersion: 1 },
            { actorTenant: tA, op: 'softDelete', id: id1, expectedVersion: 2 },
            { actorTenant: tA, op: 'update', id: id1, expectedVersion: 3, newPayload: 70 + index },
            { actorTenant: tA, op: 'softDelete', id: id1, expectedVersion: 3 },
          ],
          observations: [
            { readerTenant: tA, queryId: id1 },
            { readerTenant: tB, queryId: id1 },
          ],
        };
      }
      if (mode === 2) {
        return {
          ops: [
            { actorTenant: tA, op: 'insert', id: id1, payload: 10 + index },
            { actorTenant: tB, op: 'insert', id: id2, payload: 20 + index },
            { actorTenant: tA, op: 'update', id: id1, expectedVersion: 1, newPayload: 30 + index },
            { actorTenant: tB, op: 'update', id: id1, expectedVersion: 2, newPayload: 888 },
            { actorTenant: tA, op: 'softDelete', id: id2, expectedVersion: 1 },
            { actorTenant: tB, op: 'softDelete', id: id2, expectedVersion: 1 },
          ],
          observations: [
            { readerTenant: tA, queryId: id1 },
            { readerTenant: tA, queryId: id2 },
            { readerTenant: tB, queryId: id1 },
            { readerTenant: tB, queryId: id2 },
          ],
        };
      }
      return {
        ops: [
          { actorTenant: tA, op: 'insert', id: id1, payload: 1 + index },
          { actorTenant: tB, op: 'insert', id: id2, payload: 500 + index },
          { actorTenant: tA, op: 'update', id: id1, expectedVersion: 1, newPayload: 2 + index },
          { actorTenant: tA, op: 'update', id: id1, expectedVersion: 1, newPayload: 99 + index },
          { actorTenant: tA, op: 'update', id: id1, expectedVersion: 2, newPayload: 3 + index },
          { actorTenant: tA, op: 'update', id: id1, expectedVersion: 3, newPayload: 4 + index },
          { actorTenant: tB, op: 'update', id: id3, expectedVersion: 1, newPayload: 77 },
          { actorTenant: tA, op: 'softDelete', id: id3, expectedVersion: 1 },
        ],
        observations: [
          { readerTenant: tA, queryId: id1 },
          { readerTenant: tB, queryId: id1 },
          { readerTenant: tB, queryId: id2 },
          { readerTenant: tA, queryId: id2 },
          { readerTenant: tA, queryId: id3 },
        ],
      };
    });

  const runOracleScopedTraces = (
    traces: readonly OracleScopedTrace[],
  ): readonly (readonly (OracleScopedRow | null)[])[] => {
    const stdout = execFileSync(ORACLE_BIN_PATH, [], {
      input: JSON.stringify({
        parseMoney: [],
        unitPriceAndQuantity: [],
        addMoney: [],
        multiplyMoney: [],
        sumMoney: [],
        calcTax: [],
        calcTotalWithTax: [],
        invoiceTotalWithTax: [],
        qaVerdict: [],
        openApiAccess: [],
        scopedRepoTrace: traces,
      }),
      encoding: 'utf8',
      maxBuffer: ORACLE_MAX_BUFFER_BYTES,
      timeout: ORACLE_TIMEOUT_MS,
    });
    return OracleScopedResponseSchema.parse(JSON.parse(stdout)).scopedRepoTrace;
  };

  const fallbackRecordId = (abstractId: number): RecordId<'invoices'> =>
    recordId(`00000000-0000-4000-8000-${String(abstractId).padStart(12, '0')}`);

  const parseTenantNumber = (tenantId: string): number => Number(tenantId.replace('tenant_', ''));

  it('72 件のマルチステップ scopedRepoTrace が実 PostgreSQL SQL 実行結果と Lean オラクルで 100% 一致する', async () => {
    if (!existsSync(ORACLE_BIN_PATH)) {
      return;
    }

    await client.exec('ROLLBACK; TRUNCATE line_items, invoices RESTART IDENTITY CASCADE;');
    const db = createKeelDatabase(drizzle(client), fixedClock);
    const traces = buildPostgresScopedTraces();
    expect(traces.length).toBeGreaterThanOrEqual(60);

    const actualObservations: (OracleScopedRow | null)[][] = [];

    for (const [traceIndex, trace] of traces.entries()) {
      const idMap = new Map<number, RecordId<'invoices'>>();

      for (const [opIndex, op] of trace.ops.entries()) {
        const actorCtx = authContext(`tenant_${op.actorTenant}`);
        if (op.op === 'insert') {
          const inserted = (
            await db.readWriteTransaction(actorCtx, (tx) =>
              createScopedRepo(tx, invoicesTable).insert({
                title: `formal-trace-${traceIndex}-op-${opIndex}-id-${op.id}`,
                amount: op.payload,
              }),
            )
          )._unsafeUnwrap();
          idMap.set(op.id, inserted.id);
        } else if (op.op === 'update') {
          const targetId = idMap.get(op.id) ?? fallbackRecordId(op.id);
          const updated = await db.readWriteTransaction(actorCtx, (tx) =>
            createScopedRepo(tx, invoicesTable).update(
              targetId,
              recordVersion(op.expectedVersion),
              { amount: op.newPayload },
            ),
          );
          if (updated.isErr()) {
            expect(['NotFound', 'Aborted']).toContain(updated.error.kind);
          }
        } else {
          const targetId = idMap.get(op.id) ?? fallbackRecordId(op.id);
          const deleted = await db.readWriteTransaction(actorCtx, (tx) =>
            createScopedRepo(tx, invoicesTable).softDelete(
              targetId,
              recordVersion(op.expectedVersion),
            ),
          );
          if (deleted.isErr()) {
            expect(['NotFound', 'Aborted']).toContain(deleted.error.kind);
          }
        }
      }

      const traceObs: (OracleScopedRow | null)[] = [];
      for (const obs of trace.observations) {
        const targetId = idMap.get(obs.queryId) ?? fallbackRecordId(obs.queryId);
        const found = await db.readOnlyTransaction(
          authContext(`tenant_${obs.readerTenant}`),
          (tx) => createScopedReader(tx, invoicesTable).findById(targetId),
        );
        if (found.isErr()) {
          expect(found.error.kind).toBe('NotFound');
          traceObs.push(null);
        } else {
          traceObs.push({
            id: obs.queryId,
            tenant: parseTenantNumber(found.value.tenantId),
            payload: found.value.amount,
            version: found.value.version,
          });
        }
      }
      actualObservations.push(traceObs);
    }

    const expectedObservations = runOracleScopedTraces(traces);
    expect(actualObservations).toEqual(expectedObservations);
  }, 60_000);
});
