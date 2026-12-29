import {
  QUERY_PARAMS_BRAND,
  type QueryKeyScopes,
  type QueryKeys,
  type QueryParams,
  type StaticQueryKeyName,
  type ValidQueryKeyScopes,
} from './query-keys.type.ts';

export const queryParams = <TParams extends readonly unknown[] = never>(
  ..._missingTypeArgument: [TParams] extends [never] ? readonly [never] : readonly []
): QueryParams<TParams> => ({
  kind: 'QueryParams',
  [QUERY_PARAMS_BRAND]: {},
});

export function defineQueryKeys<
  const TFeature extends string,
  const TScopes extends QueryKeyScopes,
>(
  feature: TFeature & StaticQueryKeyName<TFeature>,
  scopes: TScopes & ValidQueryKeyScopes<TScopes>,
): QueryKeys<TFeature, TScopes>;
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
