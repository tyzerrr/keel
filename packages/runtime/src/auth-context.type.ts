import { z } from 'zod';
import type { KEEL_TX } from './tx-handle.type.ts';

export const TenantIdSchema = z.string().min(1, 'テナント ID が不正です').brand<'TenantId'>();

export type TenantId = z.infer<typeof TenantIdSchema>;

export const UserIdSchema = z.string().min(1, 'ユーザー ID が不正です').brand<'UserId'>();

export type UserId = z.infer<typeof UserIdSchema>;

export type AuthClaims<TRole extends string = string> = {
  readonly tenantId: TenantId;
  readonly userId: UserId;
  readonly role: TRole;
  readonly [KEEL_TX]?: unknown;
};

export type AuthContext<TRole extends string = string> = AuthClaims<TRole> & {
  readonly [KEEL_TX]?: never;
};
