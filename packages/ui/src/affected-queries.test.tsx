import { ErrorCodeSchema } from '@keel/runtime/http-error';
import { type QueryKey, QueryObserver } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import {
  isConflictError,
  refreshAffectedQueries,
  settleAffectedQueries,
} from './affected-queries.ts';
import { ApiErrorMessageSchema, HttpStatusCodeSchema } from './api-error.type.ts';
import { createKeelQueryClient } from './query-client.ts';
import { defineQueryKeys, queryParams } from './query-keys.ts';

const clientQueryKeys = defineQueryKeys('clients', {
  list: queryParams<[page: number]>(),
  detail: queryParams<[id: string]>(),
});

const LIST = clientQueryKeys.list.key(1);
const NEXT_LIST = clientQueryKeys.list.key(2);
const DETAIL = clientQueryKeys.detail.key('c-1');
const OTHER_DETAIL = clientQueryKeys.detail.key('c-2');

const newCache = () => {
  const queryClient = createKeelQueryClient({ queries: { staleTime: Number.POSITIVE_INFINITY } });
  const fetched: QueryKey[] = [];
  const queryFn = async ({ queryKey }: { readonly queryKey: QueryKey }) => {
    fetched.push(queryKey);
    return 'fetched';
  };
  const waitForIdle = async () => {
    await vi.waitFor(() => {
      expect(queryClient.isFetching()).toBe(0);
    });
  };
  return {
    queryClient,
    fetched,
    waitForIdle,
    seed: (...queryKeys: readonly QueryKey[]) => {
      for (const queryKey of queryKeys) {
        queryClient.setQueryData(queryKey, 'seeded');
      }
    },
    observe: (queryKey: QueryKey) =>
      new QueryObserver(queryClient, { queryKey, queryFn }).subscribe(() => undefined),
    isCached: (queryKey: QueryKey) => queryClient.getQueryState(queryKey) !== undefined,
    isInvalidated: (queryKey: QueryKey) => queryClient.getQueryState(queryKey)?.isInvalidated,
  };
};

