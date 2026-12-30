import { err, errAsync, ok, okAsync, Result, ResultAsync } from 'neverthrow';
import { z } from 'zod';
import type { AuthContext } from './auth-context.type.ts';
import {
  fromZodError,
  newAbortedError,
  newInternalError,
  newInvalidArgumentError,
  newPermissionDeniedError,
  newUnauthenticatedError,
} from './errors.ts';
import type {
  AppError,
  InternalError,
  InvalidArgumentError,
  PermissionDeniedError,
  UnauthenticatedError,
} from './errors.type.ts';
import { hashIdempotencyPayload, parseIdempotencyKey } from './idempotency.ts';
import {
  type IdempotencyKeyInput,
  type IdempotencyLeaseInput,
  IdempotencyResponseBodySchema,
  IdempotencyScopeSchema,
  IdempotencyStatusCodeSchema,
} from './idempotency.type.ts';
import {
  type FreshRouteReply,
  KEEL_ROUTE,
  type KeelMutationRouteConfig,
  type KeelMutationRouteRequest,
  type KeelMutationRouteResponse,
  type KeelPublicRouteConfig,
  type KeelReadRouteConfig,
  type KeelRoute,
  type KeelRouteAccess,
  type KeelRouteInput,
  type KeelRouteInputSchema,
  type KeelRoutePath,
  type KeelRouteRequest,
  type KeelRouteResponse,
  type RouteDefinition,
  type RouteInvocation,
  type RouteMutation,
  type RouteObjectSchemas,
  type RouteReply,
} from './keel-route.type.ts';
import { listInputKinds } from './keel-route-schema.ts';
import { inheritContextClock } from './tx-context.ts';
import type { RwTxContext } from './tx-context.type.ts';
import { validateZodSchema } from './validate-zod-schema.ts';

const { ZodFirstPartyTypeKind: Kind } = z;

const ARRAY_KINDS: readonly string[] = [Kind.ZodArray, Kind.ZodTuple];

const declaresArray = (schema: unknown): boolean =>
  listInputKinds(schema).some((kind) => ARRAY_KINDS.includes(kind));

const unwrapReadonly = (schema: KeelRouteInputSchema | undefined): z.AnyZodObject | undefined =>
  schema !== undefined && 'unwrap' in schema ? schema.unwrap() : schema;

const newObjectSchemas = ({
  params,
  query,
  body,
}: KeelMutationRouteRequest): RouteObjectSchemas => ({
  params: unwrapReadonly(params),
  query: unwrapReadonly(query),
  body,
});

const listArrayQueryKeys = ({ query }: RouteObjectSchemas): ReadonlySet<string> =>
  new Set(
    Object.entries(query?.shape ?? {}).flatMap(([key, schema]) =>
      declaresArray(schema) ? [key] : [],
    ),
  );

const newQueryInput = (
  queries: RouteInvocation['queries'],
  arrayKeys: ReadonlySet<string>,
): Readonly<Record<string, unknown>> =>
  Object.fromEntries(
    Object.entries(queries).map(([key, values]) => [
      key,
      arrayKeys.has(key) || values.length > 1 ? values : values[0],
    ]),
  );

const serializeJson = (value: unknown): Result<string, InternalError> =>
  Result.fromThrowable((): string | undefined => JSON.stringify(value), newInternalError)().andThen(
    (text) =>
      text === undefined
        ? err(newInternalError(new TypeError('JSON に変換できない応答値です')))
        : ok(text),
  );

const newInputError = (error: z.ZodError): InvalidArgumentError =>
  fromZodError(
    new z.ZodError(error.issues.map((issue) => ({ ...issue, path: issue.path.slice(1) }))),
  );

const ForeignZodIssueSchema = z.object({
  path: z.array(z.union([z.string(), z.number()])),
  message: z.string(),
});

export const ForeignZodResultSchema = z.union([
  z.object({ success: z.literal(true), data: z.unknown() }),
  z.object({
    success: z.literal(false),
    error: z.object({ issues: z.array(ForeignZodIssueSchema) }),
  }),
]);

