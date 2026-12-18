import { z } from 'zod';
import type { newtype } from './newtype.type.js';

export type TenantId = newtype<'TenantId', string>;

export type UserId = newtype<'UserId', string>;

export const TenantIdSchema = z.string().min(1, 'テナント ID が不正です');

export const UserIdSchema = z.string().min(1, 'ユーザー ID が不正です');

export interface AuthContext<TRole extends string = string> {
  readonly tenantId: TenantId;
  readonly userId: UserId;
  readonly role: TRole;
}
