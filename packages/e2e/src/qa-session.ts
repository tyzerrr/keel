import {
  type InvalidArgumentError,
  newUnauthenticatedError,
  parseTenantId,
  parseUserId,
  type UnauthenticatedError,
  validateZodSchema,
} from '@keel/runtime';
import { err, ok, Result } from 'neverthrow';
import type { z } from 'zod';
import type { QaObservationActor } from './error-collector.type.ts';
import {
  type QaBaseUrl,
  QaBaseUrlSchema,
  QaCookieDomainSchema,
  type QaCookiePath,
  QaCookiePathSchema,
  type QaRole,
  QaRoleSchema,
  type QaSession,
  type QaSessionCookies,
  type QaSessionHeaders,
  QaSessionSchema,
} from './qa-session.type.ts';

const COOKIE_ROOT_PATH: QaCookiePath = QaCookiePathSchema.parse('/');

const QA_TENANT_SOURCE: { readonly headerName: string; readonly cookieName: string } = {
  headerName: 'x-keel-tenant-id',
  cookieName: 'keel_qa_tenant',
};

const QA_ROLE_SOURCE: { readonly headerName: string; readonly cookieName: string } = {
  headerName: 'x-keel-role',
  cookieName: 'keel_qa_role',
};

const QA_USER_SOURCE: { readonly headerName: string; readonly cookieName: string } = {
  headerName: 'x-keel-user-id',
  cookieName: 'keel_qa_user',
};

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
