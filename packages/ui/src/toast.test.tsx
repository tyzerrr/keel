import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider, useToast } from './toast.js';
import { ToastIdSchema } from './toast.type.js';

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
});
