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
import type { AuthContext, TenantId } from './auth-context.type.ts';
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
import { TotalCountSchema } from './pagination.type.ts';
import {
  DatabaseErrorCauseSchema,
  InternalErrorCauseSchema,
  MaxRowsSchema,
  type FindAllBoundedOptions,
  type MaxRows,
  type ScopedInsertRow,
  type ScopedInsertValues,
  type ScopedQueryResultHKT,
  type ScopedReader,
  type ScopedRecordId,
  type ScopedRepo,
  type ScopedRepoDb,
  type ScopedRepoRow,
  type ScopedTableColumns,
  type ScopedTableIdGuard,
  type ScopedUpdateRow,
} from './scoped-repo.type.ts';
import { parseRecordVersion } from './table.ts';
import { RecordVersionSchema, type KeelTable, type RecordVersion } from './table.type.ts';
import { hasTxHandle, openTx, resolveTx, resolveWritableTx } from './tx-context.ts';
import type {
  KeelDatabase,
  KeelDatabaseOptions,
  RoTxContext,
  RwTxContext,
  TxContext,
  TxFailure,
  TxState,
} from './tx-context.type.ts';
import type { TxMode } from './tx-handle.type.ts';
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

const INVALID_CHARACTER_ERROR_CODES: ReadonlySet<string> = new Set(['22021', '22P05']);

const INVALID_ARGUMENT_ERROR_CODES: ReadonlySet<string> = new Set([
  '23503',
  '22003',
  '22P02',
  '23514',
  ...INVALID_CHARACTER_ERROR_CODES,
]);

const INVALID_ARGUMENT_MESSAGE = '入力内容を確認してください';

const TRANSACTION_ABORT_ERROR_CODES: ReadonlySet<string> = new Set(['40001', '40P01', '55P03']);

const UNIQUE_VIOLATION_CODE = '23505';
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

