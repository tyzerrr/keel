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

const reinvalidateOnceSettled = (queryClient: QueryClient, query: Query): void => {
  const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
    if (event.query !== query) {
      return;
    }
    if (event.type === 'removed') {
      unsubscribe();
      return;
    }
    if (event.type !== 'updated' || event.action.type === 'invalidate') {
      return;
    }
    const isIdle = query.state.fetchStatus === 'idle';
    const isSettled =
      event.action.type === 'error' || (event.action.type === 'success' && !event.action.manual);
    if (isIdle || isSettled) {
      unsubscribe();
    }
    if (isIdle) {
      void queryClient.invalidateQueries({ predicate: (candidate) => candidate === query });
    }
  });
};

const invalidateMatchedQueries = (queryClient: QueryClient, targets: ReadonlySet<Query>): void => {
  for (const query of targets) {
    const isFetching = query.state.fetchStatus !== 'idle';
    const isRefetched = query.isActive() && !query.isStatic();
    if (isFetching && !isRefetched) {
      reinvalidateOnceSettled(queryClient, query);
    }
    if (isFetching && isRefetched && query.state.data === undefined) {
      void query.cancel({ silent: true });
    }
  }
  void queryClient.invalidateQueries({ predicate: (query) => targets.has(query) });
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
  invalidateMatchedQueries(
    queryClient,
    new Set([...invalidated].filter((query) => !removed.has(query))),
  );
};

export const isConflictError = (error: ApiError): boolean =>
  error.kind === 'ApiError' && (error.code === 'ABORTED' || error.code === 'STATE_CONFLICT');

export const refreshAffectedQueries = (
  queryClient: QueryClient,
  { invalidate, remove = [] }: AffectedQueries,
): void => {
  invalidateMatchedQueries(queryClient, findQueries(queryClient, [...invalidate, ...remove]));
};
