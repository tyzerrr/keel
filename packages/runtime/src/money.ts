import type { Result } from 'neverthrow';
import type { InvalidArgumentError } from './errors.type.js';
import {
  MoneySchema,
  QuantitySchema,
  TaxableSchema,
  TaxRateSchema,
  type Money,
  type TaxBreakdown,
} from './money.type.js';
import { validate } from './validate.js';

export const DEFAULT_TAX_RATE_PERCENT = 10;

export const parseMoney = (value: number): Result<Money, InvalidArgumentError> =>
  validate(MoneySchema, value);

export const addMoney = (a: Money, b: Money): Result<Money, InvalidArgumentError> =>
  parseMoney(a + b);

type ScaledDecimal = {
  readonly digits: bigint;
  readonly scale: number;
};

const toScaledDecimal = (value: number): ScaledDecimal => {
  const isNegative = value < 0;
  const text = String(Math.abs(value));
  const [mantissa = '0', expText = '0'] = text.split(/[eE]/);
  const exponent = Number(expText);
  const [intPart = '0', fracPart = ''] = mantissa.split('.');
  const absDigits = BigInt(`${intPart}${fracPart}`);
  const digits = isNegative ? -absDigits : absDigits;
  const scale = fracPart.length - exponent;

  return scale >= 0 ? { digits, scale } : { digits: digits * 10n ** BigInt(-scale), scale: 0 };
};

const mulDivTrunc = (amount: Money, factor: number, extraScale: number): number => {
  const { digits, scale } = toScaledDecimal(factor);
  return Number((BigInt(amount) * digits) / 10n ** BigInt(scale + extraScale));
};

export const multiplyMoney = (
  money: Money,
  quantity: number,
): Result<Money, InvalidArgumentError> =>
  validate(QuantitySchema, quantity).andThen((q) => parseMoney(mulDivTrunc(money, q, 0)));

export const calcTax = (
  subtotal: Money,
  ratePercent = DEFAULT_TAX_RATE_PERCENT,
): Result<Money, InvalidArgumentError> =>
  validate(TaxableSchema, subtotal)
    .andThen(() => validate(TaxRateSchema, ratePercent))
    .andThen((rate) => parseMoney(mulDivTrunc(subtotal, rate, 2)));

export const calcTotalWithTax = (
  subtotal: Money,
  ratePercent = DEFAULT_TAX_RATE_PERCENT,
): Result<TaxBreakdown, InvalidArgumentError> =>
  calcTax(subtotal, ratePercent).andThen((tax) =>
    addMoney(subtotal, tax).map((total) => ({ subtotal, tax, total })),
  );

export const sumMoney = (values: readonly Money[]): Result<Money, InvalidArgumentError> =>
  values.reduce<Result<Money, InvalidArgumentError>>(
    (acc, value) => acc.andThen((sum) => addMoney(sum, value)),
    parseMoney(0),
  );

export const formatYen = (money: Money): string =>
  new Intl.NumberFormat('ja-JP', {
    style: 'currency',
    currency: 'JPY',
    maximumFractionDigits: 0,
  }).format(money);