const mapReadDatabaseError = (
  cause: unknown,
): InvalidArgumentError | UnavailableError | InternalError => {
  const code = extractDatabaseErrorCode(cause);
  return code !== undefined && INVALID_CHARACTER_ERROR_CODES.has(code)
    ? newInvalidArgumentError(INVALID_ARGUMENT_MESSAGE)
    : mapDatabaseError(cause);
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

const failUnavailableDatabase = (): ResultAsync<never, UnavailableError> =>
  errAsync(newUnavailableError());

export const createKeelDatabase = <
  TQueryResult extends ScopedQueryResultHKT,
  TFullSchema extends Record<string, unknown> = Record<string, never>,
  TSchema extends TablesRelationalConfig = ExtractTablesWithRelations<TFullSchema>,
>(
  pool: ScopedRepoDb<TQueryResult, TFullSchema, TSchema>,
  { now }: KeelDatabaseOptions,
): KeelDatabase => {
  const runTransaction = <TRole extends string, TMode extends TxMode, TValue, TError>(
    ctx: AuthContext<TRole>,
    mode: TMode,
    config: PgTransactionConfig,
    fn: (tx: TxContext<TRole, TMode>) => ResultAsync<TValue, TError>,
  ): ResultAsync<TValue, TError | TxFailure> => {
    if (isTransactionDb(pool) || hasTxHandle(ctx)) {
      return errAsync(newInternalError(new Error('Nested transactions are not allowed')));
    }
    const rollbackBox = new Map<'rolledBack', { readonly error: TError }>();
    const runBody = async (
      db: Parameters<Parameters<typeof pool.transaction>[0]>[0],
    ): Promise<TValue> => {
      const { tx, settle } = openTx(ctx, mode, { executor: db, now });
      const result = await Promise.resolve(tx).then(fn).finally(settle);
      return result.match(
        (value) => value,
        (error) => {
          rollbackBox.set('rolledBack', { error });
          return db.rollback();
        },
      );
    };
    return ResultAsync.fromPromise(
      Promise.resolve().then(() => pool.transaction(runBody, config)),
      (cause): TError | TxFailure => {
        const captured = rollbackBox.get('rolledBack');
        return isTransactionRollbackError(cause) && captured !== undefined
          ? promoteTransactionAbortError(captured.error)
          : mapTransactionError(cause);
      },
    );
  };

  return {
    readOnlyTransaction: (ctx, fn) => runTransaction(ctx, 'readOnly', READ_ONLY_TX_CONFIG, fn),
    readWriteTransaction: (ctx, fn) => runTransaction(ctx, 'readWrite', READ_WRITE_TX_CONFIG, fn),
  };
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
      ? newInvalidArgumentError(INVALID_ARGUMENT_MESSAGE)
      : mapDatabaseError(cause);
};

const wrapConditions = (conditions: readonly (SQL | undefined)[]): readonly (SQL | undefined)[] =>
  conditions.map((condition) => (condition === undefined ? undefined : sql`(${condition})`));

const tenantWhere = (
  table: KeelTable,
  tenantId: TenantId,
  ...extra: readonly (SQL | undefined)[]
): SQL | undefined => and(eq(table.tenantId, tenantId), ...wrapConditions(extra));

const scopedWhere: typeof tenantWhere = (table, tenantId, ...extra) =>
  and(eq(table.tenantId, tenantId), isNull(table.deletedAt), ...wrapConditions(extra));

const WHERE_BY_READ_SCOPE = {
  active: scopedWhere,
  withDeleted: tenantWhere,
} as const satisfies Readonly<Record<'active' | 'withDeleted', typeof tenantWhere>>;

const firstOrNotFound = <TRow>(rows: readonly TRow[]): Result<TRow, NotFoundError> => {
  const row = rows[0];
  return row === undefined ? err(newNotFoundError()) : ok(row);
};

export const newScopedReader = <TTable extends KeelTable>(
  tx: RoTxContext,
  table: TTable,
  readScope: keyof typeof WHERE_BY_READ_SCOPE = 'active',
): ScopedReader<ScopedRecordId<TTable>, ScopedRepoRow<TTable>> => {
  const readWhere = WHERE_BY_READ_SCOPE[readScope];
  const baseTable: PgTable = table;
  const columns: ScopedTableColumns<TTable> = getTableColumns(table);

  const selectOrdered = (
    { executor, tenantId }: TxState,
    where: SQL | undefined,
    orderBy: FindAllBoundedOptions['orderBy'] = [],
  ) =>
    executor
      .select(columns)
      .from(baseTable)
      .$dynamic()
      .where(readWhere(table, tenantId, where))
      .orderBy(...orderBy, asc(table.id));

  return {
    findById: (id) =>
      resolveTx(tx)
        .asyncAndThen(({ executor, tenantId }) =>
          ResultAsync.fromPromise(
            executor
              .select(columns)
              .from(baseTable)
              .$dynamic()
              .where(readWhere(table, tenantId, eq(table.id, id)))
              .limit(1),
            mapDatabaseError,
          ),
        )
        .andThen((rows): Result<ScopedRepoRow<TTable>, NotFoundError> => firstOrNotFound(rows)),
    findPage: ({ where, orderBy, pagination }) =>
      resolveTx(tx).asyncAndThen((state) =>
        ResultAsync.fromPromise(
          selectOrdered(state, where, orderBy)
            .limit(pagination.limit)
            .offset(getPaginationOffset(pagination)),
          mapReadDatabaseError,
        ),
      ),
    findAllBounded: ({ where, orderBy, max }) =>
      resolveTx(tx)
        .asyncAndThen((state) =>
          ResultAsync.fromPromise(
            selectOrdered(state, where, orderBy).limit(max + 1),
            mapReadDatabaseError,
          ),
        )
        .andThen(
          (rows): Result<readonly ScopedRepoRow<TTable>[], FailedPreconditionError> =>
            rows.length > max
              ? err(
                  newFailedPreconditionError(
                    `対象データが上限の${max}件を超えています。条件を絞り込んでください`,
                  ),
                )
              : ok(rows),
        ),
    count: (where) =>
      resolveTx(tx)
        .asyncAndThen(({ executor, tenantId }) =>
          ResultAsync.fromPromise(
            executor
              .select({ value: drizzleCount() })
              .from(baseTable)
              .where(readWhere(table, tenantId, where)),
            mapReadDatabaseError,
          ),
        )
        .andThen((rows) => {
          const parsed = TotalCountSchema.safeParse(rows[0]?.value ?? 0);
          return parsed.success ? ok(parsed.data) : err(newInternalError(parsed.error));
        }),
  };
};

export const createScopedReader = <TTable extends KeelTable>(
  tx: RoTxContext,
  table: TTable & ScopedTableIdGuard<TTable>,
): ScopedReader<ScopedRecordId<TTable>, ScopedRepoRow<TTable>> =>
  newScopedReader<TTable>(tx, table);

export const createScopedRepo = <TTable extends KeelTable>(
  tx: RwTxContext,
  table: TTable & ScopedTableIdGuard<TTable>,
): ScopedRepo<
  ScopedRecordId<TTable>,
  ScopedRepoRow<TTable>,
  ScopedInsertValues<TTable>,
  ScopedInsertRow<TTable>,
  ScopedUpdateRow<TTable>
> => {
  const baseTable: PgTable = table;
  const columns: ScopedTableColumns<TTable> = getTableColumns(table);
  const reader = newScopedReader<TTable>(tx, table);

  const updateWithVersion = <TError>(
    id: ScopedRecordId<TTable>,
    expectedVersion: RecordVersion,
    newPayload: (nextVersion: RecordVersion, at: Date) => Record<string, unknown>,
    mapError: (cause: unknown) => TError,
  ): ResultAsync<
    ScopedUpdateRow<TTable>,
    TError | NotFoundError | AbortedError | UnavailableError | InternalError
  > =>
    resolveWritableTx(tx)
      .andThen((state) =>
        parseRecordVersion(expectedVersion + 1)
          .map((nextVersion) => ({ ...state, nextVersion }))
          .mapErr(newInternalError),
      )
      .asyncAndThen(({ executor, tenantId, now, nextVersion }) =>
        ResultAsync.fromPromise(
          executor
            .update(baseTable)
            .set(newPayload(nextVersion, now()))
            .where(
              scopedWhere(table, tenantId, eq(table.id, id), eq(table.version, expectedVersion)),
            )
            .returning(columns),
          mapError,
        ),
      )
      .andThen(
        (
          rows,
        ): ResultAsync<
          ScopedUpdateRow<TTable>,
          NotFoundError | AbortedError | UnavailableError | InternalError
        > => {
          const updated = Array.isArray(rows) ? rows[0] : undefined;
          return updated !== undefined
            ? okAsync(updated)
            : reader.findById(id).andThen(() => err(newAbortedError()));
        },
      );

  return {
    ...reader,
    insert: (values) =>
      resolveWritableTx(tx)
        .asyncAndThen(({ executor, tenantId, now }) => {
          const at = now();
          return ResultAsync.fromPromise(
            executor
              .insert(baseTable)
              .values({
                ...pickEditableValues(columns, values),
                tenantId,
                version: INITIAL_VERSION,
                createdAt: at,
                updatedAt: at,
                deletedAt: null,
              })
              .returning(columns),
            mapWriteDatabaseError,
          );
        })
        .andThen((rows): Result<ScopedInsertRow<TTable>, InternalError> => {
          const inserted = Array.isArray(rows) ? rows[0] : undefined;
          return inserted === undefined
            ? err(newInternalError(new Error('Insert returned no rows')))
            : ok(inserted);
        }),
    update: (id, expectedVersion, values) =>
      updateWithVersion(
        id,
        expectedVersion,
        (nextVersion, at) => ({
          ...pickEditableValues(columns, values),
          version: nextVersion,
          updatedAt: at,
        }),
        mapWriteTransactionError,
      ),
    softDelete: (id, expectedVersion) =>
      updateWithVersion(
        id,
        expectedVersion,
        (nextVersion, at) => ({ deletedAt: at, updatedAt: at, version: nextVersion }),
        mapTransactionError,
      ),
    lockById: (id, lockOptions) =>
      resolveWritableTx(tx)
        .asyncAndThen(({ executor, tenantId }) => {
          const strength = lockOptions?.strength ?? 'update';
          const query = executor
            .select(columns)
            .from(baseTable)
            .$dynamic()
            .where(scopedWhere(table, tenantId, eq(table.id, id)))
            .limit(1);
          return ResultAsync.fromPromise(
            lockOptions?.waitMode === 'noWait'
              ? query.for(strength, { noWait: true })
              : query.for(strength),
            mapTransactionError,
          );
        })
        .andThen((rows): Result<ScopedRepoRow<TTable>, NotFoundError> => firstOrNotFound(rows)),
  };
};
