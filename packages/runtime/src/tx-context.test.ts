import { err } from 'neverthrow';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import { parseTenantId, parseUserId } from './auth-context.ts';
import type { AuthClaims, AuthContext } from './auth-context.type.ts';
import { newInternalError } from './errors.ts';
import { hasTxHandle, openTx, resolveTx, resolveWritableTx } from './tx-context.ts';
import type { RoTxContext, RwTxContext, TxExecutor, TxState } from './tx-context.type.ts';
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
