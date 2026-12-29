import { err, ok, okAsync, Result, ResultAsync } from 'neverthrow';
import { z } from 'zod';
import type { AuthContext } from './auth-context.type.ts';
import {
  fromZodError,
  newInternalError,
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
import {
  KEEL_ROUTE,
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
  type RouteObjectSchemas,
  type RouteReply,
} from './keel-route.type.ts';
import { listInputKinds } from './keel-route-schema.ts';

const { ZodFirstPartyTypeKind: Kind } = z;

const ARRAY_KINDS: readonly string[] = [Kind.ZodArray, Kind.ZodTuple];

const declaresArray = (schema: unknown): boolean =>
  listInputKinds(schema).some((kind) => ARRAY_KINDS.includes(kind));

const unwrapReadonly = (schema: KeelRouteInputSchema | undefined): z.AnyZodObject | undefined =>
  schema !== undefined && 'unwrap' in schema ? schema.unwrap() : schema;

const newObjectSchemas = ({ params, query }: KeelRouteRequest): RouteObjectSchemas => ({
  params: unwrapReadonly(params),
  query: unwrapReadonly(query),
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

const newInputParser = <TRequest extends KeelRouteRequest>(
  request: TRequest,
): ((
  invocation: RouteInvocation,
) => ResultAsync<KeelRouteInput<TRequest>, InvalidArgumentError | InternalError>) => {
  const inputSchema = z.object(request).strict();
  const arrayKeys = listArrayQueryKeys(newObjectSchemas(request));
  return ({ params, queries }) =>
    ResultAsync.fromPromise(
      inputSchema.safeParseAsync({
        ...(request.params === undefined ? {} : { params }),
        ...(request.query === undefined ? {} : { query: newQueryInput(queries, arrayKeys) }),
      }),
      newInternalError,
    ).andThen((parsed) => (parsed.success ? ok(parsed.data) : err(newInputError(parsed.error))));
};

const authorizeAs = <TRole extends string>(
  access: KeelRouteAccess<TRole>,
  auth: AuthContext | null,
): Result<AuthContext<TRole>, UnauthenticatedError | PermissionDeniedError> => {
  if (auth === null) {
    return err(newUnauthenticatedError('認証が必要です'));
  }
  const role = access.find((allowed) => allowed === auth.role);
  return role === undefined
    ? err(newPermissionDeniedError())
    : ok({ tenantId: auth.tenantId, userId: auth.userId, role });
};

const encodeReply = (
  response: KeelRouteResponse,
  body: unknown,
): ResultAsync<RouteReply, InternalError> =>
  response.status === 204
    ? okAsync({ kind: 'empty', status: response.status })
    : ResultAsync.fromPromise(response.schema.safeParseAsync(body), newInternalError).andThen(
        (parsed): Result<RouteReply, InternalError> =>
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

const freezeResponse = (response: KeelRouteResponse): KeelRouteResponse =>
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
        .andThen((input) => config.handler({ input }))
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
        .asyncAndThen((ctx) =>
          parseInput(invocation).andThen((input) => config.handler({ ctx, input })),
        )
        .andThen((body) => encodeReply(response, body)),
  });
};
