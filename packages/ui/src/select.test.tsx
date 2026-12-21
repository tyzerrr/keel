import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { Select } from './select.tsx';
import type { SelectOption, SelectProps } from './select.type.ts';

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
      <Select<'invoice.status', InvoiceStatus>
        testId="invoice.status"
        label="ステータス"
        options={statusOptions}
        defaultValue="draft"
        onChange={handleChange}
      />,
    );

    const select = screen.getByRole('combobox', { name: 'ステータス' });
    expect(select.tagName).toBe('SELECT');
    expect(select.getAttribute('data-testid')).toBe('invoice.status');
    expect(select.id.length).toBeGreaterThan(0);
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
      <Select<'invoice.status', InvoiceStatus>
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
      <Select<'invoice.status', InvoiceStatus>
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
    expect(alert.id).toBe(`${select.id}-error`);
    expect(select.getAttribute('aria-invalid')).toBe('true');
    expect(select.getAttribute('aria-describedby')).toBe(alert.getAttribute('id'));
    expect(select.className).toContain('keel-field__input--error');
    expect(select.className).toContain('compact');
  });

  it('既存の aria-describedby がある場合はエラー ID を連結する', () => {
    render(
      <Select<'invoice.status', InvoiceStatus>
        testId="invoice.status"
        label="ステータス"
        options={statusOptions}
        aria-describedby="status-hint"
        error="不正な値です"
      />,
    );

    const select = screen.getByLabelText('ステータス');
    const alert = screen.getByRole('alert');

    expect(select.getAttribute('aria-describedby')).toBe(`status-hint ${alert.getAttribute('id')}`);
  });

  it('選択変更時に onValueChange へ選択肢の値を型付きで渡す', async () => {
    const user = userEvent.setup();
    const handleValueChange = vi.fn<(value: InvoiceStatus) => void>();
    render(
      <Select<'invoice.status', InvoiceStatus>
        testId="invoice.status"
        label="ステータス"
        options={statusOptions}
        defaultValue="draft"
        onValueChange={handleValueChange}
      />,
    );

    await user.selectOptions(screen.getByRole('combobox', { name: 'ステータス' }), 'issued');
    expect(handleValueChange).toHaveBeenCalledTimes(1);
    expect(handleValueChange).toHaveBeenCalledWith('issued');
  });

  it('空文字の id が指定されたときは自動生成 id でラベルと関連付ける', () => {
    render(
      <Select<'invoice.status', InvoiceStatus>
        testId="invoice.status"
        id=""
        label="ステータス"
        options={statusOptions}
      />,
    );

    const select = screen.getByRole('combobox', { name: 'ステータス' });
    expect(select.id.trim().length).toBeGreaterThan(0);
  });

  it('空白を含む id が指定されたときは自動生成 id で aria-describedby を関連付ける', () => {
    render(
      <Select<'invoice.status', InvoiceStatus>
        testId="invoice.status"
        id="status field"
        label="ステータス"
        options={statusOptions}
        error="選択してください"
      />,
    );

    const select = screen.getByRole('combobox', { name: 'ステータス' });
    const alert = screen.getByRole('alert');

    expect(select.id).not.toMatch(/\s/);
    expect(select.getAttribute('aria-describedby')).toBe(alert.id);
    expect(alert.id).toBe(`${select.id}-error`);
  });

  it('error が空白のみのときはエラーを描画しない', () => {
    render(
      <Select<'invoice.status', InvoiceStatus>
        testId="invoice.status"
        label="ステータス"
        options={statusOptions}
        error="   "
      />,
    );

    const select = screen.getByRole('combobox', { name: 'ステータス' });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(select.getAttribute('aria-invalid')).toBeNull();
    expect(select.getAttribute('aria-describedby')).toBeNull();
  });

  it('value と defaultValue と onValueChange を選択肢の型に限定し multiple と data-testid を受け付けない', () => {
    expectTypeOf<SelectProps<'invoice.status', InvoiceStatus>['value']>().toEqualTypeOf<
      InvoiceStatus | undefined
    >();
    expectTypeOf<SelectProps<'invoice.status', InvoiceStatus>['defaultValue']>().toEqualTypeOf<
      InvoiceStatus | undefined
    >();
    expectTypeOf<
      SelectProps<'invoice.status', InvoiceStatus>['multiple']
    >().toEqualTypeOf<undefined>();
    expectTypeOf<
      SelectProps<'invoice.status', InvoiceStatus>['children']
    >().toEqualTypeOf<undefined>();
    expectTypeOf<
      SelectProps<'invoice.status', InvoiceStatus>['data-testid']
    >().toEqualTypeOf<undefined>();
    expectTypeOf<
      NonNullable<SelectProps<'invoice.status', InvoiceStatus>['onValueChange']>
    >().parameters.toEqualTypeOf<[InvoiceStatus]>();
  });

  it('ジェネリクスを省略したとき value と defaultValue は options から推論した型を広げない', () => {
    expectTypeOf<
      {
        readonly testId: 'invoice.status';
        readonly label: 'ステータス';
        readonly options: readonly SelectOption<InvoiceStatus>[];
        readonly value: 'archived';
      } extends SelectProps<'invoice.status', infer TValue>
        ? TValue
        : never
    >().toBeNever();
    expectTypeOf<
      {
        readonly testId: 'invoice.status';
        readonly label: 'ステータス';
        readonly options: readonly SelectOption<InvoiceStatus>[];
        readonly defaultValue: 'archived';
      } extends SelectProps<'invoice.status', infer TValue>
        ? TValue
        : never
    >().toBeNever();
    expectTypeOf<
      {
        readonly testId: 'invoice.status';
        readonly label: 'ステータス';
        readonly options: readonly SelectOption<InvoiceStatus>[];
        readonly value: 'draft';
      } extends SelectProps<'invoice.status', infer TValue>
        ? TValue
        : never
    >().toEqualTypeOf<InvoiceStatus>();
  });

  it('error が空配列のときはエラーを描画しない', () => {
    render(
      <Select testId="invoice.status" label="ステータス" options={statusOptions} error={[]} />,
    );

    const select = screen.getByRole('combobox', { name: 'ステータス' });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(select.getAttribute('aria-invalid')).toBeNull();
    expect(select.getAttribute('aria-describedby')).toBeNull();
  });

  it('error が空要素のみの配列のときはエラーを描画しない', () => {
    render(
      <Select
        testId="invoice.status"
        label="ステータス"
        options={statusOptions}
        error={[null, ' ', false]}
      />,
    );

    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('ハンドラなしで value を指定したとき React の読み取り専用警告を抑止しない', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    render(
      <Select testId="invoice.status" label="ステータス" options={statusOptions} value="draft" />,
    );

    expect(consoleError.mock.calls.some((args) => String(args[0]).includes('onChange'))).toBe(true);
    consoleError.mockRestore();
  });

  it('選択肢のラベルを文字列に限定し label と error に空や真偽値を受け付けない', () => {
    expectTypeOf<SelectOption<InvoiceStatus>['label']>().toEqualTypeOf<string>();
    expectTypeOf<ReactElement>().not.toExtend<SelectOption<InvoiceStatus>['label']>();
    expectTypeOf<undefined>().not.toExtend<SelectProps<'invoice.status', InvoiceStatus>['label']>();
    expectTypeOf<null>().not.toExtend<SelectProps<'invoice.status', InvoiceStatus>['label']>();
    expectTypeOf<true>().not.toExtend<SelectProps<'invoice.status', InvoiceStatus>['error']>();
  });

  it('空セグメントや大文字始まりを含む testId を型で拒否する', () => {
    expectTypeOf<SelectProps<'invoice..status', InvoiceStatus>['testId']>().toBeNever();
    expectTypeOf<SelectProps<'invoice.status.', InvoiceStatus>['testId']>().toBeNever();
    expectTypeOf<SelectProps<'invoice.Status', InvoiceStatus>['testId']>().toBeNever();
    expectTypeOf<SelectProps<string, InvoiceStatus>['testId']>().toBeNever();
  });

  it('Select の props は型引数の testId と選択肢の型に対応する SelectProps になる', () => {
    expectTypeOf(Select<'invoice.edit.status', InvoiceStatus>)
      .parameter(0)
      .toEqualTypeOf<SelectProps<'invoice.edit.status', InvoiceStatus>>();
  });
});
