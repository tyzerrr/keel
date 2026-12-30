import { err, ok, Result } from 'neverthrow';
import { z } from 'zod';
import { TenantIdSchema, UserIdSchema } from './auth-context.type.ts';
import {
  CanaryTokenSchema,
  QA_ROLE_COOKIE,
  QA_TENANT_COOKIE,
  QA_USER_COOKIE,
  type QaBrowserCookieTarget,
  SeedEntityCountsSchema,
  SeedEntityRefSchema,
  SeedEpochSchema,
  SeedScenarioNameSchema,
} from './qa-protocol.type.ts';

export {
  CanaryTokenSchema,
  KeelQaResetRequestSchema,
  QA_KEEL_ENVS,
  QA_NOW_COOKIE,
  QA_NOW_HEADER,
  QA_NOW_SOURCE,
  QA_RESET_PATH,
  QA_ROLE_COOKIE,
  QA_ROLE_HEADER,
  QA_ROLE_SOURCE,
  QA_RUN_ID_HEADER,
  QA_TENANT_COOKIE,
  QA_TENANT_HEADER,
  QA_TENANT_SOURCE,
  QA_USER_COOKIE,
  QA_USER_HEADER,
  QA_USER_SOURCE,
  QaTenantKeySchema,
  SeedCountSchema,
  SeedEntityCountsSchema,
  SeedEntityLabelSchema,
  SeedEntityRefSchema,
  SeedEntityStateSchema,
  SeedEpochSchema,
  SeedRecordIdSchema,
  SeedScenarioNameSchema,
  type CanaryToken,
  type KeelQaResetRequest,
  type QaBrowserCookieTarget,
  type QaInputSource,
  type QaKeelEnv,
  type QaTenantKey,
  type SeedCount,
  type SeedEntitiesMap,
  type SeedEntityCounts,
  type SeedEntityCountsMap,
  type SeedEntityLabel,
  type SeedEntityRef,
  type SeedEntityState,
  type SeedEpoch,
  type SeedManifest,
  type SeedScenarioName,
  type SeedTenant,
  type SeedTenantCounts,
  type SeedTenantEntities,
  type SeedTenants,
} from './qa-protocol.type.ts';

const SeedTenantSchema = z
  .object({
    tenantId: TenantIdSchema,
    canary: CanaryTokenSchema,
    users: z.record(UserIdSchema).readonly(),
  })
  .strict()
  .readonly();

const SeedEntityCollectionsSchema = z.record(z.record(SeedEntityRefSchema).readonly()).readonly();

const SeedEntityCountsMapSchema = z.record(SeedEntityCountsSchema).readonly();

export const KeelQaResetResponseSchema = z
  .object({
    schemaVersion: z.literal(1, {
      errorMap: () => ({ message: 'シードマニフェストの schemaVersion は 1 を指定してください' }),
    }),
    scenario: SeedScenarioNameSchema,
    epoch: SeedEpochSchema,
    tenants: z
      .object({ 'tenant-a': SeedTenantSchema, 'tenant-b': SeedTenantSchema })
      .strict()
      .readonly(),
    entities: z
      .object({
        'tenant-a': SeedEntityCollectionsSchema,
        'tenant-b': SeedEntityCollectionsSchema,
      })
      .strict()
      .readonly(),
    counts: z
      .object({
        'tenant-a': SeedEntityCountsMapSchema,
        'tenant-b': SeedEntityCountsMapSchema,
      })
      .strict()
      .readonly(),
  })
  .strict()
  .readonly();

const SAFE_QA_BROWSER_COOKIE_TOKEN_PATTERN = /^[!-~]+$/;

const failClosedToNull = (_error: 'invalid'): null => null;

const decodeQaCookieComponent = Result.fromThrowable(
  (value: string): string => decodeURIComponent(value),
  (): 'invalid' => 'invalid',
);

const isSafeQaBrowserCookieToken = (value: string): boolean =>
  value.length > 0 && !value.includes(',') && SAFE_QA_BROWSER_COOKIE_TOKEN_PATTERN.test(value);

