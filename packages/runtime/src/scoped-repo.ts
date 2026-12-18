import {
  and,
  asc,
  count as drizzleCount,
  eq,
  getTableColumns,
  isNull,
  sql,
  type ExtractTablesWithRelations,
  type SQL,
  type TablesRelationalConfig,
} from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import { err, errAsync, ok, okAsync, ResultAsync, type Result } from 'neverthrow';
import type { AuthContext } from './auth-context.type.js';
import {
  newAbortedError,
  newAlreadyExistsError,
  newInternalError,
  newNotFoundError,
  newUnavailableError,
} from './errors.js';
import type {
  AbortedError,
  AlreadyExistsError,
  InternalError,
  NotFoundError,
  UnavailableError,
} from './errors.type.js';
import { getPaginationOffset } from './pagination.js';
import { PaginationQuerySchema, TotalCountSchema } from './pagination.type.js';
import {
  DatabaseErrorCauseSchema,
  type FindManyOptions,
  type ScopedInsertRow,
  type ScopedInsertValues,
  type ScopedQueryResultHKT,
  type ScopedRepo,
  type ScopedRepoDb,
  type ScopedRepoRow,
  type ScopedTableColumns,
  type ScopedUpdateRow,
} from './scoped-repo.type.js';
import { parseRecordVersion } from './table.js';
import {
  RecordVersionSchema,
  type KeelTable,
  type RecordId,
  type RecordVersion,
} from './table.type.js';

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

const UNIQUE_VIOLATION_CODE = '23505';
const DEFAULT_PAGINATION = PaginationQuerySchema.parse({});
const INITIAL_VERSION = RecordVersionSchema.parse(1);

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

export const mapWriteDatabaseError = (
  cause: unknown,
): AlreadyExistsError | UnavailableError | InternalError => {
  const code = extractDatabaseErrorCode(cause);
  return code === UNIQUE_VIOLATION_CODE ? newAlreadyExistsError() : mapDatabaseError(cause);
};

export const createScopedRepo = <
  TTable extends KeelTable,
  TQueryResult extends ScopedQueryResultHKT,
  TFullSchema extends Record<string, unknown>,
  TSchema extends TablesRelationalConfig = ExtractTablesWithRelations<TFullSchema>,
>(
  db: ScopedRepoDb<TQueryResult, TFullSchema, TSchema>,
  ctx: AuthContext,
  table: TTable,
): ScopedRepo<
  ScopedRepoRow<TTable>,
  ScopedInsertValues<TTable>,
  ScopedInsertRow<TTable>,
  ScopedUpdateRow<TTable>
