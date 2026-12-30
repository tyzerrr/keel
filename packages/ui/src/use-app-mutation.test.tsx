import { IDEMPOTENCY_KEY_HEADER, IdempotencyKeySchema } from '@keel/runtime/idempotency';
import { QueryClient, QueryClientProvider, skipToken, useQuery } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { err, errAsync, ok, okAsync, type Result, ResultAsync } from 'neverthrow';
import { Profiler, type ReactNode, useEffect, useState } from 'react';
import { afterEach, describe, expect, expectTypeOf, it, type Mock, vi } from 'vitest';
import { z } from 'zod';
import {
  ApiErrorMessageSchema,
  ApiFieldPathSchema,
  HttpStatusCodeSchema,
  type ApiError,
} from './api-error.type.ts';
import { apiGet, apiMutation } from './api-request.ts';
import type { ApiMutationRequest } from './api-request.type.ts';
import { createKeelQueryClient } from './query-client.ts';
import { defineQueryKeys, queryParams } from './query-keys.ts';
import { ToastProvider, useToast } from './toast.tsx';
import { useAppMutation } from './use-app-mutation.ts';
import type { AffectedQueries, AppMutationResult } from './use-app-mutation.type.ts';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const renderWithProviders = (ui: ReactNode) => {
  const queryClient = new QueryClient({
    defaultOptions: {
      mutations: {
        retry: false,
      },
    },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>{ui}</ToastProvider>
    </QueryClientProvider>,
  );
};

const makeValidationError = (): ApiError => ({
  kind: 'ApiError',
  status: HttpStatusCodeSchema.parse(400),
  code: 'INVALID_ARGUMENT',
  message: ApiErrorMessageSchema.parse('入力内容に誤りがあります'),
  fieldErrors: [
    {
      field: ApiFieldPathSchema.parse('title'),
      message: ApiErrorMessageSchema.parse('件名は必須です'),
    },
    {
      field: ApiFieldPathSchema.parse('amount'),
      message: ApiErrorMessageSchema.parse('1円以上を入力してください'),
    },
  ],
  retryable: false,
});

const newJsonResponse = (body: unknown): Response => new Response(JSON.stringify(body));

const newValidationErrorResponse = (): Response =>
  new Response(
    JSON.stringify({
      error: {
        code: 'INVALID_ARGUMENT',
        message: '入力内容に誤りがあります',
        fieldErrors: [
          { field: 'title', message: '件名は必須です' },
          { field: 'amount', message: '1円以上を入力してください' },
        ],
        retryable: false,
      },
    }),
    { status: 400 },
  );

const newErrorResponse = (code: string, status: number, retryable: boolean): Response =>
  new Response(
    JSON.stringify({
      error: {
        code,
        message: '更新できませんでした',
        fieldErrors: [{ field: 'version', message: '版が古くなっています' }],
        retryable,
      },
    }),
    { status },
  );

const stubFetch = (respond: typeof fetch): Mock<typeof fetch> => {
  const fetchMock = vi.fn<typeof fetch>(respond);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

const newPendingFetch = () => {
  const resolvers: Array<(response: Response) => void> = [];
  const fetchMock = stubFetch(
    async () =>
      new Promise<Response>((resolve) => {
        resolvers.push(resolve);
      }),
  );
  return { resolvers, fetchMock };
};

const listIdempotencyKeys = (fetchMock: Mock<typeof fetch>) =>
  fetchMock.mock.calls.map(([, init]) => new Headers(init?.headers).get(IDEMPOTENCY_KEY_HEADER));

const saveMemo = (): ApiMutationRequest<string> =>
  apiMutation({ method: 'POST', path: '/api/memos', schema: z.string() });

const saveTitledMemo = (body: { readonly title: string }): ApiMutationRequest<string> =>
  apiMutation({ method: 'POST', path: '/api/memos', body, schema: z.string() });

const noAffectedQueries = (): AffectedQueries => ({ invalidate: [] });

describe('useAppMutation', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('Ok を返したとき成功トーストを表示し onSuccess を呼び state を success にする', async () => {
    const user = userEvent.setup();
    const onSuccess = vi.fn();
    stubFetch(async () => newJsonResponse({ id: 'created:4月分' }));

    const Harness = () => {
      const mutation = useAppMutation({
        request: (body: { readonly title: string }) =>
          apiMutation({
            method: 'POST',
            path: '/api/invoices',
            body,
            schema: z.object({ id: z.string() }).strict().readonly(),
          }),
        affectedQueries: noAffectedQueries,
        successMessage: '請求書を作成しました',
        onSuccess,
      });

      return (
        <div>
          <button type="button" onClick={() => mutation.mutate({ title: '4月分' })}>
            作成
          </button>
          <span data-testid="result">
            {mutation.state.kind === 'success' ? mutation.state.data.id : mutation.state.kind}
          </span>
        </div>
      );
    };

    renderWithProviders(<Harness />);
    await user.click(screen.getByRole('button', { name: '作成' }));

    await waitFor(() => {
      expect(screen.getByTestId('result').textContent).toBe('created:4月分');
    });
    expect(screen.getByTestId('keel.toast.success').textContent).toBe('請求書を作成しました');
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(onSuccess).toHaveBeenCalledWith({ id: 'created:4月分' }, { title: '4月分' });
  });

  it('successMessage を省略したときは成功トーストを出さずに onSuccess を呼ぶ', async () => {
    const user = userEvent.setup();
    const onSuccess = vi.fn();
    stubFetch(async () => newJsonResponse('done'));

    const Harness = () => {
      const mutation = useAppMutation<string>({
        request: saveMemo,
        affectedQueries: noAffectedQueries,
        onSuccess,
      });

      return (
        <button type="button" onClick={() => mutation.mutate()}>
          実行
        </button>
      );
    };

    renderWithProviders(<Harness />);
    await user.click(screen.getByRole('button', { name: '実行' }));

    await waitFor(() => {
      expect(onSuccess).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByTestId('keel.toast.success')).toBeNull();
  });

  it('ApiError を返したときエラートーストを表示し fieldErrors を保持し onError を呼ぶ', async () => {
    const user = userEvent.setup();
    const onError = vi.fn();
    const apiError = makeValidationError();
    stubFetch(async () => newValidationErrorResponse());

    const Harness = () => {
      const mutation = useAppMutation({
        request: saveTitledMemo,
        affectedQueries: noAffectedQueries,
        onError,
      });

      return (
        <div>
          <button type="button" onClick={() => mutation.mutate({ title: '' })}>
            送信
          </button>
          <button type="button" onClick={() => mutation.clearFieldErrors()}>
            クリア
          </button>
          <span data-testid="title-error">{mutation.fieldErrors.get('title') ?? ''}</span>
          <span data-testid="amount-error">{mutation.fieldErrors.get('amount') ?? ''}</span>
          <span data-testid="err-kind">
            {mutation.state.kind === 'error' ? mutation.state.error.kind : mutation.state.kind}
          </span>
        </div>
      );
    };

    renderWithProviders(<Harness />);
    await user.click(screen.getByRole('button', { name: '送信' }));

    await waitFor(() => {
      expect(screen.getByTestId('err-kind').textContent).toBe('ApiError');
    });
    expect(screen.getByTestId('keel.toast.error').textContent).toBe('入力内容に誤りがあります');
    expect(screen.getByTestId('title-error').textContent).toBe('件名は必須です');
    expect(screen.getByTestId('amount-error').textContent).toBe('1円以上を入力してください');
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(apiError, { title: '' });

    await user.click(screen.getByRole('button', { name: 'クリア' }));
    expect(screen.getByTestId('title-error').textContent).toBe('');
    expect(screen.getByTestId('amount-error').textContent).toBe('');
  });

  it('UnexpectedResponse を返したとき固定の日本語フォールバックをエラートーストに表示する', async () => {
    const user = userEvent.setup();
    const onError = vi.fn();
    stubFetch(async () => new Response('', { status: 502 }));

    const Harness = () => {
      const mutation = useAppMutation<string>({
        request: saveMemo,
        affectedQueries: noAffectedQueries,
        onError,
      });

      return (
        <div>
          <button type="button" onClick={() => mutation.mutate()}>
            送信
          </button>
          <span data-testid="field-count">{mutation.fieldErrors.size}</span>
        </div>
      );
    };

    renderWithProviders(<Harness />);
    await user.click(screen.getByRole('button', { name: '送信' }));

    await waitFor(() => {
      expect(onError).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByTestId('keel.toast.error').textContent).toBe(
      '通信エラーが発生しました。時間をおいて再度お試しください。',
    );
    expect(screen.getByTestId('field-count').textContent).toBe('0');
  });

  it('NetworkError を返したとき接続確認を促す日本語メッセージをエラートーストに表示する', async () => {
    const user = userEvent.setup();
    const onError = vi.fn();
    const networkError: ApiError = { kind: 'NetworkError' };
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockRejectedValue(new TypeError('offline')));

    const Harness = () => {
      const mutation = useAppMutation<string>({
        request: saveMemo,
        affectedQueries: noAffectedQueries,
        onError,
      });

      return (
        <div>
          <button type="button" onClick={() => mutation.mutate()}>
            送信
          </button>
          <span data-testid="field-count">{mutation.fieldErrors.size}</span>
        </div>
      );
    };

    renderWithProviders(<Harness />);
    await user.click(screen.getByRole('button', { name: '送信' }));

    await waitFor(() => {
      expect(onError).toHaveBeenCalledWith(networkError, undefined);
    });
    expect(screen.getByTestId('keel.toast.error').textContent).toBe(
      'ネットワークに接続できませんでした。接続を確認して再度お試しください。',
    );
    expect(screen.getByTestId('field-count').textContent).toBe('0');
  });

  it.each([
    [
      'RequestInFlight',
      '前の操作を処理しているため、この操作は実行しませんでした。完了してからもう一度お試しください。',
    ],
    [
      'InvalidRequest',
      '送信する内容を作成できなかったため、この操作は実行しませんでした。画面を読み込み直してもう一度お試しください。',
    ],
  ] as const)('NotSent（%s）では、送信しなかった理由を表示する', async (reason, message) => {
    const Harness = () => {
      const mutation = useAppMutation<string>({
        mutationFn: () => errAsync({ kind: 'NotSent', reason }),
      });
      return (
        <button type="button" onClick={() => mutation.mutate()}>
          送信
        </button>
      );
    };

    renderWithProviders(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: '送信' }));

    expect((await screen.findByTestId('keel.toast.error')).textContent).toBe(message);
  });

  it('新しいミューテーション開始時に前回の fieldErrors をクリアし state を pending から success へ遷移させる', async () => {
    const user = userEvent.setup();
    const { resolvers } = newPendingFetch();

    const Harness = () => {
      const mutation = useAppMutation({
        request: saveMemo,
        affectedQueries: noAffectedQueries,
      });

      return (
        <div>
          <button type="button" onClick={() => mutation.mutate()}>
            送信
          </button>
          <span data-testid="state">{mutation.state.kind}</span>
          <span data-testid="title-error">{mutation.fieldErrors.get('title') ?? ''}</span>
        </div>
      );
    };

    renderWithProviders(<Harness />);

    await user.click(screen.getByRole('button', { name: '送信' }));
    resolvers[0]?.(newValidationErrorResponse());
    await waitFor(() => {
      expect(screen.getByTestId('title-error').textContent).toBe('件名は必須です');
    });

    await user.click(screen.getByRole('button', { name: '送信' }));
    await waitFor(() => {
      expect(screen.getByTestId('state').textContent).toBe('pending');
      expect(screen.getByTestId('title-error').textContent).toBe('');
    });

    resolvers[1]?.(newJsonResponse('ok'));
    await waitFor(() => {
      expect(screen.getByTestId('state').textContent).toBe('success');
    });
  });

  it('mutateAsync の結果を ResultAsync として andThen でつなぎ Ok / Err の両経路を受け取れる', async () => {
    const user = userEvent.setup();

    const Harness = () => {
      const [output, setOutput] = useState('none');
      const mutation = useAppMutation<string, string>({
        mutationFn: (input) =>
          input === 'ok' ? okAsync(`saved:${input}`) : errAsync(makeValidationError()),
      });
      const run = (input: string) => {
        void mutation
          .mutateAsync(input)
          .andThen((data) => okAsync(`${data}:chained`))
          .match(
            (data) => setOutput(data),
            (error) => setOutput(`err:${error.kind}`),
          );
      };

      return (
        <div>
          <button type="button" onClick={() => run('ok')}>
            成功
          </button>
          <button type="button" onClick={() => run('ng')}>
            失敗
          </button>
          <span data-testid="output">{output}</span>
        </div>
      );
    };

    renderWithProviders(<Harness />);

    await user.click(screen.getByRole('button', { name: '成功' }));
    await waitFor(() => {
      expect(screen.getByTestId('output').textContent).toBe('saved:ok:chained');
    });

    await user.click(screen.getByRole('button', { name: '失敗' }));
    await waitFor(() => {
      expect(screen.getByTestId('output').textContent).toBe('err:ApiError');
    });
    expect(screen.getByTestId('keel.toast.error').textContent).toBe('入力内容に誤りがあります');
  });

  it('先行ミューテーションが後続の実行中に Err で完了したときエラートーストと onError は出すが fieldErrors と state は後続のものを保つ', async () => {
    const user = userEvent.setup();
    const onError = vi.fn();
    const onSuccess = vi.fn();
    const resolvers: Array<(value: Result<string, ApiError>) => void> = [];

    const Harness = () => {
      const mutation = useAppMutation<string>({
        concurrency: 'allow',
        mutationFn: () =>
          ResultAsync.fromSafePromise(
            new Promise<Result<string, ApiError>>((resolve) => {
              resolvers.push(resolve);
            }),
          ).andThen((result) => result),
        successMessage: '保存しました',
        onError,
        onSuccess,
      });

      return (
        <div>
          <button type="button" onClick={() => mutation.mutate()}>
            送信
          </button>
          <span data-testid="state">{mutation.state.kind}</span>
          <span data-testid="title-error">{mutation.fieldErrors.get('title') ?? ''}</span>
        </div>
      );
    };

    renderWithProviders(<Harness />);

    await user.click(screen.getByRole('button', { name: '送信' }));
    await user.click(screen.getByRole('button', { name: '送信' }));
    await waitFor(() => {
      expect(resolvers).toHaveLength(2);
    });

    resolvers[0]?.(err(makeValidationError()));
    await waitFor(() => {
      expect(onError).toHaveBeenCalledTimes(1);
    });

    expect(screen.getByTestId('state').textContent).toBe('pending');
    expect(screen.getByTestId('title-error').textContent).toBe('');
    expect(screen.getByTestId('keel.toast.error').textContent).toBe('入力内容に誤りがあります');

    resolvers[1]?.(ok('saved'));
    await waitFor(() => {
      expect(screen.getByTestId('state').textContent).toBe('success');
    });
    expect(screen.getByTestId('keel.toast.success').textContent).toBe('保存しました');
    expect(onSuccess).toHaveBeenCalledTimes(1);
  });

  it('先行ミューテーションが後続の実行中に Ok で完了したとき成功トーストと onSuccess を出し後続の state と fieldErrors は保つ', async () => {
    const user = userEvent.setup();
    const onError = vi.fn();
    const onSuccess = vi.fn();
    const resolvers: Array<(value: Result<string, ApiError>) => void> = [];

    const Harness = () => {
      const mutation = useAppMutation<string, string>({
        concurrency: 'allow',
        mutationFn: () =>
          ResultAsync.fromSafePromise(
            new Promise<Result<string, ApiError>>((resolve) => {
              resolvers.push(resolve);
            }),
          ).andThen((result) => result),
        successMessage: '保存しました',
        onError,
        onSuccess,
      });

      return (
        <div>
          <button type="button" onClick={() => mutation.mutate('A')}>
            A を保存
          </button>
          <button type="button" onClick={() => mutation.mutate('B')}>
            B を保存
          </button>
          <span data-testid="state">{mutation.state.kind}</span>
          <span data-testid="title-error">{mutation.fieldErrors.get('title') ?? ''}</span>
        </div>
      );
    };

    renderWithProviders(<Harness />);

    await user.click(screen.getByRole('button', { name: 'A を保存' }));
    await user.click(screen.getByRole('button', { name: 'B を保存' }));
    await waitFor(() => {
      expect(resolvers).toHaveLength(2);
    });

    resolvers[0]?.(ok('saved:A'));
    await waitFor(() => {
      expect(onSuccess).toHaveBeenCalledWith('saved:A', 'A');
    });
    expect(screen.getByTestId('keel.toast.success').textContent).toBe('保存しました');
    expect(screen.getByTestId('state').textContent).toBe('pending');

    resolvers[1]?.(err(makeValidationError()));
    await waitFor(() => {
      expect(screen.getByTestId('state').textContent).toBe('error');
    });
    expect(screen.getByTestId('title-error').textContent).toBe('件名は必須です');
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('useAppMutation の利用側は兄弟のトースト追加と 5 秒後の自動消去で再レンダリングしない', () => {
    vi.useFakeTimers();
    const onRender = vi.fn();

    const MutationConsumer = () => {
      const mutation = useAppMutation({
        request: saveMemo,
        affectedQueries: noAffectedQueries,
      });
      return <span data-testid="consumer-state">{mutation.state.kind}</span>;
    };

    const SiblingNotifier = () => {
      const { push } = useToast();
      return (
        <button type="button" onClick={() => push('info', '別の通知')}>
          通知
        </button>
      );
    };

    renderWithProviders(
      <>
        <Profiler id="mutation-consumer" onRender={onRender}>
          <MutationConsumer />
        </Profiler>
        <SiblingNotifier />
      </>,
    );
    const rendersAfterMount = onRender.mock.calls.length;

    fireEvent.click(screen.getByRole('button', { name: '通知' }));
    expect(screen.getByTestId('keel.toast.info').textContent).toBe('別の通知');

    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(screen.queryByTestId('keel.toast.info')).toBeNull();
    expect(onRender).toHaveBeenCalledTimes(rendersAfterMount);
    expect(screen.getByTestId('consumer-state').textContent).toBe('idle');
  });

  it('無関係な親の再レンダリングでは state・fieldErrors・戻り値の参照を保つ', async () => {
    const user = userEvent.setup();
    stubFetch(async () => newJsonResponse('saved'));
    const seen: AppMutationResult<string>[] = [];
    const record = (result: AppMutationResult<string>) => {
      seen.push(result);
    };

    const Child = ({
      tick,
      onResult,
    }: {
      readonly tick: number;
      readonly onResult: (result: AppMutationResult<string>) => void;
    }) => {
      const mutation = useAppMutation({
        request: saveMemo,
        affectedQueries: noAffectedQueries,
      });
      useEffect(() => {
        onResult(mutation);
      });
      return (
        <div>
          <button type="button" onClick={() => mutation.mutate()}>
            保存
          </button>
          <span data-testid="tick">{tick}</span>
          <span data-testid="state">{mutation.state.kind}</span>
        </div>
      );
    };

    const Parent = () => {
      const [tick, setTick] = useState(0);
      return (
        <div>
          <button type="button" onClick={() => setTick((n) => n + 1)}>
            再描画
          </button>
          <Child tick={tick} onResult={record} />
        </div>
      );
    };

    renderWithProviders(<Parent />);
    await user.click(screen.getByRole('button', { name: '再描画' }));
    await user.click(screen.getByRole('button', { name: '再描画' }));
    expect(screen.getByTestId('tick').textContent).toBe('2');

    const idleResults = seen.splice(0);
    expect(idleResults.length).toBeGreaterThanOrEqual(3);
    const [firstIdle] = idleResults;
    expect(idleResults.every((result) => Object.is(result, firstIdle))).toBe(true);
    expect(idleResults.every((result) => Object.is(result.state, firstIdle?.state))).toBe(true);
    expect(
      idleResults.every((result) => Object.is(result.fieldErrors, firstIdle?.fieldErrors)),
    ).toBe(true);

    await user.click(screen.getByRole('button', { name: '保存' }));
    await waitFor(() => {
      expect(screen.getByTestId('state').textContent).toBe('success');
    });
    seen.splice(0);

    await user.click(screen.getByRole('button', { name: '再描画' }));
    await user.click(screen.getByRole('button', { name: '再描画' }));
    expect(screen.getByTestId('tick').textContent).toBe('4');

    const successResults = seen.splice(0);
    expect(successResults.length).toBeGreaterThanOrEqual(2);
    const [firstSuccess] = successResults;
    expect(firstSuccess?.state).toEqual({ kind: 'success', data: 'saved' });
    expect(successResults.every((result) => Object.is(result, firstSuccess))).toBe(true);
    expect(successResults.every((result) => Object.is(result.state, firstSuccess?.state))).toBe(
      true,
    );
    expect(Object.is(firstSuccess?.fieldErrors, firstIdle?.fieldErrors)).toBe(true);
  });

  it('fieldErrors が空のまま clearFieldErrors や Ok の再実行をしても fieldErrors の参照を保つ', async () => {
    const user = userEvent.setup();
    stubFetch(async () => newJsonResponse('saved'));
    const seen: AppMutationResult<string>[] = [];
    const record = (result: AppMutationResult<string>) => {
      seen.push(result);
    };

    const Harness = ({
      onResult,
    }: {
      readonly onResult: (result: AppMutationResult<string>) => void;
    }) => {
      const mutation = useAppMutation({
        request: saveMemo,
        affectedQueries: noAffectedQueries,
      });
      useEffect(() => {
        onResult(mutation);
      });
      return (
        <div>
          <button type="button" onClick={() => mutation.mutate()}>
            保存
          </button>
          <button type="button" onClick={() => mutation.clearFieldErrors()}>
            クリア
          </button>
          <span data-testid="state">{mutation.state.kind}</span>
        </div>
      );
    };

    renderWithProviders(<Harness onResult={record} />);
    await user.click(screen.getByRole('button', { name: 'クリア' }));
    await user.click(screen.getByRole('button', { name: '保存' }));
    await waitFor(() => {
      expect(screen.getByTestId('state').textContent).toBe('success');
    });

    const [first] = seen;
    expect(first?.fieldErrors.size).toBe(0);
    expect(seen.every((result) => Object.is(result.fieldErrors, first?.fieldErrors))).toBe(true);
  });

  it('再レンダリング前に同じ内容で続けて mutate しても、1 回だけ送る', async () => {
    const { resolvers, fetchMock } = newPendingFetch();

    const Harness = () => {
      const mutation = useAppMutation({
        request: saveMemo,
        affectedQueries: noAffectedQueries,
      });

      return (
        <div>
          <button
            type="button"
            onClick={() => {
              mutation.mutate();
              mutation.mutate();
            }}
          >
            二重送信
          </button>
          <span data-testid="state">{mutation.state.kind}</span>
        </div>
      );
    };

    renderWithProviders(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: '二重送信' }));
    await waitFor(() => {
      expect(resolvers).toHaveLength(1);
    });
    const seenKeys = listIdempotencyKeys(fetchMock);
    expect(seenKeys).toHaveLength(1);
    expect(seenKeys[0]).toMatch(/^[0-9a-f-]{36}$/);

    resolvers[0]?.(newJsonResponse('saved'));
    await waitFor(() => {
      expect(screen.getByTestId('state').textContent).toBe('success');
    });
  });

  it('既定の dropWhilePending は同時 mutateAsync 呼び出しを単一実行に集約する', async () => {
    const resolvers: Array<(value: Result<string, ApiError>) => void> = [];
    const results: string[] = [];

    const Harness = () => {
      const mutation = useAppMutation<string>({
        mutationFn: () =>
          ResultAsync.fromSafePromise(
            new Promise<Result<string, ApiError>>((resolve) => {
              resolvers.push(resolve);
            }),
          ).andThen((result) => result),
      });

      return (
        <button
          type="button"
          onClick={() => {
            const first = mutation.mutateAsync();
            const second = mutation.mutateAsync();
            void Promise.all([first, second]).then(([r1, r2]) => {
              results.push(`${r1._unsafeUnwrap()}:${r2._unsafeUnwrap()}`);
            });
          }}
        >
          並列実行
        </button>
      );
    };

    renderWithProviders(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: '並列実行' }));
    await waitFor(() => {
      expect(resolvers).toHaveLength(1);
    });

    resolvers[0]?.(ok('shared'));
    await waitFor(() => {
      expect(results).toEqual(['shared:shared']);
    });
  });

  it('IdempotencyKey は NetworkError・UnexpectedResponse・retryable で再利用し Ok・非 retryable・resetIdempotencyKey で更新する', async () => {
    const seq = { value: 0 };
    const fetchMock = stubFetch(async () => newJsonResponse('extra'))
      .mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce(new Response('', { status: 502 }))
      .mockResolvedValueOnce(newErrorResponse('UNAVAILABLE', 503, true))
      .mockResolvedValueOnce(newJsonResponse('saved-1'))
      .mockResolvedValueOnce(newErrorResponse('INVALID_ARGUMENT', 400, false))
      .mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce(newJsonResponse('saved-3'));
    const apiRef = new Map<'api', AppMutationResult<string>>();

    const Harness = () => {
      const mutation = useAppMutation({
        request: saveMemo,
        affectedQueries: noAffectedQueries,
        newIdempotencyKey: () => {
          seq.value += 1;
          return IdempotencyKeySchema.parse(`key-${seq.value}`);
        },
      });
      apiRef.set('api', mutation);
      return (
        <button type="button" onClick={() => mutation.mutate()}>
          実行
        </button>
      );
    };

    renderWithProviders(<Harness />);
    const button = screen.getByRole('button', { name: '実行' });
    const clickAndWait = async (expectedCount: number) => {
      fireEvent.click(button);
      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalledTimes(expectedCount);
      });
      await waitFor(() => {
        expect(apiRef.get('api')?.state.kind).not.toBe('pending');
      });
    };

    await clickAndWait(1);
    await clickAndWait(2);
    await clickAndWait(3);
    await clickAndWait(4);
    await clickAndWait(5);
    await clickAndWait(6);
    act(() => {
      apiRef.get('api')?.resetIdempotencyKey();
    });
    await clickAndWait(7);

    expect(listIdempotencyKeys(fetchMock)).toEqual([
      'key-1',
      'key-1',
      'key-1',
      'key-1',
      'key-2',
      'key-3',
      'key-4',
    ]);
  });

  it('concurrency: allow の重複呼び出しは互いに異なる IdempotencyKey を割り当てる', async () => {
    const seq = { value: 0 };
    const seenKeys: string[] = [];
    const resolvers: Array<(value: Result<string, ApiError>) => void> = [];

    const Harness = () => {
      const mutation = useAppMutation<string, string>({
        concurrency: 'allow',
        newIdempotencyKey: () => {
          seq.value += 1;
          return IdempotencyKeySchema.parse(`allow-${seq.value}`);
        },
        mutationFn: (_variables, meta) => {
          seenKeys.push(meta.idempotencyKey);
          return ResultAsync.fromSafePromise(
            new Promise<Result<string, ApiError>>((resolve) => {
              resolvers.push(resolve);
            }),
          ).andThen((result) => result);
        },
      });
      return (
        <button
          type="button"
          onClick={() => {
            mutation.mutate('A');
            mutation.mutate('B');
          }}
        >
          並列送信
        </button>
      );
    };

    renderWithProviders(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: '並列送信' }));
    await waitFor(() => {
      expect(resolvers).toHaveLength(2);
    });
    expect(seenKeys).toEqual(['allow-1', 'allow-2']);
    resolvers[0]?.(ok('A'));
    resolvers[1]?.(ok('B'));
  });

  it('onSuccess 内で即座に次の mutate を呼ぶと新しい IdempotencyKey で実行される', async () => {
    const seq = { value: 0 };
    const fetchMock = stubFetch(async () => newJsonResponse('saved'));
    const apiRef = new Map<'api', AppMutationResult<string>>();

    const Harness = () => {
      const mutation = useAppMutation({
        request: saveMemo,
        affectedQueries: noAffectedQueries,
        newIdempotencyKey: () => {
          seq.value += 1;
          return IdempotencyKeySchema.parse(`chain-${seq.value}`);
        },
        onSuccess: () => {
          if (fetchMock.mock.calls.length === 1) {
            apiRef.get('api')?.mutate();
          }
        },
      });
      apiRef.set('api', mutation);
      return (
        <button type="button" onClick={() => mutation.mutate()}>
          連続保存
        </button>
      );
    };

    renderWithProviders(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: '連続保存' }));
    await waitFor(() => {
      expect(listIdempotencyKeys(fetchMock)).toEqual(['chain-1', 'chain-2']);
    });
  });

  it('送信の途中で予期しない例外が出てもロックが解放され次の mutate が実行できる', async () => {
    const fetchMock = stubFetch(async () => newJsonResponse('recovered')).mockImplementationOnce(
      () => {
        throw new Error('unexpected boom');
      },
    );
    const apiRef = new Map<'api', AppMutationResult<string>>();

    const Harness = () => {
      const mutation = useAppMutation({
        request: saveMemo,
        affectedQueries: noAffectedQueries,
      });
      apiRef.set('api', mutation);
      return (
        <div>
          <button type="button" onClick={() => mutation.mutate()}>
            実行
          </button>
          <span data-testid="state">{mutation.state.kind}</span>
        </div>
      );
    };

    renderWithProviders(<Harness />);
    const button = screen.getByRole('button', { name: '実行' });
    fireEvent.click(button);
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(apiRef.get('api')?.state.kind).not.toBe('pending');
    });

    fireEvent.click(button);
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
    await waitFor(() => {
      expect(screen.getByTestId('state').textContent).toBe('success');
    });
  });
});

