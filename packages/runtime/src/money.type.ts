import { z } from 'zod';

const INVALID_MONEY = '金額は整数で指定してください';
const INVALID_QUANTITY = '数量が不正です';
const INVALID_TAX_RATE = '税率が不正です';
const INVALID_UNIT_PRICE = '単価は0以上99,999,999以下の整数で指定してください';
const INVALID_LINE_QUANTITY = '数量は1以上99,999以下の整数で指定してください';

declare const MONEY: unique symbol;

export type Money = symbol & { readonly [MONEY]: 'Money' };

export const MAX_UNIT_PRICE = 99_999_999;

export const MAX_LINE_QUANTITY = 99_999;

export const MoneySchema = z
  .number({ invalid_type_error: INVALID_MONEY })
  .int(INVALID_MONEY)
  .safe(INVALID_MONEY)
  .transform((value) => (value === 0 ? 0 : value))
  .pipe(z.custom<Money>((value) => typeof value === 'number'));

export const QuantitySchema = z
  .number({ invalid_type_error: INVALID_QUANTITY })
  .finite(INVALID_QUANTITY);

export const TaxableSchema = z.number().nonnegative('金額は0以上で指定してください');

export const TaxRateSchema = z
  .number({ invalid_type_error: INVALID_TAX_RATE })
  .finite(INVALID_TAX_RATE)
  .nonnegative(INVALID_TAX_RATE);

export const UnitPriceSchema = z
  .number({ required_error: INVALID_UNIT_PRICE, invalid_type_error: INVALID_UNIT_PRICE })
  .int(INVALID_UNIT_PRICE)
  .safe(INVALID_UNIT_PRICE)
  .min(0, INVALID_UNIT_PRICE)
  .max(MAX_UNIT_PRICE, INVALID_UNIT_PRICE)
  .transform((value) => (value === 0 ? 0 : value))
  .brand<'UnitPrice'>();

export type UnitPrice = z.infer<typeof UnitPriceSchema>;

export const LineQuantitySchema = z
  .number({ required_error: INVALID_LINE_QUANTITY, invalid_type_error: INVALID_LINE_QUANTITY })
  .int(INVALID_LINE_QUANTITY)
  .safe(INVALID_LINE_QUANTITY)
  .min(1, INVALID_LINE_QUANTITY)
  .max(MAX_LINE_QUANTITY, INVALID_LINE_QUANTITY)
  .brand<'LineQuantity'>();

export type LineQuantity = z.infer<typeof LineQuantitySchema>;

export type TaxBreakdown = {
  readonly subtotal: Money;
  readonly tax: Money;
  readonly total: Money;
};
