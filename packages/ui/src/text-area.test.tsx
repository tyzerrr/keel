import { cleanup, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { TextArea } from './text-area.js';
import type { TextAreaProps } from './text-area.type.js';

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

    const textarea = screen.getByRole('textbox', { name: '備考' });
    expect(textarea.tagName).toBe('TEXTAREA');
    expect(textarea.getAttribute('data-testid')).toBe('invoice.note');
    expect(textarea.id.length).toBeGreaterThan(0);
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
    expect(alert.id).toBe(`${textarea.id}-error`);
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

  it('空文字や空白のみの id が指定されたときは自動生成 id でラベルと関連付ける', () => {
    render(<TextArea testId="invoice.note" id="  " label="備考" error="必須項目です" />);

    const textarea = screen.getByRole('textbox', { name: '備考' });
    const alert = screen.getByRole('alert');

    expect(textarea.id.trim().length).toBeGreaterThan(0);
    expect(alert.id).toBe(`${textarea.id}-error`);
  });

  it('空白を含む id が指定されたときは自動生成 id で aria-describedby を関連付ける', () => {
    render(<TextArea testId="invoice.note" id="memo field" label="備考" error="必須項目です" />);

    const textarea = screen.getByRole('textbox', { name: '備考' });
    const alert = screen.getByRole('alert');

    expect(textarea.id).not.toMatch(/\s/);
    expect(textarea.getAttribute('aria-describedby')).toBe(alert.id);
    expect(alert.id).toBe(`${textarea.id}-error`);
  });

  it('error が空白のみのときはエラー状態にしない', () => {
    render(<TextArea testId="invoice.note" label="備考" error="   " />);

    const textarea = screen.getByRole('textbox', { name: '備考' });

    expect(screen.queryByRole('alert')).toBeNull();
    expect(textarea.getAttribute('aria-invalid')).toBeNull();
    expect(textarea.getAttribute('aria-describedby')).toBeNull();
  });

  it('children・空の label・boolean の error・data-testid の直接指定を型で拒否する', () => {
    expectTypeOf<{
      readonly testId: 'invoice.note';
      readonly label: string;
      readonly error: string;
    }>().toExtend<TextAreaProps<'invoice.note'>>();
    expectTypeOf<{
      readonly testId: 'invoice.note';
      readonly label: string;
      readonly children: string;
    }>().not.toExtend<TextAreaProps<'invoice.note'>>();
    expectTypeOf<{
      readonly testId: 'invoice.note';
      readonly label: undefined;
    }>().not.toExtend<TextAreaProps<'invoice.note'>>();
    expectTypeOf<{
      readonly testId: 'invoice.note';
      readonly label: string;
      readonly error: true;
    }>().not.toExtend<TextAreaProps<'invoice.note'>>();
    expectTypeOf<{
      readonly testId: 'invoice.note';
      readonly label: string;
      readonly 'data-testid': string;
    }>().not.toExtend<TextAreaProps<'invoice.note'>>();
  });

  it('空になり得る配列を error に渡すことを型で拒否し、要素は受け付ける', () => {
    expectTypeOf<{
      readonly testId: 'invoice.note';
      readonly label: string;
      readonly error: readonly never[];
    }>().not.toExtend<TextAreaProps<'invoice.note'>>();
    expectTypeOf<{
      readonly testId: 'invoice.note';
      readonly label: string;
      readonly error: readonly ReactElement[];
    }>().not.toExtend<TextAreaProps<'invoice.note'>>();
    expectTypeOf<{
      readonly testId: 'invoice.note';
      readonly label: string;
      readonly error: ReactElement;
    }>().toExtend<TextAreaProps<'invoice.note'>>();
  });

  it('空セグメントや大文字始まりを含む testId を型で拒否する', () => {
    expectTypeOf<TextAreaProps<'invoice..note'>['testId']>().toBeNever();
    expectTypeOf<TextAreaProps<'invoice.note.'>['testId']>().toBeNever();
    expectTypeOf<TextAreaProps<'invoice.Note'>['testId']>().toBeNever();
    expectTypeOf<TextAreaProps<string>['testId']>().toBeNever();
  });

  it('TextArea の props は型引数の testId に対応する TextAreaProps になる', () => {
    expectTypeOf(TextArea<'invoice.edit.note'>)
      .parameter(0)
      .toEqualTypeOf<TextAreaProps<'invoice.edit.note'>>();
  });
});
