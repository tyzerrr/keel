import type { Query, QueryClient } from '@tanstack/react-query';
import type { ApiError } from './api-error.type.ts';
import type { AffectedQueries, AffectedQuery } from './use-app-mutation.type.ts';

const findQueries = (
  queryClient: QueryClient,
  targets: readonly AffectedQuery[],
): ReadonlySet<Query> =>
  new Set(targets.flatMap(({ queryKey }) => queryClient.getQueryCache().findAll({ queryKey })));

const removeOnceUnobserved = (queryClient: QueryClient, query: Query): void => {
  const queryCache = queryClient.getQueryCache();
  if (query.getObserversCount() === 0) {
    queryCache.remove(query);
    return;
  }
  const unsubscribe = queryCache.subscribe((event) => {
    if (event.query !== query) {
      return;
    }
    if (event.type === 'removed') {
      unsubscribe();
      return;
    }
    if (event.type === 'observerRemoved' && query.getObserversCount() === 0) {
      queryCache.remove(query);
    }
  });
};

export const settleAffectedQueries = (
  queryClient: QueryClient,
  { invalidate, remove = [] }: AffectedQueries,
): void => {
  const removed = findQueries(queryClient, remove);
  const invalidated = findQueries(queryClient, invalidate);
  for (const query of removed) {
    removeOnceUnobserved(queryClient, query);
  }
  void queryClient.invalidateQueries({
    predicate: (query) => invalidated.has(query) && !removed.has(query),
  });
};

export const isConflictError = (error: ApiError): boolean =>
  error.kind === 'ApiError' && error.code === 'ABORTED';

export const refreshAffectedQueries = (
  queryClient: QueryClient,
  { invalidate, remove = [] }: AffectedQueries,
): void => {
  const affected = findQueries(queryClient, [...invalidate, ...remove]);
  void queryClient.invalidateQueries({ predicate: (query) => affected.has(query) });
};
