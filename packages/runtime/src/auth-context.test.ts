import { err, ok } from 'neverthrow';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { authorize, parseTenantId, parseUserId } from './auth-context.ts';
import type { AuthContext, TenantId, UserId } from './auth-context.type.ts';
import { newInvalidArgumentError, newPermissionDeniedError } from './errors.ts';

const authContext = <TRole extends string>(role: TRole): AuthContext<TRole> => ({
  tenantId: parseTenantId('t_1')._unsafeUnwrap(),
  userId: parseUserId('u_1')._unsafeUnwrap(),
  role,
});

describe('parseTenantId', () => {
  it('空でない文字列から作れる', () => {
    expect(parseTenantId('t_1')).toEqual(ok('t_1'));
  });

  it('空文字からは作れない', () => {
    expect(parseTenantId('')).toEqual(err(newInvalidArgumentError('テナント ID が不正です')));
  });
});

describe('parseUserId', () => {
  it('空でない文字列から作れる', () => {
    expect(parseUserId('u_1')).toEqual(ok('u_1'));
  });

  it('空文字からは作れない', () => {
    expect(parseUserId('')).toEqual(err(newInvalidArgumentError('ユーザー ID が不正です')));
  });
});

describe('AuthContext', () => {
  it('TenantId と UserId は取り違えられない', () => {
    expectTypeOf<TenantId>().not.toExtend<UserId>();
    expectTypeOf<UserId>().not.toExtend<TenantId>();
  });

  it('素の文字列の ID では作れない', () => {
    expectTypeOf<{ tenantId: string; userId: string; role: 'admin' }>().not.toExtend<
      AuthContext<'admin'>
    >();
  });
});

describe('authorize', () => {
  it('許可されたロールなら、後続の処理に渡せるよう同じコンテキストを ok で返す', () => {
    const ctx = authContext('admin');

    expect(authorize(['admin', 'staff'])(ctx)).toEqual(ok(ctx));
  });

  it('許可されていないロールなら PermissionDenied を返す', () => {
    const ctx = authContext<'admin' | 'guest'>('guest');

    expect(authorize<'admin' | 'guest'>(['admin'])(ctx)).toEqual(err(newPermissionDeniedError()));
  });
});

describe('@keel/runtime/auth-context subpath', () => {
  it('TenantIdSchema と UserIdSchema のみを公開し空文字を拒否する', async () => {
    const mod = await import('./auth-context.type.ts');
    expect(Object.keys(mod).sort()).toEqual(['TenantIdSchema', 'UserIdSchema']);
    expect(mod.TenantIdSchema.safeParse('t_1').success).toBe(true);
    expect(mod.TenantIdSchema.safeParse('').success).toBe(false);
    expect(mod.UserIdSchema.safeParse('u_1').success).toBe(true);
    expect(mod.UserIdSchema.safeParse('').success).toBe(false);
  });
});