const ClientSchema = z.object({ id: z.string(), version: z.number() }).strict().readonly();
type Client = z.infer<typeof ClientSchema>;

const updateClient = ({ id, version }: Client): ApiMutationRequest<Client> =>
  apiMutation({
    method: 'PATCH',
    path: '/api/clients/{id}',
    params: { id },
    body: { version },
    schema: ClientSchema,
  });

const newClientResponse = (version: number): Response =>
  new Response(JSON.stringify({ id: 'c-1', version }));

describe('useAppMutation の request', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('1 回の mutate で 1 リクエストを送り、失敗の再試行では同じキー、成功後は新しいキーを付ける', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce(newErrorResponse('UNAVAILABLE', 503, true))
      .mockResolvedValueOnce(newClientResponse(2))
      .mockResolvedValueOnce(newErrorResponse('INVALID_ARGUMENT', 400, false))
      .mockResolvedValueOnce(newClientResponse(3));
    vi.stubGlobal('fetch', fetchMock);
    const seq = { value: 0 };

    const Harness = () => {
      const mutation = useAppMutation({
        request: updateClient,
        affectedQueries: () => ({ invalidate: [] }),
        newIdempotencyKey: () => {
          seq.value += 1;
          return IdempotencyKeySchema.parse(`key-${seq.value}`);
        },
      });
      const { state } = mutation;
      return (
        <>
          <button type="button" onClick={() => mutation.mutate({ id: 'c-1', version: 1 })}>
            保存
          </button>
          <span data-testid="state">
            {state.kind === 'error' ? state.error.kind : state.kind}
            {state.kind === 'success' ? state.data.version : ''}
          </span>
          <span data-testid="version-error">{mutation.fieldErrors.get('version') ?? ''}</span>
        </>
      );
    };

    renderWithProviders(<Harness />);
    const saveAndRead = async (expectedCount: number) => {
      fireEvent.click(screen.getByRole('button', { name: '保存' }));
      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalledTimes(expectedCount);
        expect(screen.getByTestId('state').textContent).not.toBe('pending');
      });
      return screen.getByTestId('state').textContent;
    };

    expect(await saveAndRead(1)).toBe('NetworkError');
    expect(await saveAndRead(2)).toBe('ApiError');
    expect(await saveAndRead(3)).toBe('success2');
    expect(await saveAndRead(4)).toBe('ApiError');
    expect(screen.getByTestId('version-error').textContent).toBe('版が古くなっています');
    expect(await saveAndRead(5)).toBe('success3');

    expect(
      fetchMock.mock.calls.map(([, init]) =>
        new Headers(init?.headers).get(IDEMPOTENCY_KEY_HEADER),
      ),
    ).toEqual(['key-1', 'key-1', 'key-1', 'key-2', 'key-3']);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/clients/c-1');
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ method: 'PATCH', body: '{"version":1}' });
  });

  type SaveInput = {
    readonly id: string;
    readonly notify: boolean;
    readonly body: { readonly name?: string; readonly tag?: string };
  };

  const FIRST_INPUT: SaveInput = { id: 'c-1', notify: false, body: { name: 'A', tag: 'x' } };

  const openSaveForm = (fetchMock: Mock<typeof fetch>) => {
    vi.stubGlobal('fetch', fetchMock);
    const results = new Map<'latest', AppMutationResult<Client, SaveInput>>();

    const Harness = () => {
      const mutation = useAppMutation({
        request: ({ id, notify, body }: SaveInput) =>
          apiMutation({
            method: 'PUT',
            path: '/api/clients/{id}',
            params: { id },
            query: { notify },
            body,
            schema: ClientSchema,
          }),
        affectedQueries: () => ({ invalidate: [] }),
      });
      results.set('latest', mutation);
      return null;
    };

    renderWithProviders(<Harness />);
    return {
      save: async (input: SaveInput) => {
        await act(async () => {
          await results.get('latest')?.mutateAsync(input);
        });
      },
      readKeys: () =>
        fetchMock.mock.calls.map(([, init]) =>
          new Headers(init?.headers).get(IDEMPOTENCY_KEY_HEADER),
        ),
    };
  };

  it.each<readonly [string, SaveInput, boolean]>([
    ['同じ内容', { ...FIRST_INPUT, body: { ...FIRST_INPUT.body } }, true],
    ['本文のキーの順序だけが違う内容', { ...FIRST_INPUT, body: { tag: 'x', name: 'A' } }, true],
    ['本文が違う内容', { ...FIRST_INPUT, body: { name: 'B', tag: 'x' } }, false],
    ['クエリが違う内容', { ...FIRST_INPUT, notify: true }, false],
    ['パスパラメータが違う内容', { ...FIRST_INPUT, id: 'c-2' }, false],
  ])('通信エラーの後に%sを送るとき、同じキーを使うか: %#', async (_label, next, reusesKey) => {
    const form = openSaveForm(vi.fn<typeof fetch>().mockRejectedValue(new TypeError('offline')));

    await form.save(FIRST_INPUT);
    await form.save(next);

    const [first, second] = form.readKeys();
    expect(second).toMatch(/^[0-9a-f-]{36}$/);
    expect(first === second).toBe(reusesKey);
  });

  it('成功した後は、同じ内容でも新しいキーを使う', async () => {
    const form = openSaveForm(vi.fn<typeof fetch>(async () => newClientResponse(1)));

    await form.save(FIRST_INPUT);
    await form.save(FIRST_INPUT);

    const [first, second] = form.readKeys();
    expect(second).toMatch(/^[0-9a-f-]{36}$/);
    expect(second).not.toBe(first);
  });

  const openPendingSave = async () => {
    const resolvers: Array<(response: Response) => void> = [];
    const pending = new Promise<Response>((resolve) => {
      resolvers.push(resolve);
    });
    const fetchMock = vi
      .fn<typeof fetch>(async () => newClientResponse(9))
      .mockReturnValueOnce(pending);
    vi.stubGlobal('fetch', fetchMock);
    const onSuccess = vi.fn();
    const onError = vi.fn();
    const results = new Map<'latest', AppMutationResult<Client, Client>>();

    const Harness = () => {
      const mutation = useAppMutation({
        request: updateClient,
        affectedQueries: () => ({ invalidate: [] }),
        onSuccess,
        onError,
      });
      results.set('latest', mutation);
      return <span data-testid="state">{mutation.state.kind}</span>;
    };

    renderWithProviders(<Harness />);
    const submit = (version: number) => {
      const submitted = results.get('latest')?.mutateAsync({ id: 'c-1', version });
      if (submitted === undefined) {
        throw new Error('フックが描画されていません');
      }
      return submitted;
    };
    const first = submit(1);
    await waitFor(() => {
      expect(screen.getByTestId('state').textContent).toBe('pending');
    });

    return {
      first,
      submit,
      mutate: (version: number) => {
        act(() => {
          results.get('latest')?.mutate({ id: 'c-1', version });
        });
      },
      complete: async () => {
        resolvers[0]?.(newClientResponse(2));
        await waitFor(() => {
          expect(screen.getByTestId('state').textContent).toBe('success');
        });
      },
      readBodies: () => fetchMock.mock.calls.map(([, init]) => init?.body),
      onSuccess,
      onError,
    };
  };

  it('送信中に同じ内容が来たら送らず、進行中の結果を共有する', async () => {
    const form = await openPendingSave();

    form.mutate(1);
    const second = form.submit(1);
    await form.complete();

    expect((await form.first)._unsafeUnwrap()).toEqual({ id: 'c-1', version: 2 });
    expect((await second)._unsafeUnwrap()).toEqual({ id: 'c-1', version: 2 });
    expect(form.readBodies()).toEqual(['{"version":1}']);
    expect(form.onSuccess).toHaveBeenCalledTimes(1);
    expect(form.onError).not.toHaveBeenCalled();
    expect(screen.queryByTestId('keel.toast.error')).toBeNull();
  });

  it('送信中に違う内容で mutate すると、送らずにトーストと onError で知らせ、進行中の更新は続ける', async () => {
    const form = await openPendingSave();

    form.mutate(5);

    expect(screen.getByTestId('keel.toast.error').textContent).toBe(
      '前の操作を処理しているため、この操作は実行しませんでした。完了してからもう一度お試しください。',
    );
    expect(form.onError.mock.calls).toEqual([
      [
        { kind: 'NotSent', reason: 'RequestInFlight' },
        { id: 'c-1', version: 5 },
      ],
    ]);
    expect(screen.getByTestId('state').textContent).toBe('pending');

    await form.complete();
    expect(form.readBodies()).toEqual(['{"version":1}']);
    expect(form.onSuccess.mock.calls).toEqual([
      [
        { id: 'c-1', version: 2 },
        { id: 'c-1', version: 1 },
      ],
    ]);
  });

  it('送信中に違う内容で mutateAsync すると、進行中の結果ではなく失敗を返し、完了後は送れる', async () => {
    const form = await openPendingSave();

    const rejected = await act(async () => form.submit(5));
    expect(rejected._unsafeUnwrapErr()).toEqual({ kind: 'NotSent', reason: 'RequestInFlight' });

    await form.complete();
    const accepted = await act(async () => form.submit(5));

    expect(accepted._unsafeUnwrap()).toEqual({ id: 'c-1', version: 9 });
    expect(form.readBodies()).toEqual(['{"version":1}', '{"version":5}']);
  });

  const openThrowingForm = (fetchMock: Mock<typeof fetch>) => {
    vi.stubGlobal('fetch', fetchMock);
    const onError = vi.fn();
    const results = new Map<'latest', AppMutationResult<Client, Client>>();

    const Harness = () => {
      const mutation = useAppMutation({
        request: (client: Client) => {
          if (client.version < 0) {
            throw new TypeError("Cannot read properties of undefined (reading 'id')");
          }
          return updateClient(client);
        },
        affectedQueries: () => ({ invalidate: [] }),
        onError,
      });
      results.set('latest', mutation);
      const { state } = mutation;
      return (
        <>
          <span data-testid="state">{state.kind === 'error' ? state.error.kind : state.kind}</span>
          <span data-testid="version-error">{mutation.fieldErrors.get('version') ?? ''}</span>
        </>
      );
    };

    renderWithProviders(<Harness />);
    return {
      onError,
      mutate: (version: number) => {
        act(() => {
          results.get('latest')?.mutate({ id: 'c-1', version });
        });
      },
      waitForState: async (state: string) => {
        await waitFor(() => {
          expect(screen.getByTestId('state').textContent).toBe(state);
        });
      },
      readKeys: () =>
        fetchMock.mock.calls.map(([, init]) =>
          new Headers(init?.headers).get(IDEMPOTENCY_KEY_HEADER),
        ),
    };
  };

  it('request が例外を投げると、送らずにトーストと onError で知らせ、次の操作は送れる', async () => {
    const form = openThrowingForm(
      vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(newErrorResponse('INVALID_ARGUMENT', 400, false))
        .mockResolvedValueOnce(newClientResponse(2)),
    );
    form.mutate(1);
    await form.waitForState('ApiError');
    expect(screen.getByTestId('version-error').textContent).toBe('版が古くなっています');
    form.onError.mockClear();

    form.mutate(-1);
    await form.waitForState('NotSent');

    expect(form.readKeys()).toHaveLength(1);
    expect(form.onError.mock.calls).toEqual([
      [
        { kind: 'NotSent', reason: 'InvalidRequest' },
        { id: 'c-1', version: -1 },
      ],
    ]);
    expect(screen.getAllByTestId('keel.toast.error').map((toast) => toast.textContent)).toContain(
      '送信する内容を作成できなかったため、この操作は実行しませんでした。画面を読み込み直してもう一度お試しください。',
    );
    expect(screen.getByTestId('version-error').textContent).toBe('');

    form.mutate(1);
    await form.waitForState('success');
    expect(form.readKeys()).toHaveLength(2);
  });

  it('通信エラーの後に request が例外を投げても、同じ内容の再試行では同じキーを使う', async () => {
    const form = openThrowingForm(
      vi
        .fn<typeof fetch>()
        .mockRejectedValueOnce(new TypeError('offline'))
        .mockResolvedValueOnce(newClientResponse(2)),
    );
    form.mutate(1);
    await form.waitForState('NetworkError');
    form.mutate(-1);
    await form.waitForState('NotSent');
    form.mutate(1);
    await form.waitForState('success');

    const [first, second] = form.readKeys();
    expect(second).toMatch(/^[0-9a-f-]{36}$/);
    expect(second).toBe(first);
  });

  it('送信中に request が例外を投げると、送信中の更新を続け、操作を実行しなかったことを知らせる', async () => {
    const resolvers: Array<(response: Response) => void> = [];
    const form = openThrowingForm(
      vi.fn<typeof fetch>().mockReturnValueOnce(
        new Promise<Response>((resolve) => {
          resolvers.push(resolve);
        }),
      ),
    );
    form.mutate(1);
    await form.waitForState('pending');

    form.mutate(-1);

    expect(form.onError.mock.calls).toEqual([
      [
        { kind: 'NotSent', reason: 'RequestInFlight' },
        { id: 'c-1', version: -1 },
      ],
    ]);
    expect(screen.getByTestId('state').textContent).toBe('pending');

    resolvers[0]?.(newClientResponse(2));
    await form.waitForState('success');
    expect(form.readKeys()).toHaveLength(1);
  });

  it('request の型から、変数と応答の型を導く', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(newClientResponse(2)));
    const onSuccess = vi.fn();

    const Harness = () => {
      const mutation = useAppMutation({
        request: updateClient,
        affectedQueries: () => ({ invalidate: [] }),
        onSuccess: (data, variables) => {
          expectTypeOf(data).toEqualTypeOf<Client>();
          expectTypeOf(variables).toEqualTypeOf<Client>();
          onSuccess(data, variables);
        },
      });
      expectTypeOf(mutation).toEqualTypeOf<AppMutationResult<Client, Client>>();
      return (
        <button type="button" onClick={() => mutation.mutate({ id: 'c-1', version: 1 })}>
          保存
        </button>
      );
    };

    renderWithProviders(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => {
      expect(onSuccess.mock.calls).toEqual([
        [
          { id: 'c-1', version: 2 },
          { id: 'c-1', version: 1 },
        ],
      ]);
    });
  });
});

