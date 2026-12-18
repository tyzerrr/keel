import { TenantIdSchema, UserIdSchema, type TenantId, type UserId } from '@keel/runtime';
import { z } from 'zod';

const INVALID_QA_ROLE = 'ロールが不正です';
const INVALID_QA_BASE_URL = 'ベース URL が不正です';
const INVALID_QA_BASE_URL_PROTOCOL = 'ベース URL は http または https で指定してください';
const INVALID_QA_COOKIE_DOMAIN = 'Cookie ドメインが不正です';
const INVALID_QA_COOKIE_PATH = 'Cookie パスが不正です';

export const QaRoleSchema = z
  .string({ invalid_type_error: INVALID_QA_ROLE })
  .min(1, INVALID_QA_ROLE)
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

export type QaCookieName = 'keel_qa_tenant' | 'keel_qa_role' | 'keel_qa_user';

export type QaCookieValue = TenantId | QaRole | UserId;

export type QaSessionCookie = {
  readonly name: QaCookieName;
  readonly value: QaCookieValue;
  readonly domain: QaCookieDomain;
  readonly path: QaCookiePath;
};

export type QaSessionHeaders = {
  readonly 'x-keel-tenant-id': TenantId;
  readonly 'x-keel-role': QaRole;
  readonly 'x-keel-user-id': UserId;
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
  .transform(
    (input): QaSession => ({
      tenantId: input.tenantId,
      role: input.role,
      userId: input.userId ?? UserIdSchema.parse(`user-${input.role}-${input.tenantId}`),
    }),
  );
