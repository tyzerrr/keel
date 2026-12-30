import type { ResultAsync } from 'neverthrow';
import type { z } from 'zod';
import type { AuthContext } from './auth-context.type.ts';
import type { AppError, InternalError, InvalidArgumentError } from './errors.type.ts';
import type { IdempotencyStatusCode, IdempotencyStore } from './idempotency.type.ts';
import type { RecordIdZodSchema } from './record-id.type.ts';
import type { KeelDatabase, RwTxContext } from './tx-context.type.ts';

export const KEEL_ROUTE: unique symbol = Symbol('@keel/runtime/route');

export type KeelRoutePath = `/${string}`;

export type KeelRouteDescription = string;

export type KeelRouteQueryKey = string;

export type KeelRouteAccess<TRole extends string> = readonly [TRole, ...TRole[]];

export type KeelRouteInputSchema = z.AnyZodObject | z.ZodReadonly<z.AnyZodObject>;

export type KeelRouteRequest = z.ZodRawShape & {
  readonly params?: KeelRouteInputSchema;
  readonly query?: KeelRouteInputSchema;
};

export type KeelMutationRouteRequest = KeelRouteRequest & {
  readonly body?: z.ZodTypeAny;
};

export type RouteObjectSchemas = {
  readonly params: z.AnyZodObject | undefined;
  readonly query: z.AnyZodObject | undefined;
  readonly body?: z.ZodTypeAny | undefined;
};

type OnlyRequestKeys<TRequest, TKey extends string> = {
  readonly [K in Exclude<keyof TRequest, TKey>]: never;
};

export type KeelRouteInput<TRequest extends KeelRouteRequest> = z.output<
  z.ZodObject<TRequest, 'strict'>
>;

export type KeelMutationRouteInput<TRequest extends KeelMutationRouteRequest> =
  KeelRouteInput<TRequest>;

export type KeelMutationJsonResponse = {
  readonly status: 200 | 201;
  readonly description: KeelRouteDescription;
  readonly schema: z.ZodTypeAny;
};

export type KeelJsonResponse = KeelMutationJsonResponse & { readonly status: 200 };

export type KeelEmptyResponse = {
  readonly status: 204;
  readonly description: KeelRouteDescription;
  readonly schema?: never;
};

export type KeelRouteResponse = KeelJsonResponse | KeelEmptyResponse;

export type KeelMutationRouteResponse = KeelMutationJsonResponse | KeelEmptyResponse;

export type KeelRouteResponseBody<TResponse extends KeelMutationRouteResponse> =
  TResponse extends KeelMutationJsonResponse ? z.output<TResponse['schema']> : void;

type IsLiteralSinglePath<TPath extends string> =
  Record<never, never> extends Record<TPath, unknown> ? false : true;

type PathSegment<TPath extends string> = TPath extends `${infer THead}/${infer TTail}`
  ? THead | PathSegment<TTail>
  : TPath;

type InvalidPathParamCharacter = '{' | '}' | '?' | '#';

type IsValidParamSegment<TSegment extends string> = TSegment extends `{${infer TName}}`
  ? TName extends '' | `${string}${InvalidPathParamCharacter}${string}`
    ? false
    : true
  : TSegment extends `${string}${'{' | '}'}${string}`
    ? false
    : true;

type HasValidPathSegments<TPath extends string> = [
  TPath extends string
    ? IsLiteralSinglePath<TPath> extends false
      ? true
      : false extends IsValidParamSegment<PathSegment<TPath>>
        ? false
        : true
    : never,
] extends [true]
  ? true
  : false;

type ValidRoutePath<TPath extends string> =
  HasValidPathSegments<TPath> extends true
    ? unknown
    : { readonly error: 'path の {名前} は /{名前} 形式のセグメントで書いてください' };

type PathParamName<TPath extends string> =
  PathSegment<TPath> extends infer TSegment
    ? TSegment extends `{${infer TName}}`
      ? TName
      : never
    : never;

type ParamsMatch<TName extends string, TParams> = TParams extends KeelRouteInputSchema
  ? [TName, keyof z.output<TParams>] extends [keyof z.output<TParams>, TName]
    ? true
    : false
  : false;

type RequestMatch<TName extends string, TRequest> = TRequest extends {
  readonly params: infer TParams;
}
  ? ParamsMatch<TName, TParams>
  : 'params' extends keyof TRequest
    ? false
    : [TName] extends [never]
      ? true
      : false;

