import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TextArea } from './text-area.js';

afterEach(cleanup);

describe('TextArea', () => {
  it('ラベルとテキストエリアを関連付けて描画し testId を付与する', async () => {
    const user = userEvent.setup();
    const handleChange = vi.fn();
    render(
      <TextArea
        testId="invoice.note"
        label="備考"
        rows={4}
        onChange={handleChange}
      />,
    );

    const textarea = screen.getByLabelText('備考');
    expect(textarea.tagName).toBe('TEXTAREA');
    expect(textarea.getAttribute('data-testid')).toBe('invoice.note');
    expect(textarea.getAttribute('id')).toBeTruthy();
    expect(textarea.getAttribute('rows')).toBe('4');
    expect(textarea.getAttribute('aria-invalid')).toBeNull();
    expect(textarea.getAttribute('aria-describedby')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();

    await user.type(textarea, '振込手数料はご負担ください');
    expect(handleChange).toHaveBeenCalled();
  });

  it('明示的な id を指定したときはその id でラベルと関連付ける', () => {
    render(<TextArea testId="invoice.memo" id="custom-memo" label="メモ" />);

    const textarea = screen.getByLabelText('メモ');
    expect(textarea.getAttribute('id')).toBe('custom-memo');
  });

  it('error が指定されたとき role=alert と aria-invalid と aria-describedby を設定する', () => {
    render(
      <TextArea
        testId="invoice.note"
        label="備考"
        error="500文字以内で入力してください"
        className="wide"
      />,
    );

    const textarea = screen.getByLabelText('備考');
    const alert = screen.getByRole('alert');

    expect(alert.textContent).toBe('500文字以内で入力してください');
    expect(alert.getAttribute('data-testid')).toBe('invoice.note.error');
    expect(alert.getAttribute('id')).toBeTruthy();
    expect(textarea.getAttribute('aria-invalid')).toBe('true');
    expect(textarea.getAttribute('aria-describedby')).toBe(alert.getAttribute('id'));
    expect(textarea.className).toContain('keel-field__input--error');
    expect(textarea.className).toContain('wide');
  });

  it('既存の aria-describedby がある場合はエラー ID を連結する', () => {
    render(
      <TextArea
        testId="invoice.note"
        label="備考"
        aria-describedby="note-hint"
        error="必須項目です"
      />,
    );

    const textarea = screen.getByLabelText('備考');
    const alert = screen.getByRole('alert');

    expect(textarea.getAttribute('aria-describedby')).toBe(
      `note-hint ${alert.getAttribute('id')}`,
    );
  });
});
