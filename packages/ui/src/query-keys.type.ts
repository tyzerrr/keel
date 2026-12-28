export type QueryParams<TParams extends readonly unknown[]> = {
  readonly kind: 'QueryParams';
  readonly params?: TParams;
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

export type QueryKeyScope<TFeature extends string, TScope, TParams extends readonly unknown[]> = {
  readonly all: readonly [TFeature, TScope];
  readonly key: (...params: TParams) => readonly [TFeature, TScope, ...TParams];
};

export type QueryKeys<TFeature extends string, TScopes extends QueryKeyScopes> = {
  readonly all: readonly [TFeature];
} & {
  readonly [TScope in Exclude<keyof TScopes, 'all' | ''>]: TScopes[TScope] extends QueryParams<
    infer TParams
  >
    ? QueryKeyScope<TFeature, TScope, TParams>
    : never;
};
