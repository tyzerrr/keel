import {
  and,
  asc,
  count as drizzleCount,
  eq,
  getTableColumns,
  is,
  isNull,
  sql,
  TransactionRollbackError,
  type ExtractTablesWithRelations,
  type SQL,
  type TablesRelationalConfig,
} from 'drizzle-orm';
import { PgTransaction, type PgTable } from 'drizzle-orm/pg-core';
import { err, errAsync, ok, okAsync, ResultAsync, type Result } from 'neverthrow';
import type { AuthContext } from './auth-context.type.ts';
import {
  newAbortedError,
  newAlreadyExistsError,
  newInternalError,
  newInvalidArgumentError,
  newNotFoundError,
  newUnavailableError,
} from './errors.ts';
import type {
  AbortedError,
  AlreadyExistsError,
  InternalError,
  InvalidArgumentError,
  NotFoundError,
  UnavailableError,
} from './errors.type.ts';
import { getPaginationOffset } from './pagination.ts';
import { PaginationQuerySchema, TotalCountSchema } from './pagination.type.ts';
import {
  DatabaseErrorCauseSchema,
  InternalErrorCauseSchema,
  type FindManyOptions,
  type KeelLockOptions,
  type KeelTransactionConfig,
  type ScopedInsertRow,
  type ScopedInsertValues,
  type ScopedQueryResultHKT,
  type ScopedRepo,
  type ScopedRepoDb,
  type ScopedRepoOptions,
  type ScopedRepoRow,
  type ScopedRepoTransaction,
  type ScopedTableColumns,
  type ScopedUpdateRow,
  type ScopedUpdateValues,
  type TransactionalScopedRepo,
} from './scoped-repo.type.ts';
import { parseRecordVersion } from './table.ts';
import {
  RecordVersionSchema,
  type KeelTable,
  type RecordId,
  type RecordVersion,
} from './table.type.ts';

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

const INVALID_ARGUMENT_ERROR_CODES: ReadonlySet<string> = new Set([
  '23503',
  '22003',
  '22P02',
  '23514',
]);

const TRANSACTION_ABORT_ERROR_CODES: ReadonlySet<string> = new Set(['40001', '40P01', '55P03']);

const UNIQUE_VIOLATION_CODE = '23505';
const DEFAULT_PAGINATION = PaginationQuerySchema.parse({});
const INITIAL_VERSION = RecordVersionSchema.parse(1);

const BASE_COLUMN_KEYS: ReadonlySet<string> = new Set([
  'id',
  'tenantId',
  'version',
  'createdAt',
  'updatedAt',
  'deletedAt',
]);

const pickEditableValues = (
  tableColumns: Readonly<Record<string, unknown>>,
  rawValues: Readonly<Record<string, unknown>>,
): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(rawValues).filter(
      ([key, value]) =>
        Object.hasOwn(tableColumns, key) && !BASE_COLUMN_KEYS.has(key) && value !== undefined,
    ),
  );

const defaultNow = (): Date => new Date();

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

const isTransactionAbortCode = (cause: unknown): boolean => {
  const code = extractDatabaseErrorCode(cause);
  return code !== undefined && TRANSACTION_ABORT_ERROR_CODES.has(code);
};

export const mapTransactionError = (
  cause: unknown,
): AbortedError | UnavailableError | InternalError =>
  isTransactionAbortCode(cause) ? newAbortedError() : mapDatabaseError(cause);

const mapWriteTransactionError = (
  cause: unknown,
): AbortedError | AlreadyExistsError | InvalidArgumentError | UnavailableError | InternalError =>
  isTransactionAbortCode(cause) ? newAbortedError() : mapWriteDatabaseError(cause);

const promoteTransactionAbortError = <TError>(error: TError): TError | AbortedError => {
  const parsed = InternalErrorCauseSchema.safeParse(error);
  return parsed.success && isTransactionAbortCode(parsed.data.cause) ? newAbortedError() : error;
};

const isTransactionDb = (db: object): boolean =>
  is(db, PgTransaction) || typeof Reflect.get(db, 'rollback') === 'function';

const isTransactionRollbackError = (cause: unknown): boolean =>
  cause instanceof TransactionRollbackError ||
  (typeof cause === 'object' &&
    cause !== null &&
    cause.constructor?.name === 'TransactionRollbackError');

