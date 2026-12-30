import { err, ok, Result, ResultAsync } from 'neverthrow';
import { z } from 'zod';
import { parseTenantId, parseUserId } from './auth-context.ts';
import type { AuthContext } from './auth-context.type.ts';
import {
  newFailedPreconditionError,
  newInternalError,
  newInvalidArgumentError,
  newUnauthenticatedError,
} from './errors.ts';
import type {
  FailedPreconditionError,
  InvalidArgumentError,
  UnauthenticatedError,
} from './errors.type.ts';
import { createAsyncMutex } from './idempotency.ts';
import { buildKeelHttpApp } from './keel-app.ts';
import type { KeelAppBlueprint, KeelHttpApp, KeelInternalRoute } from './keel-app.type.ts';
import { parseJsonText } from './keel-route.ts';
import type { CreateKeelQaAppOptions, KeelQaSeedOptions } from './qa.type.ts';
import {
  type KeelQaResetRequest,
  KeelQaResetRequestSchema,
  QA_KEEL_ENVS,
  QA_NOW_COOKIE,
  QA_NOW_HEADER,
  QA_RESET_PATH,
  QA_ROLE_SOURCE,
  QA_RUN_ID_HEADER,
  QA_TENANT_SOURCE,
  QA_USER_SOURCE,
  type QaInputSource,
} from './qa-protocol.type.ts';
import type { SeedManifest } from './qa-seed.type.ts';
import { withContextClock } from './tx-context.ts';
import { validateZodSchema } from './validate-zod-schema.ts';

export type {
  CreateKeelQaAppOptions,
  KeelQaResetSeedError,
  KeelQaRunId,
  KeelQaSeedOptions,
} from './qa.type.ts';

const decodeCookieComponent = Result.fromThrowable(
  (value: string): string => decodeURIComponent(value),
  () => newUnauthenticatedError('Cookie の形式が不正です'),
);

