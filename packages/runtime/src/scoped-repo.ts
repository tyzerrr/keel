import {
  and,
  count as drizzleCount,
  eq,
  getTableColumns,
  isNull,
  sql,
  type ExtractTablesWithRelations,
  type SQL,
  type TablesRelationalConfig,
} from 'drizzle-orm';
import type { PgQueryResultHKT, PgTable } from 'drizzle-orm/pg-core';
import { err, ok, ResultAsync, type Result } from 'neverthrow';
import type { AuthContext } from './auth-context.type.js';
import { newInternalError, newNotFoundError, newUnavailableError } from './errors.js';
import type { InternalError, NotFoundError, UnavailableError } from './errors.type.js';
import { getPaginationOffset } from './pagination.js';
import { PaginationQuerySchema, TotalCountSchema } from './pagination.type.js';
import {
  DatabaseErrorCauseSchema,
  type FindManyOptions,
  type ScopedRepo,
  type ScopedRepoDb,
  type ScopedRepoRow,
  type ScopedTableColumns,
} from './scoped-repo.type.js';
import type { KeelTable, RecordId } from './table.type.js';

const UNAVAILABLE_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
  'ENOTFOUND',
  '57P01',
  '57P02',
  '57P03',
  '53300',
]);

const DEFAULT_PAGINATION = PaginationQuerySchema.parse({});

const MAX_ERROR_CAUSE_DEPTH = 5;

const extractDatabaseErrorCode = (
  cause: unknown,
  remainingDepth: number = MAX_ERROR_CAUSE_DEPTH,
): string | undefined => {
  const parsed = DatabaseErrorCauseSchema.safeParse(cause);
  return remainingDepth <= 0 || !parsed.success
    ? undefined
    : typeof parsed.data.code === 'string'
      ? parsed.data.code
      : extractDatabaseErrorCode(parsed.data.cause, remainingDepth - 1);
};

const isUnavailableErrorCode = (code: string): boolean =>
  code.startsWith('08') || UNAVAILABLE_ERROR_CODES.has(code);

export const mapDatabaseError = (cause: unknown): UnavailableError | InternalError => {
  const code = extractDatabaseErrorCode(cause);
  return code !== undefined && isUnavailableErrorCode(code)
    ? newUnavailableError()
    : newInternalError(cause);
};

export const createScopedRepo = <
  TTable extends KeelTable,
  TQueryResult extends PgQueryResultHKT,
  TFullSchema extends Record<string, unknown>,
  TSchema extends TablesRelationalConfig = ExtractTablesWithRelations<TFullSchema>,
>(
  db: ScopedRepoDb<TQueryResult, TFullSchema, TSchema>,
  ctx: AuthContext,
  table: TTable,
): ScopedRepo<ScopedRepoRow<TTable>> => {
  const baseTable: PgTable = table;
  const columns: ScopedTableColumns<TTable> = getTableColumns(table);

  const scopedWhere = (...extra: readonly (SQL | undefined)[]): SQL | undefined =>
    and(
      eq(table.tenantId, ctx.tenantId),
      isNull(table.deletedAt),
      ...extra.map((condition) => (condition === undefined ? undefined : sql`(${condition})`)),
    );

  const findById: ScopedRepo<ScopedRepoRow<TTable>>['findById'] = (id: RecordId) =>
    ResultAsync.fromPromise(
      db.select(columns).from(baseTable).$dynamic().where(scopedWhere(eq(table.id, id))).limit(1),
      mapDatabaseError,
    ).andThen((rows): Result<ScopedRepoRow<TTable>, NotFoundError> => {
      const row = rows[0];
      return row === undefined ? err(newNotFoundError()) : ok(row);
    });

  const findMany: ScopedRepo<ScopedRepoRow<TTable>>['findMany'] = (options?: FindManyOptions) => {
    const pagination = options?.pagination ?? DEFAULT_PAGINATION;
    const offset = getPaginationOffset(pagination);
    const baseQuery = db
      .select(columns)
      .from(baseTable)
      .$dynamic()
      .where(scopedWhere(options?.where));
    const orderedQuery =
      options?.orderBy !== undefined && options.orderBy.length > 0
        ? baseQuery.orderBy(...options.orderBy)
        : baseQuery;

    return ResultAsync.fromPromise(
      orderedQuery.limit(pagination.limit).offset(offset),
      mapDatabaseError,
    );
  };

  const count: ScopedRepo<ScopedRepoRow<TTable>>['count'] = (where?: SQL) =>
    ResultAsync.fromPromise(
      db.select({ value: drizzleCount() }).from(baseTable).where(scopedWhere(where)),
      mapDatabaseError,
    ).andThen((rows) => {
      const parsed = TotalCountSchema.safeParse(rows[0]?.value ?? 0);
      return parsed.success ? ok(parsed.data) : err(newInternalError(parsed.error));
    });

  return {
    tenantId: ctx.tenantId,
    findById,
    findMany,
    count,
  };
};
