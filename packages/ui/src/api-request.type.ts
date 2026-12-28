import type { ResultAsync } from 'neverthrow';
import type { ZodType, ZodTypeDef } from 'zod';
import type { ApiError } from './api-error.type.ts';

export type ApiPath = `/api/${string}`;

type IsUnion<TValue, TAll = TValue> = TValue extends TAll
  ? [TAll] extends [TValue]
    ? false
    : true
  : never;

type IsStaticText<TText extends string> = [IsUnion<TText>] extends [false]
  ? Record<never, never> extends Readonly<Record<TText, true>>
    ? false
    : true
  : false;

type PathWithoutParams<TPath extends string> =
  TPath extends `${infer THead}{${string}}${infer TTail}`
    ? `${THead}${PathWithoutParams<TTail>}`
    : TPath;

type ReservedPathCharacter = '{' | '}' | '?' | '#';

type InvalidPathParamCharacter = ReservedPathCharacter | '/';

type HasInvalidPathParam<TPath extends string> =
  TPath extends `${string}{${infer TName}}${infer TTail}`
    ? TName extends '' | `${string}${InvalidPathParamCharacter}${string}`
      ? true
      : HasInvalidPathParam<TTail>
    : false;

export type StaticApiPath<TPath extends string> =
  IsStaticText<TPath> extends true
    ? HasInvalidPathParam<TPath> extends true
      ? never
      : PathWithoutParams<TPath> extends `${string}${ReservedPathCharacter}${string}`
        ? never
        : TPath
    : never;

export type ApiPathParamName<TPath extends string> =
  TPath extends `${string}{${infer TName}}${infer TTail}` ? TName | ApiPathParamName<TTail> : never;

export type ApiPathParamValue = string | number;

export type ApiPathParams = Readonly<Record<string, ApiPathParamValue>>;

export type ApiPathParamsOption<TPath extends string> = [ApiPathParamName<TPath>] extends [never]
  ? { readonly params?: never }
  : { readonly params: Readonly<Record<ApiPathParamName<TPath>, ApiPathParamValue>> };

export type ApiQueryValue = string | number | boolean;

export type ApiQueryParams = Readonly<
  Record<string, ApiQueryValue | readonly ApiQueryValue[] | undefined>
>;

export type ApiResponseSchema<TData> = ZodType<TData, ZodTypeDef, unknown>;

export type ApiResponseDeclaration = ApiResponseSchema<unknown> | 'noContent';

export type ApiResponseData<TResponse extends ApiResponseDeclaration> =
  TResponse extends ApiResponseSchema<infer TData> ? TData : undefined;

export type ApiResponseReader<TData> = (response: Response) => ResultAsync<TData, ApiError>;

export type ApiRequestTarget<TPath extends string, TResponse extends ApiResponseDeclaration> = {
  readonly path: TPath & StaticApiPath<TPath>;
  readonly query?: ApiQueryParams;
  readonly schema: TResponse;
} & ApiPathParamsOption<TPath>;

export type ApiGetRequest<
  TPath extends string,
  TResponse extends ApiResponseDeclaration,
> = ApiRequestTarget<TPath, TResponse> & {
  readonly method?: never;
  readonly body?: never;
};

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [name: string]: JsonValue | undefined };

export type NonDeleteApiMutationMethod = 'POST' | 'PUT' | 'PATCH';

export type ApiMutationMethod = NonDeleteApiMutationMethod | 'DELETE';

export type ApiMutationMethodOption<TMethod extends ApiMutationMethod> = {
  readonly method: TMethod;
  readonly body?: 'DELETE' extends TMethod ? never : JsonValue;
};

export type ApiMutationDefinition<
  TPath extends string,
  TResponse extends ApiResponseDeclaration,
  TMethod extends ApiMutationMethod,
> = ApiRequestTarget<TPath, TResponse> & ApiMutationMethodOption<TMethod>;

export type ApiRequestContent<
  TData,
  TMethod extends 'GET' | ApiMutationMethod = 'GET' | ApiMutationMethod,
> = {
  readonly method: TMethod;
  readonly path: ApiPath;
  readonly params?: ApiPathParams;
  readonly query?: ApiQueryParams;
  readonly body?: JsonValue;
  readonly read: ApiResponseReader<TData>;
};

export const API_MUTATION_REQUEST: unique symbol = Symbol('@keel/ui/api-mutation-request');

export type ApiMutationRequest<
  TData,
  TMethod extends ApiMutationMethod = NonDeleteApiMutationMethod,
> = {
  readonly [API_MUTATION_REQUEST]: ApiRequestContent<TData, TMethod>;
};

export type ApiMutationContent = string;
