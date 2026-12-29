import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { Checkbox } from './checkbox.tsx';
import type { CheckboxChange, CheckboxProps } from './checkbox.type.ts';

afterEach(cleanup);

describe('Checkbox', () => {
  it('ラベルとチェックボックスを関連付けて描画し testId を付与する', async () => {
    const user = userEvent.setup();
    const handleChange = vi.fn();
    render(
      <Checkbox testId="invoice.send-copy" label="控えをメール送信する" onChange={handleChange} />,
    );

    const checkbox = screen.getByRole('checkbox', { name: '控えをメール送信する' });
    expect(checkbox.tagName).toBe('INPUT');
    expect(checkbox.getAttribute('type')).toBe('checkbox');
    expect(checkbox.getAttribute('data-testid')).toBe('invoice.send-copy');
    expect(checkbox.id.length).toBeGreaterThan(0);
    expect(checkbox.getAttribute('aria-invalid')).toBeNull();
    expect(checkbox.getAttribute('aria-describedby')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();

    await user.click(checkbox);
    expect(handleChange).toHaveBeenCalledTimes(1);
    expect(checkbox).toHaveProperty('checked', true);
  });

  it('チェック切り替え時に onCheckedChange へ次の checked 状態を渡す', async () => {
    const user = userEvent.setup();
    const handleCheckedChange = vi.fn<(change: CheckboxChange) => void>();
    render(
      <Checkbox
        testId="invoice.agree"
        label="利用規約に同意する"
        onCheckedChange={handleCheckedChange}
      />,
    );

    const label = screen.getByText('利用規約に同意する');
    await user.click(label);
    expect(handleCheckedChange).toHaveBeenNthCalledWith(1, { checked: true });

    await user.click(label);
    expect(handleCheckedChange).toHaveBeenNthCalledWith(2, { checked: false });
  });

  it('明示的な id を指定したときはその id でラベルと関連付ける', () => {
    render(<Checkbox testId="invoice.agree" id="agree-terms" label="利用規約に同意する" />);

    const checkbox = screen.getByLabelText('利用規約に同意する');
    expect(checkbox.getAttribute('id')).toBe('agree-terms');
  });

  it('error が指定されたとき role=alert と aria-invalid と aria-describedby を設定する', () => {
    render(
      <Checkbox
        testId="invoice.agree"
        label="利用規約に同意する"
        error="同意が必要です"
        className="compact"
      />,
    );

    const checkbox = screen.getByLabelText('利用規約に同意する');
    const alert = screen.getByRole('alert');

    expect(alert.textContent).toBe('同意が必要です');
    expect(alert.getAttribute('data-testid')).toBe('invoice.agree.error');
    expect(alert.id).toBe(`${checkbox.id}-error`);
    expect(checkbox.getAttribute('aria-invalid')).toBe('true');
    expect(checkbox.getAttribute('aria-describedby')).toBe(alert.getAttribute('id'));
    expect(checkbox.className).toContain('keel-checkbox__input--error');
    expect(checkbox.className).toContain('compact');
  });

  it('既存の aria-describedby がある場合はエラー ID を連結する', () => {
    render(
      <Checkbox
        testId="invoice.agree"
        label="利用規約に同意する"
        aria-describedby="agree-hint"
        error="必須項目です"
      />,
    );

    const checkbox = screen.getByLabelText('利用規約に同意する');
    const alert = screen.getByRole('alert');

    expect(checkbox.getAttribute('aria-describedby')).toBe(
      `agree-hint ${alert.getAttribute('id')}`,
    );
  });

  it('disabled が true のときはクリックしても状態変更ハンドラを呼ばない', async () => {
    const user = userEvent.setup();
    const handleCheckedChange = vi.fn();
    render(
      <Checkbox
        testId="invoice.agree"
        label="利用規約に同意する"
        disabled
        onCheckedChange={handleCheckedChange}
      />,
    );

    const checkbox = screen.getByRole('checkbox', { name: '利用規約に同意する' });
    expect(checkbox.hasAttribute('disabled')).toBe(true);

    await user.click(checkbox);
    expect(handleCheckedChange).not.toHaveBeenCalled();
  });

  it('空文字や空白を含む id が指定されたときは自動生成 id にフォールバックする', () => {
    render(
      <Checkbox testId="invoice.agree" id="agree terms" label="利用規約に同意する" error="必須" />,
    );

    const checkbox = screen.getByRole('checkbox', { name: '利用規約に同意する' });
    const alert = screen.getByRole('alert');

    expect(checkbox.id).not.toBe('agree terms');
    expect(/\s/.test(checkbox.id)).toBe(false);
    expect(checkbox.getAttribute('aria-describedby')).toBe(alert.id);
  });

  it('error が空白のみのときはエラー表示も aria-invalid も付与しない', () => {
    render(<Checkbox testId="invoice.agree" label="利用規約に同意する" error="   " />);

    const checkbox = screen.getByRole('checkbox', { name: '利用規約に同意する' });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(checkbox.getAttribute('aria-invalid')).toBeNull();
    expect(checkbox.getAttribute('aria-describedby')).toBeNull();
  });

  it('ハンドラなしで checked を指定したとき React の読み取り専用警告を抑止しない', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    render(<Checkbox testId="invoice.agree" label="利用規約に同意する" checked />);

    expect(consoleError.mock.calls.some((args) => String(args[0]).includes('onChange'))).toBe(true);
    consoleError.mockRestore();
  });

  it('type・children・undefined の label・boolean や配列の error・data-testid の直接指定を型で拒否する', () => {
    expectTypeOf<{
      readonly testId: 'invoice.agree';
      readonly label: string;
      readonly error: ReactElement;
    }>().toExtend<CheckboxProps<'invoice.agree'>>();
    expectTypeOf<{
      readonly testId: 'invoice.agree';
      readonly label: string;
      readonly type: 'text';
    }>().not.toExtend<CheckboxProps<'invoice.agree'>>();
    expectTypeOf<{
      readonly testId: 'invoice.agree';
      readonly label: string;
      readonly children: string;
    }>().not.toExtend<CheckboxProps<'invoice.agree'>>();
    expectTypeOf<{
      readonly testId: 'invoice.agree';
      readonly label: undefined;
    }>().not.toExtend<CheckboxProps<'invoice.agree'>>();
    expectTypeOf<{
      readonly testId: 'invoice.agree';
      readonly label: string;
      readonly error: true;
    }>().not.toExtend<CheckboxProps<'invoice.agree'>>();
    expectTypeOf<{
      readonly testId: 'invoice.agree';
      readonly label: string;
      readonly error: readonly string[];
    }>().not.toExtend<CheckboxProps<'invoice.agree'>>();
    expectTypeOf<{
      readonly testId: 'invoice.agree';
      readonly label: string;
      readonly 'data-testid': string;
    }>().not.toExtend<CheckboxProps<'invoice.agree'>>();
  });

  it('空セグメントや大文字始まりを含む testId を型で拒否する', () => {
    expectTypeOf<CheckboxProps<'invoice..agree'>['testId']>().toBeNever();
    expectTypeOf<CheckboxProps<'invoice.agree.'>['testId']>().toBeNever();
    expectTypeOf<CheckboxProps<'invoice.Agree'>['testId']>().toBeNever();
    expectTypeOf<CheckboxProps<string>['testId']>().toBeNever();
  });

  it('Checkbox の props は型引数の testId に対応する CheckboxProps になる', () => {
    expectTypeOf(Checkbox<'invoice.edit.agree'>)
      .parameter(0)
      .toEqualTypeOf<CheckboxProps<'invoice.edit.agree'>>();
  });
});