describe('settleAffectedQueries', () => {
  it('invalidate のキーに前方一致するクエリだけを無効化し、remove を省略すれば何も消さない', () => {
    const cache = newCache();
    cache.seed(LIST, NEXT_LIST, DETAIL);

    settleAffectedQueries(cache.queryClient, {
      invalidate: [{ queryKey: clientQueryKeys.list.all }],
    });

    expect(cache.isInvalidated(LIST)).toBe(true);
    expect(cache.isInvalidated(NEXT_LIST)).toBe(true);
    expect(cache.isInvalidated(DETAIL)).toBe(false);
  });

  it('invalidate が空なら、どのクエリも無効化しない', () => {
    const cache = newCache();
    cache.seed(LIST, DETAIL);

    settleAffectedQueries(cache.queryClient, { invalidate: [] });

    expect(cache.isInvalidated(LIST)).toBe(false);
    expect(cache.isInvalidated(DETAIL)).toBe(false);
  });

  it('監視されている invalidate のクエリを、1 回だけ再取得する', async () => {
    const cache = newCache();
    cache.seed(LIST, DETAIL);
    cache.observe(LIST);
    cache.observe(DETAIL);

    settleAffectedQueries(cache.queryClient, {
      invalidate: [{ queryKey: clientQueryKeys.list.all }, { queryKey: LIST }],
    });
    await cache.waitForIdle();

    expect(cache.fetched).toEqual([LIST]);
    expect(cache.queryClient.getQueryData(LIST)).toBe('fetched');
  });

  it('監視されていない remove のクエリをすぐに消し、挙げていないクエリは残す', () => {
    const cache = newCache();
    cache.seed(DETAIL, OTHER_DETAIL);

    settleAffectedQueries(cache.queryClient, { invalidate: [], remove: [{ queryKey: DETAIL }] });

    expect(cache.isCached(DETAIL)).toBe(false);
    expect(cache.isCached(OTHER_DETAIL)).toBe(true);
  });

  it('監視されている remove のクエリは、最後の監視が外れた時点で消す', () => {
    const cache = newCache();
    cache.seed(DETAIL);
    const unobserveFirst = cache.observe(DETAIL);
    const unobserveLast = cache.observe(DETAIL);

    settleAffectedQueries(cache.queryClient, { invalidate: [], remove: [{ queryKey: DETAIL }] });
    expect(cache.isCached(DETAIL)).toBe(true);

    unobserveFirst();
    expect(cache.isCached(DETAIL)).toBe(true);

    unobserveLast();
    expect(cache.isCached(DETAIL)).toBe(false);
  });

  it('監視が外れて消えた後は、キャッシュの購読を残さない', () => {
    const cache = newCache();
    cache.seed(DETAIL);
    const unobserve = cache.observe(DETAIL);
    settleAffectedQueries(cache.queryClient, { invalidate: [], remove: [{ queryKey: DETAIL }] });
    expect(cache.queryClient.getQueryCache().hasListeners()).toBe(true);

    unobserve();

    expect(cache.queryClient.getQueryCache().hasListeners()).toBe(false);
  });

  it('監視が外れるのを待つ間に別のクエリが消えても、対象を消し忘れない', () => {
    const cache = newCache();
    cache.seed(DETAIL, OTHER_DETAIL);
    const unobserve = cache.observe(DETAIL);
    settleAffectedQueries(cache.queryClient, { invalidate: [], remove: [{ queryKey: DETAIL }] });

    cache.queryClient.removeQueries({ queryKey: OTHER_DETAIL });
    expect(cache.isCached(DETAIL)).toBe(true);

    unobserve();
    expect(cache.isCached(DETAIL)).toBe(false);
  });

  it('消した後に同じキーで作り直したクエリは、監視が外れても消さない', () => {
    const cache = newCache();
    cache.seed(DETAIL);
    const unobserve = cache.observe(DETAIL);
    settleAffectedQueries(cache.queryClient, { invalidate: [], remove: [{ queryKey: DETAIL }] });
    unobserve();

    cache.seed(DETAIL);
    cache.observe(DETAIL)();

    expect(cache.isCached(DETAIL)).toBe(true);
  });

  it('invalidate と remove の両方に当たる監視中のクエリは、無効化も再取得もせずに消す', async () => {
    const cache = newCache();
    cache.seed(LIST, DETAIL);
    cache.observe(LIST);
    const unobserveDetail = cache.observe(DETAIL);

    settleAffectedQueries(cache.queryClient, {
      invalidate: [{ queryKey: clientQueryKeys.all }],
      remove: [{ queryKey: DETAIL }],
    });
    expect(cache.isInvalidated(DETAIL)).toBe(false);
    await cache.waitForIdle();
    expect(cache.fetched).toEqual([LIST]);

    unobserveDetail();
    expect(cache.isCached(DETAIL)).toBe(false);
  });
});

describe('refreshAffectedQueries', () => {
  it('invalidate と remove の両方のクエリだけを無効化し、消さない', () => {
    const cache = newCache();
    cache.seed(LIST, DETAIL, OTHER_DETAIL);

    refreshAffectedQueries(cache.queryClient, {
      invalidate: [{ queryKey: clientQueryKeys.list.all }],
      remove: [{ queryKey: DETAIL }],
    });

    expect(cache.isInvalidated(LIST)).toBe(true);
    expect(cache.isInvalidated(DETAIL)).toBe(true);
    expect(cache.isInvalidated(OTHER_DETAIL)).toBe(false);
  });

  it('両方に当たる監視中のクエリも 1 回だけ再取得し、監視が外れても消さない', async () => {
    const cache = newCache();
    cache.seed(DETAIL);
    const unobserve = cache.observe(DETAIL);

    refreshAffectedQueries(cache.queryClient, {
      invalidate: [{ queryKey: clientQueryKeys.all }],
      remove: [{ queryKey: DETAIL }],
    });
    await cache.waitForIdle();
    unobserve();

    expect(cache.fetched).toEqual([DETAIL]);
    expect(cache.queryClient.getQueryData(DETAIL)).toBe('fetched');
  });

  it('remove を省略すると、invalidate のクエリだけを無効化する', () => {
    const cache = newCache();
    cache.seed(LIST, DETAIL);

    refreshAffectedQueries(cache.queryClient, { invalidate: [{ queryKey: LIST }] });

    expect(cache.isInvalidated(LIST)).toBe(true);
    expect(cache.isInvalidated(DETAIL)).toBe(false);
  });
});