const ParsedBodySchema = ForeignZodResultSchema.transform((parsed, context): unknown => {
  if (parsed.success) {
    return parsed.data;
  }
  parsed.error.issues.forEach(({ path, message }) =>
    context.addIssue({ code: z.ZodIssueCode.custom, path, message }),
  );
  return z.NEVER;
});

const parseBody = (
  schema: z.ZodTypeAny | undefined,
  body: unknown,
): ResultAsync<{ readonly body?: z.input<typeof ParsedBodySchema> }, InternalError> =>
  schema === undefined
    ? okAsync({})
    : ResultAsync.fromPromise(schema.safeParseAsync(body), newInternalError)
        .andThen((result) =>
          validateZodSchema(ForeignZodResultSchema, result).mapErr(newInternalError),
        )
        .map((parsed) => ({ body: parsed }));

const newInputParser = <TRequest extends KeelMutationRouteRequest>(
  request: TRequest,
): ((
  source: Pick<RouteInvocation, 'params' | 'queries'> & { readonly body?: unknown },
) => ResultAsync<KeelRouteInput<TRequest>, InvalidArgumentError | InternalError>) => {
  const { params: paramsSchema, query: querySchema, body: bodySchema } = request;
  const inputSchema = z
    .object<TRequest>(
      bodySchema === undefined ? { ...request } : { ...request, body: ParsedBodySchema },
    )
    .strict();
  const arrayKeys = listArrayQueryKeys(newObjectSchemas(request));
  return ({ params, queries, body }) =>
    parseBody(bodySchema, body)
      .andThen((parsedBody) =>
        ResultAsync.fromPromise(
          inputSchema.safeParseAsync({
            ...(paramsSchema === undefined ? {} : { params }),
            ...(querySchema === undefined ? {} : { query: newQueryInput(queries, arrayKeys) }),
            ...parsedBody,
          }),
          newInternalError,
        ),
      )
      .andThen((parsed) => (parsed.success ? ok(parsed.data) : err(newInputError(parsed.error))));
};

const authorizeAs = <TRole extends string>(
  access: KeelRouteAccess<TRole>,
  auth: AuthContext | null,
): Result<AuthContext<TRole>, UnauthenticatedError | PermissionDeniedError> => {
  if (auth === null) {
    return err(newUnauthenticatedError('認証が必要です'));
  }
  const role = access.find((allowed) => allowed === auth.role);
  if (role === undefined) {
    return err(newPermissionDeniedError());
  }
  const narrowed: AuthContext<TRole> = { tenantId: auth.tenantId, userId: auth.userId, role };
  inheritContextClock({ from: auth, to: narrowed });
  return ok(narrowed);
};

const encodeReply = (
  response: KeelMutationRouteResponse,
  body: unknown,
): ResultAsync<FreshRouteReply, InternalError> =>
  response.status === 204
    ? okAsync({ kind: 'empty', status: response.status })
    : ResultAsync.fromPromise(response.schema.safeParseAsync(body), newInternalError).andThen(
        (parsed): Result<FreshRouteReply, InternalError> =>
          parsed.success
            ? serializeJson(parsed.data).map((json) => ({
                kind: 'json',
                status: response.status,
                body: json,
              }))
            : err(newInternalError(parsed.error)),
      );

const keelDefinitions = new WeakSet<object>();

export const isKeelDefinition = (definition: object): boolean => keelDefinitions.has(definition);

const freezeAccess = <TRole extends string>(
  access: KeelRouteAccess<TRole>,
): KeelRouteAccess<TRole> => {
  const [first, ...rest] = access;
  const copied: KeelRouteAccess<TRole> = [first, ...rest];
  return Object.freeze(copied);
};

const freezeResponse = (response: KeelMutationRouteResponse): KeelMutationRouteResponse =>
  Object.freeze({ ...response });

const newKeelRoute = <TRole extends string>(
  definition: RouteDefinition<TRole>,
): KeelRoute<TRole> => {
  const frozen = Object.freeze({ ...definition, request: Object.freeze(definition.request) });
  keelDefinitions.add(frozen);
  return Object.freeze({ [KEEL_ROUTE]: frozen });
};