describe('useAppMutation の request の例外の記録', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const openForm = (request: (client: Client) => ApiMutationRequest<Client>) => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const Harness = () => {
      const mutation = useAppMutation({
        request,
        affectedQueries: () => ({ invalidate: [] }),
      });
      const { state } = mutation;
      return (
        <>
          <button type="button" onClick={() => mutation.mutate({ id: 'c-1', version: 1 })}>
            保存
          </button>
          <span data-testid="state">{state.kind === 'error' ? state.error.kind : state.kind}</span>
        </>
      );
    };

    renderWithProviders(<Harness />);
    return {
      errorSpy,
      save: async (settled: string) => {
        fireEvent.click(screen.getByRole('button', { name: '保存' }));
        await waitFor(() => {
          expect(screen.getByTestId('state').textContent).toBe(settled);
        });
      },
    };
  };

  it.each<readonly [string, unknown]>([
    ['Error', new TypeError("Cannot read properties of undefined (reading 'id')")],
    ['文字列', '取引先が選ばれていません'],
    ['undefined', undefined],
  ])(
    'request が投げた値（%s）を、加工せずに console.error へ 1 回だけ渡す',
    async (_label, thrown) => {
      const form = openForm(() => {
        throw thrown;
      });

      await form.save('NotSent');

      expect(form.errorSpy).toHaveBeenCalledTimes(1);
      expect(form.errorSpy.mock.calls[0]).toHaveLength(2);
      expect(form.errorSpy.mock.calls[0]?.[0]).toBe(
        'useAppMutation の request が例外を投げたため、送信しませんでした。request は例外を投げずに apiMutation の記述を返し、組み立てられない入力は mutate を呼ぶ前に検証してください',
      );
      expect(form.errorSpy.mock.calls[0]?.[1]).toBe(thrown);
    },
  );

  it.each<readonly [string, string, () => Promise<Response>]>([
    ['成功', 'success', async () => newClientResponse(2)],
    ['API のエラー', 'ApiError', async () => newErrorResponse('INVALID_ARGUMENT', 400, false)],
  ])(
    'request が例外を投げなければ、%sでは console.error を呼ばない',
    async (_label, settled, respond) => {
      vi.stubGlobal('fetch', vi.fn<typeof fetch>(respond));
      const form = openForm(updateClient);

      await form.save(settled);

      expect(form.errorSpy).not.toHaveBeenCalled();
    },
  );

  it('送信中に違う内容で送ろうとしただけでは console.error を呼ばない', async () => {
    const versions = [1, 2];
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async () => new Promise<Response>(() => {})),
    );
    const form = openForm(({ id }) => updateClient({ id, version: versions.shift() ?? 0 }));
    await form.save('pending');

    await form.save('pending');

    expect((await screen.findByTestId('keel.toast.error')).textContent).toContain(
      '前の操作を処理しているため',
    );
    expect(form.errorSpy).not.toHaveBeenCalled();
  });
});