const readSingleCookie = (
  headers: Headers,
  cookieName: QaInputSource['cookieName'],
): Result<string | null, UnauthenticatedError> => {
  const [first, ...rest] = (headers.get('cookie') ?? '')
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${cookieName}=`));
  if (first === undefined) {
    return ok(null);
  }
  return rest.length > 0
    ? err(newUnauthenticatedError('重複した Cookie が検出されました'))
    : decodeCookieComponent(first.slice(cookieName.length + 1));
};

const trimToNull = (value: string | null): string | null => {
  const trimmed = value?.trim() ?? '';
  return trimmed === '' ? null : trimmed;
};

const readAuthValue = (
  headers: Headers,
  { headerName, cookieName }: QaInputSource,
): Result<string | null, UnauthenticatedError> => {
  const headerValue = trimToNull(headers.get(headerName));
  return readSingleCookie(headers, cookieName)
    .map(trimToNull)
    .andThen((cookieValue) => {
      if (headerValue !== null && cookieValue !== null && headerValue !== cookieValue) {
        return err(newUnauthenticatedError('認証ヘッダと Cookie が矛盾しています'));
      }
      const value = headerValue ?? cookieValue;
      return value?.includes(',') === true
        ? err(newUnauthenticatedError('認証ヘッダの形式が不正です'))
        : ok(value);
    });
};

const treatAsUnauthenticated = (_error: UnauthenticatedError | InvalidArgumentError): null => null;

const resolveQaAuth = <TRole extends string>(
  headers: Headers,
  roleSchema: z.ZodType<TRole, z.ZodTypeDef, unknown>,
): AuthContext<TRole> | null =>
  Result.combine([
    readAuthValue(headers, QA_TENANT_SOURCE),
    readAuthValue(headers, QA_ROLE_SOURCE),
    readAuthValue(headers, QA_USER_SOURCE),
  ])
    .andThen(
      ([tenantValue, roleValue, userValue]): Result<
        AuthContext<TRole> | null,
        UnauthenticatedError | InvalidArgumentError
      > =>
        tenantValue === null || roleValue === null
          ? ok(null)
          : parseTenantId(tenantValue).andThen((tenantId) =>
              validateZodSchema(roleSchema, roleValue).andThen((role) =>
                parseUserId(userValue ?? `user-${role}-${tenantId}`).map(
                  (userId): AuthContext<TRole> => ({ tenantId, userId, role }),
                ),
              ),
            ),
    )
    .match((auth) => auth, treatAsUnauthenticated);

const INVALID_QA_NOW = `${QA_NOW_HEADER} と ${QA_NOW_COOKIE} には、タイムゾーン付きの ISO 8601 形式の同じ時刻を 1 つだけ指定してください`;

const QaNowSchema = z
  .string()
  .datetime({ offset: true, message: INVALID_QA_NOW })
  .transform((value) => Date.parse(value))
  .refine((millis) => !Number.isNaN(millis), INVALID_QA_NOW);

const newInvalidQaNowError = (): InvalidArgumentError => newInvalidArgumentError(INVALID_QA_NOW);

const parseQaClock = (headers: Headers): Result<(() => Date) | null, InvalidArgumentError> => {
  const headerValue = headers.get(QA_NOW_HEADER);
  return readSingleCookie(headers, QA_NOW_COOKIE)
    .mapErr(newInvalidQaNowError)
    .andThen((cookieValue) => {
      if (headerValue !== null && cookieValue !== null && headerValue !== cookieValue) {
        return err(newInvalidQaNowError());
      }
      const value = headerValue ?? cookieValue;
      return value === null
        ? ok(null)
        : validateZodSchema(QaNowSchema, value)
            .map((millis) => () => new Date(millis))
            .mapErr(newInvalidQaNowError);
    });
};

const newQaAuthResolver =
  <TRole extends string>(
    roleSchema: z.ZodType<TRole, z.ZodTypeDef, unknown>,
  ): KeelAppBlueprint<TRole>['resolveAuth'] =>
  ({ headers }) =>
    parseQaClock(headers)
      .map((now) => {
        const auth = resolveQaAuth(headers, roleSchema);
        return auth === null || now === null ? auth : withContextClock(auth, now);
      })
      .asyncMap(async (auth) => auth);

const newResetRoute = <
  TScenario extends string,
  TManifest extends SeedManifest,
  TRequest extends { readonly scenario?: unknown },
>({
  registry,
  manifestSchema,
  requestSchema,
}: KeelQaSeedOptions<TScenario, TManifest, TRequest>): KeelInternalRoute => {
  const bodySchema: z.ZodType<{ readonly scenario?: unknown }, z.ZodTypeDef, unknown> =
    requestSchema ?? KeelQaResetRequestSchema;
  const resetMutex = createAsyncMutex();
  return {
    path: QA_RESET_PATH,
    run: (request) =>
      ResultAsync.fromPromise(request.text(), () =>
        newInvalidArgumentError('リクエスト本文を読み取れません'),
      )
        .andThen((text) => (text.trim() === '' ? ok({}) : parseJsonText(text)))
        .andThen((raw) => validateZodSchema(bodySchema, raw))
        .andThen(({ scenario }) => resetMutex.run(() => registry.run(scenario)))
        .andThen((manifest) =>
          validateZodSchema(manifestSchema, manifest)
            .mapErr(newInternalError)
            .map((validated) => JSON.stringify(validated)),
        ),
  };
};

export const createKeelQaApp = <
  TRole extends string,
  TScenario extends string = string,
  TManifest extends SeedManifest = SeedManifest,
  TRequest extends { readonly scenario?: unknown } = KeelQaResetRequest,
>({
  keelEnv,
  runId,
  roleSchema,
  routes,
  db,
  idempotencyStore,
  reportInternalError,
  seed,
}: CreateKeelQaAppOptions<TRole, TScenario, TManifest, TRequest>): Result<
  KeelHttpApp,
  FailedPreconditionError | InvalidArgumentError
> =>
  QA_KEEL_ENVS.some((env) => env === keelEnv)
    ? buildKeelHttpApp({
        routes,
        db,
        idempotencyStore,
        reportInternalError,
        resolveAuth: newQaAuthResolver(roleSchema),
        internalPostRoutes: [newResetRoute(seed)],
        responseHeaders: runId === null || runId === undefined ? {} : { [QA_RUN_ID_HEADER]: runId },
      })
    : err(
        newFailedPreconditionError(
          `createKeelQaApp は KEEL_ENV が ${QA_KEEL_ENVS.join(' / ')} のときだけ使えます（受け取った値: ${keelEnv}）`,
        ),
      );
