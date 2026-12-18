import { and, count, eq, isNull, type SQL } from 'drizzle-orm';
import { integer, text, timestamp, uuid, type PgColumn, type PgTable } from 'drizzle-orm/pg-core';
import type { RequestContext } from './context.js';
import { conflictError, notFoundError } from './errors.js';

export function keelBaseColumns() {
  return {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: text('tenant_id').notNull(),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  };
}

export interface KeelTableColumns {
  id: PgColumn;
  tenantId: PgColumn;
  version: PgColumn;
  createdAt: PgColumn;
  updatedAt: PgColumn;
  deletedAt: PgColumn;
}

export type KeelTable = PgTable & KeelTableColumns;

export interface DrizzleLikeDb {
  select: (fields?: Record<string, unknown>) => {
    from: (table: PgTable) => {
      where: (condition: SQL | undefined) => {
        limit: (n: number) => {
          offset: (n: number) => Promise<unknown[]>;
          then?: PromiseLike<unknown[]>['then'];
        } & PromiseLike<unknown[]>;
        orderBy: (...clauses: unknown[]) => {
          limit: (n: number) => {
            offset: (n: number) => Promise<unknown[]>;
          } & PromiseLike<unknown[]>;
        } & PromiseLike<unknown[]>;
        then?: PromiseLike<unknown[]>['then'];
      } & PromiseLike<unknown[]>;
    };
  };
  insert: (table: PgTable) => {
    values: (values: Record<string, unknown>) => {
      returning: () => Promise<unknown[]>;
    };
  };
  update: (table: PgTable) => {
    set: (values: Record<string, unknown>) => {
      where: (condition: SQL | undefined) => {
        returning: () => Promise<unknown[]>;
      };
    };
  };
}

export interface ScopedRepo<TSelect, TInsert> {
  readonly tenantId: string;
  findById(id: string): Promise<TSelect | null>;
  findByIdOrThrow(id: string): Promise<TSelect>;
  findMany(options?: {
    where?: SQL;
    orderBy?: SQL[];
    limit?: number;
    offset?: number;
  }): Promise<TSelect[]>;
  count(where?: SQL): Promise<number>;
  insert(
    values: Omit<TInsert, 'id' | 'tenantId' | 'version' | 'createdAt' | 'updatedAt' | 'deletedAt'>,
  ): Promise<TSelect>;
  update(
    id: string,
    expectedVersion: number,
    values: Partial<
      Omit<TInsert, 'id' | 'tenantId' | 'version' | 'createdAt' | 'updatedAt' | 'deletedAt'>
    >,
  ): Promise<TSelect>;
  softDelete(id: string, expectedVersion: number): Promise<TSelect>;
}

export function createScopedRepo<TTable extends KeelTable>(
  db: DrizzleLikeDb,
  ctx: RequestContext,
  table: TTable,
): ScopedRepo<TTable['$inferSelect'], TTable['$inferInsert']> {
  type Row = TTable['$inferSelect'];
  type InsertRow = TTable['$inferInsert'];

  const tenantFilter = (): SQL => {
    const cond = and(eq(table.tenantId, ctx.tenantId), isNull(table.deletedAt));
    if (!cond) {
      throw new Error('Failed to build tenant scope filter');
    }
    return cond;
  };

  return {
    tenantId: ctx.tenantId,

    async findById(id: string): Promise<Row | null> {
      const rows = (await db
        .select()
        .from(table)
        .where(and(tenantFilter(), eq(table.id, id)))
        .limit(1)) as Row[];
      return rows[0] ?? null;
    },

    async findByIdOrThrow(id: string): Promise<Row> {
      const row = await this.findById(id);
      if (!row) {
        throw notFoundError();
      }
      return row;
    },

    async findMany(options?: {
      where?: SQL;
      orderBy?: SQL[];
      limit?: number;
      offset?: number;
    }): Promise<Row[]> {
      const condition = options?.where ? and(tenantFilter(), options.where) : tenantFilter();
      const base = db.select().from(table).where(condition);
      const ordered =
        options?.orderBy && options.orderBy.length > 0 ? base.orderBy(...options.orderBy) : base;
      const limit = options?.limit ?? 20;
      const offset = options?.offset ?? 0;
      const rows = (await ordered.limit(limit).offset(offset)) as Row[];
      return rows;
    },

    async count(where?: SQL): Promise<number> {
      const condition = where ? and(tenantFilter(), where) : tenantFilter();
      const rows = (await db.select({ value: count() }).from(table).where(condition)) as Array<{
        value: number | string;
      }>;
      return Number(rows[0]?.value ?? 0);
    },

    async insert(
      values: Omit<
        InsertRow,
        'id' | 'tenantId' | 'version' | 'createdAt' | 'updatedAt' | 'deletedAt'
      >,
    ): Promise<Row> {
      const now = new Date();
      const payload: Record<string, unknown> = {
        ...values,
        tenantId: ctx.tenantId,
        version: 1,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      };
      const rows = (await db.insert(table).values(payload).returning()) as Row[];
      const inserted = rows[0];
      if (!inserted) {
        throw new Error('Insert returned no rows');
      }
      return inserted;
    },

    async update(
      id: string,
      expectedVersion: number,
      values: Partial<
        Omit<InsertRow, 'id' | 'tenantId' | 'version' | 'createdAt' | 'updatedAt' | 'deletedAt'>
      >,
    ): Promise<Row> {
      const payload: Record<string, unknown> = {
        ...values,
        version: expectedVersion + 1,
        updatedAt: new Date(),
      };
      const rows = (await db
        .update(table)
        .set(payload)
        .where(and(tenantFilter(), eq(table.id, id), eq(table.version, expectedVersion)))
        .returning()) as Row[];
      const updated = rows[0];
      if (updated) {
        return updated;
      }
      const existing = await this.findById(id);
      if (existing) {
        throw conflictError();
      }
      throw notFoundError();
    },

    async softDelete(id: string, expectedVersion: number): Promise<Row> {
      const now = new Date();
      const rows = (await db
        .update(table)
        .set({
          deletedAt: now,
          updatedAt: now,
          version: expectedVersion + 1,
        })
        .where(and(tenantFilter(), eq(table.id, id), eq(table.version, expectedVersion)))
        .returning()) as Row[];
      const deleted = rows[0];
      if (deleted) {
        return deleted;
      }
      const existing = await this.findById(id);
      if (existing) {
        throw conflictError();
      }
      throw notFoundError();
    },
  };
}
