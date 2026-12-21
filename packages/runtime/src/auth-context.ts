import { err, ok, type Result } from 'neverthrow';
import {
  TenantIdSchema,
  UserIdSchema,
  type AuthContext,
  type TenantId,
  type UserId,
} from './auth-context.type.ts';
import { newPermissionDeniedError } from './errors.ts';
import type { InvalidArgumentError, PermissionDeniedError } from './errors.type.ts';
import { validateZodSchema } from './validate-zod-schema.ts';

export const parseTenantId = (value: string): Result<TenantId, InvalidArgumentError> =>
  validateZodSchema(TenantIdSchema, value);

export const parseUserId = (value: string): Result<UserId, InvalidArgumentError> =>
  validateZodSchema(UserIdSchema, value);

export const authorize =
  <TRole extends string>(allowedRoles: readonly TRole[]) =>
  (ctx: AuthContext<TRole>): Result<AuthContext<TRole>, PermissionDeniedError> =>
    allowedRoles.includes(ctx.role) ? ok(ctx) : err(newPermissionDeniedError());