export const keelPublicRoute = <
  TRequest extends KeelRouteRequest,
  TResponse extends KeelRouteResponse,
  const TPath extends KeelRoutePath,
>(
  config: KeelPublicRouteConfig<TRequest, TResponse, TPath>,
): KeelRoute<never> => {
  const { handler } = config;
  const parseInput = newInputParser<TRequest>(config.request);
  const response = freezeResponse(config.response);
  return newKeelRoute({
    method: config.method,
    path: config.path,
    access: 'public',
    request: newObjectSchemas(config.request),
    response,
    run: (invocation): ResultAsync<RouteReply, AppError> =>
      parseInput(invocation)
        .andThen((input) => handler({ input }))
        .andThen((body) => encodeReply(response, body)),
  });
};

export const keelRoute = <
  const TRole extends string,
  TRequest extends KeelRouteRequest,
  TResponse extends KeelRouteResponse,
  const TPath extends KeelRoutePath,
>(
  config: KeelReadRouteConfig<TRole, TRequest, TResponse, TPath>,
): KeelRoute<TRole> => {
  const { handler } = config;
  const parseInput = newInputParser<TRequest>(config.request);
  const access = freezeAccess(config.access);
  const response = freezeResponse(config.response);
  return newKeelRoute({
    method: config.method,
    path: config.path,
    access,
    request: newObjectSchemas(config.request),
    response,
    run: (invocation): ResultAsync<RouteReply, AppError> =>
      authorizeAs(access, invocation.auth)
        .asyncAndThen((ctx) => parseInput(invocation).andThen((input) => handler({ ctx, input })))
        .andThen((body) => encodeReply(response, body)),
  });
};

