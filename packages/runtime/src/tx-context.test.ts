import { err, ok, okAsync } from 'neverthrow';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import { parseTenantId, parseUserId } from './auth-context.ts';
import type { AuthClaims, AuthContext } from './auth-context.type.ts';
import { newInternalError } from './errors.ts';
import { createFakeKeelDatabase } from './testing.ts';
import {
  hasTxHandle,
  inheritContextClock,
  openTx,
  resolveContextClock,
  resolveTx,
  resolveWritableTx,
  verifyWritableTx,
  withContextClock,
} from './tx-context.ts';
import type {
  KeelDatabase,
  KeelReadOnlyDatabase,
  RoTxContext,
  RwTxContext,
  TxExecutor,
  TxState,
} from './tx-context.type.ts';
import { validateZodSchema } from './validate-zod-schema.ts';

type Role = 'admin' | 'viewer';

const FIXED_NOW = new Date('2026-01-01T00:00:00.000Z');
const now = (): Date => FIXED_NOW;
const executor: TxExecutor = validateZodSchema(
  z.custom<TxExecutor>(() => true),
  {},
)._unsafeUnwrap();

const authContext = (tenant: string): AuthContext<Role> => ({
  tenantId: parseTenantId(tenant)._unsafeUnwrap(),
  userId: parseUserId('user_1')._unsafeUnwrap(),
  role: 'admin',
});

const unknownTx = newInternalError(
  new Error('Transaction context is unknown or has already settled'),
);

describe('トランザクションコンテキストの型', () => {
  it('読み書き用は読み取り用に渡せるが、逆は渡せない', () => {
    expectTypeOf<RwTxContext<Role>>().toExtend<RoTxContext<Role>>();
    expectTypeOf<RoTxContext<Role>>().not.toExtend<RwTxContext<Role>>();
  });

  it('トランザクション外の AuthContext とは、どちらの向きにも渡せない', () => {
    expectTypeOf<AuthContext<Role>>().not.toExtend<RoTxContext<Role>>();
    expectTypeOf<RoTxContext<Role>>().not.toExtend<AuthContext<Role>>();
    expectTypeOf<RwTxContext<Role>>().not.toExtend<AuthContext<Role>>();
  });

  it('認証情報だけを読む関数には、どのコンテキストも渡せる', () => {
    expectTypeOf<AuthContext<Role>>().toExtend<AuthClaims<Role>>();
    expectTypeOf<RoTxContext<Role>>().toExtend<AuthClaims<Role>>();
    expectTypeOf<RwTxContext<Role>>().toExtend<AuthClaims<Role>>();
  });

  it('AuthClaims として受け取った値は、AuthContext にもトランザクションコンテキストにも戻せない', () => {
    expectTypeOf<AuthClaims<Role>>().not.toExtend<AuthContext<Role>>();
    expectTypeOf<AuthClaims<Role>>().not.toExtend<RoTxContext<Role>>();
    expectTypeOf<AuthClaims<Role>>().not.toExtend<RwTxContext<Role>>();
  });
});

describe('KeelReadOnlyDatabase', () => {
  it('KeelDatabase を渡せるが、読み書きトランザクションの入口は持たない', () => {
    expectTypeOf<KeelDatabase>().toExtend<KeelReadOnlyDatabase>();
    expectTypeOf<KeelReadOnlyDatabase>().not.toExtend<KeelDatabase>();
    expectTypeOf<keyof KeelReadOnlyDatabase>().toEqualTypeOf<'readOnlyTransaction'>();
  });
});

