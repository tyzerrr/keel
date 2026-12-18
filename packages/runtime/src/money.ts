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

export const multiplyMoney = (
  money: Money,
  quantity: number,
): Result<Money, InvalidArgumentError> =>
  validate(QuantitySchema, quantity).andThen((q) => parseMoney(Math.trunc(money * q)));

export const calcTax = (
  subtotal: Money,
  ratePercent = DEFAULT_TAX_RATE_PERCENT,
): Result<Money, InvalidArgumentError> =>
  validate(TaxableSchema, subtotal)
    .andThen(() => validate(TaxRateSchema, ratePercent))
    .andThen((rate) => parseMoney(Math.floor((subtotal * rate) / 100)));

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