> => {
  const baseTable: PgTable = table;
  const columns: ScopedTableColumns<TTable> = getTableColumns(table);

  const scopedWhere = (...extra: readonly (SQL | undefined)[]): SQL | undefined =>
    and(
      eq(table.tenantId, ctx.tenantId),
      isNull(table.deletedAt),
      ...extra.map((condition) => (condition === undefined ? undefined : sql`(${condition})`)),
    );

  const findById: ScopedRepo<
    ScopedRepoRow<TTable>,
    ScopedInsertValues<TTable>,
    ScopedInsertRow<TTable>,
    ScopedUpdateRow<TTable>
  >['findById'] = (id: RecordId) =>
    ResultAsync.fromPromise(
      db.select(columns).from(baseTable).$dynamic().where(scopedWhere(eq(table.id, id))).limit(1),
      mapDatabaseError,
    ).andThen((rows): Result<ScopedRepoRow<TTable>, NotFoundError> => {
      const row = rows[0];
      return row === undefined ? err(newNotFoundError()) : ok(row);
    });

  const findMany: ScopedRepo<
    ScopedRepoRow<TTable>,
    ScopedInsertValues<TTable>,
    ScopedInsertRow<TTable>,
    ScopedUpdateRow<TTable>
  >['findMany'] = (options?: FindManyOptions) => {
    const pagination = options?.pagination ?? DEFAULT_PAGINATION;
    const offset = getPaginationOffset(pagination);
    const orderKeys = [...(options?.orderBy ?? []), asc(table.id)];
    const query = db
      .select(columns)
      .from(baseTable)
      .$dynamic()
      .where(scopedWhere(options?.where))
      .orderBy(...orderKeys);

    return ResultAsync.fromPromise(
      query.limit(pagination.limit).offset(offset),
      mapDatabaseError,
    );
  };

  const count: ScopedRepo<
    ScopedRepoRow<TTable>,
    ScopedInsertValues<TTable>,
    ScopedInsertRow<TTable>,
    ScopedUpdateRow<TTable>
  >['count'] = (where?: SQL) =>
    ResultAsync.fromPromise(
      db.select({ value: drizzleCount() }).from(baseTable).where(scopedWhere(where)),
      mapDatabaseError,
    ).andThen((rows) => {
      const parsed = TotalCountSchema.safeParse(rows[0]?.value ?? 0);
      return parsed.success ? ok(parsed.data) : err(newInternalError(parsed.error));
    });

  const insert: ScopedRepo<
    ScopedRepoRow<TTable>,
    ScopedInsertValues<TTable>,
    ScopedInsertRow<TTable>,
    ScopedUpdateRow<TTable>
  >['insert'] = (values: ScopedInsertValues<TTable>) => {
    const now = new Date();
    const payload: Record<string, unknown> = {
      ...values,
      tenantId: ctx.tenantId,
      version: INITIAL_VERSION,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };

    return ResultAsync.fromPromise(
      db.insert(baseTable).values(payload).returning(columns),
      mapWriteDatabaseError,
    ).andThen((result): Result<ScopedInsertRow<TTable>, InternalError> => {
      const inserted = Array.isArray(result) ? result[0] : undefined;
      return inserted === undefined
        ? err(newInternalError(new Error('Insert returned no rows')))
        : ok(inserted);
    });
  };

  const update: ScopedRepo<
    ScopedRepoRow<TTable>,
    ScopedInsertValues<TTable>,
    ScopedInsertRow<TTable>,
    ScopedUpdateRow<TTable>
  >['update'] = (
    id: RecordId,
    expectedVersion: RecordVersion,
    values: Partial<ScopedInsertValues<TTable>>,
  ) => {
    const nextVersionResult = parseRecordVersion(expectedVersion + 1);
    if (nextVersionResult.isErr()) {
      return errAsync(newInternalError(nextVersionResult.error));
    }

    const payload: Record<string, unknown> = {
      ...values,
      id: undefined,
      tenantId: undefined,
      createdAt: undefined,
      deletedAt: undefined,
      version: nextVersionResult.value,
      updatedAt: new Date(),
    };

    return ResultAsync.fromPromise(
      db
        .update(baseTable)
        .set(payload)
        .where(scopedWhere(eq(table.id, id), eq(table.version, expectedVersion)))
        .returning(columns),
      mapWriteDatabaseError,
    ).andThen(
      (
        result,
      ): ResultAsync<
        ScopedUpdateRow<TTable>,
        NotFoundError | AbortedError | UnavailableError | InternalError
      > => {
        const updated = Array.isArray(result) ? result[0] : undefined;
        if (updated !== undefined) {
          return okAsync(updated);
        }
        return findById(id).andThen(() => err(newAbortedError()));
      },
    );
  };

  const softDelete: ScopedRepo<
    ScopedRepoRow<TTable>,
    ScopedInsertValues<TTable>,
    ScopedInsertRow<TTable>,
    ScopedUpdateRow<TTable>
  >['softDelete'] = (id: RecordId, expectedVersion: RecordVersion) => {
    const nextVersionResult = parseRecordVersion(expectedVersion + 1);
    if (nextVersionResult.isErr()) {
      return errAsync(newInternalError(nextVersionResult.error));
    }

    const now = new Date();
    const payload: Record<string, unknown> = {
      deletedAt: now,
      updatedAt: now,
      version: nextVersionResult.value,
    };

    return ResultAsync.fromPromise(
      db
        .update(baseTable)
        .set(payload)
        .where(scopedWhere(eq(table.id, id), eq(table.version, expectedVersion)))
        .returning(columns),
      mapDatabaseError,
    ).andThen(
      (
        result,
      ): ResultAsync<
        ScopedUpdateRow<TTable>,
        NotFoundError | AbortedError | UnavailableError | InternalError
      > => {
        const deleted = Array.isArray(result) ? result[0] : undefined;
        if (deleted !== undefined) {
          return okAsync(deleted);
        }
        return findById(id).andThen(() => err(newAbortedError()));
      },
    );
  };

  return {
    tenantId: ctx.tenantId,
    findById,
    findMany,
    count,
    insert,
    update,
    softDelete,
  };
};
