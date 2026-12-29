import type { ResultAsync } from 'neverthrow';
import type { z } from 'zod';
import type { AuthContext } from './auth-context.type.ts';
import type { AppError } from './errors.type.ts';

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

export type RouteObjectSchemas = {
  readonly params: z.AnyZodObject | undefined;
  readonly query: z.AnyZodObject | undefined;
};

type OnlyRequestKeys<TRequest> = {
  readonly [K in Exclude<keyof TRequest, 'params' | 'query'>]: never;
};

export type KeelRouteInput<TRequest extends KeelRouteRequest> = z.output<
  z.ZodObject<TRequest, 'strict'>
>;

export type KeelJsonResponse = {
  readonly status: 200;
  readonly description: KeelRouteDescription;
  readonly schema: z.ZodTypeAny;
};

export type KeelEmptyResponse = {
  readonly status: 204;
  readonly description: KeelRouteDescription;
  readonly schema?: never;
};

export type KeelRouteResponse = KeelJsonResponse | KeelEmptyResponse;

export type KeelRouteResponseBody<TResponse extends KeelRouteResponse> =
  TResponse extends KeelJsonResponse ? z.output<TResponse['schema']> : void;

type PathParamName<TPath extends string> = TPath extends `${string}{${infer TName}}${infer TRest}`
  ? TName | PathParamName<TRest>
  : never;

type IsLiteralPath<TPath extends string> =
  Record<never, never> extends Record<TPath, unknown> ? false : true;

type ParamKey<TRequest> = TRequest extends {
  readonly params: infer TParams extends KeelRouteInputSchema;
}
  ? keyof z.output<TParams>
  : never;

type PathParamsMatch<TPath extends string, TRequest> =
  IsLiteralPath<TPath> extends false
    ? unknown
    : [PathParamName<TPath>, ParamKey<TRequest>] extends [ParamKey<TRequest>, PathParamName<TPath>]
      ? unknown
      : {
          readonly params: {
            readonly 'path の {名前} と params のキーを一致させてください': PathParamName<TPath>;
          };
        };

type RouteConfigBase<
  TRequest extends KeelRouteRequest,
  TResponse extends KeelRouteResponse,
  TPath extends KeelRoutePath,
> = {
  readonly method: 'get';
  readonly path: TPath;
  readonly request: TRequest & OnlyRequestKeys<TRequest> & PathParamsMatch<TPath, TRequest>;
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

export type RouteInvocation = {
  readonly auth: AuthContext | null;
  readonly params: Readonly<Record<KeelRouteQueryKey, unknown>>;
  readonly queries: Readonly<Record<KeelRouteQueryKey, readonly unknown[]>>;
};

export type JsonText = string;

export type RouteReply =
  | { readonly kind: 'json'; readonly status: KeelJsonResponse['status']; readonly body: JsonText }
  | { readonly kind: 'empty'; readonly status: KeelEmptyResponse['status'] };

export type RouteDefinition<TRole extends string> = {
  readonly method: 'get';
  readonly path: KeelRoutePath;
  readonly access: 'public' | KeelRouteAccess<TRole>;
  readonly request: RouteObjectSchemas;
  readonly response: KeelRouteResponse;
  readonly run: (invocation: RouteInvocation) => ResultAsync<RouteReply, AppError>;
};

export type KeelRoute<TRole extends string> = {
  readonly [KEEL_ROUTE]: RouteDefinition<TRole>;
};
