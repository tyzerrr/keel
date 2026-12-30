import type { PgDatabase } from 'drizzle-orm/pg-core';
import type { ResultAsync } from 'neverthrow';
import type { AuthClaims, AuthContext, TenantId } from './auth-context.type.ts';
import type { AbortedError, InternalError, UnavailableError } from './errors.type.ts';
import type { ScopedQueryResultHKT } from './scoped-repo.type.ts';
import type { KEEL_TX, TxHandle, TxMode } from './tx-handle.type.ts';

export type TxContext<TRole extends string, TMode extends TxMode> = AuthClaims<TRole> & {
  readonly [KEEL_TX]: TxHandle<TMode>;
};

export type RoTxContext<TRole extends string = string> = TxContext<TRole, TxMode>;

export type RwTxContext<TRole extends string = string> = TxContext<TRole, 'readWrite'>;

export type TxExecutor = Pick<PgDatabase<ScopedQueryResultHKT>, 'select' | 'insert' | 'update'>;

export type TxSession = {
  readonly executor: TxExecutor | null;
  readonly now: () => Date;
};

export type TxState = {
  readonly executor: TxExecutor;
  readonly now: () => Date;
  readonly tenantId: TenantId;
};

export type OpenedTx<TRole extends string, TMode extends TxMode> = {
  readonly tx: TxContext<TRole, TMode>;
  readonly settle: () => void;
};

export type TxFailure = AbortedError | UnavailableError | InternalError;

export type KeelDatabaseOptions = {
  readonly now: () => Date;
};

export type KeelDatabase = {
  readonly readOnlyTransaction: <TRole extends AuthClaims['role'], TValue, TError>(
    ctx: AuthContext<TRole>,
    fn: (tx: RoTxContext<TRole>) => ResultAsync<TValue, TError>,
  ) => ResultAsync<TValue, TError | TxFailure>;
  readonly readWriteTransaction: <TRole extends AuthClaims['role'], TValue, TError>(
    ctx: AuthContext<TRole>,
    fn: (tx: RwTxContext<TRole>) => ResultAsync<TValue, TError>,
  ) => ResultAsync<TValue, TError | TxFailure>;
};

export type KeelReadOnlyDatabase = Pick<KeelDatabase, 'readOnlyTransaction'>;
