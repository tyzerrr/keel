import type { ExtractTablesWithRelations, SQL, TablesRelationalConfig } from 'drizzle-orm';
import type {
  LockStrength,
  PgColumn,
  PgDatabase,
  PgInsertBase,
  PgInsertReturning,
  PgQueryResultHKT,
  PgSelectBase,
  PgTable,
  PgTransaction,
  PgUpdateBase,
  PgUpdateReturning,
} from 'drizzle-orm/pg-core';
import type { ResultAsync } from 'neverthrow';
import { z } from 'zod';
import type { AuthContext, TenantId } from './auth-context.type.ts';
import type {
  AbortedError,
  AlreadyExistsError,
  FailedPreconditionError,
  InternalError,
  InvalidArgumentError,
  NotFoundError,
  UnavailableError,
} from './errors.type.ts';
import type { PaginationQuery, TotalCount } from './pagination.type.ts';
import type { KeelTable, KeelTableColumns, RecordId, RecordVersion } from './table.type.ts';

export const DatabaseErrorCauseSchema = z.object({
  code: z.unknown().optional(),
  cause: z.unknown().optional(),
});

export const InternalErrorCauseSchema = z
  .object({
    kind: z.literal('Internal'),
    cause: z.unknown(),
  })
  .strict()
  .readonly();

const INVALID_MAX_ROWS = '読み取り上限件数は1以上の整数で指定してください';
const MAX_ROWS_LIMIT = 10_000;
const EXCEEDED_MAX_ROWS = `読み取り上限件数は${MAX_ROWS_LIMIT}以下で指定してください。超える場合はページ単位で処理してください`;

export const MaxRowsSchema = z
  .number({ invalid_type_error: INVALID_MAX_ROWS })
  .max(MAX_ROWS_LIMIT, EXCEEDED_MAX_ROWS)
  .int(INVALID_MAX_ROWS)
  .min(1, INVALID_MAX_ROWS)
  .brand<'MaxRows'>();

export type MaxRows = z.infer<typeof MaxRowsSchema>;

export type ScopedQueryResultHKT = PgQueryResultHKT & {
  readonly type: { readonly rows: unknown };
};

export type ScopedRepoDb<
  TQueryResult extends ScopedQueryResultHKT,
  TFullSchema extends Record<string, unknown>,
  TSchema extends TablesRelationalConfig = ExtractTablesWithRelations<TFullSchema>,
> = PgDatabase<TQueryResult, TFullSchema, TSchema>;

export type ScopedTableColumns<TTable extends KeelTable> = {
  [K in keyof TTable['_']['columns']]: TTable['_']['columns'][K];
};

export type ScopedRepoRow<TTable extends KeelTable> = PgSelectBase<
  PgTable['_']['name'],
  ScopedTableColumns<TTable> extends undefined
    ? PgTable['_']['columns']
    : ScopedTableColumns<TTable>,
  ScopedTableColumns<TTable> extends undefined ? 'single' : 'partial'
>['_']['result'][number];

export type ScopedInsertRow<TTable extends KeelTable> = PgInsertReturning<
  PgInsertBase<PgTable, PgQueryResultHKT>,
  true,
  ScopedTableColumns<TTable>
>['_']['returning'];

export type ScopedUpdateRow<TTable extends KeelTable> = PgUpdateReturning<
  PgUpdateBase<PgTable, PgQueryResultHKT>,
  true,
  ScopedTableColumns<TTable>
>['_']['returning'];

export type ScopedInsertValues<TTable extends KeelTable> = Omit<
  TTable['$inferInsert'],
  keyof KeelTableColumns
>;

export type AtLeastOne<T> = {
  [K in keyof T]-?: Required<Pick<T, K>> & Partial<Omit<T, K>>;
}[keyof T];

export type ScopedUpdateValues<TTable extends KeelTable> = AtLeastOne<ScopedInsertValues<TTable>>;

export type ScopedRepoOptions = {
  readonly now?: () => Date;
};

