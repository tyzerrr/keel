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
  type RouteInvocation,
  type RouteObjectSchemas,
  type RouteReply,
} from './keel-route.type.ts';

const { ZodFirstPartyTypeKind: Kind } = z;

const ArraySchemaDefSchema = z.object({
  typeName: z.enum([Kind.ZodArray, Kind.ZodTuple]),
});

const WrapperSchemaDefSchema = z.union([
  z
    .object({
      typeName: z.enum([
        Kind.ZodOptional,
        Kind.ZodNullable,
        Kind.ZodDefault,
        Kind.ZodCatch,
        Kind.ZodReadonly,
      ]),
      innerType: z.unknown(),
    })
    .transform((def) => [def.innerType]),
  z
    .object({ typeName: z.literal(Kind.ZodEffects), schema: z.unknown() })
    .transform((def) => [def.schema]),
  z
    .object({ typeName: z.literal(Kind.ZodBranded), type: z.unknown() })
    .transform((def) => [def.type]),
  z.object({ typeName: z.literal(Kind.ZodPipeline), in: z.unknown() }).transform((def) => [def.in]),
  z
    .object({ typeName: z.literal(Kind.ZodUnion), options: z.array(z.unknown()) })
    .transform((def) => def.options),
]);

const SchemaWithDefSchema = z.object({ _def: z.unknown() });

const declaresArray = (schema: unknown): boolean => {
  const holder = SchemaWithDefSchema.safeParse(schema);
  if (!holder.success) {
    return false;
  }
  const { _def: def } = holder.data;
  if (ArraySchemaDefSchema.safeParse(def).success) {
    return true;
  }
  const wrapped = WrapperSchemaDefSchema.safeParse(def);
  return wrapped.success && wrapped.data.some(declaresArray);
};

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

export const keelPublicRoute = <
  TRequest extends KeelRouteRequest,
  TResponse extends KeelRouteResponse,
  const TPath extends KeelRoutePath,
>(
  config: KeelPublicRouteConfig<TRequest, TResponse, TPath>,
): KeelRoute<never> => {
  const parseInput = newInputParser<TRequest>(config.request);
  return {
    [KEEL_ROUTE]: {
      method: config.method,
      path: config.path,
      access: 'public',
      request: newObjectSchemas(config.request),
      response: config.response,
      run: (invocation): ResultAsync<RouteReply, AppError> =>
        parseInput(invocation)
          .andThen((input) => config.handler({ input }))
          .andThen((body) => encodeReply(config.response, body)),
    },
  };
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
  return {
    [KEEL_ROUTE]: {
      method: config.method,
      path: config.path,
      access: config.access,
      request: newObjectSchemas(config.request),
      response: config.response,
      run: (invocation): ResultAsync<RouteReply, AppError> =>
        authorizeAs(config.access, invocation.auth)
          .asyncAndThen((ctx) =>
            parseInput(invocation).andThen((input) => config.handler({ ctx, input })),
          )
          .andThen((body) => encodeReply(config.response, body)),
    },
  };
};
