import { errAsync, type Result, ResultAsync } from 'neverthrow';
import type { AuthContext } from './auth-context.type.ts';
import { newInternalError } from './errors.ts';
import type { InternalError } from './errors.type.ts';
import { hasTxHandle, openTx, readTxClock, verifyFakeTxUnreached } from './tx-context.ts';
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

export const readTxNow = (tx: RoTxContext): Result<Date, InternalError> =>
  readTxClock(tx).map((now) => now());