type SinglePathAndRequestMatch<TPath extends string, TRequest> = TPath extends string
  ? IsLiteralSinglePath<TPath> extends false
    ? true
    : RequestMatch<PathParamName<TPath>, TRequest>
  : never;

type PathParamsMatch<TPath extends string, TRequest> =
  HasValidPathSegments<TPath> extends false
    ? unknown
    : [SinglePathAndRequestMatch<TPath, TRequest>] extends [true]
      ? unknown
      : {
          readonly params: {
            readonly 'path の {名前} と params のキーを一致させてください': PathParamName<TPath>;
          };
        };

type InnerQuerySchema<TSchema> =
  TSchema extends z.ZodOptional<infer TInner>
    ? TInner
    : TSchema extends z.ZodNullable<infer TInner>
      ? TInner
      : TSchema extends z.ZodDefault<infer TInner>
        ? TInner
        : TSchema extends z.ZodCatch<infer TInner>
          ? TInner
          : TSchema extends z.ZodReadonly<infer TInner>
            ? TInner
            : TSchema extends z.ZodBranded<infer TInner, infer _TBrand>
              ? TInner
              : TSchema extends z.ZodEffects<infer TInner, infer _TOutput, infer _TInput>
                ? TInner
                : TSchema extends z.ZodPipeline<infer TInput, infer _TOutput>
                  ? TInput
                  : TSchema extends z.ZodUnion<infer TOptions>
                    ? TOptions[number]
                    : never;

type IsAny<T> = 0 extends 1 & T ? true : false;

type HasUnknownDefinition<TSchema> =
  IsAny<TSchema> extends true
    ? true
    : TSchema extends { readonly _def: infer TDef }
      ? IsAny<TDef>
      : true;

type HidesArray<TSchema> = TSchema extends unknown
  ? true extends HasUnknownDefinition<TSchema>
    ? never
    : TSchema extends z.ZodLazy<z.ZodTypeAny> | z.ZodIntersection<z.ZodTypeAny, z.ZodTypeAny>
      ? true
      : [InnerQuerySchema<TSchema>] extends [never]
        ? never
        : HidesArray<InnerQuerySchema<TSchema>>
  : never;

type InputShape<TRequest, TKey extends 'params' | 'query'> = TRequest extends {
  readonly [K in TKey]?: infer TInput;
}
  ? TInput extends z.ZodReadonly<infer TObject extends z.AnyZodObject>
    ? TObject['shape']
    : TInput extends z.AnyZodObject
      ? TInput['shape']
      : never
  : never;

type UncheckedParamKey<TShape> =
  IsAny<TShape> extends true
    ? never
    : TShape extends unknown
      ? {
          [K in keyof TShape]: true extends HasUnknownDefinition<TShape[K]>
            ? never
            : TShape[K] extends RecordIdZodSchema<infer _TName> | z.ZodEnum<infer _TValues>
              ? never
              : K;
        }[keyof TShape]
      : never;

type PathParamsChecked<TRequest> = [UncheckedParamKey<InputShape<TRequest, 'params'>>] extends [
  never,
]
  ? unknown
  : {
      readonly params: {
        readonly 'パスパラメータは newRecordIdSchema(テーブル名) か z.enum で検証してください': UncheckedParamKey<
          InputShape<TRequest, 'params'>
        >;
      };
    };

type HiddenArrayKey<TShape> =
  IsAny<TShape> extends true
    ? never
    : TShape extends unknown
      ? {
          [K in keyof TShape]: [HidesArray<TShape[K]>] extends [never] ? never : K;
        }[keyof TShape]
      : never;

type QueryArraysVisible<TRequest> = [HiddenArrayKey<InputShape<TRequest, 'query'>>] extends [never]
  ? unknown
  : {
      readonly query: {
        readonly 'z.lazy と z.intersection は query に使えません': HiddenArrayKey<
          InputShape<TRequest, 'query'>
        >;
      };
    };

export type KeelMutationMethod = 'post' | 'put' | 'patch' | 'delete';

type RouteConfigBase<
  TRequest extends KeelRouteRequest,
  TResponse extends KeelMutationRouteResponse,
  TPath extends KeelRoutePath,
  TMethod extends 'get' | KeelMutationMethod = 'get',
  TRequestKey extends string = 'params' | 'query',