export const withKeelTransaction = <
  TQueryResult extends ScopedQueryResultHKT,
  TFullSchema extends Record<string, unknown>,
  TValue,
  TError,
  TSchema extends TablesRelationalConfig = ExtractTablesWithRelations<TFullSchema>,
  TDb extends ScopedRepoDb<TQueryResult, TFullSchema, TSchema> = ScopedRepoDb<
    TQueryResult,
    TFullSchema,
    TSchema
  >,
>(
  db: TDb,
  run: (
    tx: ScopedRepoTransaction<TQueryResult, TFullSchema, TSchema>,
  ) => ResultAsync<TValue, TError>,
  config?: TDb extends ScopedRepoTransaction<TQueryResult, TFullSchema, TSchema>
    ? never
    : KeelTransactionConfig,
): ResultAsync<TValue, TError | AbortedError | UnavailableError | InternalError> => {
  if (config !== undefined && isTransactionDb(db)) {
    return errAsync(newInternalError(new Error('Nested transactions do not support config')));
  }
  const rollbackBox = new Map<'rolledBack', { readonly error: TError }>();
  const runBody = async (
    tx: ScopedRepoTransaction<TQueryResult, TFullSchema, TSchema>,
  ): Promise<TValue> => {
    const result = await run(tx);
    return result.match(
      (value) => value,
      (error) => {
        rollbackBox.set('rolledBack', { error });
        return tx.rollback();
      },
    );
  };
  return ResultAsync.fromPromise(
    config !== undefined ? db.transaction(runBody, config) : db.transaction(runBody),
    (cause): TError | AbortedError | UnavailableError | InternalError => {
      const captured = rollbackBox.get('rolledBack');
      if (isTransactionRollbackError(cause) && captured !== undefined) {
        return promoteTransactionAbortError(captured.error);
      }
      return mapTransactionError(cause);
    },
  );
};

export const mapWriteDatabaseError = (
  cause: unknown,
): AlreadyExistsError | InvalidArgumentError | UnavailableError | InternalError => {
  const code = extractDatabaseErrorCode(cause);
  return code === UNIQUE_VIOLATION_CODE
    ? newAlreadyExistsError()
    : code !== undefined && INVALID_ARGUMENT_ERROR_CODES.has(code)
      ? newInvalidArgumentError('入力内容を確認してください')
      : mapDatabaseError(cause);
};

export function createScopedRepo<
  TTable extends KeelTable,
  TQueryResult extends ScopedQueryResultHKT,
  TFullSchema extends Record<string, unknown>,
  TSchema extends TablesRelationalConfig = ExtractTablesWithRelations<TFullSchema>,
>(
  db: ScopedRepoTransaction<TQueryResult, TFullSchema, TSchema>,
  ctx: AuthContext,
  table: TTable,
  options?: ScopedRepoOptions,
): TransactionalScopedRepo<
  ScopedRepoRow<TTable>,
  ScopedInsertValues<TTable>,
  ScopedInsertRow<TTable>,
  ScopedUpdateRow<TTable>
>;
export function createScopedRepo<
  TTable extends KeelTable,
  TQueryResult extends ScopedQueryResultHKT,
  TFullSchema extends Record<string, unknown>,
  TSchema extends TablesRelationalConfig = ExtractTablesWithRelations<TFullSchema>,
>(
  db: ScopedRepoDb<TQueryResult, TFullSchema, TSchema>,
  ctx: AuthContext,
  table: TTable,
  options?: ScopedRepoOptions,
): ScopedRepo<
  ScopedRepoRow<TTable>,
  ScopedInsertValues<TTable>,
  ScopedInsertRow<TTable>,
  ScopedUpdateRow<TTable>
>;
export function createScopedRepo<
  TTable extends KeelTable,
  TQueryResult extends ScopedQueryResultHKT,
  TFullSchema extends Record<string, unknown>,
  TSchema extends TablesRelationalConfig = ExtractTablesWithRelations<TFullSchema>,