export type FindPageOptions = {
  readonly where?: SQL;
  readonly orderBy?: readonly (PgColumn | SQL | SQL.Aliased)[];
  readonly pagination: PaginationQuery;
};

export type FindAllBoundedOptions = {
  readonly where?: SQL;
  readonly orderBy?: readonly (PgColumn | SQL | SQL.Aliased)[];
  readonly max: MaxRows;
};

export type KeelLockStrength = LockStrength;

export type KeelLockWaitMode = 'wait' | 'noWait';

export type KeelLockOptions = {
  readonly strength?: KeelLockStrength;
  readonly waitMode?: KeelLockWaitMode;
};

export type ScopedRepoTransaction<
  TQueryResult extends ScopedQueryResultHKT,
  TFullSchema extends Record<string, unknown>,
  TSchema extends TablesRelationalConfig = ExtractTablesWithRelations<TFullSchema>,
> = PgTransaction<TQueryResult, TFullSchema, TSchema>;

export type KeelDatabase = {
  readonly readOnlyTransaction: <TCtx extends AuthContext, TValue, TError>(
    ctx: TCtx,
    fn: (ctx: TCtx) => ResultAsync<TValue, TError>,
  ) => ResultAsync<TValue, TError | AbortedError | UnavailableError | InternalError>;
  readonly readWriteTransaction: <TCtx extends AuthContext, TValue, TError>(
    ctx: TCtx,
    fn: (ctx: TCtx) => ResultAsync<TValue, TError>,
  ) => ResultAsync<TValue, TError | AbortedError | UnavailableError | InternalError>;
};

export type KeelDatabaseResolver<
  TQueryResult extends ScopedQueryResultHKT,
  TFullSchema extends Record<string, unknown> = Record<string, never>,
  TSchema extends TablesRelationalConfig = ExtractTablesWithRelations<TFullSchema>,
> = (ctx: AuthContext) => ScopedRepoDb<TQueryResult, TFullSchema, TSchema>;

export type KeelDatabaseClient<
  TQueryResult extends ScopedQueryResultHKT,
  TFullSchema extends Record<string, unknown> = Record<string, never>,
  TSchema extends TablesRelationalConfig = ExtractTablesWithRelations<TFullSchema>,
> = KeelDatabaseResolver<TQueryResult, TFullSchema, TSchema> & KeelDatabase;

export type ScopedRepo<TReadRow, TInsertValues, TInsertRow = TReadRow, TUpdateRow = TReadRow> = {
  readonly tenantId: TenantId;
  readonly findById: (
    id: RecordId,
  ) => ResultAsync<TReadRow, NotFoundError | UnavailableError | InternalError>;
  readonly findPage: (
    options: FindPageOptions,
  ) => ResultAsync<readonly TReadRow[], UnavailableError | InternalError>;
  readonly findAllBounded: (
    options: FindAllBoundedOptions,
  ) => ResultAsync<readonly TReadRow[], FailedPreconditionError | UnavailableError | InternalError>;
  readonly count: (where?: SQL) => ResultAsync<TotalCount, UnavailableError | InternalError>;
  readonly insert: (
    values: TInsertValues,
  ) => ResultAsync<
    TInsertRow,
    AlreadyExistsError | InvalidArgumentError | UnavailableError | InternalError
  >;
  readonly update: (
    id: RecordId,
    expectedVersion: RecordVersion,
    values: AtLeastOne<TInsertValues>,
  ) => ResultAsync<
    TUpdateRow,
    | NotFoundError
    | AbortedError
    | AlreadyExistsError
    | InvalidArgumentError
    | UnavailableError
    | InternalError
  >;
  readonly softDelete: (
    id: RecordId,
    expectedVersion: RecordVersion,
  ) => ResultAsync<TUpdateRow, NotFoundError | AbortedError | UnavailableError | InternalError>;
  readonly lockById: (
    id: RecordId,
    options?: KeelLockOptions,
  ) => ResultAsync<TReadRow, NotFoundError | AbortedError | UnavailableError | InternalError>;
};
