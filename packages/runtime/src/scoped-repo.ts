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
import { PgTransaction, type PgTable, type PgTransactionConfig } from 'drizzle-orm/pg-core';
import { err, errAsync, ok, okAsync, ResultAsync, type Result } from 'neverthrow';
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
import type {
  AbortedError,
  AlreadyExistsError,
  FailedPreconditionError,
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
  MaxRowsSchema,
  type FindAllBoundedOptions,
  type FindManyOptions,
  type KeelDatabase,
  type KeelDatabaseClient,
  type KeelDatabaseResolver,
  type KeelLockOptions,
  type MaxRows,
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
} from './scoped-repo.type.ts';
import { parseRecordVersion } from './table.ts';
import {
  RecordVersionSchema,
  type KeelTable,
  type RecordId,
  type RecordVersion,
} from './table.type.ts';
import { validateZodSchema } from './validate-zod-schema.ts';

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

export const parseMaxRows = (value: number): Result<MaxRows, InvalidArgumentError> =>
  validateZodSchema(MaxRowsSchema, value);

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

const READ_ONLY_TX_CONFIG: PgTransactionConfig = {
  isolationLevel: 'repeatable read',
  accessMode: 'read only',
};

const READ_WRITE_TX_CONFIG: PgTransactionConfig = {
  accessMode: 'read write',
};

const activeTxContexts = new WeakSet<AuthContext>();
const settledTxContexts = new WeakSet<AuthContext>();
const settledTxDatabases = new WeakSet<object>();
const readOnlyTransactions = new WeakSet<object>();

const failUnavailableDatabase = (): ResultAsync<never, UnavailableError> =>
  errAsync(newUnavailableError());

const newSettledTransactionError = (): InternalError =>
  newInternalError(new Error('Transaction context has already settled'));

const newReadOnlyWriteError = (): InternalError =>
  newInternalError(new Error('Write operations are not allowed inside readOnlyTransaction'));

export const createKeelDatabase = <
  TQueryResult extends ScopedQueryResultHKT,
  TFullSchema extends Record<string, unknown> = Record<string, never>,
  TSchema extends TablesRelationalConfig = ExtractTablesWithRelations<TFullSchema>,
>(
  pool: ScopedRepoDb<TQueryResult, TFullSchema, TSchema>,
): KeelDatabaseClient<TQueryResult, TFullSchema, TSchema> => {
  const instanceTxns = new WeakMap<
    AuthContext,
    ScopedRepoTransaction<TQueryResult, TFullSchema, TSchema>
  >();
  const settledProxy = new Proxy(pool, {
    get(target, prop): unknown {
      const descriptor = Reflect.getOwnPropertyDescriptor(target, prop);
      return descriptor !== undefined && !descriptor.configurable && !descriptor.writable
        ? descriptor.value
        : undefined;
    },
  });
  settledTxDatabases.add(settledProxy);

  const resolveDb: KeelDatabaseResolver<TQueryResult, TFullSchema, TSchema> = (ctx) => {
    const tx = instanceTxns.get(ctx);
    if (tx !== undefined) {
      return tx;
    }
    if (activeTxContexts.has(ctx) || settledTxContexts.has(ctx)) {
      return settledProxy;
    }
    return pool;
  };

  const runTransaction = <TCtx extends AuthContext, TValue, TError>(
    ctx: TCtx,
    mode: 'readOnly' | 'readWrite',
    fn: (ctx: TCtx) => ResultAsync<TValue, TError>,
  ): ResultAsync<TValue, TError | AbortedError | UnavailableError | InternalError> => {
    if (settledTxDatabases.has(pool) || settledTxContexts.has(ctx)) {
      return errAsync(newSettledTransactionError());
    }
    if (isTransactionDb(pool) || activeTxContexts.has(ctx)) {
      return errAsync(newInternalError(new Error('Nested transactions are not allowed')));
    }
    const txCtx: TCtx = { ...ctx };
    const rollbackBox = new Map<'rolledBack', { readonly error: TError }>();
    const activeTxBox = new Map<'tx', ScopedRepoTransaction<TQueryResult, TFullSchema, TSchema>>();
    const settleContext = (): void => {
      const activeTx = activeTxBox.get('tx');
      if (activeTx !== undefined && typeof activeTx === 'object' && activeTx !== null) {
        settledTxDatabases.add(activeTx);
      }
      instanceTxns.delete(txCtx);
      activeTxContexts.delete(txCtx);
      settledTxContexts.add(txCtx);
    };
    const config = mode === 'readOnly' ? READ_ONLY_TX_CONFIG : READ_WRITE_TX_CONFIG;
    const runBody = async (
      tx: ScopedRepoTransaction<TQueryResult, TFullSchema, TSchema>,
    ): Promise<TValue> => {
      activeTxBox.set('tx', tx);
      if (mode === 'readOnly') {
        readOnlyTransactions.add(tx);
      }
      activeTxContexts.add(txCtx);
      instanceTxns.set(txCtx, tx);
      const result = await fn(txCtx);
      return result.match(
        (value) => {
          settleContext();
          return value;
        },
        (error) => {
          rollbackBox.set('rolledBack', { error });
          settleContext();
          return tx.rollback();
        },
      );
    };
    return ResultAsync.fromPromise(
      Promise.resolve()
        .then(() => pool.transaction(runBody, config))
        .then((value) => {
          settleContext();
          return value;
        }),
      (cause): TError | AbortedError | UnavailableError | InternalError => {
        settleContext();
        const captured = rollbackBox.get('rolledBack');
        if (isTransactionRollbackError(cause) && captured !== undefined) {
          return promoteTransactionAbortError(captured.error);
        }
        return mapTransactionError(cause);
      },
    );
  };

  const methods: KeelDatabase = {
    readOnlyTransaction: (ctx, fn) => runTransaction(ctx, 'readOnly', fn),
    readWriteTransaction: (ctx, fn) => runTransaction(ctx, 'readWrite', fn),
  };

  return Object.assign(resolveDb, methods);
};

