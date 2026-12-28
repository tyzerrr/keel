import { err, ok, type Result } from 'neverthrow';
import type { AuthClaims, AuthContext, TenantId } from './auth-context.type.ts';
import { newInternalError } from './errors.ts';
import type { InternalError } from './errors.type.ts';
import type { OpenedTx, RoTxContext, RwTxContext, TxSession, TxState } from './tx-context.type.ts';
import { KEEL_TX, type TxHandle, type TxMode } from './tx-handle.type.ts';

const openSessions = new WeakMap<TxHandle, TxSession & { readonly tenantId: TenantId }>();

const failTx = (message: string): Result<never, InternalError> =>
  err(newInternalError(new Error(message)));

export const hasTxHandle = (ctx: AuthClaims): boolean => ctx[KEEL_TX] !== undefined;

export const openTx = <TRole extends string, TMode extends TxMode>(
  ctx: AuthContext<TRole>,
  mode: TMode,
  session: TxSession,
): OpenedTx<TRole, TMode> => {
  const handle: TxHandle<TMode> = Object.freeze({ mode });
  openSessions.set(handle, { ...session, tenantId: ctx.tenantId });
  return {
    tx: { tenantId: ctx.tenantId, userId: ctx.userId, role: ctx.role, [KEEL_TX]: handle },
    settle: () => {
      openSessions.delete(handle);
    },
  };
};

const readTxHandle = (context: RoTxContext): TxHandle => context[KEEL_TX];

export const resolveTx = (tx: RoTxContext): Result<TxState, InternalError> => {
  const session = openSessions.get(readTxHandle(tx));
  if (session === undefined) {
    return failTx('Transaction context is unknown or has already settled');
  }
  const { executor, now, tenantId } = session;
  if (tenantId !== tx.tenantId) {
    return failTx('Transaction context tenant was changed');
  }
  return executor === null
    ? failTx('Fake transaction context cannot reach a database')
    : ok({ executor, now, tenantId });
};

const isReadOnlyTx = (tx: RoTxContext): boolean => readTxHandle(tx).mode === 'readOnly';

export const resolveWritableTx = (tx: RwTxContext): Result<TxState, InternalError> =>
  resolveTx(tx).andThen((state) =>
    isReadOnlyTx(tx)
      ? failTx('Write operations and row locks are not allowed inside readOnlyTransaction')
      : ok(state),
  );
