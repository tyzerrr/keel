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
  PgUpdateBase,
  PgUpdateReturning,
} from 'drizzle-orm/pg-core';
import type { ResultAsync } from 'neverthrow';
import { z } from 'zod';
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
import type { AnyTableRecordId, RecordId, SingleRecordTableName } from './record-id.type.ts';
import type { KeelTable, KeelTableColumns, RecordVersion } from './table.type.ts';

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

export type ScopedRecordId<TTable extends KeelTable> = TTable['id']['_']['data'];

type IsMutuallyAssignable<TLeft, TRight> = [TLeft] extends [TRight]
  ? [TRight] extends [TLeft]
    ? true
    : false
  : false;

export type ScopedTableIdGuard<TTable extends KeelTable> = [
  SingleRecordTableName<TTable['_']['name']>,
] extends [never]
  ? never
  : IsMutuallyAssignable<ScopedRecordId<TTable>, RecordId<TTable['_']['name']>> extends true
    ? unknown
    : never;

export type ScopedReader<TId extends AnyTableRecordId, TReadRow> = {
  readonly findById: (
    id: TId,
  ) => ResultAsync<TReadRow, NotFoundError | UnavailableError | InternalError>;
  readonly findPage: (
    options: FindPageOptions,
  ) => ResultAsync<readonly TReadRow[], InvalidArgumentError | UnavailableError | InternalError>;
  readonly findAllBounded: (
    options: FindAllBoundedOptions,
  ) => ResultAsync<
    readonly TReadRow[],
    FailedPreconditionError | InvalidArgumentError | UnavailableError | InternalError
  >;
  readonly count: (
    where?: SQL,
  ) => ResultAsync<TotalCount, InvalidArgumentError | UnavailableError | InternalError>;
};

export type ScopedRepo<
  TId extends AnyTableRecordId,
  TReadRow,
  TInsertValues,
  TInsertRow = TReadRow,
  TUpdateRow = TReadRow,
> = ScopedReader<TId, TReadRow> & {
  readonly insert: (
    values: TInsertValues,
  ) => ResultAsync<
    TInsertRow,
    AlreadyExistsError | InvalidArgumentError | UnavailableError | InternalError
  >;
  readonly update: (
    id: TId,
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
    id: TId,
    expectedVersion: RecordVersion,
  ) => ResultAsync<TUpdateRow, NotFoundError | AbortedError | UnavailableError | InternalError>;
  readonly lockById: (
    id: TId,
    options?: KeelLockOptions,
  ) => ResultAsync<TReadRow, NotFoundError | AbortedError | UnavailableError | InternalError>;
};