const JSON_MEDIA_TYPE_PATTERN = /^application\/(?:[\w!#$&^.+-]+\+)?json\s*(?:;|$)/i;

const decodeUtf8 = Result.fromThrowable(
  (bytes: Uint8Array): string => new TextDecoder('utf-8', { fatal: true }).decode(bytes),
  () => newInvalidArgumentError('JSON 形式が不正です'),
);

export const parseJsonText = Result.fromThrowable(
  (text: string): unknown => JSON.parse(text),
  () => newInvalidArgumentError('JSON 形式が不正です'),
);

const parseJsonBody = (
  contentType: RouteMutation['contentType'],
  bytes: Uint8Array,
): Result<unknown, InvalidArgumentError> =>
  contentType === undefined || !JSON_MEDIA_TYPE_PATTERN.test(contentType.trim())
    ? err(newInvalidArgumentError('Content-Type には application/json を指定してください'))
    : decodeUtf8(bytes).andThen((text) =>
        text.trim() === ''
          ? err(newInvalidArgumentError('リクエスト本文が空です'))
          : parseJsonText(text),
      );

const newMutationKeyInput = (
  { method, path, search }: RouteMutation,
  {
    tenantId,
    key,
    bodyBytes,
  }: Pick<IdempotencyKeyInput, 'tenantId' | 'key'> & {
    readonly bodyBytes: Uint8Array;
  },
): Result<IdempotencyKeyInput, InvalidArgumentError> =>
  validateZodSchema(IdempotencyScopeSchema, `${method.toUpperCase()}:${path}`).map((scope) => ({
    tenantId,
    scope,
    key,
    requestHash: hashIdempotencyPayload({ method, path: `${path}${search}`, bodyBytes }),
  }));

const releaseClaim = (
  { idempotencyStore, reportInternalError }: RouteMutation,
  claim: IdempotencyLeaseInput,
): ResultAsync<void, never> =>
  idempotencyStore
    .release(claim)
    .map(() => undefined)
    .orElse((error) => {
      reportInternalError(error.kind === 'Internal' ? error : newInternalError(error));
      return okAsync(undefined);
    });

const completeClaim = (
  { idempotencyStore }: RouteMutation,
  {
    tx,
    claim,
    reply,
  }: {
    readonly tx: RwTxContext;
    readonly claim: IdempotencyLeaseInput;
    readonly reply: FreshRouteReply;
  },
): ResultAsync<RouteReply, AppError> =>
  Result.combine([
    validateZodSchema(IdempotencyStatusCodeSchema, reply.status),
    validateZodSchema(IdempotencyResponseBodySchema, reply.kind === 'empty' ? '' : reply.body),
  ])
    .mapErr(newInternalError)
    .asyncAndThen(([status, body]) => idempotencyStore.completeInTx(tx, { ...claim, status, body }))
    .andThen(
      (outcome): Result<RouteReply, AppError> =>
        outcome.kind === 'settled'
          ? ok(reply)
          : err(
              newAbortedError(
                '同じリクエストの処理が別の再試行に引き継がれました。しばらくしてから再度お試しください',
              ),
            ),
    );

const runOnce = (
  mutation: RouteMutation,
  keyInput: IdempotencyKeyInput,
  execute: (claim: IdempotencyLeaseInput) => ResultAsync<RouteReply, AppError>,
): ResultAsync<RouteReply, AppError> =>
  mutation.idempotencyStore
    .acquire(keyInput)
    .andThen((outcome): ResultAsync<RouteReply, AppError> => {
      switch (outcome.kind) {
        case 'acquired':
          return execute(outcome.claim).orElse((error) =>
            releaseClaim(mutation, outcome.claim).andThen(() => errAsync(error)),
          );
        case 'replay':
          return okAsync(outcome);
        case 'conflict':
          return errAsync(
            newInvalidArgumentError('同じ Idempotency-Key に異なるリクエスト内容は指定できません'),
          );
        case 'inProgress':
          return errAsync(
            newAbortedError('同じリクエストが処理中です。しばらくしてから再度お試しください'),
          );
      }
    });

const requireMutation = (
  mutation: RouteMutation | undefined,
): Result<RouteMutation, InternalError> =>
  mutation === undefined
    ? err(
        newInternalError(
          new Error('keelMutationRoute は createKeelApp の routes に渡してください'),
        ),
      )
    : ok(mutation);

export const keelMutationRoute = <
  const TRole extends string,
  TRequest extends KeelMutationRouteRequest,
  TResponse extends KeelMutationRouteResponse,
  const TPath extends KeelRoutePath,
>(
  config: KeelMutationRouteConfig<TRole, TRequest, TResponse, TPath>,
): KeelRoute<TRole> => {
  const { handler } = config;
  const parseInput = newInputParser<TRequest>(config.request);
  const access = freezeAccess(config.access);
  const request = newObjectSchemas(config.request);
  const response = freezeResponse(config.response);

  const parseRequest = (
    invocation: RouteInvocation,
    { idempotencyKey, contentType, readBody }: RouteMutation,
  ) =>
    parseIdempotencyKey(idempotencyKey).asyncAndThen((key) =>
      readBody().andThen((bodyBytes) =>
        (request.body === undefined ? ok(undefined) : parseJsonBody(contentType, bodyBytes))
          .asyncAndThen((body) => parseInput({ ...invocation, body }))
          .map((input) => ({ input, key, bodyBytes })),
      ),
    );

  return newKeelRoute({
    method: config.method,
    path: config.path,
    access,
    request,
    response,
    run: (invocation, maybeMutation): ResultAsync<RouteReply, AppError> =>
      authorizeAs(access, invocation.auth).asyncAndThen((ctx) =>
        requireMutation(maybeMutation).asyncAndThen((mutation) =>
          parseRequest(invocation, mutation).andThen(({ input, key, bodyBytes }) =>
            newMutationKeyInput(mutation, {
              tenantId: ctx.tenantId,
              key,
              bodyBytes,
            }).asyncAndThen((keyInput) =>
              runOnce(mutation, keyInput, (claim) =>
                mutation.db.readWriteTransaction(ctx, (tx) =>
                  handler({ tx, input })
                    .andThen((body) => encodeReply(response, body))
                    .andThen((reply) => completeClaim(mutation, { tx, claim, reply })),
                ),
              ),
            ),
          ),
        ),
      ),
  });
};
