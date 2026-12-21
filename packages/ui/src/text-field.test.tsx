import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { TextField } from './text-field.tsx';
import type { TextFieldProps } from './text-field.type.ts';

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

    const input = screen.getByRole('textbox', { name: '件名' });
    expect(input.tagName).toBe('INPUT');
    expect(input.getAttribute('data-testid')).toBe('invoice.title');
    expect(input.id.length).toBeGreaterThan(0);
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
    expect(alert.id).toBe(`${input.id}-error`);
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

  it('空白のみの id を指定したときは自動生成 ID にフォールバックしてラベルと関連付ける', () => {
    render(<TextField testId="invoice.note" id="   " label="備考" error="必須です" />);

    const input = screen.getByRole('textbox', { name: '備考' });
    const alert = screen.getByRole('alert');
    expect(input.id.trim().length).toBeGreaterThan(0);
    expect(input.id).not.toBe('   ');
    expect(input.getAttribute('aria-describedby')).toBe(alert.getAttribute('id'));
  });

  it('空の id を指定したときは自動生成 ID にフォールバックしてラベルと関連付ける', () => {
    render(<TextField testId="invoice.memo" id="" label="メモ" />);

    const input = screen.getByRole('textbox', { name: 'メモ' });
    expect(input.id.length).toBeGreaterThan(0);
  });

  it('空白を含む id を指定したときは空白を含まない自動生成 ID にフォールバックする', () => {
    render(<TextField testId="invoice.label" id="invoice title" label="表題" error="必須です" />);

    const input = screen.getByRole('textbox', { name: '表題' });
    const alert = screen.getByRole('alert');
    expect(input.id).not.toBe('invoice title');
    expect(/\s/.test(input.id)).toBe(false);
    expect(input.getAttribute('aria-describedby')).toBe(alert.id);
  });

  it('error が空白のみのときはエラー表示も aria-invalid も付与しない', () => {
    render(<TextField testId="invoice.subject" label="件名" error="   " />);

    const input = screen.getByRole('textbox', { name: '件名' });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(input.getAttribute('aria-invalid')).toBeNull();
    expect(input.getAttribute('aria-describedby')).toBeNull();
  });

  it('非テキストの type・空の label・boolean の error・data-testid の併記を型で拒否する', () => {
    expectTypeOf<{
      readonly testId: 'invoice.title';
      readonly label: string;
      readonly type: 'email';
    }>().toExtend<TextFieldProps<'invoice.title'>>();
    expectTypeOf<{
      readonly testId: 'invoice.title';
      readonly label: string;
      readonly type: 'hidden';
    }>().not.toExtend<TextFieldProps<'invoice.title'>>();
    expectTypeOf<{
      readonly testId: 'invoice.title';
      readonly label: string;
      readonly type: 'submit';
    }>().not.toExtend<TextFieldProps<'invoice.title'>>();
    expectTypeOf<{
      readonly testId: 'invoice.title';
      readonly label: undefined;
    }>().not.toExtend<TextFieldProps<'invoice.title'>>();
    expectTypeOf<{
      readonly testId: 'invoice.title';
      readonly label: string;
      readonly error: true;
    }>().not.toExtend<TextFieldProps<'invoice.title'>>();
    expectTypeOf<{
      readonly testId: 'invoice.title';
      readonly label: string;
      readonly 'data-testid': string;
    }>().not.toExtend<TextFieldProps<'invoice.title'>>();
    expectTypeOf<{
      readonly testId: 'invoice.title';
      readonly label: string;
      readonly error: readonly string[];
    }>().not.toExtend<TextFieldProps<'invoice.title'>>();
    expectTypeOf<{
      readonly testId: 'invoice.title';
      readonly label: string;
      readonly children: string;
    }>().not.toExtend<TextFieldProps<'invoice.title'>>();
  });

  it('空セグメントや大文字始まりを含む testId を型で拒否する', () => {
    expectTypeOf<TextFieldProps<'invoice..title'>['testId']>().toBeNever();
    expectTypeOf<TextFieldProps<'invoice.title.'>['testId']>().toBeNever();
    expectTypeOf<TextFieldProps<'invoice.Title'>['testId']>().toBeNever();
    expectTypeOf<TextFieldProps<string>['testId']>().toBeNever();
  });

  it('TextField の props は型引数の testId に対応する TextFieldProps になる', () => {
    expectTypeOf(TextField<'invoice.edit.title'>)
      .parameter(0)
      .toEqualTypeOf<TextFieldProps<'invoice.edit.title'>>();
  });
});
