import { TenantIdSchema, UserIdSchema, type TenantId, type UserId } from '@keel/runtime';
import type {
  QA_NOW_COOKIE,
  QA_ROLE_COOKIE,
  QA_ROLE_HEADER,
  QA_TENANT_COOKIE,
  QA_TENANT_HEADER,
  QA_USER_COOKIE,
  QA_USER_HEADER,
} from '@keel/runtime/qa-protocol';
import { z } from 'zod';

const INVALID_QA_ROLE = 'ロールが不正です';
const INVALID_QA_BASE_URL = 'ベース URL が不正です';
const INVALID_QA_BASE_URL_PROTOCOL = 'ベース URL は http または https で指定してください';
const INVALID_QA_COOKIE_DOMAIN = 'Cookie ドメインが不正です';
const INVALID_QA_COOKIE_PATH = 'Cookie パスが不正です';
const INVALID_QA_SESSION_KEYS = 'QA セッションに未知の項目が含まれています';
const INVALID_QA_NOW_ISO = '固定時刻はタイムゾーン付きの ISO 8601 形式で指定してください';
const QA_ROLE_TOKEN_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

export const QaRoleSchema = z
  .string({ invalid_type_error: INVALID_QA_ROLE })
  .regex(QA_ROLE_TOKEN_PATTERN, INVALID_QA_ROLE)
  .brand<'QaRole'>();

export type QaRole = z.infer<typeof QaRoleSchema>;

export const QaBaseUrlSchema = z
  .string({ invalid_type_error: INVALID_QA_BASE_URL })
  .url(INVALID_QA_BASE_URL)
  .refine((value) => /^https?:\/\//i.test(value), INVALID_QA_BASE_URL_PROTOCOL)
  .brand<'QaBaseUrl'>();

export type QaBaseUrl = z.infer<typeof QaBaseUrlSchema>;

export const QaCookieDomainSchema = z
  .string({ invalid_type_error: INVALID_QA_COOKIE_DOMAIN })
  .min(1, INVALID_QA_COOKIE_DOMAIN)
  .brand<'QaCookieDomain'>();

export type QaCookieDomain = z.infer<typeof QaCookieDomainSchema>;

export const QaCookiePathSchema = z
  .string({ invalid_type_error: INVALID_QA_COOKIE_PATH })
  .min(1, INVALID_QA_COOKIE_PATH)
  .brand<'QaCookiePath'>();

export type QaCookiePath = z.infer<typeof QaCookiePathSchema>;

export const QaIsoDateTimeSchema = z
  .string({ required_error: INVALID_QA_NOW_ISO, invalid_type_error: INVALID_QA_NOW_ISO })
  .datetime({ offset: true, message: INVALID_QA_NOW_ISO })
  .regex(/(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/, INVALID_QA_NOW_ISO)
  .brand<'QaIsoDateTime'>();

export type QaIsoDateTime = z.infer<typeof QaIsoDateTimeSchema>;

export type QaCookieBase = {
  readonly domain: QaCookieDomain;
  readonly path: QaCookiePath;
  readonly secure: boolean;
};

export type QaTenantCookie = QaCookieBase & {
  readonly name: typeof QA_TENANT_COOKIE;
  readonly value: TenantId;
};

export type QaRoleCookie = QaCookieBase & {
  readonly name: typeof QA_ROLE_COOKIE;
  readonly value: QaRole;
};

export type QaUserCookie = QaCookieBase & {
  readonly name: typeof QA_USER_COOKIE;
  readonly value: UserId;
};

export type QaSessionCookie = QaTenantCookie | QaRoleCookie | QaUserCookie;

export type QaSessionCookies = readonly [QaTenantCookie, QaRoleCookie, QaUserCookie];

export type QaNowCookie = QaCookieBase & {
  readonly name: typeof QA_NOW_COOKIE;
  readonly value: QaIsoDateTime;
};

export type QaCookie = QaSessionCookie | QaNowCookie;

export type QaSessionHeaders = {
  readonly [QA_TENANT_HEADER]: TenantId;
  readonly [QA_ROLE_HEADER]: QaRole;
  readonly [QA_USER_HEADER]: UserId;
};

export type QaSession = {
  readonly tenantId: TenantId;
  readonly userId: UserId;
  readonly role: QaRole;
};

export const QaSessionSchema = z
  .object({
    tenantId: TenantIdSchema,
    role: QaRoleSchema,
    userId: UserIdSchema.optional(),
  })
  .strict(INVALID_QA_SESSION_KEYS)
  .transform((input) => ({
    tenantId: input.tenantId,
    role: input.role,
    userId: input.userId ?? `user-${input.role}-${input.tenantId}`,
  }))
  .pipe(
    z.object({
      tenantId: TenantIdSchema,
      role: QaRoleSchema,
      userId: UserIdSchema,
    }),
  );