describe('openTx', () => {
  it('認証情報だけを引き継ぎ、JSON にもキーの一覧にもハンドルを出さない', () => {
    const ctx = { ...authContext('tenant_a'), requestId: 'req_1' };

    const { tx } = openTx(ctx, 'readWrite', { executor, now });

    expect(Object.keys(tx)).toEqual(['tenantId', 'userId', 'role']);
    expect(JSON.parse(JSON.stringify(tx))).toEqual(authContext('tenant_a'));
  });

  it('hasTxHandle は、開いたコンテキストとその複製だけを見分ける', () => {
    const ctx = authContext('tenant_a');
    const { tx, settle } = openTx(ctx, 'readOnly', { executor, now });

    expect(hasTxHandle(ctx)).toBe(false);
    expect(hasTxHandle(tx)).toBe(true);
    expect(hasTxHandle({ ...tx })).toBe(true);
    settle();
    expect(hasTxHandle(tx)).toBe(true);
  });
});

describe('resolveTx', () => {
  it('開始時に渡した接続・時計・テナントを返す', () => {
    const { tx } = openTx(authContext('tenant_a'), 'readOnly', { executor, now });

    const state: TxState = resolveTx(tx)._unsafeUnwrap();

    expect(state.executor).toBe(executor);
    expect(state.now()).toBe(FIXED_NOW);
    expect(state.tenantId).toBe('tenant_a');
  });

  it('スプレッドや Object.assign で複製しても、同じトランザクションに解決する', () => {
    const { tx } = openTx(authContext('tenant_a'), 'readOnly', { executor, now });

    expect(resolveTx({ ...tx })._unsafeUnwrap().executor).toBe(executor);
    expect(resolveTx(Object.assign({}, tx))._unsafeUnwrap().executor).toBe(executor);
  });

  it('終了したトランザクションは、複製も含めて拒否する', () => {
    const { tx, settle } = openTx(authContext('tenant_a'), 'readOnly', { executor, now });
    const copy = { ...tx };

    settle();

    expect(resolveTx(tx)._unsafeUnwrapErr()).toEqual(unknownTx);
    expect(resolveTx(copy)._unsafeUnwrapErr()).toEqual(unknownTx);
  });

  it('一方のトランザクションが終了しても、もう一方には影響しない', () => {
    const first = openTx(authContext('tenant_a'), 'readOnly', { executor, now });
    const second = openTx(authContext('tenant_a'), 'readOnly', { executor, now });

    first.settle();

    expect(resolveTx(second.tx)._unsafeUnwrap().executor).toBe(executor);
  });

  it('structuredClone した複製は、ハンドルを失うので拒否する', () => {
    const { tx } = openTx(authContext('tenant_a'), 'readOnly', { executor, now });

    expect(resolveTx(structuredClone(tx))._unsafeUnwrapErr()).toEqual(unknownTx);
  });

  it('開始時と違うテナントに差し替えたコンテキストは拒否する', () => {
    const { tx } = openTx(authContext('tenant_a'), 'readOnly', { executor, now });
    const swapped = { ...tx, tenantId: authContext('tenant_b').tenantId };

    expect(resolveTx(swapped)._unsafeUnwrapErr()).toEqual(
      newInternalError(new Error('Transaction context tenant was changed')),
    );
  });

  it('接続のないコンテキスト（テスト用の偽の DB）は拒否する', () => {
    const { tx } = openTx(authContext('tenant_a'), 'readWrite', { executor: null, now });
    const unreachable = newInternalError(
      new Error('Fake transaction context cannot reach a database'),
    );

    expect(resolveTx(tx)._unsafeUnwrapErr()).toEqual(unreachable);
    expect(resolveWritableTx(tx)._unsafeUnwrapErr()).toEqual(unreachable);
  });
});

describe('resolveWritableTx', () => {
  it('読み書きトランザクションを解決する', () => {
    const { tx } = openTx(authContext('tenant_a'), 'readWrite', { executor, now });

    expect(resolveWritableTx(tx)._unsafeUnwrap().executor).toBe(executor);
  });

  it('型をすり抜けてハンドルのないコンテキストが渡されたら、例外にせず拒否する', () => {
    const rejected: unknown = Reflect.apply(resolveWritableTx, undefined, [
      authContext('tenant_a'),
    ]);

    expect(rejected).toEqual(err(unknownTx));
  });

  it('型をすり抜けて読み取り専用のコンテキストが渡されたら拒否する', () => {
    const { tx } = openTx(authContext('tenant_a'), 'readOnly', { executor, now });

    const rejected: unknown = Reflect.apply(resolveWritableTx, undefined, [tx]);

    expect(rejected).toEqual(
      err(
        newInternalError(
          new Error('Write operations and row locks are not allowed inside readOnlyTransaction'),
        ),
      ),
    );
  });
});

