import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { err, errAsync, ok, okAsync, type Result, ResultAsync } from 'neverthrow';
import { type ReactNode, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ApiErrorMessageSchema,
  ApiFieldPathSchema,
  HttpStatusCodeSchema,
  type ApiError,
} from './api-error.type.js';
import { ToastProvider } from './toast.js';
import { useAppMutation } from './use-app-mutation.js';

afterEach(cleanup);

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
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(screen.getByTestId('state').textContent).toBe('pending');
    expect(screen.getByTestId('title-error').textContent).toBe('');
    expect(screen.getByTestId('keel.toast.error').textContent).toBe('入力内容に誤りがあります');
    expect(onError).toHaveBeenCalledTimes(1);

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
});
