import { err, ok, type Result } from 'neverthrow';
import {
  TenantIdSchema,
  UserIdSchema,
  type AuthContext,
  type TenantId,
  type UserId,
} from './auth-context.type.js';
import { newPermissionDeniedError } from './errors.js';
import type { InvalidArgumentError, PermissionDeniedError } from './errors.type.js';
import { validate } from './validate.js';

export const parseTenantId = (value: string): Result<TenantId, InvalidArgumentError> =>
  validate(TenantIdSchema, value).map((v) => v as TenantId);

export const parseUserId = (value: string): Result<UserId, InvalidArgumentError> =>
  validate(UserIdSchema, value).map((v) => v as UserId);

export const authorize =
  <TRole extends string>(allowedRoles: readonly TRole[]) =>
  (ctx: AuthContext<TRole>): Result<AuthContext<TRole>, PermissionDeniedError> =>
    allowedRoles.includes(ctx.role) ? ok(ctx) : err(newPermissionDeniedError());
