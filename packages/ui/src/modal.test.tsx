import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Modal } from './modal.js';

afterEach(cleanup);

describe('Modal', () => {
  it('open が false のときは何も描画しない', () => {
    render(
      <Modal testId="invoice.delete-modal" open={false} title="請求書を削除" onClose={vi.fn()}>
        <p>本当に削除しますか？</p>
      </Modal>,
    );

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByTestId('invoice.delete-modal')).toBeNull();
  });

  it('open が true のとき dialog と aria-modal と aria-labelledby を付与して描画する', () => {
    render(
      <Modal testId="invoice.delete-modal" open title="請求書を削除" onClose={vi.fn()}>
        <p>本当に削除しますか？</p>
      </Modal>,
    );

    const dialog = screen.getByRole('dialog', { name: '請求書を削除' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.getAttribute('data-testid')).toBe('invoice.delete-modal');
    expect(dialog.getAttribute('aria-labelledby')).toBeTruthy();
    expect(screen.getByText('本当に削除しますか？')).toBeTruthy();
  });

  it('閉じるボタンをクリックすると onClose を呼び出す', async () => {
    const user = userEvent.setup();
    const handleClose = vi.fn();
    render(
      <Modal testId="invoice.delete-modal" open title="請求書を削除" onClose={handleClose}>
        <p>内容</p>
      </Modal>,
    );

    const closeButton = screen.getByTestId('invoice.delete-modal.close-btn');
    await user.click(closeButton);
    expect(handleClose).toHaveBeenCalledTimes(1);
  });

  it('Escape キーを押すと onClose を呼び出す', async () => {
    const user = userEvent.setup();
    const handleClose = vi.fn();
    render(
      <Modal testId="invoice.delete-modal" open title="請求書を削除" onClose={handleClose}>
        <p>内容</p>
      </Modal>,
    );

    await user.keyboard('{Escape}');
    expect(handleClose).toHaveBeenCalledTimes(1);
  });

  it('open が false のときは Escape キーを押しても onClose を呼ばない', async () => {
    const user = userEvent.setup();
    const handleClose = vi.fn();
    render(
      <Modal testId="invoice.delete-modal" open={false} title="請求書を削除" onClose={handleClose}>
        <p>内容</p>
      </Modal>,
    );

    await user.keyboard('{Escape}');
    expect(handleClose).not.toHaveBeenCalled();
  });
});
