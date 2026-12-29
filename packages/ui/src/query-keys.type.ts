export const QUERY_PARAMS_BRAND: unique symbol = Symbol('@keel/ui/query-params');

export type QueryParams<TParams extends readonly unknown[]> = {
  readonly kind: 'QueryParams';
  readonly [QUERY_PARAMS_BRAND]: { readonly params?: TParams };
};

export type QueryKeyScopes = Readonly<Record<string, QueryParams<readonly unknown[]>>> & {
  readonly all?: never;
  readonly ''?: never;
};

export type StaticQueryKeyName<TName extends string> = string extends TName
  ? never
  : '' extends TName
    ? never
    : TName;

export type ValidQueryKeyScopes<TScopes extends QueryKeyScopes> = {
  readonly [TScope in keyof TScopes]-?: TScope extends string
    ? StaticQueryKeyName<TScope> extends never
      ? never
      : 'all' extends TScope
        ? never
        : TScopes[TScope] extends QueryParams<readonly unknown[]>
          ? TScopes[TScope]
          : never
    : never;
};

export type QueryKeyScope<
  TFeature extends string,
  TScope extends string,
  TParams extends readonly unknown[],
> = {
  readonly all: readonly [TFeature, TScope];
  readonly key: (...params: TParams) => readonly [TFeature, TScope, ...TParams];
};

export type QueryKeys<TFeature extends string, TScopes extends QueryKeyScopes> = {
  readonly all: readonly [TFeature];
} & {
  readonly [TScope in Exclude<
    keyof TScopes & string,
    'all' | ''
  >]: TScopes[TScope] extends QueryParams<infer TParams>
    ? QueryKeyScope<TFeature, TScope, TParams>
    : never;
};
