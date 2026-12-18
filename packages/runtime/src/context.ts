export interface RequestContext<TRole extends string = string> {
  readonly tenantId: string;
  readonly userId: string;
  readonly role: TRole;
}

export function assertHasRole<TRole extends string>(
  ctx: RequestContext<TRole>,
  allowedRoles: readonly TRole[],
): void {
  if (!allowedRoles.includes(ctx.role)) {
    throw new AppError({
      code: 'FORBIDDEN',
      status: 403,
      message: 'この操作を行う権限がありません',
    });
  }
}

import { AppError } from './errors.js';