const clientQueryKeys = defineQueryKeys('clients', {
  list: queryParams<[]>(),
  detail: queryParams<[id: string | null]>(),
});

const deleteClient = ({ id, version }: Client): ApiMutationRequest<Client, 'DELETE'> =>
  apiMutation({
    method: 'DELETE',
    path: '/api/clients/{id}',
    params: { id },
    query: { version },
    schema: ClientSchema,
  });

const LIST_REQUEST = 'GET /api/clients';
const DETAIL_REQUEST = 'GET /api/clients/c-1';
const DELETE_REQUEST = 'DELETE /api/clients/c-1?version=1';

const DELETED_CLIENT: (client: Client) => Required<AffectedQueries> = ({ id }) => ({
  invalidate: [{ queryKey: clientQueryKeys.list.all }],
  remove: [{ queryKey: clientQueryKeys.detail.key(id) }],
});

const openClientDetail = async (options: {
  readonly affectedQueries: (client: Client) => Required<AffectedQueries>;
  readonly deleteResponse: () => Response;
  readonly closesOnSuccess: boolean;
}) => {
  const requests: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input, init) => {
      requests.push(`${init?.method} ${String(input)}`);
      return init?.method === 'DELETE' ? options.deleteResponse() : newClientResponse(1);
    }),
  );

  const Detail = ({ onClose }: { readonly onClose: () => void }) => {
    const detail = useQuery({
      queryKey: clientQueryKeys.detail.key('c-1'),
      queryFn: async () =>
        apiGet({ path: '/api/clients/{id}', params: { id: 'c-1' }, schema: ClientSchema }),
    });
    const mutation = useAppMutation({
      request: deleteClient,
      affectedQueries: options.affectedQueries,
      onSuccess: () => {
        if (options.closesOnSuccess) {
          onClose();
        }
      },
    });
    return (
      <>
        <span data-testid="detail">{detail.isSuccess ? 'loaded' : 'loading'}</span>
        <span data-testid="state">{mutation.state.kind}</span>
        <button type="button" onClick={() => mutation.mutate({ id: 'c-1', version: 1 })}>
          削除
        </button>
      </>
    );
  };

  const Page = () => {
    const [open, setOpen] = useState(true);
    const list = useQuery({
      queryKey: clientQueryKeys.list.key(),
      queryFn: async () => apiGet({ path: '/api/clients', schema: ClientSchema }),
    });
    useQuery({ queryKey: clientQueryKeys.detail.key(null), queryFn: skipToken });
    return (
      <>
        <span data-testid="list">{list.isSuccess && !list.isFetching ? 'loaded' : 'loading'}</span>
        <button type="button" onClick={() => setOpen(!open)}>
          開閉
        </button>
        {open ? <Detail onClose={() => setOpen(false)} /> : null}
      </>
    );
  };

  const queryClient = createKeelQueryClient();
  render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <Page />
      </ToastProvider>
    </QueryClientProvider>,
  );
  await waitFor(() => {
    expect(screen.getByTestId('list').textContent).toBe('loaded');
    expect(screen.getByTestId('detail').textContent).toBe('loaded');
  });
  requests.splice(0);

  return {
    requests,
    toggleDetail: () => fireEvent.click(screen.getByRole('button', { name: '開閉' })),
    deleteAndSettle: async (settled: string | null) => {
      fireEvent.click(screen.getByRole('button', { name: '削除' }));
      await waitFor(() => {
        expect(screen.queryByTestId('state')?.textContent ?? null).toBe(settled);
        expect(queryClient.isFetching()).toBe(0);
        expect(screen.getByTestId('list').textContent).toBe('loaded');
      });
    },
    isDetailCached: () => queryClient.getQueryData(clientQueryKeys.detail.key('c-1')) !== undefined,
  };
};

