import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { Button } from './button.tsx';
import type { ButtonProps } from './button.type.ts';
import type { TestId } from './test-id.type.ts';

afterEach(cleanup);

describe('Button', () => {
  it('既定で type=button と primary スタイルと testId を付与して描画する', () => {
    render(<Button testId="invoice.save">保存</Button>);

    const button = screen.getByRole('button', { name: '保存' });
    expect(button.getAttribute('type')).toBe('button');
    expect(button.getAttribute('data-testid')).toBe('invoice.save');
    expect(button.className).toBe('keel-btn keel-btn--primary');
    expect(button.hasAttribute('disabled')).toBe(false);
    expect(button.getAttribute('aria-busy')).toBeNull();
  });

  it('variant・type・className を指定どおり反映する', () => {
    render(
      <Button testId="invoice.delete" variant="danger" type="submit" className="extra-class">
        削除
      </Button>,
    );

    const button = screen.getByTestId('invoice.delete');
    expect(button.getAttribute('type')).toBe('submit');
    expect(button.className).toBe('keel-btn keel-btn--danger extra-class');
  });

  it('クリック時に onClick コールバックを呼び出す', async () => {
    const user = userEvent.setup();
    const handleClick = vi.fn();
    render(
      <Button testId="invoice.submit" onClick={handleClick}>
        送信
      </Button>,
    );

    await user.click(screen.getByRole('button', { name: '送信' }));
    expect(handleClick).toHaveBeenCalledTimes(1);
  });

  it('loading が true のとき無効化して aria-busy を付与しクリックを受け付けない', async () => {
    const user = userEvent.setup();
    const handleClick = vi.fn();
    render(
      <Button testId="invoice.save" loading onClick={handleClick}>
        保存中
      </Button>,
    );

    const button = screen.getByRole('button', { name: '保存中' });
    expect(button.hasAttribute('disabled')).toBe(true);
    expect(button.getAttribute('aria-busy')).toBe('true');

    await user.click(button);
    expect(handleClick).not.toHaveBeenCalled();
  });

  it('disabled が true のとき無効化し aria-busy は付与しない', () => {
    render(
      <Button testId="invoice.cancel" variant="secondary" disabled>
        キャンセル
      </Button>,
    );

    const button = screen.getByRole('button', { name: 'キャンセル' });
    expect(button.hasAttribute('disabled')).toBe(true);
    expect(button.getAttribute('aria-busy')).toBeNull();
  });

  it('TestId はドット区切りのみ許可される', () => {
    expectTypeOf<'invoice.save'>().toExtend<TestId>();
    expectTypeOf<'save'>().not.toExtend<TestId>();
  });

  it('testId と data-testid の併記を型で拒否する', () => {
    expectTypeOf<{
      readonly testId: 'invoice.save';
      readonly 'data-testid': string;
      readonly children: string;
    }>().not.toExtend<ButtonProps<'invoice.save'>>();
    expectTypeOf<{ readonly testId: 'invoice.save'; readonly children: string }>().toExtend<
      ButtonProps<'invoice.save'>
    >();
  });

  it('空セグメントや大文字始まりを含む testId を型で拒否する', () => {
    expectTypeOf<ButtonProps<'invoice..save'>['testId']>().toBeNever();
    expectTypeOf<ButtonProps<'invoice.save.'>['testId']>().toBeNever();
    expectTypeOf<ButtonProps<'invoice.Save'>['testId']>().toBeNever();
    expectTypeOf<ButtonProps<string>['testId']>().toBeNever();
  });

  it('Button の props は型引数の testId に対応する ButtonProps になる', () => {
    expectTypeOf(Button<'invoice.edit.save-btn'>)
      .parameter(0)
      .toEqualTypeOf<ButtonProps<'invoice.edit.save-btn'>>();
  });

  it('描画されない children を型で拒否する', () => {
    expectTypeOf<{ readonly testId: 'invoice.save'; readonly children: undefined }>().not.toExtend<
      ButtonProps<'invoice.save'>
    >();
    expectTypeOf<{ readonly testId: 'invoice.save'; readonly children: null }>().not.toExtend<
      ButtonProps<'invoice.save'>
    >();
    expectTypeOf<{ readonly testId: 'invoice.save'; readonly children: boolean }>().not.toExtend<
      ButtonProps<'invoice.save'>
    >();
  });
});
