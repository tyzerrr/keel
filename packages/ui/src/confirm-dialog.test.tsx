import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { ConfirmDialog } from './confirm-dialog.tsx';
import type { ConfirmDialogProps } from './confirm-dialog.type.ts';
import { Modal } from './modal.tsx';

afterEach(cleanup);

describe('ConfirmDialog', () => {
  it('open が false のときは何も描画しない', () => {
    render(
      <ConfirmDialog
        testId="invoice.delete-confirm"
        open={false}
        title="請求書を削除"
        description="この請求書を削除しますか？"
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByTestId('invoice.delete-confirm')).toBeNull();
  });

  it('open が true のときタイトル・本文・既定ラベルの確認とキャンセルボタンを描画する', () => {
    render(
      <ConfirmDialog
        testId="invoice.delete-confirm"
        open
        title="請求書を削除"
        description="この操作は取り消せません。"
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    const dialog = screen.getByRole('dialog', { name: '請求書を削除' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.getAttribute('data-testid')).toBe('invoice.delete-confirm');

    const description = screen.getByTestId('invoice.delete-confirm.description');
    expect(description.textContent).toBe('この操作は取り消せません。');

    const cancelButton = screen.getByTestId('invoice.delete-confirm.cancel-btn');
    expect(cancelButton.textContent).toBe('キャンセル');
    expect(cancelButton.className).toBe('keel-btn keel-btn--secondary');
    expect(cancelButton.getAttribute('type')).toBe('button');

    const confirmButton = screen.getByTestId('invoice.delete-confirm.confirm-btn');
    expect(confirmButton.textContent).toBe('確認');
    expect(confirmButton.className).toBe('keel-btn keel-btn--primary');
    expect(confirmButton.getAttribute('type')).toBe('button');
    expect(confirmButton.getAttribute('aria-busy')).toBeNull();
  });

  it('confirmLabel・cancelLabel・confirmVariant を反映し、確認クリックで onConfirm を呼ぶ', async () => {
    const user = userEvent.setup();
    const handleConfirm = vi.fn();
    const handleCancel = vi.fn();
    render(
      <ConfirmDialog
        testId="invoice.delete-confirm"
        open
        title="請求書を削除"
        description="本当に削除しますか？"
        confirmLabel="削除する"
        cancelLabel="戻る"
        confirmVariant="danger"
        onConfirm={handleConfirm}
        onCancel={handleCancel}
      />,
    );

    const confirmButton = screen.getByRole('button', { name: '削除する' });
    expect(confirmButton.className).toBe('keel-btn keel-btn--danger');
    expect(screen.getByRole('button', { name: '戻る' }).getAttribute('data-testid')).toBe(
      'invoice.delete-confirm.cancel-btn',
    );

    await user.click(confirmButton);
    expect(handleConfirm).toHaveBeenCalledTimes(1);
    expect(handleCancel).not.toHaveBeenCalled();
  });

  it('キャンセルボタン・閉じるボタン・Escape キーで onCancel を呼び出す', async () => {
    const user = userEvent.setup();
    const handleConfirm = vi.fn();
    const handleCancel = vi.fn();
    render(
      <ConfirmDialog
        testId="invoice.delete-confirm"
        open
        title="請求書を削除"
        description="本当に削除しますか？"
        onConfirm={handleConfirm}
        onCancel={handleCancel}
      />,
    );

    await user.click(screen.getByTestId('invoice.delete-confirm.cancel-btn'));
    await user.click(screen.getByTestId('invoice.delete-confirm.close-btn'));
    await user.keyboard('{Escape}');

    expect(handleCancel).toHaveBeenCalledTimes(3);
    expect(handleConfirm).not.toHaveBeenCalled();
  });

  it('loading が true のときは確認・キャンセルを無効化し Escape や閉じるでも発火しない', async () => {
    const user = userEvent.setup();
    const handleConfirm = vi.fn();
    const handleCancel = vi.fn();
    render(
      <ConfirmDialog
        testId="invoice.delete-confirm"
        open
        title="請求書を削除"
        description="削除中です"
        confirmLabel="削除中..."
        confirmVariant="danger"
        loading
        onConfirm={handleConfirm}
        onCancel={handleCancel}
      />,
    );

    const confirmButton = screen.getByTestId('invoice.delete-confirm.confirm-btn');
    const cancelButton = screen.getByTestId('invoice.delete-confirm.cancel-btn');
    const closeButton = screen.getByTestId('invoice.delete-confirm.close-btn');

    expect(confirmButton.hasAttribute('disabled')).toBe(true);
    expect(confirmButton.getAttribute('aria-busy')).toBe('true');
    expect(cancelButton.hasAttribute('disabled')).toBe(true);

    await user.click(confirmButton);
    await user.click(cancelButton);
    await user.click(closeButton);
    await user.keyboard('{Escape}');

    expect(handleConfirm).not.toHaveBeenCalled();
    expect(handleCancel).not.toHaveBeenCalled();
  });

  it('開いている Modal に loading の ConfirmDialog を重ねたとき Escape で背面の onClose も onCancel も呼ばれない', async () => {
    const user = userEvent.setup();
    const rearClose = vi.fn();
    const handleCancel = vi.fn();
    const { rerender } = render(
      <>
        <Modal testId="invoice.detail-modal" open title="請求書詳細" onClose={rearClose}>
          <p>詳細</p>
        </Modal>
        <ConfirmDialog
          testId="invoice.delete-confirm"
          open={false}
          title="請求書を削除"
          description="削除中です"
          loading
          onConfirm={vi.fn()}
          onCancel={handleCancel}
        />
      </>,
    );

    rerender(
      <>
        <Modal testId="invoice.detail-modal" open title="請求書詳細" onClose={rearClose}>
          <p>詳細</p>
        </Modal>
        <ConfirmDialog
          testId="invoice.delete-confirm"
          open
          title="請求書を削除"
          description="削除中です"
          loading
          onConfirm={vi.fn()}
          onCancel={handleCancel}
        />
      </>,
    );

    await user.keyboard('{Escape}');
    expect(rearClose).not.toHaveBeenCalled();
    expect(handleCancel).not.toHaveBeenCalled();
  });

  it('不正な description・confirmVariant・children・data-testid を型で拒否する', () => {
    expectTypeOf<undefined>().not.toExtend<
      ConfirmDialogProps<'invoice.delete-confirm'>['description']
    >();
    expectTypeOf<null>().not.toExtend<
      ConfirmDialogProps<'invoice.delete-confirm'>['description']
    >();
    expectTypeOf<false>().not.toExtend<
      ConfirmDialogProps<'invoice.delete-confirm'>['description']
    >();
    expectTypeOf<'secondary'>().not.toExtend<
      ConfirmDialogProps<'invoice.delete-confirm'>['confirmVariant']
    >();
    expectTypeOf<'danger'>().toExtend<
      ConfirmDialogProps<'invoice.delete-confirm'>['confirmVariant']
    >();
    expectTypeOf<
      ConfirmDialogProps<'invoice.delete-confirm'>['children']
    >().toEqualTypeOf<undefined>();
    expectTypeOf<
      ConfirmDialogProps<'invoice.delete-confirm'>['data-testid']
    >().toEqualTypeOf<undefined>();
  });

  it('空セグメントや大文字始まりを含む testId を型で拒否する', () => {
    expectTypeOf<ConfirmDialogProps<'invoice..confirm'>['testId']>().toBeNever();
    expectTypeOf<ConfirmDialogProps<'invoice.confirm.'>['testId']>().toBeNever();
    expectTypeOf<ConfirmDialogProps<'invoice.Confirm'>['testId']>().toBeNever();
    expectTypeOf<ConfirmDialogProps<string>['testId']>().toBeNever();
  });

  it('ConfirmDialog の props は型引数の testId に対応する ConfirmDialogProps になる', () => {
    expectTypeOf(ConfirmDialog<'invoice.delete-confirm'>)
      .parameter(0)
      .toEqualTypeOf<ConfirmDialogProps<'invoice.delete-confirm'>>();
  });
});
