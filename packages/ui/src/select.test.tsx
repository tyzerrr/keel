import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Select } from './select.js';
import type { SelectOption } from './select.type.js';

afterEach(cleanup);

type InvoiceStatus = 'draft' | 'issued' | 'paid';

const statusOptions: readonly SelectOption<InvoiceStatus>[] = [
  { value: 'draft', label: '下書き' },
  { value: 'issued', label: '発行済' },
  { value: 'paid', label: '入金済' },
];

describe('Select', () => {
  it('ラベルと選択肢を関連付けて描画し選択変更を受け付ける', async () => {
    const user = userEvent.setup();
    const handleChange = vi.fn();
    render(
      <Select<InvoiceStatus>
        testId="invoice.status"
        label="ステータス"
        options={statusOptions}
        defaultValue="draft"
        onChange={handleChange}
      />,
    );

    const select = screen.getByLabelText('ステータス');
    expect(select.tagName).toBe('SELECT');
    expect(select.getAttribute('data-testid')).toBe('invoice.status');
    expect(select.getAttribute('id')).toBeTruthy();
    expect(select.getAttribute('aria-invalid')).toBeNull();
    expect(select.getAttribute('aria-describedby')).toBeNull();
    expect(screen.getByRole('option', { name: '下書き' }).getAttribute('value')).toBe('draft');
    expect(screen.getByRole('option', { name: '発行済' }).getAttribute('value')).toBe('issued');
    expect(screen.getByRole('option', { name: '入金済' }).getAttribute('value')).toBe('paid');

    await user.selectOptions(select, 'issued');
    expect(handleChange).toHaveBeenCalledTimes(1);
  });

  it('明示的な id を指定したときはその id でラベルと関連付ける', () => {
    render(
      <Select<InvoiceStatus>
        testId="invoice.status"
        id="status-select"
        label="ステータス"
        options={statusOptions}
      />,
    );

    const select = screen.getByLabelText('ステータス');
    expect(select.getAttribute('id')).toBe('status-select');
  });

  it('error が指定されたとき role=alert と aria-invalid と aria-describedby を設定する', () => {
    render(
      <Select<InvoiceStatus>
        testId="invoice.status"
        label="ステータス"
        options={statusOptions}
        error="ステータスを選択してください"
        className="compact"
      />,
    );

    const select = screen.getByLabelText('ステータス');
    const alert = screen.getByRole('alert');

    expect(alert.textContent).toBe('ステータスを選択してください');
    expect(alert.getAttribute('data-testid')).toBe('invoice.status.error');
    expect(alert.getAttribute('id')).toBeTruthy();
    expect(select.getAttribute('aria-invalid')).toBe('true');
    expect(select.getAttribute('aria-describedby')).toBe(alert.getAttribute('id'));
    expect(select.className).toContain('keel-field__input--error');
    expect(select.className).toContain('compact');
  });

  it('既存の aria-describedby がある場合はエラー ID を連結する', () => {
    render(
      <Select<InvoiceStatus>
        testId="invoice.status"
        label="ステータス"
        options={statusOptions}
        aria-describedby="status-hint"
        error="不正な値です"
      />,
    );

    const select = screen.getByLabelText('ステータス');
    const alert = screen.getByRole('alert');

    expect(select.getAttribute('aria-describedby')).toBe(
      `status-hint ${alert.getAttribute('id')}`,
    );
  });
});
