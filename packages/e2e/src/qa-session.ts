import {
  type InvalidArgumentError,
  newInvalidArgumentError,
  newUnauthenticatedError,
  parseTenantId,
  parseUserId,
  type UnauthenticatedError,
  validateZodSchema,
} from '@keel/runtime';
import {
  QA_NOW_COOKIE,
  QA_ROLE_COOKIE,
  QA_ROLE_HEADER,
  QA_ROLE_SOURCE,
  QA_TENANT_COOKIE,
  QA_TENANT_HEADER,
  QA_TENANT_SOURCE,
  QA_USER_COOKIE,
  QA_USER_HEADER,
  QA_USER_SOURCE,
} from '@keel/runtime/qa-protocol';
import { err, ok, Result } from 'neverthrow';
import type { z } from 'zod';
import type { QaObservationActor } from './error-collector.type.ts';
import {
  type QaBaseUrl,
  QaBaseUrlSchema,
  type QaCookieBase,
  type QaCookieDomain,
  QaCookieDomainSchema,
  type QaCookiePath,
  QaCookiePathSchema,
  type QaIsoDateTime,
  type QaNowCookie,
  type QaRole,
  QaRoleSchema,
  type QaSession,
  type QaSessionCookies,
  type QaSessionHeaders,
  QaSessionSchema,
} from './qa-session.type.ts';

const COOKIE_ROOT_PATH: QaCookiePath = QaCookiePathSchema.parse('/');

const INVALID_FALLBACK_COOKIE_DOMAIN: QaCookieDomain =
  QaCookieDomainSchema.parse('invalid.invalid');

const parseUrlSafe = Result.fromThrowable(
  (raw: string): URL => new URL(raw),
  () => newInvalidArgumentError('ベース URL が不正です'),
);

const decodeCookieComponent = Result.fromThrowable(
  (value: string): string => decodeURIComponent(value),
  () => newUnauthenticatedError('Cookie の形式が不正です'),
);

const readHeaderValue = (
  headers: Readonly<Record<string, string>>,
  headerName: string,
): string | undefined => {
  const matched = Object.entries(headers)
    .filter(([key]) => key.toLowerCase() === headerName)
    .map(([, value]) => value);
  if (matched.length === 0) {
    return undefined;
  }
  return matched.join(headerName === 'cookie' ? '; ' : ', ');
};

const readSingleCookie = (
  cookieHeader: string | undefined,
  cookieName: string,
): Result<string | null, UnauthenticatedError> => {
  if (cookieHeader === undefined || cookieHeader.trim().length === 0) {
    return ok(null);
  }
  const matches = cookieHeader
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${cookieName}=`));
  const [first, ...rest] = matches;
  if (first === undefined) {
    return ok(null);
  }
  if (rest.length > 0) {
    return err(newUnauthenticatedError('重複した Cookie が検出されました'));
  }
  return decodeCookieComponent(first.slice(cookieName.length + 1)).map((decoded) => {
    const trimmed = decoded.trim();
    return trimmed.length > 0 ? trimmed : null;
  });
};

const readSingleCredentialValue = (
  headers: Readonly<Record<string, string>>,
  source: { readonly headerName: string; readonly cookieName: string },
): Result<string | null, UnauthenticatedError> => {
  const headerValue = readHeaderValue(headers, source.headerName)?.trim();
  const normalizedHeader = headerValue !== undefined && headerValue.length > 0 ? headerValue : null;
  return readSingleCookie(readHeaderValue(headers, 'cookie'), source.cookieName).andThen(
    (normalizedCookie) => {
      if (
        normalizedHeader !== null &&
        normalizedCookie !== null &&
        normalizedHeader !== normalizedCookie
      ) {
        return err(newUnauthenticatedError('認証ヘッダと Cookie が矛盾しています'));
      }
      const value = normalizedHeader ?? normalizedCookie;
      if (value !== null && value.includes(',')) {
        return err(newUnauthenticatedError('認証ヘッダの形式が不正です'));
      }
      return ok(value);
    },
  );
};

const failClosedAsUnauthenticated = (_error: UnauthenticatedError | InvalidArgumentError): null =>
  null;

export const resolveQaActorFromHeaders = ({
  headers,
  roleSchema,
}: {
  readonly headers: Readonly<Record<string, string>>;
  readonly roleSchema: z.ZodType<string, z.ZodTypeDef, unknown>;
}): QaObservationActor | null =>
  Result.combine([
    readSingleCredentialValue(headers, QA_TENANT_SOURCE),
    readSingleCredentialValue(headers, QA_ROLE_SOURCE),
    readSingleCredentialValue(headers, QA_USER_SOURCE),
  ])
    .andThen(
      ([tenantValue, roleValue, userValue]): Result<
        QaObservationActor | null,
        UnauthenticatedError | InvalidArgumentError
      > =>
        tenantValue === null || roleValue === null
          ? ok(null)
          : parseTenantId(tenantValue).andThen((tenant) =>
              validateZodSchema(roleSchema, roleValue)
                .andThen(parseQaRole)
                .andThen((role) =>
                  parseUserId(userValue ?? `user-${role}-${tenant}`).map(
                    (): QaObservationActor => ({ tenant, role }),
                  ),
                ),
            ),
    )
    .match((actor) => actor, failClosedAsUnauthenticated);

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
  [QA_TENANT_HEADER]: session.tenantId,
  [QA_ROLE_HEADER]: session.role,
  [QA_USER_HEADER]: session.userId,
});

const resolveCookieTarget = (baseUrl: QaBaseUrl): QaCookieBase =>
  parseUrlSafe(baseUrl)
    .andThen((url) =>
      validateZodSchema(QaCookieDomainSchema, url.hostname).map((domain) => ({
        domain,
        path: COOKIE_ROOT_PATH,
        secure: url.protocol === 'https:',
      })),
    )
    .match(
      (target) => target,
      () => ({ domain: INVALID_FALLBACK_COOKIE_DOMAIN, path: COOKIE_ROOT_PATH, secure: true }),
    );

export const newQaSessionCookies = (
  session: QaSession,
  baseUrl: QaBaseUrl = DEFAULT_QA_BASE_URL,
): QaSessionCookies => {
  const target = resolveCookieTarget(baseUrl);
  return [
    { name: QA_TENANT_COOKIE, value: session.tenantId, ...target },
    { name: QA_ROLE_COOKIE, value: session.role, ...target },
    { name: QA_USER_COOKIE, value: session.userId, ...target },
  ];
};

export const newQaNowCookie = (now: QaIsoDateTime, baseUrl: QaBaseUrl): QaNowCookie => ({
  name: QA_NOW_COOKIE,
  value: now,
  ...resolveCookieTarget(baseUrl),
});
