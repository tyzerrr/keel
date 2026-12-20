import { err, ok } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import {
  createKeelQueryClient,
  parseKeelQueryRetryLimit,
  shouldRetryKeelQuery,
} from './query-client.js';
import { MAX_KEEL_QUERY_RETRIES } from './query-client.type.js';

const failing = (error: unknown): Promise<never> =>
  Promise.resolve().then(() => {
    throw error;
  });

const retryLimit = (value: number) => parseKeelQueryRetryLimit(value)._unsafeUnwrap();

describe('parseKeelQueryRetryLimit', () => {
  it('0 以上 2 以下の整数を受け入れる', () => {
    expect(MAX_KEEL_QUERY_RETRIES).toBe(2);
    expect(parseKeelQueryRetryLimit(0)).toEqual(ok(0));
    expect(parseKeelQueryRetryLimit(1)).toEqual(ok(1));
    expect(parseKeelQueryRetryLimit(2)).toEqual(ok(2));
  });

  it('範囲外・小数・非数値を拒否する', () => {
    const expected = err({
      kind: 'InvalidKeelQueryRetryLimit',
      message: 'クエリのリトライ回数は 0 以上 2 以下の整数で指定してください',
    });

    expect(parseKeelQueryRetryLimit(-1)).toEqual(expected);
    expect(parseKeelQueryRetryLimit(3)).toEqual(expected);
    expect(parseKeelQueryRetryLimit(1.5)).toEqual(expected);
    expect(parseKeelQueryRetryLimit('2')).toEqual(expected);
  });
});

describe('shouldRetryKeelQuery', () => {
  it.each([400, 401, 403, 404, 409, 422, 429])(
    'status %i のクライアントエラーはリトライしない',
    (status) => {
      expect(shouldRetryKeelQuery(0, { status })).toBe(false);
      expect(shouldRetryKeelQuery(0, { response: { status } })).toBe(false);
      expect(shouldRetryKeelQuery(0, new Error('http error', { cause: { status } }))).toBe(false);
    },
  );

  it('StructuredApiError・UnexpectedResponseError・NetworkApiError を適切に判定する', () => {
    const structured404 = {
      kind: 'ApiError',
      status: 404,
      code: 'NOT_FOUND',
      message: '見つかりません',
      fieldErrors: [],
      retryable: false,
    };
    const unexpected503 = {
      kind: 'UnexpectedResponse',
      status: 503,
    };
    const networkError = {
      kind: 'NetworkError',
    };

    expect(shouldRetryKeelQuery(0, structured404)).toBe(false);
    expect(shouldRetryKeelQuery(0, unexpected503)).toBe(true);
    expect(shouldRetryKeelQuery(1, unexpected503)).toBe(true);
    expect(shouldRetryKeelQuery(2, unexpected503)).toBe(false);
    expect(shouldRetryKeelQuery(0, networkError)).toBe(true);
    expect(shouldRetryKeelQuery(1, networkError)).toBe(true);
    expect(shouldRetryKeelQuery(2, networkError)).toBe(false);
  });

  it('負の failureCount や非整数はリトライしない', () => {
    expect(shouldRetryKeelQuery(-1, { status: 500 })).toBe(false);
    expect(shouldRetryKeelQuery(0.5, { status: 500 })).toBe(false);
  });
});

describe('createKeelQueryClient', () => {
  it.each([400, 401, 403, 404, 409])(
    'HTTP %i エラー時はリトライせず queryFn を 1 回だけ実行する',
    async (status) => {
      const client = createKeelQueryClient({ queries: { retryDelay: 0 } });
      const queryFn = vi.fn(() => failing({ kind: 'ApiError', status }));

      await expect(
        client.fetchQuery({
          queryKey: ['client-error', status],
          queryFn,
        }),
      ).rejects.toEqual({ kind: 'ApiError', status });

      expect(queryFn).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ['HTTP 500', { kind: 'ApiError', status: 500 }],
    ['HTTP 503', { response: { status: 503 } }],
    ['NetworkError', { kind: 'NetworkError' }],
    ['cause 502', new Error('upstream', { cause: { status: 502 } })],
  ])('既定設定では %s を最大 2 回リトライして合計 3 回実行する', async (_label, failure) => {
    const client = createKeelQueryClient({ queries: { retryDelay: 0 } });
    const queryFn = vi.fn(() => failing(failure));

    await expect(
      client.fetchQuery({
        queryKey: ['server-error', _label],
        queryFn,
      }),
    ).rejects.toEqual(failure);

    expect(queryFn).toHaveBeenCalledTimes(3);
  });

  it('maxRetries を 0 または 1 に指定すると 1 + maxRetries 回だけ実行する', async () => {
    const zeroRetryClient = createKeelQueryClient({
      maxRetries: retryLimit(0),
      queries: { retryDelay: 0 },
    });
    const zeroQueryFn = vi.fn(() => failing({ status: 500 }));

    await expect(
      zeroRetryClient.fetchQuery({ queryKey: ['max-0'], queryFn: zeroQueryFn }),
    ).rejects.toEqual({ status: 500 });
    expect(zeroQueryFn).toHaveBeenCalledTimes(1);

    const oneRetryClient = createKeelQueryClient({
      maxRetries: retryLimit(1),
      queries: { retryDelay: 0 },
    });
    const oneQueryFn = vi.fn(() => failing({ status: 503 }));

    await expect(
      oneRetryClient.fetchQuery({ queryKey: ['max-1'], queryFn: oneQueryFn }),
    ).rejects.toEqual({ status: 503 });
    expect(oneQueryFn).toHaveBeenCalledTimes(2);
  });

  it('mutation は 500 や NetworkError でもリトライせず 1 回だけ実行する', async () => {
    const client = createKeelQueryClient({
      queries: { retryDelay: 0 },
      mutations: { retryDelay: 0 },
    });
    const serverMutationFn = vi.fn(() => failing({ status: 500 }));
    const networkMutationFn = vi.fn(() => failing({ kind: 'NetworkError' }));

    const serverMutation = client.getMutationCache().build(client, {
      mutationFn: serverMutationFn,
    });
    await expect(serverMutation.execute(undefined)).rejects.toEqual({ status: 500 });
    expect(serverMutationFn).toHaveBeenCalledTimes(1);

    const networkMutation = client.getMutationCache().build(client, {
      mutationFn: networkMutationFn,
    });
    await expect(networkMutation.execute(undefined)).rejects.toEqual({ kind: 'NetworkError' });
    expect(networkMutationFn).toHaveBeenCalledTimes(1);
  });
});
