import { runInNewContext } from 'node:vm';
import { PGlite } from '@electric-sql/pglite';
import { asc, desc, eq, sql, TransactionRollbackError } from 'drizzle-orm';
import { integer, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/pglite';
import { err, errAsync, okAsync } from 'neverthrow';
import { afterAll, beforeAll, beforeEach, describe, expect, expectTypeOf, it } from 'vitest';
import { parseTenantId, parseUserId } from './auth-context.ts';
import type { AuthContext } from './auth-context.type.ts';
import {
  newAbortedError,
  newAlreadyExistsError,
  newFailedPreconditionError,
  newInternalError,
  newInvalidArgumentError,
  newNotFoundError,
  newUnavailableError,
} from './errors.ts';
import type { FailedPreconditionError, InternalError, UnavailableError } from './errors.type.ts';
import { parsePaginationQuery } from './pagination.ts';
import {
  createKeelDatabase,
  createScopedRepo,
  createUnavailableKeelDatabase,
  mapDatabaseError,
  mapTransactionError,
  mapWriteDatabaseError,
  parseMaxRows,
} from './scoped-repo.ts';
import type { KeelDatabaseResolver, MaxRows, ScopedQueryResultHKT } from './scoped-repo.type.ts';
import { keelBaseColumns, parseRecordId, parseRecordVersion } from './table.ts';
import type { RecordId, RecordVersion } from './table.type.ts';

const invoicesTable = pgTable('invoices', {
  ...keelBaseColumns(),
  title: text('title').notNull(),
  amount: integer('amount').notNull(),
});

const lineItemsTable = pgTable('line_items', {
  ...keelBaseColumns(),
  invoiceId: uuid('invoice_id').notNull(),
  quantity: integer('quantity').notNull(),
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

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const ID_TENANT_A_1 = '11111111-1111-4111-8111-111111111111';
const ID_TENANT_A_2 = '22222222-2222-4222-8222-222222222222';
const ID_TENANT_A_3 = '33333333-3333-4333-8333-333333333333';
const ID_TENANT_A_DELETED = '44444444-4444-4444-8444-444444444444';
const ID_TENANT_B_1 = '55555555-5555-4555-8555-555555555555';
const ID_MISSING = '99999999-9999-4999-8999-999999999999';

const recordId = (value: string): RecordId => parseRecordId(value)._unsafeUnwrap();
const recordVersion = (value: number): RecordVersion => parseRecordVersion(value)._unsafeUnwrap();

const maxRows = (value: number): MaxRows => parseMaxRows(value)._unsafeUnwrap();

const firstPage = parsePaginationQuery({})._unsafeUnwrap();

const FIXED_NOW = new Date('2026-01-01T00:00:00.000Z');
const fixedClock = { now: () => FIXED_NOW };

const PGLITE_STARTUP_TIMEOUT_MS = 60_000;

let client: PGlite;

beforeAll(async () => {
  client = new PGlite();
  await client.waitReady;
  await client.exec(createInvoicesTableSql);
  await client.exec(createLineItemsTableSql);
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
      const db = drizzle(client);
      const repoA = createScopedRepo(db, authContext('tenant_a'), invoicesTable);

      const result = await repoA.findById(recordId(ID_TENANT_A_1));

      expect(result.isOk()).toBe(true);
      const row = result._unsafeUnwrap();
      expect(row.id).toBe(ID_TENANT_A_1);
      expect(row.tenantId).toBe('tenant_a');
      expect(row.version).toBe(1);
      expect(row.title).toBe('Alpha');
      expect(row.amount).toBe(1000);
      expect(row.deletedAt).toBeNull();
      expectTypeOf(row.id).toEqualTypeOf<RecordId>();
      expectTypeOf(row.version).toEqualTypeOf<RecordVersion>();
      expectTypeOf(row.title).toEqualTypeOf<string>();
    });

    it('別テナントの行は NotFound を返す', async () => {
      const db = drizzle(client);
      const repoB = createScopedRepo(db, authContext('tenant_b'), invoicesTable);

      const result = await repoB.findById(recordId(ID_TENANT_A_1));

      expect(result.isErr()).toBe(true);
      expect(result._unsafeUnwrapErr()).toEqual(newNotFoundError());
    });

    it('論理削除済みの行は NotFound を返す', async () => {
      const db = drizzle(client);
      const repoA = createScopedRepo(db, authContext('tenant_a'), invoicesTable);

      const result = await repoA.findById(recordId(ID_TENANT_A_DELETED));

      expect(result.isErr()).toBe(true);
      expect(result._unsafeUnwrapErr()).toEqual(newNotFoundError());
    });

    it('存在しない ID は NotFound を返す', async () => {
      const db = drizzle(client);
      const repoA = createScopedRepo(db, authContext('tenant_a'), invoicesTable);

      const result = await repoA.findById(recordId(ID_MISSING));

      expect(result.isErr()).toBe(true);
      expect(result._unsafeUnwrapErr()).toEqual(newNotFoundError());
    });
  });

  describe('findPage', () => {
    it('自テナントの未削除行のみを取得し、別テナント行と論理削除行を除外する', async () => {
      const db = drizzle(client);
      const repoA = createScopedRepo(db, authContext('tenant_a'), invoicesTable);
      const repoB = createScopedRepo(db, authContext('tenant_b'), invoicesTable);

      const rowsA = (
        await repoA.findPage({ orderBy: [asc(invoicesTable.amount)], pagination: firstPage })
      )._unsafeUnwrap();
      const rowsB = (await repoB.findPage({ pagination: firstPage }))._unsafeUnwrap();

      expect(rowsA.map((row) => row.title)).toEqual(['Alpha', 'Beta', 'Gamma']);
      expect(rowsB.map((row) => row.title)).toEqual(['OtherTenant']);
    });

    it('追加の where 条件と並び順・ページネーションを適用する', async () => {
      const db = drizzle(client);
      const repoA = createScopedRepo(db, authContext('tenant_a'), invoicesTable);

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
      const db = drizzle(client);
      const repoA = createScopedRepo(db, authContext('tenant_a'), invoicesTable);

      const rows = (
        await repoA.findPage({
          where: eq(invoicesTable.id, recordId(ID_TENANT_B_1)),
          pagination: firstPage,
        })
      )._unsafeUnwrap();

      expect(rows).toEqual([]);
    });

    it('括弧なしの OR を含む where でも別テナント行と論理削除行を返さない', async () => {
      const db = drizzle(client);
      const repoA = createScopedRepo(db, authContext('tenant_a'), invoicesTable);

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
      const db = drizzle(client);
      const repoC = createScopedRepo(db, authContext('tenant_c'), invoicesTable);

      const rows = (await repoC.findPage({ pagination: firstPage }))._unsafeUnwrap();
      const total = (await repoC.count())._unsafeUnwrap();

      expect(rows).toHaveLength(20);
      expect(total).toBe(BULK_ROW_COUNT);
    });

    it('pagination は必須で、引数や pagination を省略した呼び出しは型エラーになる', () => {
      const repoC = createScopedRepo(drizzle(client), authContext('tenant_c'), invoicesTable);
      type FindPageParams = Parameters<typeof repoC.findPage>;

      expectTypeOf<[]>().not.toExtend<FindPageParams>();
      expectTypeOf<Omit<FindPageParams[0], 'pagination'>>().not.toExtend<FindPageParams[0]>();
      expectTypeOf<undefined>().not.toExtend<FindPageParams[0]['pagination']>();
    });

    it('orderBy のキーが同値でも主キーで決定的に並び、ページ間で重複や欠落がない', async () => {
      const db = drizzle(client);
      const repoC = createScopedRepo(db, authContext('tenant_c'), invoicesTable);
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
      const db = drizzle(client);
      const repoC = createScopedRepo(db, authContext('tenant_c'), invoicesTable);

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
      const repoC = createScopedRepo(drizzle(client), authContext('tenant_c'), invoicesTable);

      const rows = await repoC.findAllBounded({
        orderBy: [asc(invoicesTable.amount)],
        max: maxRows(25),
      });

      expect(rows._unsafeUnwrap().map((row) => row.id)).toEqual(ids);
    });

    it('max を 1 件でも超えると切り詰めた配列ではなく FailedPrecondition を返す', async () => {
      const repoA = createScopedRepo(drizzle(client), authContext('tenant_a'), invoicesTable);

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
      const repoA = createScopedRepo(db, authContext('tenant_a'), invoicesTable);

      await repoA.findAllBounded({ max: maxRows(2) });

      expect(captured).toHaveLength(1);
      expect(captured[0]?.query).toMatch(/order by "invoices"\."id" asc limit \$2$/);
      expect(captured[0]?.params).toEqual(['tenant_a', 3]);
    });

    it('別テナント行と論理削除行を返さず、上限の件数にも数えない', async () => {
      const repoA = createScopedRepo(drizzle(client), authContext('tenant_a'), invoicesTable);

      const rows = await repoA.findAllBounded({
        where: sql`${invoicesTable.amount} = 1000 OR ${invoicesTable.amount} >= 5000`,
        max: maxRows(1),
      });

      expect(rows._unsafeUnwrap().map((row) => row.id)).toEqual([ID_TENANT_A_1]);
    });

    it('該当行がなければ空配列を返す', async () => {
      const repoA = createScopedRepo(drizzle(client), authContext('tenant_a'), invoicesTable);

      const rows = await repoA.findAllBounded({
        where: eq(invoicesTable.title, 'Missing'),
        max: maxRows(1),
      });

      expect(rows._unsafeUnwrap()).toEqual([]);
    });

    it('max は必須で素の number を受け付けず、超過エラーが戻り値の型に現れる', () => {
      const repoA = createScopedRepo(drizzle(client), authContext('tenant_a'), invoicesTable);
      type FindAllBounded = typeof repoA.findAllBounded;
      type Failure = ReturnType<Awaited<ReturnType<FindAllBounded>>['_unsafeUnwrapErr']>;

      expectTypeOf<[]>().not.toExtend<Parameters<FindAllBounded>>();
      expectTypeOf<Omit<Parameters<FindAllBounded>[0], 'max'>>().not.toExtend<
        Parameters<FindAllBounded>[0]
      >();
      expectTypeOf<number>().not.toExtend<Parameters<FindAllBounded>[0]['max']>();
      expectTypeOf<Failure>().toEqualTypeOf<
        FailedPreconditionError | UnavailableError | InternalError
      >();
    });
  });

  describe('count', () => {
    it('自テナントの未削除行のみを件数カウントする', async () => {
      const db = drizzle(client);
      const repoA = createScopedRepo(db, authContext('tenant_a'), invoicesTable);
      const repoB = createScopedRepo(db, authContext('tenant_b'), invoicesTable);

      expect((await repoA.count())._unsafeUnwrap()).toBe(3);
      expect((await repoB.count())._unsafeUnwrap()).toBe(1);
    });

    it('追加の where 条件を適用して件数を数える', async () => {
      const db = drizzle(client);
      const repoA = createScopedRepo(db, authContext('tenant_a'), invoicesTable);

      const total = (await repoA.count(eq(invoicesTable.title, 'Alpha')))._unsafeUnwrap();

      expect(total).toBe(1);
    });

    it('括弧なしの OR を含む where でも別テナント行と論理削除行を数えない', async () => {
      const db = drizzle(client);
      const repoA = createScopedRepo(db, authContext('tenant_a'), invoicesTable);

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
      const repoA = createScopedRepo(db, authContext('tenant_a'), invoicesTable);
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
      const db = drizzle(client);
      const repoA = createScopedRepo(db, authContext('tenant_a'), invoicesTable);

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
      expectTypeOf(inserted.id).toEqualTypeOf<RecordId>();
      expectTypeOf(inserted.version).toEqualTypeOf<RecordVersion>();
      expectTypeOf<Parameters<typeof repoA.insert>[0]>().toEqualTypeOf<{
        title: string;
        amount: number;
      }>();

      const fetched = (await repoA.findById(inserted.id))._unsafeUnwrap();
      expect(fetched.title).toBe('Delta');
    });

    it('一意制約違反 (23505) のときは AlreadyExists を返す', async () => {
      const db = drizzle(client);
      const repoA = createScopedRepo(db, authContext('tenant_a'), invoicesTable);

      const result = await repoA.insert({ title: 'Alpha', amount: 1500 });

      expect(result.isErr()).toBe(true);
      expect(result._unsafeUnwrapErr()).toEqual(newAlreadyExistsError());
    });

    it('values に紛れた id や基底カラム・テーブル外のキーは無視して新しい ID で作成する', async () => {
      const db = drizzle(client);
      const repoB = createScopedRepo(db, authContext('tenant_b'), invoicesTable);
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
        const db = drizzle(client);
        const repoA = createScopedRepo(db, authContext('tenant_a'), invoicesTable);
        const repoB = createScopedRepo(db, authContext('tenant_b'), invoicesTable);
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
      const db = drizzle(client);
      const repoA = createScopedRepo(db, authContext('tenant_a'), invoicesTable, fixedClock);

      const inserted = (await repoA.insert({ title: 'Delta', amount: 4000 }))._unsafeUnwrap();

      expect(inserted.createdAt).toEqual(FIXED_NOW);
      expect(inserted.updatedAt).toEqual(FIXED_NOW);
    });
  });

  describe('update', () => {
    it('一致するバージョンで更新すると値が反映され version が 1 増える', async () => {
      const db = drizzle(client);
      const repoA = createScopedRepo(db, authContext('tenant_a'), invoicesTable, fixedClock);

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
      const db = drizzle(client);
      const repoA = createScopedRepo(db, authContext('tenant_a'), invoicesTable);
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
      const db = drizzle(client);
      const repoA = createScopedRepo(db, authContext('tenant_a'), invoicesTable);

      expectTypeOf<{ amount: number }>().toExtend<Parameters<typeof repoA.update>[2]>();
      expectTypeOf<{ title: string }>().toExtend<Parameters<typeof repoA.update>[2]>();
      expectTypeOf<Record<string, never>>().not.toExtend<Parameters<typeof repoA.update>[2]>();
    });

    it('古いバージョンを指定すると Aborted を返し行を変更しない', async () => {
      const db = drizzle(client);
      const repoA = createScopedRepo(db, authContext('tenant_a'), invoicesTable);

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
      const db = drizzle(client);
      const repoA = createScopedRepo(db, authContext('tenant_a'), invoicesTable);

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
      const db = drizzle(client);
      const repoA = createScopedRepo(db, authContext('tenant_a'), invoicesTable);
      const repoB = createScopedRepo(db, authContext('tenant_b'), invoicesTable);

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
      const db = drizzle(client);
      const repoA = createScopedRepo(db, authContext('tenant_a'), invoicesTable);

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
      const db = drizzle(client);
      const repoA = createScopedRepo(db, authContext('tenant_a'), invoicesTable, fixedClock);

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
      const db = drizzle(client);
      const repoA = createScopedRepo(db, authContext('tenant_a'), invoicesTable);

      const result = await repoA.softDelete(recordId(ID_TENANT_A_1), recordVersion(2));

      expect(result.isErr()).toBe(true);
      expect(result._unsafeUnwrapErr()).toEqual(newAbortedError());

      const stillActive = (await repoA.findById(recordId(ID_TENANT_A_1)))._unsafeUnwrap();
      expect(stillActive.deletedAt).toBeNull();
    });

    it('別テナントの行の論理削除は NotFound を返し元の行を削除しない', async () => {
      const db = drizzle(client);
      const repoA = createScopedRepo(db, authContext('tenant_a'), invoicesTable);
      const repoB = createScopedRepo(db, authContext('tenant_b'), invoicesTable);

      const result = await repoB.softDelete(recordId(ID_TENANT_A_1), recordVersion(1));

      expect(result.isErr()).toBe(true);
      expect(result._unsafeUnwrapErr()).toEqual(newNotFoundError());

      const stillActive = (await repoA.findById(recordId(ID_TENANT_A_1)))._unsafeUnwrap();
      expect(stillActive.deletedAt).toBeNull();
    });

    it('物理削除メソッドは提供しない', () => {
      const db = drizzle(client);
      const repoA = createScopedRepo(db, authContext('tenant_a'), invoicesTable);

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
    ['CHECK 制約違反 (23514)', { invoiceId: ID_TENANT_A_1, quantity: 0 }],
    ['外部キー制約違反 (23503)', { invoiceId: ID_MISSING, quantity: 1 }],
    ['integer の範囲外 (22003)', { invoiceId: ID_TENANT_A_1, quantity: 2 ** 31 }],
    ['UUID として不正な文字列 (22P02)', { invoiceId: 'not-a-uuid', quantity: 1 }],
  ])('insert で %s が起きたら InvalidArgument を返し行を作成しない', async (_label, values) => {
    const db = drizzle(client);
    const repoA = createScopedRepo(db, authContext('tenant_a'), lineItemsTable);

    expect(await repoA.insert(values)).toEqual(err(invalidArgument));
    expect((await repoA.count())._unsafeUnwrap()).toBe(1);
  });

  it.each([
    ['CHECK 制約違反 (23514)', { quantity: -1 }],
    ['外部キー制約違反 (23503)', { invoiceId: ID_MISSING }],
    ['integer の範囲外 (22003)', { quantity: 2 ** 31 }],
    ['UUID として不正な文字列 (22P02)', { invoiceId: 'not-a-uuid' }],
  ])('update で %s が起きたら InvalidArgument を返し行を変更しない', async (_label, values) => {
    const db = drizzle(client);
    const repoA = createScopedRepo(db, authContext('tenant_a'), lineItemsTable);

    expect(await repoA.update(recordId(ID_TENANT_A_2), recordVersion(1), values)).toEqual(
      err(invalidArgument),
    );

    expect((await repoA.findById(recordId(ID_TENANT_A_2)))._unsafeUnwrap()).toMatchObject({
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

describe('createKeelDatabase と lockById', () => {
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

  it('db(ctx) は Txn 外で pool を返し、Txn 内では ctx を汚染せず TxnObject を返す', async () => {
    const rawDb = drizzle(client);
    const db = createKeelDatabase(rawDb);
    const ctxA = authContext('tenant_a');

    expect(db(ctxA)).toBe(rawDb);

    const txResult = await db.readWriteTransaction(ctxA, (txCtx) => {
      expect(txCtx).not.toBe(ctxA);
      expect(Object.keys(txCtx)).toEqual(['tenantId', 'userId', 'role']);
      expect(JSON.parse(JSON.stringify(txCtx))).toEqual(ctxA);
      expect(db(txCtx)).not.toBe(rawDb);
      expect(db(ctxA)).toBe(rawDb);
      const repo = createScopedRepo(db, txCtx, invoicesTable, fixedClock);
      return repo.findById(recordId(ID_TENANT_A_1));
    });

    expect(txResult._unsafeUnwrap().title).toBe('Alpha');
  });

  it('createUnavailableKeelDatabase は readOnlyTransaction / readWriteTransaction ともに Unavailable を返す', async () => {
    const db = createUnavailableKeelDatabase();
    const ctxA = authContext('tenant_a');

    expect(await db.readOnlyTransaction(ctxA, () => okAsync('unused'))).toEqual(
      err(newUnavailableError()),
    );
    expect(await db.readWriteTransaction(ctxA, () => okAsync('unused'))).toEqual(
      err(newUnavailableError()),
    );
  });

  it('readWriteTransaction が Ok を返すと複数テーブルへの全書き込みをコミットする', async () => {
    const rawDb = drizzle(client);
    const db = createKeelDatabase(rawDb);
    const ctxA = authContext('tenant_a');

    const result = await db.readWriteTransaction(ctxA, (txCtx) => {
      const invoiceRepo = createScopedRepo(db(txCtx), txCtx, invoicesTable, fixedClock);
      const itemRepo = createScopedRepo(db(txCtx), txCtx, lineItemsTable, fixedClock);
      return invoiceRepo
        .insert({ title: 'TxInvoice', amount: 1200 })
        .andThen((invoice) =>
          itemRepo
            .insert({ invoiceId: invoice.id, quantity: 3 })
            .map((item) => ({ invoice, item })),
        );
    });

    expect(result.isOk()).toBe(true);
    const { invoice } = result._unsafeUnwrap();
    const outerInvoiceRepo = createScopedRepo(db, ctxA, invoicesTable);
    const outerItemRepo = createScopedRepo(db, ctxA, lineItemsTable);
    expect((await outerInvoiceRepo.findById(invoice.id))._unsafeUnwrap().title).toBe('TxInvoice');
    expect(
      (await outerItemRepo.count(eq(lineItemsTable.invoiceId, invoice.id)))._unsafeUnwrap(),
    ).toBe(1);
  });

  it('readWriteTransaction が Err を返すと先行書き込みをロールバックし Err をそのまま返す', async () => {
    const rawDb = drizzle(client);
    const db = createKeelDatabase(rawDb);
    const ctxA = authContext('tenant_a');
    const domainError = newInvalidArgumentError('明細が不正です');

    const result = await db.readWriteTransaction(ctxA, (txCtx) => {
      const invoiceRepo = createScopedRepo(db(txCtx), txCtx, invoicesTable, fixedClock);
      const itemRepo = createScopedRepo(db(txCtx), txCtx, lineItemsTable, fixedClock);
      return invoiceRepo
        .insert({ title: 'RollbackInvoice', amount: 1500 })
        .andThen((invoice) =>
          itemRepo.insert({ invoiceId: invoice.id, quantity: 0 }).mapErr(() => domainError),
        );
    });

    expect(result).toEqual(err(domainError));
    const outerInvoiceRepo = createScopedRepo(db, ctxA, invoicesTable);
    expect(
      (await outerInvoiceRepo.count(eq(invoicesTable.title, 'RollbackInvoice')))._unsafeUnwrap(),
    ).toBe(0);
  });

  it('Err 値が undefined の場合でもロールバックして err(undefined) を返す', async () => {
    const rawDb = drizzle(client);
    const db = createKeelDatabase(rawDb);
    const ctxA = authContext('tenant_a');

    const result = await db.readWriteTransaction(ctxA, (txCtx) => {
      const invoiceRepo = createScopedRepo(db(txCtx), txCtx, invoicesTable, fixedClock);
      return invoiceRepo
        .insert({ title: 'UndefinedErrInvoice', amount: 500 })
        .andThen(() => err<never, undefined>(undefined));
    });

    expect(result).toEqual(err(undefined));
    const outerInvoiceRepo = createScopedRepo(db, ctxA, invoicesTable);
    expect(
      (
        await outerInvoiceRepo.count(eq(invoicesTable.title, 'UndefinedErrInvoice'))
      )._unsafeUnwrap(),
    ).toBe(0);
  });

  it('readOnlyTransaction は repeatable read / read only で読み取りを実行し、書き込みと lockById を拒否する', async () => {
    const capturedQueries: string[] = [];
    const rawDb = drizzle(client, {
      logger: {
        logQuery: (query) => {
          capturedQueries.push(query);
        },
      },
    });
    const db = createKeelDatabase(rawDb);
    const ctxA = authContext('tenant_a');

    const readResult = await db.readOnlyTransaction(ctxA, (txCtx) =>
      createScopedRepo(db(txCtx), txCtx, invoicesTable).findById(recordId(ID_TENANT_A_1)),
    );
    expect(readResult._unsafeUnwrap().title).toBe('Alpha');
    expect(
      capturedQueries.some((q) => {
        const lower = q.toLowerCase();
        return lower.includes('repeatable read') && lower.includes('read only');
      }),
    ).toBe(true);

    const writeResult = await db.readOnlyTransaction(ctxA, (txCtx) =>
      createScopedRepo(db(txCtx), txCtx, invoicesTable).insert({
        title: 'ShouldFailReadOnly',
        amount: 100,
      }),
    );
    expect(writeResult._unsafeUnwrapErr().kind).toBe('Internal');

    const updateResult = await db.readOnlyTransaction(ctxA, (txCtx) =>
      createScopedRepo(db(txCtx), txCtx, invoicesTable).update(
        recordId(ID_TENANT_A_1),
        recordVersion(1),
        { amount: 9999 },
      ),
    );
    expect(updateResult._unsafeUnwrapErr().kind).toBe('Internal');

    const deleteResult = await db.readOnlyTransaction(ctxA, (txCtx) =>
      createScopedRepo(db(txCtx), txCtx, invoicesTable).softDelete(
        recordId(ID_TENANT_A_1),
        recordVersion(1),
      ),
    );
    expect(deleteResult._unsafeUnwrapErr().kind).toBe('Internal');

    const lockResult = await db.readOnlyTransaction(ctxA, (txCtx) =>
      createScopedRepo(db(txCtx), txCtx, invoicesTable).lockById(recordId(ID_TENANT_A_1)),
    );
    expect(lockResult._unsafeUnwrapErr().kind).toBe('Internal');

    const outerRepo = createScopedRepo(db, ctxA, invoicesTable);
    expect(
      (await outerRepo.count(eq(invoicesTable.title, 'ShouldFailReadOnly')))._unsafeUnwrap(),
    ).toBe(0);
  });

  it('ネストされたトランザクション（RO/RW の全組み合わせ・別インスタンス・tx ラップ）をすべて Internal で拒否する', async () => {
    const rawDb = drizzle(client);
    const db = createKeelDatabase(rawDb);
    const otherDb = createKeelDatabase(rawDb);
    const ctxA = authContext('tenant_a');

    const roInRo = await db.readOnlyTransaction(ctxA, (txCtx) =>
      db.readOnlyTransaction(txCtx, () => okAsync('never')),
    );
    const rwInRo = await db.readOnlyTransaction(ctxA, (txCtx) =>
      db.readWriteTransaction(txCtx, () => okAsync('never')),
    );
    const roInRw = await db.readWriteTransaction(ctxA, (txCtx) =>
      db.readOnlyTransaction(txCtx, () => okAsync('never')),
    );
    const rwInRw = await db.readWriteTransaction(ctxA, (txCtx) =>
      db.readWriteTransaction(txCtx, () => okAsync('never')),
    );
    const crossInstance = await db.readWriteTransaction(ctxA, (txCtx) =>
      otherDb.readWriteTransaction(txCtx, () => okAsync('never')),
    );
    const wrappedTx = await db.readWriteTransaction(ctxA, (txCtx) =>
      createKeelDatabase(db(txCtx)).readWriteTransaction(txCtx, () => okAsync('never')),
    );
    const wrappedTxOuterCtx = await db.readWriteTransaction(ctxA, (txCtx) =>
      createKeelDatabase(db(txCtx)).readWriteTransaction(ctxA, () => okAsync('never')),
    );
    const wrappedCrossInstanceProxy = await db.readWriteTransaction(ctxA, (txCtx) => {
      const proxy = otherDb(txCtx);
      expect(Reflect.get(proxy, 'select')).toBeUndefined();
      expect(Reflect.get(proxy, 'insert')).toBeUndefined();
      expect(Reflect.get(proxy, 'transaction')).toBeUndefined();
      return createKeelDatabase(proxy).readWriteTransaction(ctxA, () => okAsync('never'));
    });

    expect(roInRo._unsafeUnwrapErr().kind).toBe('Internal');
    expect(rwInRo._unsafeUnwrapErr().kind).toBe('Internal');
    expect(roInRw._unsafeUnwrapErr().kind).toBe('Internal');
    expect(rwInRw._unsafeUnwrapErr().kind).toBe('Internal');
    expect(crossInstance._unsafeUnwrapErr().kind).toBe('Internal');
    expect(wrappedTx._unsafeUnwrapErr().kind).toBe('Internal');
    expect(wrappedTxOuterCtx._unsafeUnwrapErr().kind).toBe('Internal');
    expect(wrappedCrossInstanceProxy._unsafeUnwrapErr().kind).toBe('Internal');
  });

  it('別インスタンスへアクティブな txCtx を渡しても pool にフォールバックせず拒否する', async () => {
    const rawDb = drizzle(client);
    const db = createKeelDatabase(rawDb);
    const otherDb = createKeelDatabase(rawDb);
    const ctxA = authContext('tenant_a');

    const result = await db.readWriteTransaction(ctxA, (txCtx) =>
      createScopedRepo(otherDb, txCtx, invoicesTable).findById(recordId(ID_TENANT_A_1)),
    );

    expect(result._unsafeUnwrapErr().kind).toBe('Internal');
  });

  it('トランザクション終了後に txCtx・settledProxy・捕捉済み tx を再利用すると commit / rollback どちらの後でも Internal で拒否する', async () => {
    const rawDb = drizzle(client);
    const db = createKeelDatabase(rawDb);
    const ctxA = authContext('tenant_a');
    const captured: {
      committed?: AuthContext;
      rolledBack?: AuthContext;
      committedTx?: ReturnType<typeof db>;
      rolledBackTx?: ReturnType<typeof db>;
    } = {};

    const committed = await db.readWriteTransaction(ctxA, (txCtx) => {
      captured.committed = txCtx;
      captured.committedTx = db(txCtx);
      return createScopedRepo(db(txCtx), txCtx, invoicesTable).findById(recordId(ID_TENANT_A_1));
    });
    expect(committed._unsafeUnwrap().title).toBe('Alpha');

    const rolledBack = await db.readWriteTransaction(ctxA, (txCtx) => {
      captured.rolledBack = txCtx;
      captured.rolledBackTx = db(txCtx);
      return errAsync(newInvalidArgumentError('rollback'));
    });
    expect(rolledBack._unsafeUnwrapErr().kind).toBe('InvalidArgument');

    const committedCtx = captured.committed;
    const rolledBackCtx = captured.rolledBack;
    const committedTx = captured.committedTx;
    const rolledBackTx = captured.rolledBackTx;
    expect(committedCtx).toBeDefined();
    expect(rolledBackCtx).toBeDefined();
    expect(committedTx).toBeDefined();
    expect(rolledBackTx).toBeDefined();
    if (
      committedCtx !== undefined &&
      rolledBackCtx !== undefined &&
      committedTx !== undefined &&
      rolledBackTx !== undefined
    ) {
      expect(
        (
          await createScopedRepo(db, committedCtx, invoicesTable).findById(recordId(ID_TENANT_A_1))
        )._unsafeUnwrapErr().kind,
      ).toBe('Internal');
      expect(
        (
          await createScopedRepo(db, committedCtx, invoicesTable).findPage({
            pagination: firstPage,
          })
        )._unsafeUnwrapErr(),
      ).toEqual(newInternalError(new Error('Transaction context has already settled')));
      expect(
        (
          await createScopedRepo(db, committedCtx, invoicesTable).findAllBounded({
            max: maxRows(10),
          })
        )._unsafeUnwrapErr(),
      ).toEqual(newInternalError(new Error('Transaction context has already settled')));
      expect(
        (
          await createScopedRepo(rolledBackTx, ctxA, invoicesTable).findAllBounded({
            max: maxRows(10),
          })
        )._unsafeUnwrapErr(),
      ).toEqual(newInternalError(new Error('Transaction context has already settled')));
      expect(
        (
          await createScopedRepo(db, rolledBackCtx, invoicesTable).insert({
            title: 'StaleCtx',
            amount: 100,
          })
        )._unsafeUnwrapErr().kind,
      ).toBe('Internal');
      expect(
        (await db.readOnlyTransaction(committedCtx, () => okAsync('never')))._unsafeUnwrapErr()
          .kind,
      ).toBe('Internal');
      expect(
        (await db.readWriteTransaction(rolledBackCtx, () => okAsync('never')))._unsafeUnwrapErr()
          .kind,
      ).toBe('Internal');

      const settledProxy = db(committedCtx);
      expect(Reflect.get(settledProxy, 'select')).toBeUndefined();
      expect(Reflect.get(settledProxy, 'insert')).toBeUndefined();
      expect(Reflect.get(settledProxy, 'transaction')).toBeUndefined();
      expect(
        (
          await createKeelDatabase(settledProxy).readWriteTransaction(ctxA, () =>
            createScopedRepo(rawDb, ctxA, invoicesTable).insert({
              title: 'SettledProxyWrite',
              amount: 100,
            }),
          )
        )._unsafeUnwrapErr().kind,
      ).toBe('Internal');

      expect(
        (
          await createScopedRepo(committedTx, ctxA, invoicesTable).findById(recordId(ID_TENANT_A_1))
        )._unsafeUnwrapErr().kind,
      ).toBe('Internal');
      expect(
        (
          await createScopedRepo(committedTx, ctxA, invoicesTable).insert({
            title: 'LeakedCommittedTx',
            amount: 100,
          })
        )._unsafeUnwrapErr().kind,
      ).toBe('Internal');
      expect(
        (
          await createScopedRepo(rolledBackTx, ctxA, invoicesTable).findById(
            recordId(ID_TENANT_A_1),
          )
        )._unsafeUnwrapErr().kind,
      ).toBe('Internal');
      expect(
        (
          await createScopedRepo(rolledBackTx, ctxA, invoicesTable).insert({
            title: 'LeakedRolledBackTx',
            amount: 100,
          })
        )._unsafeUnwrapErr().kind,
      ).toBe('Internal');

      const outerRepo = createScopedRepo(db, ctxA, invoicesTable);
      expect(
        (await outerRepo.count(eq(invoicesTable.title, 'SettledProxyWrite')))._unsafeUnwrap(),
      ).toBe(0);
      expect(
        (await outerRepo.count(eq(invoicesTable.title, 'LeakedCommittedTx')))._unsafeUnwrap(),
      ).toBe(0);
      expect(
        (await outerRepo.count(eq(invoicesTable.title, 'LeakedRolledBackTx')))._unsafeUnwrap(),
      ).toBe(0);
    }
  });

  it('createScopedRepo は最小権限型 KeelDatabaseResolver を直接受け取れる', async () => {
    const rawDb = drizzle(client);
    const db = createKeelDatabase(rawDb);
    const narrowToResolver = <Q extends ScopedQueryResultHKT, S extends Record<string, unknown>>(
      resolver: KeelDatabaseResolver<Q, S>,
    ): KeelDatabaseResolver<Q, S> => resolver;
    const resolver = narrowToResolver(db);
    const ctxA = authContext('tenant_a');

    const outside = await createScopedRepo(resolver, ctxA, invoicesTable).findById(
      recordId(ID_TENANT_A_1),
    );
    expect(outside._unsafeUnwrap().title).toBe('Alpha');

    const inside = await db.readOnlyTransaction(ctxA, (txCtx) =>
      createScopedRepo(resolver, txCtx, invoicesTable).findById(recordId(ID_TENANT_A_1)),
    );
    expect(inside._unsafeUnwrap().title).toBe('Alpha');
  });

  it('readWriteTransaction 外では lockById を Internal で拒否し、内では FOR ... SQL で行をロックする', async () => {
    const capturedQueries: string[] = [];
    const rawDb = drizzle(client, {
      logger: {
        logQuery: (query) => {
          capturedQueries.push(query);
        },
      },
    });
    const db = createKeelDatabase(rawDb);
    const ctxA = authContext('tenant_a');

    const outsideLock = await createScopedRepo(db, ctxA, invoicesTable).lockById(
      recordId(ID_TENANT_A_1),
    );
    expect(outsideLock._unsafeUnwrapErr().kind).toBe('Internal');

    const result = await db.readWriteTransaction(ctxA, (txCtx) => {
      const repo = createScopedRepo(db(txCtx), txCtx, invoicesTable);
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

  it('lockById は別テナント・論理削除済み・存在しない行で NotFound を返す', async () => {
    const rawDb = drizzle(client);
    const db = createKeelDatabase(rawDb);
    const ctxA = authContext('tenant_a');

    const results = await db.readWriteTransaction(ctxA, (txCtx) => {
      const repo = createScopedRepo(db(txCtx), txCtx, invoicesTable);
      return repo
        .lockById(recordId(ID_TENANT_B_1))
        .orElse((otherTenantErr) =>
          repo
            .lockById(recordId(ID_TENANT_A_DELETED))
            .orElse((deletedErr) =>
              repo
                .lockById(recordId(ID_MISSING))
                .orElse((missingErr) => err({ otherTenantErr, deletedErr, missingErr })),
            ),
        );
    });

    expect(results).toEqual(
      err({
        otherTenantErr: newNotFoundError(),
        deletedErr: newNotFoundError(),
        missingErr: newNotFoundError(),
      }),
    );
  });

  it('lockById が 55P03 (lock_not_available) を受け取ったら Aborted を返す', async () => {
    const rawDb = drizzle(client);
    const ctxA = authContext('tenant_a');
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
    const db = createKeelDatabase(fakePool);

    const result = await db.readWriteTransaction(ctxA, (txCtx) =>
      createScopedRepo(db(txCtx), txCtx, invoicesTable).lockById(recordId(ID_TENANT_A_1), {
        waitMode: 'noWait',
      }),
    );

    expect(result).toEqual(err(newAbortedError()));
  });

  it.each(['40001', '40P01'])(
    'update / softDelete 単体および readWriteTransaction 内の insert / findById で SQLSTATE %s が Aborted に変換される',
    async (code) => {
      const rawDb = drizzle(client);
      const ctxA = authContext('tenant_a');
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
      const outerRepo = createScopedRepo(failingDb, ctxA, invoicesTable);
      expect(
        await outerRepo.update(recordId(ID_TENANT_A_1), recordVersion(1), { amount: 2000 }),
      ).toEqual(err(newAbortedError()));
      expect(await outerRepo.softDelete(recordId(ID_TENANT_A_1), recordVersion(1))).toEqual(
        err(newAbortedError()),
      );

      const db = createKeelDatabase(failingDb);
      expect(
        await db.readWriteTransaction(ctxA, (txCtx) =>
          createScopedRepo(db(txCtx), txCtx, invoicesTable).insert({
            title: 'AbortInsert',
            amount: 100,
          }),
        ),
      ).toEqual(err(newAbortedError()));
      expect(
        await db.readWriteTransaction(ctxA, (txCtx) =>
          createScopedRepo(db(txCtx), txCtx, invoicesTable).findById(recordId(ID_TENANT_A_1)),
        ),
      ).toEqual(err(newAbortedError()));
      expect(
        await db.readWriteTransaction(ctxA, (txCtx) =>
          createScopedRepo(db(txCtx), txCtx, invoicesTable).update(
            recordId(ID_TENANT_A_1),
            recordVersion(1),
            { amount: 2000 },
          ),
        ),
      ).toEqual(err(newAbortedError()));
      expect(
        await db.readWriteTransaction(ctxA, (txCtx) =>
          createScopedRepo(db(txCtx), txCtx, invoicesTable).softDelete(
            recordId(ID_TENANT_A_1),
            recordVersion(1),
          ),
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
    const db = createKeelDatabase(failingPool);
    const result = await db.readWriteTransaction(authContext('tenant_a'), () => okAsync('never'));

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
    const db = createKeelDatabase(fakePool);

    const result = await db.readWriteTransaction(authContext('tenant_a'), () =>
      errAsync(domainError),
    );

    expect(result).toEqual(err(domainError));
  });
});
