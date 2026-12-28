import type { Result } from 'neverthrow';
import type { InvalidArgumentError } from './errors.type.ts';
import {
  MoneySchema,
  QuantitySchema,
  TaxableSchema,
  TaxRateSchema,
  type Money,
  type TaxBreakdown,
  type UnitPrice,
} from './money.type.ts';
import { validateZodSchema } from './validate-zod-schema.ts';

export const DEFAULT_TAX_RATE_PERCENT = 10;

export const parseMoney = (value: number): Result<Money, InvalidArgumentError> =>
  validateZodSchema(MoneySchema, value);

export const yenOf = (money: Money): number => Number(money);

export const moneyFromUnitPrice = (unitPrice: UnitPrice): Result<Money, InvalidArgumentError> =>
  parseMoney(unitPrice);

export const addMoney = (a: Money, b: Money): Result<Money, InvalidArgumentError> =>
  parseMoney(yenOf(a) + yenOf(b));

const mulDivTrunc = (amount: Money, factor: number, extraScale: number): number => {
  const [mantissa = '0', expText = '0'] = String(Math.abs(factor)).split(/[eE]/);
  const [intPart = '0', fracPart = ''] = mantissa.split('.');
  const absDigits = BigInt(`${intPart}${fracPart}`);
  const signedDigits = factor < 0 ? -absDigits : absDigits;
  const rawScale = fracPart.length - Number(expText);
  const digits = rawScale >= 0 ? signedDigits : signedDigits * 10n ** BigInt(-rawScale);
  const scale = Math.max(rawScale, 0);

  return Number((BigInt(yenOf(amount)) * digits) / 10n ** BigInt(scale + extraScale));
};

export const multiplyMoney = (
  money: Money,
  quantity: number,
): Result<Money, InvalidArgumentError> =>
  validateZodSchema(QuantitySchema, quantity).andThen((q) => parseMoney(mulDivTrunc(money, q, 0)));

export const calcTax = (
  subtotal: Money,
  ratePercent = DEFAULT_TAX_RATE_PERCENT,
): Result<Money, InvalidArgumentError> =>
  validateZodSchema(TaxableSchema, subtotal)
    .andThen(() => validateZodSchema(TaxRateSchema, ratePercent))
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
  }).format(yenOf(money));
