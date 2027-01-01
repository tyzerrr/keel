import { errAsync, type Result, ResultAsync } from 'neverthrow';
import type { AuthContext } from './auth-context.type.ts';
import { newInternalError } from './errors.ts';
import type { InternalError } from './errors.type.ts';
import type {
  FakeableRepositories,
  FakeRepositoryOverrides,
  UnpreparedMethod,
} from './fake-repositories.type.ts';
import {
  hasTxHandle,
  openTx,
  readTxClock,
  recordFakeTxFailure,
  verifyFakeTxUnreached,
} from './tx-context.ts';
import type {
  KeelDatabase,
  KeelDatabaseOptions,
  RoTxContext,
  TxContext,
} from './tx-context.type.ts';
import type { TxMode } from './tx-handle.type.ts';

export const createFakeKeelDatabase = ({ now }: KeelDatabaseOptions): KeelDatabase => {
  const runFake = <TRole extends string, TMode extends TxMode, TValue, TError>(
    ctx: AuthContext<TRole>,
    mode: TMode,
    fn: (tx: TxContext<TRole, TMode>) => ResultAsync<TValue, TError>,
  ): ResultAsync<TValue, TError | InternalError> => {
    if (hasTxHandle(ctx)) {
      return errAsync(newInternalError(new Error('Nested transactions are not allowed')));
    }
    const { tx, settle } = openTx(ctx, mode, { executor: null, now });
    return ResultAsync.fromPromise(
      Promise.resolve(tx).then(fn).finally(settle),
      newInternalError,
    ).andThen((result) => verifyFakeTxUnreached(tx).andThen(() => result));
  };

  return {
    readOnlyTransaction: (ctx, fn) => runFake(ctx, 'readOnly', fn),
    readWriteTransaction: (ctx, fn) => runFake(ctx, 'readWrite', fn),
  };
};

const newUnpreparedMethod =
  (name: string): UnpreparedMethod =>
  (tx) => {
    const error = newInternalError(
      new Error(
        `${name} was called, but this test did not prepare it; pass it in the overrides of createFakeRepositories.`,
      ),
    );
    recordFakeTxFailure(tx, error);
    return errAsync(error);
  };

const newFakeRepository = (name: string, base: object, overrides: object): object => ({
  ...Object.fromEntries(
    Object.keys(base).map((method) => [method, newUnpreparedMethod(`${name}.${method}`)]),
  ),
  ...Object.fromEntries(Object.entries(overrides).filter(([, method]) => method !== undefined)),
});

export function createFakeRepositories<TRepositories extends FakeableRepositories<TRepositories>>(
  base: TRepositories,
  overrides: FakeRepositoryOverrides<TRepositories>,
): TRepositories;
export function createFakeRepositories(
  base: Readonly<Record<string, object>>,
  overrides: Readonly<Record<string, object | undefined>>,
): Readonly<Record<string, object>> {
  return Object.fromEntries(
    Object.entries(base).map(([name, repository]) => [
      name,
      newFakeRepository(name, repository, overrides[name] ?? {}),
    ]),
  );
}

export const readTxNow = (tx: RoTxContext): Result<Date, InternalError> =>
  readTxClock(tx).map((now) => now());
