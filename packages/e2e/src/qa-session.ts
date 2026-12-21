import { validateZodSchema, type InvalidArgumentError } from '@keel/runtime';
import type { Result } from 'neverthrow';
import {
  QaBaseUrlSchema,
  QaCookieDomainSchema,
  QaCookiePathSchema,
  QaRoleSchema,
  QaSessionSchema,
  type QaBaseUrl,
  type QaCookiePath,
  type QaRole,
  type QaSession,
  type QaSessionCookies,
  type QaSessionHeaders,
} from './qa-session.type.ts';

const COOKIE_ROOT_PATH: QaCookiePath = QaCookiePathSchema.parse('/');

export const DEFAULT_QA_BASE_URL: QaBaseUrl = QaBaseUrlSchema.parse('http://127.0.0.1:5173');

export const DEFAULT_QA_SESSION: QaSession = QaSessionSchema.parse({
  tenantId: 'tenant-a',
  role: 'admin',
});

export const parseQaRole = (value: unknown): Result<QaRole, InvalidArgumentError> =>
  validateZodSchema(QaRoleSchema, value);

export const parseQaBaseUrl = (value: unknown): Result<QaBaseUrl, InvalidArgumentError> =>
  validateZodSchema(QaBaseUrlSchema, value);

export const parseQaSession = (input: unknown): Result<QaSession, InvalidArgumentError> =>
  validateZodSchema(QaSessionSchema, input);

export const newQaSessionHeaders = (session: QaSession): QaSessionHeaders => ({
  'x-keel-tenant-id': session.tenantId,
  'x-keel-role': session.role,
  'x-keel-user-id': session.userId,
});

export const newQaSessionCookies = (
  session: QaSession,
  baseUrl: QaBaseUrl = DEFAULT_QA_BASE_URL,
): QaSessionCookies => {
  const url = new URL(baseUrl);
  const domain = QaCookieDomainSchema.parse(url.hostname);
  const secure = url.protocol === 'https:';
  return [
    {
      name: 'keel_qa_tenant',
      value: session.tenantId,
      domain,
      path: COOKIE_ROOT_PATH,
      secure,
    },
    {
      name: 'keel_qa_role',
      value: session.role,
      domain,
      path: COOKIE_ROOT_PATH,
      secure,
    },
    {
      name: 'keel_qa_user',
      value: session.userId,
      domain,
      path: COOKIE_ROOT_PATH,
      secure,
    },
  ];
};