describe('useAppMutation の affectedQueries', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('削除した対象を表示したままでも再取得せず、表示をやめた時点でキャッシュから消す', async () => {
    const page = await openClientDetail({
      affectedQueries: DELETED_CLIENT,
      deleteResponse: () => newClientResponse(1),
      closesOnSuccess: false,
    });

    await page.deleteAndSettle('success');
    expect(page.requests).toEqual([DELETE_REQUEST, LIST_REQUEST]);

    page.toggleDetail();
    expect(page.isDetailCached()).toBe(false);

    page.toggleDetail();
    expect(screen.getByTestId('detail').textContent).toBe('loading');
    await waitFor(() => {
      expect(screen.getByTestId('detail').textContent).toBe('loaded');
    });
    expect(page.requests).toEqual([DELETE_REQUEST, LIST_REQUEST, DETAIL_REQUEST]);
    page.toggleDetail();
    expect(page.isDetailCached()).toBe(true);
  });

  it('onSuccess で詳細を閉じると、一覧だけを再取得し、削除した対象をキャッシュに残さない', async () => {
    const page = await openClientDetail({
      affectedQueries: DELETED_CLIENT,
      deleteResponse: () => newClientResponse(1),
      closesOnSuccess: true,
    });

    await page.deleteAndSettle(null);

    expect(page.requests).toEqual([DELETE_REQUEST, LIST_REQUEST]);
    expect(page.isDetailCached()).toBe(false);
  });

  it('機能全体を無効化しても、削除した対象は再取得しない', async () => {
    const page = await openClientDetail({
      affectedQueries: (client) => ({
        ...DELETED_CLIENT(client),
        invalidate: [{ queryKey: clientQueryKeys.all }],
      }),
      deleteResponse: () => newClientResponse(1),
      closesOnSuccess: false,
    });

    await page.deleteAndSettle('success');

    expect(page.requests).toEqual([DELETE_REQUEST, LIST_REQUEST]);
  });

  it('競合（ABORTED）では何も消さず、影響するクエリを 1 回ずつ再取得する', async () => {
    const page = await openClientDetail({
      affectedQueries: (client) => ({
        ...DELETED_CLIENT(client),
        invalidate: [{ queryKey: clientQueryKeys.all }],
      }),
      deleteResponse: () => newErrorResponse('ABORTED', 409, false),
      closesOnSuccess: false,
    });

    await page.deleteAndSettle('error');

    expect(page.requests.toSorted()).toEqual(
      [DELETE_REQUEST, LIST_REQUEST, DETAIL_REQUEST].toSorted(),
    );
    expect(page.isDetailCached()).toBe(true);
  });

  it('競合以外の失敗では再取得しない', async () => {
    const page = await openClientDetail({
      affectedQueries: DELETED_CLIENT,
      deleteResponse: () => newErrorResponse('PERMISSION_DENIED', 403, false),
      closesOnSuccess: false,
    });

    await page.deleteAndSettle('error');

    expect(page.requests).toEqual([DELETE_REQUEST]);
    expect(page.isDetailCached()).toBe(true);
  });
});
