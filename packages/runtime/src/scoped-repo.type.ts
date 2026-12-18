import type { ExtractTablesWithRelations, SQL, TablesRelationalConfig } from 'drizzle-orm';
import type { PgColumn, PgDatabase, PgQueryResultHKT, PgSelectBase, PgTable } from 'drizzle-orm/pg-core';
import type { ResultAsync } from 'neverthrow';
import { z } from 'zod';
import type { TenantId } from './auth-context.type.js';
import type { InternalError, NotFoundError, UnavailableError } from './errors.type.js';
import type { PaginationQuery, TotalCount } from './pagination.type.js';
import type { KeelTable, RecordId } from './table.type.js';

export const DatabaseErrorCauseSchema = z.object({
  code: z.string().optional(),
  cause: z
    .object({
      code: z.string().optional(),
    })
    .optional(),
});

export type ScopedRepoDb<
  TQueryResult extends PgQueryResultHKT,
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

export type FindManyOptions = {
  readonly where?: SQL;
  readonly orderBy?: readonly (PgColumn | SQL | SQL.Aliased)[];
  readonly pagination?: PaginationQuery;
};

export type ScopedRepo<TRow> = {
  readonly tenantId: TenantId;
  readonly findById: (
    id: RecordId,
  ) => ResultAsync<TRow, NotFoundError | UnavailableError | InternalError>;
  readonly findMany: (
    options?: FindManyOptions,
  ) => ResultAsync<readonly TRow[], UnavailableError | InternalError>;
  readonly count: (where?: SQL) => ResultAsync<TotalCount, UnavailableError | InternalError>;
};
