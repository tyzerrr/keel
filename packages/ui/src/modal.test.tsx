import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { Button } from './button.tsx';
import { Modal } from './modal.tsx';
import type { ModalProps } from './modal.type.ts';

const ModalWithTrigger = ({
  open,
  onClose,
  children,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) => (
  <>
    <Button testId="invoice.open-delete-btn">削除</Button>
    <Modal testId="invoice.delete-modal" open={open} title="請求書を削除" onClose={onClose}>
      {children}
    </Modal>
  </>
);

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
    const heading = screen.getByRole('heading', { level: 2, name: '請求書を削除' });
    expect(dialog.getAttribute('aria-labelledby')).toBe(heading.id);
    const body = screen.getByText('本当に削除しますか？');
    expect(body.tagName).toBe('P');
    expect(dialog.contains(body)).toBe(true);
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

  it('IME 変換中の Escape では onClose を呼ばない', () => {
    const handleClose = vi.fn();
    render(
      <Modal testId="invoice.delete-modal" open title="請求書を削除" onClose={handleClose}>
        <p>内容</p>
      </Modal>,
    );

    fireEvent.keyDown(document, { key: 'Escape', isComposing: true });
    expect(handleClose).not.toHaveBeenCalled();
  });

  it('開いたときにモーダル内の最初のフォーカス可能要素へフォーカスを移す', () => {
    const { rerender } = render(
      <ModalWithTrigger open={false} onClose={vi.fn()}>
        <p>内容</p>
      </ModalWithTrigger>,
    );
    screen.getByTestId('invoice.open-delete-btn').focus();

    rerender(
      <ModalWithTrigger open onClose={vi.fn()}>
        <p>内容</p>
      </ModalWithTrigger>,
    );

    expect(document.activeElement).toBe(screen.getByTestId('invoice.delete-modal.close-btn'));
  });

  it('Tab と Shift+Tab でフォーカスがモーダル内を循環し背面へ抜けない', async () => {
    const user = userEvent.setup();
    render(
      <ModalWithTrigger open onClose={vi.fn()}>
        <Button testId="invoice.delete-modal.confirm-btn">削除する</Button>
      </ModalWithTrigger>,
    );
    const closeButton = screen.getByTestId('invoice.delete-modal.close-btn');
    const confirmButton = screen.getByTestId('invoice.delete-modal.confirm-btn');

    expect(document.activeElement).toBe(closeButton);
    await user.tab();
    expect(document.activeElement).toBe(confirmButton);
    await user.tab();
    expect(document.activeElement).toBe(closeButton);
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(confirmButton);
  });

  it('hidden input や tabIndex が負の要素や hidden 配下の要素を含んでも Tab がタブ移動可能な要素だけを循環する', async () => {
    const user = userEvent.setup();
    render(
      <ModalWithTrigger open onClose={vi.fn()}>
        <Button testId="invoice.delete-modal.confirm-btn">削除する</Button>
        <Button testId="invoice.delete-modal.skipped-btn" tabIndex={-1}>
          スキップ
        </Button>
        <div hidden>
          <Button testId="invoice.delete-modal.hidden-btn">非表示</Button>
        </div>
        <input type="hidden" name="version" value="1" />
      </ModalWithTrigger>,
    );
    const closeButton = screen.getByTestId('invoice.delete-modal.close-btn');
    const confirmButton = screen.getByTestId('invoice.delete-modal.confirm-btn');

    expect(document.activeElement).toBe(closeButton);
    await user.tab();
    expect(document.activeElement).toBe(confirmButton);
    await user.tab();
    expect(document.activeElement).toBe(closeButton);
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(confirmButton);
  });

  it('モーダル本文をクリックした後の Shift+Tab と Tab でも背面へ抜けない', async () => {
    const user = userEvent.setup();
    render(
      <ModalWithTrigger open onClose={vi.fn()}>
        <p>内容</p>
        <Button testId="invoice.delete-modal.confirm-btn">削除する</Button>
      </ModalWithTrigger>,
    );
    const dialog = screen.getByTestId('invoice.delete-modal');
    const closeButton = screen.getByTestId('invoice.delete-modal.close-btn');
    const confirmButton = screen.getByTestId('invoice.delete-modal.confirm-btn');

    await user.click(screen.getByText('内容'));
    expect(document.activeElement).toBe(dialog);
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(confirmButton);

    await user.click(screen.getByText('内容'));
    expect(document.activeElement).toBe(dialog);
    await user.tab();
    expect(document.activeElement).toBe(closeButton);
  });

  it('閉じたときに開く前にフォーカスしていた要素へフォーカスを戻す', () => {
    const { rerender } = render(
      <ModalWithTrigger open={false} onClose={vi.fn()}>
        <p>内容</p>
      </ModalWithTrigger>,
    );
    const trigger = screen.getByTestId('invoice.open-delete-btn');
    trigger.focus();

    rerender(
      <ModalWithTrigger open onClose={vi.fn()}>
        <p>内容</p>
      </ModalWithTrigger>,
    );
    rerender(
      <ModalWithTrigger open={false} onClose={vi.fn()}>
        <p>内容</p>
      </ModalWithTrigger>,
    );

    expect(document.activeElement).toBe(trigger);
  });

  it('onClose の参照が変わっても最新の onClose を呼び出す', async () => {
    const user = userEvent.setup();
    const staleClose = vi.fn();
    const latestClose = vi.fn();
    const { rerender } = render(
      <Modal testId="invoice.delete-modal" open title="請求書を削除" onClose={staleClose}>
        <p>内容</p>
      </Modal>,
    );
    rerender(
      <Modal testId="invoice.delete-modal" open title="請求書を削除" onClose={latestClose}>
        <p>内容</p>
      </Modal>,
    );

    await user.keyboard('{Escape}');
    expect(staleClose).not.toHaveBeenCalled();
    expect(latestClose).toHaveBeenCalledTimes(1);
  });

  it('開いている Modal の子として別の Modal を重ねたとき Escape は最前面の onClose だけを呼ぶ', async () => {
    const user = userEvent.setup();
    const rearClose = vi.fn();
    const frontClose = vi.fn();
    const { rerender } = render(
      <Modal testId="invoice.detail-modal" open title="請求書詳細" onClose={rearClose}>
        <Button testId="invoice.detail-modal.delete-btn">削除</Button>
        <Modal testId="invoice.delete-modal" open={false} title="削除確認" onClose={frontClose}>
          <p>削除しますか？</p>
        </Modal>
      </Modal>,
    );

    rerender(
      <Modal testId="invoice.detail-modal" open title="請求書詳細" onClose={rearClose}>
        <Button testId="invoice.detail-modal.delete-btn">削除</Button>
        <Modal testId="invoice.delete-modal" open title="削除確認" onClose={frontClose}>
          <p>削除しますか？</p>
        </Modal>
      </Modal>,
    );

    await user.keyboard('{Escape}');
    expect(frontClose).toHaveBeenCalledTimes(1);
    expect(rearClose).not.toHaveBeenCalled();

    rerender(
      <Modal testId="invoice.detail-modal" open title="請求書詳細" onClose={rearClose}>
        <Button testId="invoice.detail-modal.delete-btn">削除</Button>
        <Modal testId="invoice.delete-modal" open={false} title="削除確認" onClose={frontClose}>
          <p>削除しますか？</p>
        </Modal>
      </Modal>,
    );

    await user.keyboard('{Escape}');
    expect(rearClose).toHaveBeenCalledTimes(1);
  });

  it('開いている Modal の兄弟として別の Modal を重ねたとき Escape は最前面の onClose だけを呼ぶ', async () => {
    const user = userEvent.setup();
    const rearClose = vi.fn();
    const frontClose = vi.fn();
    const { rerender } = render(
      <>
        <Modal testId="invoice.detail-modal" open title="請求書詳細" onClose={rearClose}>
          <Button testId="invoice.detail-modal.delete-btn">削除</Button>
        </Modal>
        <Modal testId="invoice.delete-modal" open={false} title="削除確認" onClose={frontClose}>
          <p>削除しますか？</p>
        </Modal>
      </>,
    );

    rerender(
      <>
        <Modal testId="invoice.detail-modal" open title="請求書詳細" onClose={rearClose}>
          <Button testId="invoice.detail-modal.delete-btn">削除</Button>
        </Modal>
        <Modal testId="invoice.delete-modal" open title="削除確認" onClose={frontClose}>
          <p>削除しますか？</p>
        </Modal>
      </>,
    );

    await user.keyboard('{Escape}');
    expect(frontClose).toHaveBeenCalledTimes(1);
    expect(rearClose).not.toHaveBeenCalled();
  });

  it('開いている Modal の兄弟として別の Modal を重ねたとき Tab は最前面の全ボタンを順に巡回する', async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <>
        <Modal testId="invoice.detail-modal" open title="請求書詳細" onClose={vi.fn()}>
          <Button testId="invoice.detail-modal.delete-btn">削除</Button>
        </Modal>
        <Modal testId="invoice.delete-modal" open={false} title="削除確認" onClose={vi.fn()}>
          <Button testId="invoice.delete-modal.cancel-btn">キャンセル</Button>
          <Button testId="invoice.delete-modal.confirm-btn">削除する</Button>
        </Modal>
      </>,
    );

    rerender(
      <>
        <Modal testId="invoice.detail-modal" open title="請求書詳細" onClose={vi.fn()}>
          <Button testId="invoice.detail-modal.delete-btn">削除</Button>
        </Modal>
        <Modal testId="invoice.delete-modal" open title="削除確認" onClose={vi.fn()}>
          <Button testId="invoice.delete-modal.cancel-btn">キャンセル</Button>
          <Button testId="invoice.delete-modal.confirm-btn">削除する</Button>
        </Modal>
      </>,
    );

    const closeButton = screen.getByTestId('invoice.delete-modal.close-btn');
    const cancelButton = screen.getByTestId('invoice.delete-modal.cancel-btn');
    const confirmButton = screen.getByTestId('invoice.delete-modal.confirm-btn');

    expect(document.activeElement).toBe(closeButton);
    await user.tab();
    expect(document.activeElement).toBe(cancelButton);
    await user.tab();
    expect(document.activeElement).toBe(confirmButton);
    await user.tab();
    expect(document.activeElement).toBe(closeButton);
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(confirmButton);
  });

  it('title に描画されない値や data-testid を渡せない型である', () => {
    expectTypeOf<undefined>().not.toExtend<ModalProps<'invoice.delete-modal'>['title']>();
    expectTypeOf<null>().not.toExtend<ModalProps<'invoice.delete-modal'>['title']>();
    expectTypeOf<false>().not.toExtend<ModalProps<'invoice.delete-modal'>['title']>();
    expectTypeOf<'請求書を削除'>().toExtend<ModalProps<'invoice.delete-modal'>['title']>();
    expectTypeOf<{
      readonly testId: 'invoice.delete-modal';
      readonly open: true;
      readonly title: '請求書を削除';
      readonly onClose: () => void;
      readonly children: null;
      readonly 'data-testid': 'raw';
    }>().not.toExtend<ModalProps<'invoice.delete-modal'>>();
  });

  it('空セグメントや大文字始まりを含む testId を型で拒否する', () => {
    expectTypeOf<ModalProps<'invoice..delete-modal'>['testId']>().toBeNever();
    expectTypeOf<ModalProps<'invoice.delete-modal.'>['testId']>().toBeNever();
    expectTypeOf<ModalProps<'invoice.Delete-modal'>['testId']>().toBeNever();
    expectTypeOf<ModalProps<string>['testId']>().toBeNever();
  });

  it('Modal の props は型引数の testId に対応する ModalProps になる', () => {
    expectTypeOf(Modal<'invoice.delete-modal'>)
      .parameter(0)
      .toEqualTypeOf<ModalProps<'invoice.delete-modal'>>();
  });
});