const newPendingCache = () => {
  const cache = newCache();
  const responses: ((data: string) => void)[] = [];
  const queryFn = () =>
    new Promise<string>((resolve) => {
      responses.push(resolve);
    });
  return {
    ...cache,
    responses,
    observe: (options: { readonly enabled?: boolean; readonly staleTime?: 'static' } = {}) => {
      const observer = new QueryObserver(cache.queryClient, {
        queryKey: LIST,
        queryFn,
        ...options,
      });
      return { observer, unobserve: observer.subscribe(() => undefined) };
    },
    waitForListenersGone: async () => {
      await vi.waitFor(() => {
        expect(cache.queryClient.getQueryCache().hasListeners()).toBe(false);
      });
    },
    readList: () => cache.queryClient.getQueryData(LIST),
  };
};

const LIST_AFFECTED = { invalidate: [{ queryKey: clientQueryKeys.list.all }] };

describe.each([
  ['settleAffectedQueries', settleAffectedQueries],
  ['refreshAffectedQueries', refreshAffectedQueries],
] as const)('%s を取得中に呼んだとき', (_name, applyAffectedQueries) => {
  it('監視中のクエリの初回取得をやり直し、更新前の応答を捨てる', async () => {
    const cache = newPendingCache();
    cache.observe();

    applyAffectedQueries(cache.queryClient, LIST_AFFECTED);
    expect(cache.responses).toHaveLength(2);

    cache.responses[1]?.('new');
    cache.responses[0]?.('old');
    await cache.waitForIdle();

    expect(cache.readList()).toBe('new');
    expect(cache.isInvalidated(LIST)).toBe(false);
    expect(cache.responses).toHaveLength(2);
  });

  it('更新前の応答が先に届いても表示せず、やり直した取得を待つ', async () => {
    const cache = newPendingCache();
    const { observer } = cache.observe();
    const shown = new Set<unknown>();
    observer.subscribe(({ data }) => shown.add(data));

    applyAffectedQueries(cache.queryClient, LIST_AFFECTED);
    cache.responses[0]?.('old');
    cache.responses[1]?.('new');
    await cache.waitForIdle();
    await vi.waitFor(() => {
      expect(shown).toContain('new');
    });

    expect(shown).not.toContain('old');
  });

  it('監視中のクエリがデータを持つ場合も、再取得をやり直す', async () => {
    const cache = newPendingCache();
    cache.seed(LIST);
    const { observer } = cache.observe();
    void observer.refetch();
    expect(cache.responses).toHaveLength(1);

    applyAffectedQueries(cache.queryClient, LIST_AFFECTED);
    cache.responses[0]?.('old');
    cache.responses[1]?.('new');
    await cache.waitForIdle();

    expect(cache.readList()).toBe('new');
    expect(cache.responses).toHaveLength(2);
  });

  it.each([
    ['初回取得中', false],
    ['データを持つ再取得中', true],
  ])(
    '%sに監視が外れたクエリは、更新前の応答が届いた後も無効のままにし、購読を残さない',
    async (_label, isSeeded) => {
      const cache = newPendingCache();
      if (isSeeded) {
        cache.seed(LIST);
      }
      const { observer, unobserve } = cache.observe();
      if (isSeeded) {
        void observer.refetch();
      }
      unobserve();

      applyAffectedQueries(cache.queryClient, LIST_AFFECTED);
      cache.responses[0]?.('old');
      await cache.waitForListenersGone();

      expect(cache.readList()).toBe('old');
      expect(cache.isInvalidated(LIST)).toBe(true);
      expect(cache.responses).toHaveLength(1);

      cache.observe();
      expect(cache.responses).toHaveLength(2);
    },
  );

  it('監視が外れたクエリを取得の完了前に開き直すと、完了した後に取り直す', async () => {
    const cache = newPendingCache();
    cache.observe().unobserve();

    applyAffectedQueries(cache.queryClient, LIST_AFFECTED);
    cache.observe();
    expect(cache.responses).toHaveLength(1);
    cache.responses[0]?.('old');
    await vi.waitFor(() => {
      expect(cache.responses).toHaveLength(2);
    });
    cache.responses[1]?.('new');
    await cache.waitForIdle();

    expect(cache.readList()).toBe('new');
  });

  it('手動で取得する（enabled: false）クエリは、更新前の応答が届いた後も無効のままにする', async () => {
    const cache = newPendingCache();
    const { observer } = cache.observe({ enabled: false });
    void observer.refetch();

    applyAffectedQueries(cache.queryClient, LIST_AFFECTED);
    cache.responses[0]?.('old');
    await cache.waitForListenersGone();

    expect(cache.isInvalidated(LIST)).toBe(true);
    expect(cache.responses).toHaveLength(1);
  });

  it("取り直さない（staleTime: 'static'）クエリは、進行中の取得を中断せず、完了した後に無効にする", async () => {
    const cache = newPendingCache();
    cache.seed(LIST);
    const { observer } = cache.observe({ staleTime: 'static' });
    void observer.refetch();

    applyAffectedQueries(cache.queryClient, LIST_AFFECTED);
    cache.responses[0]?.('old');
    await cache.waitForListenersGone();

    expect(cache.readList()).toBe('old');
    expect(cache.isInvalidated(LIST)).toBe(true);
    expect(cache.responses).toHaveLength(1);
  });

  it('監視が外れた取得中に更新が 2 回終わっても、開き直した後の取り直しは 1 回だけにする', async () => {
    const cache = newPendingCache();
    cache.observe().unobserve();

    applyAffectedQueries(cache.queryClient, LIST_AFFECTED);
    applyAffectedQueries(cache.queryClient, LIST_AFFECTED);
    cache.observe();
    cache.responses[0]?.('old');
    await cache.waitForListenersGone();
    expect(cache.responses).toHaveLength(2);
    cache.responses[1]?.('new');
    await cache.waitForIdle();

    expect(cache.readList()).toBe('new');
    expect(cache.isInvalidated(LIST)).toBe(false);
    expect(cache.responses).toHaveLength(2);
  });

  it('取得の途中でキャッシュを書き換えても、更新前の応答を有効なデータとして残さない', async () => {
    const cache = newPendingCache();
    cache.observe().unobserve();

    applyAffectedQueries(cache.queryClient, LIST_AFFECTED);
    const updated = vi.fn<() => void>();
    const unsubscribe = cache.queryClient.getQueryCache().subscribe(updated);
    cache.seed(LIST);
    await vi.waitFor(() => {
      expect(updated).toHaveBeenCalled();
    });
    unsubscribe();
    cache.responses[0]?.('old');
    await cache.waitForListenersGone();

    expect(cache.readList()).toBe('old');
    expect(cache.isInvalidated(LIST)).toBe(true);
  });

  it('取得が中断されて元のデータに戻ったクエリも、無効にする', async () => {
    const cache = newPendingCache();
    cache.seed(LIST);
    const { observer, unobserve } = cache.observe();
    void observer.refetch();
    unobserve();

    applyAffectedQueries(cache.queryClient, LIST_AFFECTED);
    await cache.queryClient.cancelQueries({ queryKey: LIST });
    await cache.waitForListenersGone();

    expect(cache.readList()).toBe('seeded');
    expect(cache.isInvalidated(LIST)).toBe(true);
  });

  it('取得中のクエリがキャッシュから消えたら、購読を残さない', () => {
    const cache = newPendingCache();
    cache.observe().unobserve();
    applyAffectedQueries(cache.queryClient, LIST_AFFECTED);
    expect(cache.queryClient.getQueryCache().hasListeners()).toBe(true);

    cache.queryClient.removeQueries({ queryKey: LIST });

    expect(cache.queryClient.getQueryCache().hasListeners()).toBe(false);
  });

  it('影響しないクエリの取得には触れない', async () => {
    const cache = newPendingCache();
    cache.observe();

    applyAffectedQueries(cache.queryClient, { invalidate: [{ queryKey: DETAIL }] });
    cache.responses[0]?.('current');
    await cache.waitForIdle();

    expect(cache.readList()).toBe('current');
    expect(cache.responses).toHaveLength(1);
  });
});

describe('isConflictError', () => {
  it('ApiError のうち STATE_CONFLICT と ABORTED を競合とみなす', () => {
    const conflicts = ErrorCodeSchema.options.filter((code) =>
      isConflictError({
        kind: 'ApiError',
        status: HttpStatusCodeSchema.parse(409),
        code,
        message: ApiErrorMessageSchema.parse('更新できませんでした'),
        fieldErrors: [],
        retryable: false,
      }),
    );

    expect(conflicts).toEqual(['STATE_CONFLICT', 'ABORTED']);
  });

  it('構造化されていない 409 と通信エラーは、競合とみなさない', () => {
    expect(
      isConflictError({ kind: 'UnexpectedResponse', status: HttpStatusCodeSchema.parse(409) }),
    ).toBe(false);
    expect(isConflictError({ kind: 'NetworkError' })).toBe(false);
  });
});