const resolveQaBrowserCookieTarget = (
  cookieTarget?: QaBrowserCookieTarget | null,
): QaBrowserCookieTarget | null => {
  if (cookieTarget !== undefined) {
    return cookieTarget;
  }
  return typeof document !== 'undefined' ? document : null;
};

const readSingleQaBrowserCookie = ({
  cookieHeader,
  cookieName,
}: {
  readonly cookieHeader: string;
  readonly cookieName: string;
}): Result<string | null, 'invalid'> => {
  const matches = cookieHeader
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${cookieName}=`));
  const [first, ...rest] = matches;
  if (first === undefined) {
    return ok(null);
  }
  if (rest.length > 0) {
    return err('invalid');
  }
  return decodeQaCookieComponent(first.slice(cookieName.length + 1)).andThen((decoded) => {
    const trimmed = decoded.trim();
    if (trimmed.length === 0) {
      return ok(null);
    }
    return isSafeQaBrowserCookieToken(trimmed) ? ok(trimmed) : err('invalid');
  });
};

const writeSingleQaBrowserCookie = ({
  target,
  cookieName,
  value,
}: {
  readonly target: QaBrowserCookieTarget;
  readonly cookieName: string;
  readonly value: string;
}): void => {
  target.cookie = `${cookieName}=${encodeURIComponent(value)}; path=/; SameSite=Lax`;
};

const expireSingleQaBrowserCookie = ({
  target,
  cookieName,
}: {
  readonly target: QaBrowserCookieTarget;
  readonly cookieName: string;
}): void => {
  target.cookie = `${cookieName}=; path=/; Max-Age=0; SameSite=Lax`;
};

export const readQaBrowserSessionCookies = (
  cookieTarget?: QaBrowserCookieTarget | null,
): { readonly tenantId: string; readonly role: string; readonly userId: string | null } | null => {
  const target = resolveQaBrowserCookieTarget(cookieTarget);
  if (target === null) {
    return null;
  }
  const cookieHeader = target.cookie;
  return Result.combine([
    readSingleQaBrowserCookie({ cookieHeader, cookieName: QA_TENANT_COOKIE }),
    readSingleQaBrowserCookie({ cookieHeader, cookieName: QA_ROLE_COOKIE }),
    readSingleQaBrowserCookie({ cookieHeader, cookieName: QA_USER_COOKIE }),
  ]).match(
    ([tenantId, role, userId]) =>
      tenantId !== null && role !== null ? { tenantId, role, userId } : null,
    failClosedToNull,
  );
};

export const writeQaBrowserSessionCookies = (
  session: { readonly tenantId: string; readonly role: string; readonly userId: string },
  cookieTarget?: QaBrowserCookieTarget | null,
): boolean => {
  const target = resolveQaBrowserCookieTarget(cookieTarget);
  if (target === null) {
    return false;
  }
  const tenantId = session.tenantId.trim();
  const role = session.role.trim();
  const userId = session.userId.trim();
  if (
    !isSafeQaBrowserCookieToken(tenantId) ||
    !isSafeQaBrowserCookieToken(role) ||
    !isSafeQaBrowserCookieToken(userId)
  ) {
    return false;
  }
  writeSingleQaBrowserCookie({ target, cookieName: QA_TENANT_COOKIE, value: tenantId });
  writeSingleQaBrowserCookie({ target, cookieName: QA_ROLE_COOKIE, value: role });
  writeSingleQaBrowserCookie({ target, cookieName: QA_USER_COOKIE, value: userId });
  return true;
};

export const clearQaBrowserSessionCookies = (cookieTarget?: QaBrowserCookieTarget | null): void => {
  const target = resolveQaBrowserCookieTarget(cookieTarget);
  if (target === null) {
    return;
  }
  expireSingleQaBrowserCookie({ target, cookieName: QA_TENANT_COOKIE });
  expireSingleQaBrowserCookie({ target, cookieName: QA_ROLE_COOKIE });
  expireSingleQaBrowserCookie({ target, cookieName: QA_USER_COOKIE });
};
