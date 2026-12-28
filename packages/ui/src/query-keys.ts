import type {
  QueryKeyScopes,
  QueryKeys,
  QueryParams,
  StaticQueryKeyName,
} from './query-keys.type.ts';

export const queryParams = <TParams extends readonly unknown[]>(): QueryParams<TParams> => ({
  kind: 'QueryParams',
});

export function defineQueryKeys<
  const TFeature extends string,
  const TScopes extends QueryKeyScopes,
>(feature: TFeature & StaticQueryKeyName<TFeature>, scopes: TScopes): QueryKeys<TFeature, TScopes>;
export function defineQueryKeys(feature: string, scopes: QueryKeyScopes): object {
  return {
    ...Object.fromEntries(
      Object.keys(scopes).map((scope) => [
        scope,
        {
          all: [feature, scope],
          key: (...params: readonly unknown[]) => [feature, scope, ...params],
        },
      ]),
    ),
    all: [feature],
  };
}
