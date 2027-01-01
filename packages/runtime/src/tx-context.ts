import { err, ok, type Result } from 'neverthrow';
import type { AuthClaims, AuthContext, TenantId } from './auth-context.type.ts';
import { newInternalError } from './errors.ts';
import type { InternalError } from './errors.type.ts';
import type { OpenedTx, RoTxContext, RwTxContext, TxSession, TxState } from './tx-context.type.ts';
import { KEEL_TX, type TxHandle, type TxMode } from './tx-handle.type.ts';

export const FAKE_TX_UNREACHABLE_MESSAGE =
  'A real repository tried to reach the database inside a createFakeKeelDatabase transaction. Pass a fake repository in this test, or run the real repository against a real database such as PGlite. Never detect this error in production code to turn it into a success.';

const openSessions = new WeakMap<TxHandle, TxSession & { readonly tenantId: TenantId }>();

const fakeTxFailures = new WeakMap<TxHandle, InternalError>();

const contextClocks = new WeakMap<object, () => Date>();

export const resolveContextClock = (ctx: AuthClaims): (() => Date) | undefined =>
  contextClocks.get(ctx);

export const withContextClock = <T extends AuthClaims>(ctx: T, now: () => Date): T => {
  const clocked = { ...ctx };
  contextClocks.set(clocked, now);
  return clocked;
};

export const inheritContextClock = ({
  from,
  to,
}: {
  readonly from: AuthClaims;
  readonly to: AuthClaims;
}): void => {
  const now = resolveContextClock(from);
  if (now !== undefined) {
    contextClocks.set(to, now);
  }
};

const failTx = (message: string): Result<never, InternalError> =>
  err(newInternalError(new Error(message)));

export const hasTxHandle = (ctx: AuthClaims): boolean => ctx[KEEL_TX] !== undefined;

export const openTx = <TRole extends string, TMode extends TxMode>(
  ctx: AuthContext<TRole>,
  mode: TMode,
  session: TxSession,
): OpenedTx<TRole, TMode> => {
  const handle: TxHandle<TMode> = Object.freeze({ mode });
  openSessions.set(handle, {
    executor: session.executor,
    now: resolveContextClock(ctx) ?? session.now,
    tenantId: ctx.tenantId,
  });
  return {
    tx: { tenantId: ctx.tenantId, userId: ctx.userId, role: ctx.role, [KEEL_TX]: handle },
    settle: () => {
      openSessions.delete(handle);
    },
  };
};

const readTxHandle = (context: RoTxContext): TxHandle => context[KEEL_TX];

const findOpenSession = (
  tx: RoTxContext,
): Result<TxSession & { readonly tenantId: TenantId }, InternalError> => {
  const session = openSessions.get(readTxHandle(tx));
  if (session === undefined) {
    return failTx('Transaction context is unknown or has already settled');
  }
  return session.tenantId === tx.tenantId
    ? ok(session)
    : failTx('Transaction context tenant was changed');
};

export const readTxClock = (tx: RoTxContext): Result<() => Date, InternalError> =>
  findOpenSession(tx).map(({ now }) => now);

export const recordFakeTxFailure = (tx: RoTxContext, error: InternalError): void => {
  const handle = readTxHandle(tx);
  if (openSessions.get(handle)?.executor === null && !fakeTxFailures.has(handle)) {
    fakeTxFailures.set(handle, error);
  }
};

export const verifyFakeTxUnreached = (tx: RoTxContext): Result<void, InternalError> => {
  const failure = fakeTxFailures.get(readTxHandle(tx));
  return failure === undefined ? ok(undefined) : err(failure);
};

export const resolveTx = (tx: RoTxContext): Result<TxState, InternalError> =>
  findOpenSession(tx)
    .andThen(({ executor, now, tenantId }) =>
      executor === null ? failTx(FAKE_TX_UNREACHABLE_MESSAGE) : ok({ executor, now, tenantId }),
    )
    .orTee((error) => recordFakeTxFailure(tx, error));

const requireWritable = <TState>(tx: RoTxContext, state: TState): Result<TState, InternalError> =>
  readTxHandle(tx).mode === 'readOnly'
    ? failTx('Write operations and row locks are not allowed inside readOnlyTransaction')
    : ok(state);

export const resolveWritableTx = (tx: RwTxContext): Result<TxState, InternalError> =>
  resolveTx(tx).andThen((state) => requireWritable(tx, state));

export const verifyWritableTx = (
  tx: RwTxContext,
): Result<Pick<TxState, 'now' | 'tenantId'>, InternalError> =>
  findOpenSession(tx).andThen(({ now, tenantId }) => requireWritable(tx, { now, tenantId }));
