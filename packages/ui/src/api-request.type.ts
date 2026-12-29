import type { ZodType, ZodTypeDef } from 'zod';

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

export type ApiRequestTarget<TPath extends string, TData> = {
  readonly path: TPath & StaticApiPath<TPath>;
  readonly query?: ApiQueryParams;
  readonly schema: ApiResponseSchema<TData>;
} & ApiPathParamsOption<TPath>;

export type ApiGetRequest<TPath extends string, TData> = ApiRequestTarget<TPath, TData> & {
  readonly method?: never;
  readonly body?: never;
};

export type ApiRequestContent<TData> = {
  readonly method: 'GET';
  readonly path: ApiPath;
  readonly params?: ApiPathParams;
  readonly query?: ApiQueryParams;
  readonly schema: ApiResponseSchema<TData>;
};
