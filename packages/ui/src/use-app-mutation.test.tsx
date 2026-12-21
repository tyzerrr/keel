import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { err, errAsync, ok, okAsync, type Result, ResultAsync } from 'neverthrow';
import { Profiler, type ReactNode, useEffect, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ApiErrorMessageSchema,
  ApiFieldPathSchema,
  HttpStatusCodeSchema,
  type ApiError,
} from './api-error.type.ts';
import { ToastProvider, useToast } from './toast.tsx';
import { useAppMutation } from './use-app-mutation.ts';
import type { AppMutationResult } from './use-app-mutation.type.ts';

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

describe('useAppMutation', () => {
  it('Ok を返したとき成功トーストを表示し onSuccess を呼び state を success にする', async () => {
    const user = userEvent.setup();
    const onSuccess = vi.fn();

    const Harness = () => {
      const mutation = useAppMutation<{ readonly id: string }, { readonly title: string }>({
        mutationFn: (variables) => okAsync({ id: `created:${variables.title}` }),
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

    const Harness = () => {
      const mutation = useAppMutation<string>({
        mutationFn: () => okAsync('done'),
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

    const Harness = () => {
      const mutation = useAppMutation<string, { readonly title: string }>({
        mutationFn: () => errAsync(apiError),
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
    const unexpected: ApiError = {
      kind: 'UnexpectedResponse',
      status: HttpStatusCodeSchema.parse(502),
    };

    const Harness = () => {
      const mutation = useAppMutation<string>({
        mutationFn: () => errAsync(unexpected),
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

    const Harness = () => {
      const mutation = useAppMutation<string>({
        mutationFn: () => errAsync(networkError),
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

  it('新しいミューテーション開始時に前回の fieldErrors をクリアし state を pending から success へ遷移させる', async () => {
    const user = userEvent.setup();
    const apiError = makeValidationError();
    let resolveSecond: ((value: string) => void) | undefined;
    let attempt = 0;

    const Harness = () => {
      const mutation = useAppMutation<string>({
        mutationFn: () => {
          attempt += 1;
          if (attempt === 1) {
            return errAsync(apiError);
          }
          const pendingPromise = new Promise<string>((resolve) => {
            resolveSecond = resolve;
          });
          return ResultAsync.fromSafePromise(pendingPromise);
        },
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
    await waitFor(() => {
      expect(screen.getByTestId('title-error').textContent).toBe('件名は必須です');
    });

    await user.click(screen.getByRole('button', { name: '送信' }));
    await waitFor(() => {
      expect(screen.getByTestId('state').textContent).toBe('pending');
      expect(screen.getByTestId('title-error').textContent).toBe('');
    });

    resolveSecond?.('ok');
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
      const mutation = useAppMutation<string>({ mutationFn: () => okAsync('done') });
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
      const mutation = useAppMutation<string>({ mutationFn: () => okAsync('saved') });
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
    const seen: AppMutationResult<string>[] = [];
    const record = (result: AppMutationResult<string>) => {
      seen.push(result);
    };

    const Harness = ({
      onResult,
    }: {
      readonly onResult: (result: AppMutationResult<string>) => void;
    }) => {
      const mutation = useAppMutation<string>({ mutationFn: () => okAsync('saved') });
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
});
