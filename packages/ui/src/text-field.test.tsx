import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TextField } from './text-field.js';

afterEach(cleanup);

describe('TextField', () => {
  it('ラベルと入力欄を関連付けて描画し testId を付与する', async () => {
    const user = userEvent.setup();
    const handleChange = vi.fn();
    render(
      <TextField
        testId="invoice.title"
        label="件名"
        placeholder="請求書件名"
        onChange={handleChange}
      />,
    );

    const input = screen.getByLabelText('件名');
    expect(input.tagName).toBe('INPUT');
    expect(input.getAttribute('data-testid')).toBe('invoice.title');
    expect(input.getAttribute('id')).toBeTruthy();
    expect(input.getAttribute('aria-invalid')).toBeNull();
    expect(input.getAttribute('aria-describedby')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();

    await user.type(input, '4月分請求書');
    expect(handleChange).toHaveBeenCalled();
  });

  it('明示的な id を指定したときはその id でラベルと関連付ける', () => {
    render(<TextField testId="invoice.code" id="custom-code" label="管理番号" />);

    const input = screen.getByLabelText('管理番号');
    expect(input.getAttribute('id')).toBe('custom-code');
  });

  it('error が指定されたとき role=alert と aria-invalid と aria-describedby を設定する', () => {
    render(
      <TextField
        testId="invoice.amount"
        label="金額"
        error="1円以上を入力してください"
        className="extra"
      />,
    );

    const input = screen.getByLabelText('金額');
    const alert = screen.getByRole('alert');

    expect(alert.textContent).toBe('1円以上を入力してください');
    expect(alert.getAttribute('data-testid')).toBe('invoice.amount.error');
    expect(alert.getAttribute('id')).toBeTruthy();
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-describedby')).toBe(alert.getAttribute('id'));
    expect(input.className).toContain('keel-field__input--error');
    expect(input.className).toContain('extra');
  });

  it('既存の aria-describedby がある場合はエラー ID を連結する', () => {
    render(
      <TextField
        testId="invoice.email"
        label="メールアドレス"
        aria-describedby="email-hint"
        error="形式が不正です"
      />,
    );

    const input = screen.getByLabelText('メールアドレス');
    const alert = screen.getByRole('alert');

    expect(input.getAttribute('aria-describedby')).toBe(`email-hint ${alert.getAttribute('id')}`);
  });
});
