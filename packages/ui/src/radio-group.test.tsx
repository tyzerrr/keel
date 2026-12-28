import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { RadioGroup } from './radio-group.tsx';
import type { RadioGroupProps, RadioOption } from './radio-group.type.ts';

afterEach(cleanup);

type PaymentMethod = 'bank_transfer' | 'credit_card' | 'direct_debit';

const paymentOptions: readonly RadioOption<PaymentMethod>[] = [
  { value: 'bank_transfer', label: '銀行振込' },
  { value: 'credit_card', label: 'クレジットカード' },
  { value: 'direct_debit', label: '口座振替' },
];

describe('RadioGroup', () => {
  it('radiogroup と各選択肢を描画し選択変更時に onChange と onValueChange を呼び出す', async () => {
    const user = userEvent.setup();
    const handleChange = vi.fn();
    const handleValueChange = vi.fn<(value: PaymentMethod) => void>();
    render(
      <RadioGroup<'invoice.payment', PaymentMethod>
        testId="invoice.payment"
        label="支払方法"
        options={paymentOptions}
        defaultValue="bank_transfer"
        onChange={handleChange}
        onValueChange={handleValueChange}
      />,
    );

    const group = screen.getByRole('radiogroup', { name: '支払方法' });
    expect(group.tagName).toBe('FIELDSET');
    expect(group.getAttribute('data-testid')).toBe('invoice.payment');
    expect(group.getAttribute('aria-invalid')).toBeNull();
    expect(group.getAttribute('aria-describedby')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();

    const bankRadio = screen.getByRole('radio', { name: '銀行振込' });
    const cardRadio = screen.getByRole('radio', { name: 'クレジットカード' });
    expect(bankRadio.getAttribute('data-testid')).toBe('invoice.payment.option.bank_transfer');
    expect(cardRadio.getAttribute('data-testid')).toBe('invoice.payment.option.credit_card');
    expect(bankRadio).toHaveProperty('checked', true);
    expect(cardRadio).toHaveProperty('checked', false);
    expect(bankRadio.getAttribute('name')).toBe(cardRadio.getAttribute('name'));
    expect((bankRadio.getAttribute('name') ?? '').length).toBeGreaterThan(0);

    await user.click(cardRadio);
    expect(handleChange).toHaveBeenCalledTimes(1);
    expect(handleValueChange).toHaveBeenCalledTimes(1);
    expect(handleValueChange).toHaveBeenCalledWith('credit_card');
    expect(cardRadio).toHaveProperty('checked', true);
    expect(bankRadio).toHaveProperty('checked', false);
  });

  it('明示的な id と name を指定したときはそれぞれ反映する', () => {
    render(
      <RadioGroup<'invoice.payment', PaymentMethod>
        testId="invoice.payment"
        id="payment-group"
        name="paymentMethod"
        label="支払方法"
        options={paymentOptions}
      />,
    );

    const group = screen.getByRole('radiogroup', { name: '支払方法' });
    const bankRadio = screen.getByRole('radio', { name: '銀行振込' });

    expect(group.getAttribute('id')).toBe('payment-group');
    expect(bankRadio.getAttribute('name')).toBe('paymentMethod');
  });

  it('制御モードで value が null のときは未選択で描画し選択後に新しい値を通知する', async () => {
    const user = userEvent.setup();
    const handleValueChange = vi.fn<(value: PaymentMethod) => void>();
    const { rerender } = render(
      <RadioGroup<'invoice.payment', PaymentMethod>
        testId="invoice.payment"
        label="支払方法"
        options={paymentOptions}
        value={null}
        onValueChange={handleValueChange}
      />,
    );

    expect(screen.getByRole('radio', { name: '銀行振込' })).toHaveProperty('checked', false);
    expect(screen.getByRole('radio', { name: 'クレジットカード' })).toHaveProperty(
      'checked',
      false,
    );
    expect(screen.getByRole('radio', { name: '口座振替' })).toHaveProperty('checked', false);

    await user.click(screen.getByRole('radio', { name: '口座振替' }));
    expect(handleValueChange).toHaveBeenCalledWith('direct_debit');

    rerender(
      <RadioGroup<'invoice.payment', PaymentMethod>
        testId="invoice.payment"
        label="支払方法"
        options={paymentOptions}
        value="direct_debit"
        onValueChange={handleValueChange}
      />,
    );

    expect(screen.getByRole('radio', { name: '口座振替' })).toHaveProperty('checked', true);
  });

  it('error が指定されたとき role=alert と aria-invalid と aria-describedby を設定する', () => {
    render(
      <RadioGroup<'invoice.payment', PaymentMethod>
        testId="invoice.payment"
        label="支払方法"
        options={paymentOptions}
        error="支払方法を選択してください"
        className="inline"
      />,
    );

    const group = screen.getByRole('radiogroup', { name: '支払方法' });
    const alert = screen.getByRole('alert');

    expect(alert.textContent).toBe('支払方法を選択してください');
    expect(alert.getAttribute('data-testid')).toBe('invoice.payment.error');
    expect(alert.id).toBe(`${group.id}-error`);
    expect(group.getAttribute('aria-invalid')).toBe('true');
    expect(group.getAttribute('aria-describedby')).toBe(alert.getAttribute('id'));
    expect(group.className).toContain('keel-radio-group--error');
    expect(group.className).toContain('inline');
  });

  it('既存の aria-describedby がある場合はエラー ID を連結する', () => {
    render(
      <RadioGroup<'invoice.payment', PaymentMethod>
        testId="invoice.payment"
        label="支払方法"
        options={paymentOptions}
        aria-describedby="payment-hint"
        error="必須項目です"
      />,
    );

    const group = screen.getByRole('radiogroup', { name: '支払方法' });
    const alert = screen.getByRole('alert');

    expect(group.getAttribute('aria-describedby')).toBe(`payment-hint ${alert.getAttribute('id')}`);
  });

  it('グループ全体の disabled と個別 option の disabled を反映する', async () => {
    const user = userEvent.setup();
    const handleValueChange = vi.fn<(value: PaymentMethod) => void>();
    const optionsWithDisabled: readonly RadioOption<PaymentMethod>[] = [
      { value: 'bank_transfer', label: '銀行振込' },
      { value: 'credit_card', label: 'クレジットカード', disabled: true },
    ];
    const { rerender } = render(
      <RadioGroup<'invoice.payment', PaymentMethod>
        testId="invoice.payment"
        label="支払方法"
        options={optionsWithDisabled}
        onValueChange={handleValueChange}
      />,
    );

    const disabledOption = screen.getByRole('radio', { name: 'クレジットカード' });
    expect(disabledOption.hasAttribute('disabled')).toBe(true);
    await user.click(disabledOption);
    expect(handleValueChange).not.toHaveBeenCalled();

    rerender(
      <RadioGroup<'invoice.payment', PaymentMethod>
        testId="invoice.payment"
        label="支払方法"
        options={optionsWithDisabled}
        disabled
        onValueChange={handleValueChange}
      />,
    );

    const enabledOption = screen.getByRole('radio', { name: '銀行振込' });
    expect(enabledOption.hasAttribute('disabled')).toBe(true);
    await user.click(enabledOption);
    expect(handleValueChange).not.toHaveBeenCalled();
  });

  it('required を指定したとき radiogroup の aria-required と各ラジオの required を設定する', () => {
    render(
      <RadioGroup<'invoice.payment', PaymentMethod>
        testId="invoice.payment"
        label="支払方法"
        options={paymentOptions}
        required
      />,
    );

    const group = screen.getByRole('radiogroup', { name: '支払方法' });
    expect(group.getAttribute('aria-required')).toBe('true');
    for (const radio of screen.getAllByRole('radio')) {
      expect(radio.hasAttribute('required')).toBe(true);
    }
  });

  it('form 属性を fieldset と各ラジオへ渡しフォーム外からでも FormData に含まれる', () => {
    const { container } = render(
      <>
        <form id="invoice-form" />
        <RadioGroup<'invoice.payment', PaymentMethod>
          testId="invoice.payment"
          form="invoice-form"
          name="payment"
          label="支払方法"
          options={paymentOptions}
          defaultValue="bank_transfer"
        />
      </>,
    );

    const group = screen.getByRole('radiogroup', { name: '支払方法' });
    expect(group.getAttribute('form')).toBe('invoice-form');
    for (const radio of screen.getAllByRole('radio')) {
      expect(radio.getAttribute('form')).toBe('invoice-form');
    }
    const form = container.querySelector('form');
    expect(form).toBeInstanceOf(HTMLFormElement);
    expect(form instanceof HTMLFormElement ? new FormData(form).get('payment') : null).toBe(
      'bank_transfer',
    );
  });

  it('空白を含む id は自動生成値にフォールバックし空白を含む name はそのまま反映し空白のみの error は描画しない', () => {
    render(
      <RadioGroup<'invoice.payment', PaymentMethod>
        testId="invoice.payment"
        id="payment group"
        name="payment method"
        label="支払方法"
        options={paymentOptions}
        error="   "
      />,
    );

    const group = screen.getByRole('radiogroup', { name: '支払方法' });
    const bankRadio = screen.getByRole('radio', { name: '銀行振込' });

    expect(group.id).not.toBe('payment group');
    expect(/\s/.test(group.id)).toBe(false);
    expect(bankRadio.getAttribute('name')).toBe('payment method');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(group.getAttribute('aria-invalid')).toBeNull();
  });

  it('空文字の name が指定されたときは自動生成値にフォールバックする', () => {
    render(
      <RadioGroup<'invoice.payment', PaymentMethod>
        testId="invoice.payment"
        name=""
        label="支払方法"
        options={paymentOptions}
      />,
    );

    const group = screen.getByRole('radiogroup', { name: '支払方法' });
    const bankRadio = screen.getByRole('radio', { name: '銀行振込' });
    const cardRadio = screen.getByRole('radio', { name: 'クレジットカード' });

    expect(bankRadio.getAttribute('name')).toBe(`${group.id}-radio`);
    expect(cardRadio.getAttribute('name')).toBe(`${group.id}-radio`);
  });

  it('ハンドラなしで value を指定したとき React の読み取り専用警告を抑止しない', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    render(
      <RadioGroup
        testId="invoice.payment"
        label="支払方法"
        options={paymentOptions}
        value="bank_transfer"
      />,
    );

    expect(consoleError.mock.calls.some((args) => String(args[0]).includes('onChange'))).toBe(true);
    consoleError.mockRestore();
  });

  it('value・defaultValue・onValueChange を選択肢の型に限定し不正な props を型で拒否する', () => {
    expectTypeOf<RadioGroupProps<'invoice.payment', PaymentMethod>['value']>().toEqualTypeOf<
      PaymentMethod | null | undefined
    >();
    expectTypeOf<RadioGroupProps<'invoice.payment', PaymentMethod>['defaultValue']>().toEqualTypeOf<
      PaymentMethod | undefined
    >();
    expectTypeOf<
      NonNullable<RadioGroupProps<'invoice.payment', PaymentMethod>['onValueChange']>
    >().parameters.toEqualTypeOf<[PaymentMethod]>();
    expectTypeOf<
      RadioGroupProps<'invoice.payment', PaymentMethod>['children']
    >().toEqualTypeOf<undefined>();
    expectTypeOf<
      RadioGroupProps<'invoice.payment', PaymentMethod>['role']
    >().toEqualTypeOf<undefined>();
    expectTypeOf<
      RadioGroupProps<'invoice.payment', PaymentMethod>['data-testid']
    >().toEqualTypeOf<undefined>();
    expectTypeOf<{
      readonly testId: 'invoice.payment';
      readonly label: '支払方法';
      readonly options: readonly RadioOption<PaymentMethod>[];
      readonly error: ReactElement;
    }>().toExtend<RadioGroupProps<'invoice.payment', PaymentMethod>>();
    expectTypeOf<{
      readonly testId: 'invoice.payment';
      readonly label: '支払方法';
      readonly options: readonly RadioOption<PaymentMethod>[];
      readonly error: readonly string[];
    }>().not.toExtend<RadioGroupProps<'invoice.payment', PaymentMethod>>();
  });

  it('ジェネリクスを省略したとき value と defaultValue は options から推論した型を広げない', () => {
    expectTypeOf<
      {
        readonly testId: 'invoice.payment';
        readonly label: '支払方法';
        readonly options: readonly RadioOption<PaymentMethod>[];
        readonly value: 'cash';
      } extends RadioGroupProps<'invoice.payment', infer TValue>
        ? TValue
        : never
    >().toBeNever();
    expectTypeOf<
      {
        readonly testId: 'invoice.payment';
        readonly label: '支払方法';
        readonly options: readonly RadioOption<PaymentMethod>[];
        readonly defaultValue: 'cash';
      } extends RadioGroupProps<'invoice.payment', infer TValue>
        ? TValue
        : never
    >().toBeNever();
    expectTypeOf<
      {
        readonly testId: 'invoice.payment';
        readonly label: '支払方法';
        readonly options: readonly RadioOption<PaymentMethod>[];
        readonly value: 'bank_transfer';
      } extends RadioGroupProps<'invoice.payment', infer TValue>
        ? TValue
        : never
    >().toEqualTypeOf<PaymentMethod>();
  });

  it('空セグメントや大文字始まりを含む testId を型で拒否する', () => {
    expectTypeOf<RadioGroupProps<'invoice..payment', PaymentMethod>['testId']>().toBeNever();
    expectTypeOf<RadioGroupProps<'invoice.payment.', PaymentMethod>['testId']>().toBeNever();
    expectTypeOf<RadioGroupProps<'invoice.Payment', PaymentMethod>['testId']>().toBeNever();
    expectTypeOf<RadioGroupProps<string, PaymentMethod>['testId']>().toBeNever();
  });

  it('RadioGroup の props は型引数の testId と選択肢の型に対応する RadioGroupProps になる', () => {
    expectTypeOf(RadioGroup<'invoice.edit.payment', PaymentMethod>)
      .parameter(0)
      .toEqualTypeOf<RadioGroupProps<'invoice.edit.payment', PaymentMethod>>();
  });
});