>(
  db: ScopedRepoDb<TQueryResult, TFullSchema, TSchema>,
  ctx: AuthContext,
  table: TTable,
  options?: ScopedRepoOptions,
):
  | ScopedRepo<
      ScopedRepoRow<TTable>,
      ScopedInsertValues<TTable>,
      ScopedInsertRow<TTable>,
      ScopedUpdateRow<TTable>
    >
  | TransactionalScopedRepo<
      ScopedRepoRow<TTable>,
      ScopedInsertValues<TTable>,
      ScopedInsertRow<TTable>,
      ScopedUpdateRow<TTable>
    > {
  const baseTable: PgTable = table;
  const columns: ScopedTableColumns<TTable> = getTableColumns(table);
  const getNow = options?.now ?? defaultNow;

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
      db
        .select(columns)
        .from(baseTable)
        .$dynamic()
        .where(scopedWhere(eq(table.id, id)))
        .limit(1),
      mapDatabaseError,
    ).andThen((rows): Result<ScopedRepoRow<TTable>, NotFoundError> => {
      const row = rows[0];
      return row === undefined ? err(newNotFoundError()) : ok(row);
    });

  const lockById: TransactionalScopedRepo<
    ScopedRepoRow<TTable>,
    ScopedInsertValues<TTable>,
    ScopedInsertRow<TTable>,
    ScopedUpdateRow<TTable>
  >['lockById'] = (id: RecordId, options?: KeelLockOptions) => {
    const strength = options?.strength ?? 'update';
    const baseQuery = db
      .select(columns)
      .from(baseTable)
      .$dynamic()
      .where(scopedWhere(eq(table.id, id)))
      .limit(1);
    const query =
      options?.waitMode === 'noWait'
        ? baseQuery.for(strength, { noWait: true })
        : baseQuery.for(strength);
    return ResultAsync.fromPromise(query, mapTransactionError).andThen(
      (rows): Result<ScopedRepoRow<TTable>, NotFoundError> => {
        const row = rows[0];
        return row === undefined ? err(newNotFoundError()) : ok(row);
      },
    );
  };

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

    return ResultAsync.fromPromise(query.limit(pagination.limit).offset(offset), mapDatabaseError);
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
    const now = getNow();
    const payload: Record<string, unknown> = {
      ...pickEditableValues(columns, values),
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

  const updateWithVersion = <TError>(
    id: RecordId,
    expectedVersion: RecordVersion,
    buildPayload: (nextVersion: RecordVersion, now: Date) => Record<string, unknown>,
    mapError: (cause: unknown) => TError,
  ): ResultAsync<
    ScopedUpdateRow<TTable>,
    TError | NotFoundError | AbortedError | UnavailableError | InternalError
  > =>
    parseRecordVersion(expectedVersion + 1)
      .mapErr(newInternalError)
      .asyncAndThen((nextVersion) =>
        ResultAsync.fromPromise(
          db
            .update(baseTable)
            .set(buildPayload(nextVersion, getNow()))
            .where(scopedWhere(eq(table.id, id), eq(table.version, expectedVersion)))
            .returning(columns),
          mapError,
        ),
      )
      .andThen(
        (
          result,
        ): ResultAsync<
          ScopedUpdateRow<TTable>,
          NotFoundError | AbortedError | UnavailableError | InternalError
        > => {
          const updated = Array.isArray(result) ? result[0] : undefined;
          return updated !== undefined
            ? okAsync(updated)
            : findById(id).andThen(() => err(newAbortedError()));
        },
      );

  const update: ScopedRepo<
    ScopedRepoRow<TTable>,
    ScopedInsertValues<TTable>,
    ScopedInsertRow<TTable>,
    ScopedUpdateRow<TTable>
  >['update'] = (
    id: RecordId,
    expectedVersion: RecordVersion,
    values: ScopedUpdateValues<TTable>,
  ) =>
    updateWithVersion(
      id,
      expectedVersion,
      (nextVersion, now) => ({
        ...pickEditableValues(columns, values),
        version: nextVersion,
        updatedAt: now,
      }),
      mapWriteTransactionError,
    );

  const softDelete: ScopedRepo<
    ScopedRepoRow<TTable>,
    ScopedInsertValues<TTable>,
    ScopedInsertRow<TTable>,
    ScopedUpdateRow<TTable>
  >['softDelete'] = (id: RecordId, expectedVersion: RecordVersion) =>
    updateWithVersion(
      id,
      expectedVersion,
      (nextVersion, now) => ({
        deletedAt: now,
        updatedAt: now,
        version: nextVersion,
      }),
      mapTransactionError,
    );

  const baseRepo: ScopedRepo<
    ScopedRepoRow<TTable>,
    ScopedInsertValues<TTable>,
    ScopedInsertRow<TTable>,
    ScopedUpdateRow<TTable>
  > = {
    tenantId: ctx.tenantId,
    findById,
    findMany,
    count,
    insert,
    update,
    softDelete,
  };

  return isTransactionDb(db) ? { ...baseRepo, lockById } : baseRepo;
}
