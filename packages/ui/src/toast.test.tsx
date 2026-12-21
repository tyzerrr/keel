import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Profiler, useEffect } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider, useToast, useToastActions } from './toast.tsx';
import { type ToastActions, type ToastId, ToastIdSchema } from './toast.type.ts';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const ToastTrigger = () => {
  const { toasts, push, dismiss } = useToast();
  return (
    <div>
      <button type="button" onClick={() => push('success', '保存しました')}>
        成功を追加
      </button>
      <button type="button" onClick={() => push('error', '失敗しました')}>
        エラーを追加
      </button>
      <button type="button" onClick={() => push('info', '更新しました')}>
        情報を追加
      </button>
      <button
        type="button"
        onClick={() => {
          const first = toasts[0];
          if (first) {
            dismiss(first.id);
          }
        }}
      >
        先頭を閉じる
      </button>
      <span data-testid="toast-ids">{toasts.map((item) => item.id).join(',')}</span>
    </div>
  );
};

describe('ToastProvider / useToast', () => {
  it('push したトーストを aria-live=polite のビューポート内に role=status と種別ごとの testId で描画する', () => {
    render(
      <ToastProvider>
        <ToastTrigger />
      </ToastProvider>,
    );

    const viewport = screen.getByTestId('keel.toast-viewport');
    expect(viewport.getAttribute('aria-live')).toBe('polite');

    fireEvent.click(screen.getByRole('button', { name: '成功を追加' }));
    fireEvent.click(screen.getByRole('button', { name: 'エラーを追加' }));
    fireEvent.click(screen.getByRole('button', { name: '情報を追加' }));

    const successToast = screen.getByTestId('keel.toast.success');
    const errorToast = screen.getByTestId('keel.toast.error');
    const infoToast = screen.getByTestId('keel.toast.info');

    expect(successToast.getAttribute('role')).toBe('status');
    expect(successToast.textContent).toBe('保存しました');
    expect(errorToast.getAttribute('role')).toBe('status');
    expect(errorToast.textContent).toBe('失敗しました');
    expect(infoToast.getAttribute('role')).toBe('status');
    expect(infoToast.textContent).toBe('更新しました');
    expect(screen.getByTestId('toast-ids').textContent).toBe('1,2,3');
  });

  it('各 ToastProvider インスタンスが独立した state から ID を採番する', () => {
    const first = render(
      <ToastProvider>
        <ToastTrigger />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: '成功を追加' }));
    expect(screen.getByTestId('toast-ids').textContent).toBe('1');
    first.unmount();

    render(
      <ToastProvider>
        <ToastTrigger />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: '成功を追加' }));
    expect(screen.getByTestId('toast-ids').textContent).toBe('1');
  });

  it('dismiss で指定した ID のトーストだけを消去できる', () => {
    render(
      <ToastProvider>
        <ToastTrigger />
      </ToastProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: '成功を追加' }));
    fireEvent.click(screen.getByRole('button', { name: 'エラーを追加' }));
    expect(screen.getAllByRole('status')).toHaveLength(2);

    fireEvent.click(screen.getByRole('button', { name: '先頭を閉じる' }));
    expect(screen.queryByTestId('keel.toast.success')).toBeNull();
    const remaining = screen.getByTestId('keel.toast.error');
    expect(remaining.getAttribute('role')).toBe('status');
    expect(remaining.textContent).toBe('失敗しました');
  });

  it('push が採番した ToastId を返し、その ID で該当トーストだけを dismiss できる', () => {
    const PushAndDismiss = () => {
      const { push, dismiss } = useToast();
      return (
        <button
          type="button"
          onClick={() => {
            push('success', '保存しました');
            const id = push('info', '処理中');
            push('error', '失敗しました');
            if (id !== null) {
              dismiss(id);
            }
          }}
        >
          追加して閉じる
        </button>
      );
    };

    render(
      <ToastProvider>
        <PushAndDismiss />
      </ToastProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: '追加して閉じる' }));

    expect(screen.queryByTestId('keel.toast.info')).toBeNull();
    expect(screen.getAllByRole('status').map((toast) => toast.getAttribute('data-testid'))).toEqual(
      ['keel.toast.success', 'keel.toast.error'],
    );
    expect(screen.getByTestId('keel.toast.success').textContent).toBe('保存しました');
    expect(screen.getByTestId('keel.toast.error').textContent).toBe('失敗しました');
  });

  it('5秒後にトーストを自動的に消去する', () => {
    vi.useFakeTimers();
    render(
      <ToastProvider>
        <ToastTrigger />
      </ToastProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: '成功を追加' }));
    expect(screen.getByTestId('keel.toast.success').getAttribute('role')).toBe('status');

    act(() => {
      vi.advanceTimersByTime(4999);
    });
    expect(screen.queryByTestId('keel.toast.success')).not.toBeNull();
    expect(screen.getByTestId('keel.toast.success').textContent).toBe('保存しました');

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByTestId('keel.toast.success')).toBeNull();
  });

  it('ToastProvider の外で useToast を使っても例外を投げず、マウント時点と操作時に console.error を記録する', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const pushResults: unknown[] = [];

    const OutsideConsumer = () => {
      const toast = useToast();
      return (
        <div>
          <button type="button" onClick={() => pushResults.push(toast.push('info', '外部通知'))}>
            外部 push
          </button>
          <button type="button" onClick={() => toast.dismiss(ToastIdSchema.parse(1))}>
            外部 dismiss
          </button>
          <span data-testid="outside-count">{toast.toasts.length}</span>
        </div>
      );
    };

    render(<OutsideConsumer />);

    expect(screen.getByTestId('outside-count').textContent).toBe('0');
    expect(errorSpy).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '外部 push' }));
    fireEvent.click(screen.getByRole('button', { name: '外部 dismiss' }));

    expect(errorSpy).toHaveBeenCalledTimes(3);
    expect(pushResults).toEqual([null]);
    expect(screen.getByTestId('outside-count').textContent).toBe('0');
  });

  it('useToastActions の利用側は兄弟のトースト追加と 5 秒後の自動消去で再レンダリングしない', () => {
    vi.useFakeTimers();
    const onRender = vi.fn();
    const onCommit = vi.fn();

    const ActionsOnly = ({ onRendered }: { readonly onRendered: () => void }) => {
      const { push } = useToastActions();
      useEffect(() => {
        onRendered();
      });
      return (
        <button type="button" onClick={() => push('info', 'アクションから追加')}>
          アクションで追加
        </button>
      );
    };

    render(
      <ToastProvider>
        <Profiler id="actions-only" onRender={onRender}>
          <ActionsOnly onRendered={onCommit} />
        </Profiler>
        <ToastTrigger />
      </ToastProvider>,
    );
    const rendersAfterMount = onRender.mock.calls.length;
    expect(onCommit).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '成功を追加' }));
    fireEvent.click(screen.getByRole('button', { name: 'アクションで追加' }));
    expect(screen.getAllByRole('status')).toHaveLength(2);

    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(screen.queryAllByRole('status')).toHaveLength(0);
    expect(onRender).toHaveBeenCalledTimes(rendersAfterMount);
    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  it('push と dismiss はトーストの増減をまたいで同一の参照を保つ', () => {
    const seen: ToastActions[] = [];
    const record = (actions: ToastActions) => {
      seen.push(actions);
    };

    const Recorder = ({ onActions }: { readonly onActions: (actions: ToastActions) => void }) => {
      const { push, dismiss } = useToast();
      useEffect(() => {
        onActions({ push, dismiss });
      });
      return null;
    };

    render(
      <ToastProvider>
        <Recorder onActions={record} />
        <ToastTrigger />
      </ToastProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: '成功を追加' }));
    fireEvent.click(screen.getByRole('button', { name: 'エラーを追加' }));
    fireEvent.click(screen.getByRole('button', { name: '先頭を閉じる' }));

    expect(seen.length).toBeGreaterThanOrEqual(4);
    const [first] = seen;
    expect(seen.every((actions) => Object.is(actions.push, first?.push))).toBe(true);
    expect(seen.every((actions) => Object.is(actions.dismiss, first?.dismiss))).toBe(true);
  });

  it('存在しない ID や消去済みの ID を dismiss しても useToast の利用側を再レンダリングしない', () => {
    const onCommit = vi.fn();
    const ids: ToastId[] = [];

    const DismissTwice = ({ onRendered }: { readonly onRendered: () => void }) => {
      const { toasts, push, dismiss } = useToast();
      useEffect(() => {
        onRendered();
      });
      return (
        <div>
          <button
            type="button"
            onClick={() => {
              const id = push('info', '一度だけ');
              if (id !== null) {
                ids.push(id);
              }
            }}
          >
            追加
          </button>
          <button
            type="button"
            onClick={() => {
              for (const id of ids) {
                dismiss(id);
              }
            }}
          >
            閉じる
          </button>
          <button type="button" onClick={() => dismiss(ToastIdSchema.parse(999))}>
            未知を閉じる
          </button>
          <span data-testid="dismiss-count">{toasts.length}</span>
        </div>
      );
    };

    render(
      <ToastProvider>
        <DismissTwice onRendered={onCommit} />
      </ToastProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: '追加' }));
    expect(screen.getByTestId('dismiss-count').textContent).toBe('1');
    fireEvent.click(screen.getByRole('button', { name: '閉じる' }));
    expect(screen.getByTestId('dismiss-count').textContent).toBe('0');
    const commitsAfterDismiss = onCommit.mock.calls.length;

    fireEvent.click(screen.getByRole('button', { name: '閉じる' }));
    fireEvent.click(screen.getByRole('button', { name: '未知を閉じる' }));
    expect(screen.getByTestId('dismiss-count').textContent).toBe('0');
    expect(onCommit).toHaveBeenCalledTimes(commitsAfterDismiss);
  });

  it('ToastProvider の外で useToastActions を使うとマウント時に 1 回だけ console.error を記録し、操作ごとにも記録する', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const pushResults: unknown[] = [];

    const OutsideActions = () => {
      const { push, dismiss } = useToastActions();
      return (
        <div>
          <button type="button" onClick={() => pushResults.push(push('info', '外部通知'))}>
            外部 push
          </button>
          <button type="button" onClick={() => dismiss(ToastIdSchema.parse(1))}>
            外部 dismiss
          </button>
        </div>
      );
    };

    render(<OutsideActions />);
    expect(errorSpy).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '外部 push' }));
    fireEvent.click(screen.getByRole('button', { name: '外部 dismiss' }));

    expect(errorSpy).toHaveBeenCalledTimes(3);
    expect(pushResults).toEqual([null]);
  });
});
