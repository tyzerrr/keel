import { z } from 'zod';

const INVALID_MONEY = '金額は整数で指定してください';
const INVALID_QUANTITY = '数量が不正です';
const INVALID_TAX_RATE = '税率が不正です';

export const MoneySchema = z
  .number({ invalid_type_error: INVALID_MONEY })
  .int(INVALID_MONEY)
  .safe(INVALID_MONEY)
  .transform((value) => (value === 0 ? 0 : value))
  .brand<'Money'>();

export type Money = z.infer<typeof MoneySchema>;

export const QuantitySchema = z
  .number({ invalid_type_error: INVALID_QUANTITY })
  .finite(INVALID_QUANTITY);

export const TaxableSchema = z.number().nonnegative('金額は0以上で指定してください');

export const TaxRateSchema = z
  .number({ invalid_type_error: INVALID_TAX_RATE })
  .finite(INVALID_TAX_RATE)
  .nonnegative(INVALID_TAX_RATE);

export type TaxBreakdown = {
  readonly subtotal: Money;
  readonly tax: Money;
  readonly total: Money;
};