describe('verifyWritableTx', () => {
  const tenantId = authContext('tenant_a').tenantId;

  it.each([
    ['接続のある', executor],
    ['接続のない（テスト用の偽の DB）', null],
  ])('%s読み書きトランザクションの時計とテナントを返す', (_name, sessionExecutor) => {
    const { tx } = openTx(authContext('tenant_a'), 'readWrite', { executor: sessionExecutor, now });

    expect(verifyWritableTx(tx)).toEqual(ok({ now, tenantId }));
  });

  it.each([
    [
      '捏造した',
      () => authContext('tenant_a'),
      'Transaction context is unknown or has already settled',
    ],
    [
      '終了した',
      () => {
        const { tx, settle } = openTx(authContext('tenant_a'), 'readWrite', {
          executor: null,
          now,
        });
        settle();
        return tx;
      },
      'Transaction context is unknown or has already settled',
    ],
    [
      '読み取り専用の',
      () => openTx(authContext('tenant_a'), 'readOnly', { executor: null, now }).tx,
      'Write operations and row locks are not allowed inside readOnlyTransaction',
    ],
    [
      'テナントを差し替えた',
      () => ({
        ...openTx(authContext('tenant_a'), 'readWrite', { executor: null, now }).tx,
        tenantId: authContext('tenant_b').tenantId,
      }),
      'Transaction context tenant was changed',
    ],
  ])('%sコンテキストは、接続がなくても Internal で拒否する', (_name, newContext, message) => {
    const rejected: unknown = Reflect.apply(verifyWritableTx, undefined, [newContext()]);

    expect(rejected).toEqual(err(newInternalError(new Error(message))));
  });
});

describe('コンテキストの時計', () => {
  const contextNow = (): Date => new Date('2030-04-01T00:00:00.000Z');

  it('時計を載せても、項目・シンボル・JSON は変わらず、元のコンテキストには載らない', () => {
    const ctx = authContext('tenant_a');

    const clocked = withContextClock(ctx, contextNow);

    expect(Reflect.ownKeys(clocked)).toEqual(['tenantId', 'userId', 'role']);
    expect(clocked).toEqual(ctx);
    expect(JSON.stringify(clocked)).toBe(JSON.stringify(ctx));
    expect(resolveContextClock(clocked)).toBe(contextNow);
    expect(resolveContextClock(ctx)).toBeUndefined();
  });

  it('inheritContextClock は、時計があるときだけ引き継ぐ', () => {
    const target = authContext('tenant_a');

    inheritContextClock({ from: authContext('tenant_a'), to: target });
    expect(resolveContextClock(target)).toBeUndefined();

    inheritContextClock({
      from: withContextClock(authContext('tenant_a'), contextNow),
      to: target,
    });
    expect(resolveContextClock(target)).toBe(contextNow);

    inheritContextClock({ from: authContext('tenant_a'), to: target });
    expect(resolveContextClock(target)).toBe(contextNow);
  });

  it('時計を載せたコンテキストのトランザクションだけ、その時計で動く', async () => {
    const db = createFakeKeelDatabase({ now });
    const readNow = (tx: RwTxContext<Role>) =>
      okAsync(verifyWritableTx(tx).map((state) => state.now().toISOString()));

    expect(
      await db.readWriteTransaction(withContextClock(authContext('tenant_a'), contextNow), readNow),
    ).toEqual(ok(ok('2030-04-01T00:00:00.000Z')));
    expect(await db.readWriteTransaction(authContext('tenant_a'), readNow)).toEqual(
      ok(ok('2026-01-01T00:00:00.000Z')),
    );
  });
});