> = { readonly path: ValidRoutePath<TPath> } & {
  readonly method: TMethod;
  readonly path: TPath;
  readonly request: TRequest &
    OnlyRequestKeys<TRequest, TRequestKey> &
    PathParamsMatch<TPath, TRequest> &
    PathParamsChecked<TRequest> &
    QueryArraysVisible<TRequest>;
  readonly response: TResponse;
};

export type KeelPublicRouteConfig<
  TRequest extends KeelRouteRequest,
  TResponse extends KeelRouteResponse,
  TPath extends KeelRoutePath = KeelRoutePath,
> = RouteConfigBase<TRequest, TResponse, TPath> & {
  readonly handler: (args: {
    readonly input: KeelRouteInput<TRequest>;
  }) => ResultAsync<KeelRouteResponseBody<TResponse>, AppError>;
};

export type KeelReadRouteConfig<
  TRole extends string,
  TRequest extends KeelRouteRequest,
  TResponse extends KeelRouteResponse,
  TPath extends KeelRoutePath = KeelRoutePath,
> = RouteConfigBase<TRequest, TResponse, TPath> & {
  readonly access: KeelRouteAccess<TRole>;
  readonly handler: (args: {
    readonly ctx: AuthContext<TRole>;
    readonly input: KeelRouteInput<TRequest>;
  }) => ResultAsync<KeelRouteResponseBody<TResponse>, AppError>;
};

export type KeelMutationRouteConfig<
  TRole extends string,
  TRequest extends KeelMutationRouteRequest,
  TResponse extends KeelMutationRouteResponse,
  TPath extends KeelRoutePath = KeelRoutePath,
> = RouteConfigBase<TRequest, TResponse, TPath, KeelMutationMethod, 'params' | 'query' | 'body'> & {
  readonly access: KeelRouteAccess<TRole>;
  readonly handler: (args: {
    readonly tx: RwTxContext<TRole>;
    readonly input: KeelMutationRouteInput<TRequest>;
  }) => ResultAsync<KeelRouteResponseBody<TResponse>, AppError>;
};

export type RouteInvocation = {
  readonly auth: AuthContext | null;
  readonly params: Readonly<Record<KeelRouteQueryKey, unknown>>;
  readonly queries: Readonly<Record<KeelRouteQueryKey, readonly unknown[]>>;
};

export type RouteHeaderValue = string;

export type RouteRequestTarget = string;

export type RouteMutation = {
  readonly db: KeelDatabase;
  readonly idempotencyStore: IdempotencyStore;
  readonly reportInternalError: (error: InternalError) => void;
  readonly method: RegisteredMethod;
  readonly path: RegisteredPath;
  readonly search: RouteRequestTarget;
  readonly idempotencyKey: RouteHeaderValue | undefined;
  readonly contentType: RouteHeaderValue | undefined;
  readonly readBody: () => ResultAsync<Uint8Array, InvalidArgumentError>;
};

export type JsonText = string;

export type FreshRouteReply =
  | {
      readonly kind: 'json';
      readonly status: KeelMutationJsonResponse['status'];
      readonly body: JsonText;
    }
  | { readonly kind: 'empty'; readonly status: KeelEmptyResponse['status'] };

export type RouteReply =
  | FreshRouteReply
  | {
      readonly kind: 'replay';
      readonly status: IdempotencyStatusCode;
      readonly body: JsonText;
    };

export type RouteDefinition<TRole extends string> = {
  readonly method: 'get' | KeelMutationMethod;
  readonly path: KeelRoutePath;
  readonly access: 'public' | KeelRouteAccess<TRole>;
  readonly request: RouteObjectSchemas;
  readonly response: KeelMutationRouteResponse;
  readonly run: (
    invocation: RouteInvocation,
    mutation?: RouteMutation,
  ) => ResultAsync<RouteReply, AppError>;
};

export type KeelRoute<TRole extends string> = {
  readonly [KEEL_ROUTE]: RouteDefinition<TRole>;
};

export type RegisteredMethod = string;

export type RegisteredPath = string;

export type RegisteredRoute = {
  readonly method: RegisteredMethod;
  readonly path: RegisteredPath;
  readonly definition: Pick<RouteDefinition<never>, 'request' | 'response'> | undefined;
};

export type RouteLabel = `${RegisteredMethod} ${RegisteredPath}`;

export type RouteProblem = string;

export type RouteRemedy = string;

export type RouteIssue = {
  readonly route: RouteLabel;
  readonly problem: RouteProblem;
  readonly remedy: RouteRemedy;
};

export type RouteFinding = Pick<RouteIssue, 'problem' | 'remedy'>;