export const createUnavailableKeelDatabase = (): KeelDatabase => ({
  readOnlyTransaction: failUnavailableDatabase,
  readWriteTransaction: failUnavailableDatabase,
});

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

export const createScopedRepo = <
  TTable extends KeelTable,
  TQueryResult extends ScopedQueryResultHKT,
  TFullSchema extends Record<string, unknown> = Record<string, never>,
  TSchema extends TablesRelationalConfig = ExtractTablesWithRelations<TFullSchema>,
>(
  dbOrClient:
    | ScopedRepoDb<TQueryResult, TFullSchema, TSchema>
    | KeelDatabaseResolver<TQueryResult, TFullSchema, TSchema>,
  ctx: AuthContext,
  table: TTable,
  options?: ScopedRepoOptions,
): ScopedRepo<
  ScopedRepoRow<TTable>,
  ScopedInsertValues<TTable>,
  ScopedInsertRow<TTable>,
  ScopedUpdateRow<TTable>
> => {
  const db = typeof dbOrClient === 'function' ? dbOrClient(ctx) : dbOrClient;
  const baseTable: PgTable = table;
  const columns: ScopedTableColumns<TTable> = getTableColumns(table);
  const getNow = options?.now ?? defaultNow;
  const isSettled = (): boolean => settledTxDatabases.has(db) || settledTxContexts.has(ctx);

  const scopedWhere = (...extra: readonly (SQL | undefined)[]): SQL | undefined =>
    and(
      eq(table.tenantId, ctx.tenantId),
      isNull(table.deletedAt),
      ...extra.map((condition) => (condition === undefined ? undefined : sql`(${condition})`)),
    );

  const selectOrdered = (where: SQL | undefined, orderBy: FindAllBoundedOptions['orderBy'] = []) =>
    db
      .select(columns)
      .from(baseTable)
      .$dynamic()
      .where(scopedWhere(where))
      .orderBy(...orderBy, asc(table.id));

  const findById: ScopedRepo<
    ScopedRepoRow<TTable>,
    ScopedInsertValues<TTable>,
    ScopedInsertRow<TTable>,
    ScopedUpdateRow<TTable>
  >['findById'] = (id: RecordId) =>
    isSettled()
      ? errAsync(newSettledTransactionError())
      : ResultAsync.fromPromise(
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

  const lockById: ScopedRepo<
    ScopedRepoRow<TTable>,
    ScopedInsertValues<TTable>,
    ScopedInsertRow<TTable>,
    ScopedUpdateRow<TTable>
  >['lockById'] = (id: RecordId, lockOptions?: KeelLockOptions) => {
    if (isSettled()) {
      return errAsync(newSettledTransactionError());
    }
    if (!isTransactionDb(db)) {
      return errAsync(newInternalError(new Error('lockById requires readWriteTransaction')));
    }
    if (readOnlyTransactions.has(db)) {
      return errAsync(
        newInternalError(new Error('lockById is not allowed inside readOnlyTransaction')),
      );
    }
    const strength = lockOptions?.strength ?? 'update';
    const baseQuery = db
      .select(columns)
      .from(baseTable)
      .$dynamic()
      .where(scopedWhere(eq(table.id, id)))
      .limit(1);
    const query =
      lockOptions?.waitMode === 'noWait'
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
  >['findMany'] = (findOptions?: FindManyOptions) => {
    if (isSettled()) {
      return errAsync(newSettledTransactionError());
    }
    const pagination = findOptions?.pagination ?? DEFAULT_PAGINATION;
    const offset = getPaginationOffset(pagination);

    return ResultAsync.fromPromise(
      selectOrdered(findOptions?.where, findOptions?.orderBy)
        .limit(pagination.limit)
        .offset(offset),
      mapDatabaseError,
    );
  };

  const findAllBounded: ScopedRepo<
    ScopedRepoRow<TTable>,
    ScopedInsertValues<TTable>,
    ScopedInsertRow<TTable>,
    ScopedUpdateRow<TTable>
  >['findAllBounded'] = ({ where, orderBy, max }: FindAllBoundedOptions) =>
    isSettled()
      ? errAsync(newSettledTransactionError())
      : ResultAsync.fromPromise(
          selectOrdered(where, orderBy).limit(max + 1),
          mapDatabaseError,
        ).andThen(
          (rows): Result<readonly ScopedRepoRow<TTable>[], FailedPreconditionError> =>
            rows.length > max
              ? err(
                  newFailedPreconditionError(
                    `対象データが上限の${max}件を超えています。条件を絞り込んでください`,
                  ),
                )
              : ok(rows),
        );

  const count: ScopedRepo<
    ScopedRepoRow<TTable>,
    ScopedInsertValues<TTable>,
    ScopedInsertRow<TTable>,
    ScopedUpdateRow<TTable>
  >['count'] = (where?: SQL) =>
    isSettled()
      ? errAsync(newSettledTransactionError())
      : ResultAsync.fromPromise(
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
    if (isSettled()) {
      return errAsync(newSettledTransactionError());
    }
    if (readOnlyTransactions.has(db)) {
      return errAsync(newReadOnlyWriteError());
    }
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
    isSettled()
      ? errAsync(newSettledTransactionError())
      : readOnlyTransactions.has(db)
        ? errAsync(newReadOnlyWriteError())
        : parseRecordVersion(expectedVersion + 1)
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

  return {
    tenantId: ctx.tenantId,
    findById,
    findMany,
    findAllBounded,
    count,
    insert,
    update,
    softDelete,
    lockById,
  };
};
