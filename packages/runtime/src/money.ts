import { validationError } from './errors.js';

export const DEFAULT_TAX_RATE_PERCENT = 10;

export class Money {
  readonly yen: number;

  private constructor(yen: number) {
    this.yen = yen;
  }

  static ofYen(value: number): Money {
    if (!Number.isSafeInteger(value)) {
      throw validationError('金額は整数で指定してください');
    }
    return new Money(value);
  }

  static zero(): Money {
    return new Money(0);
  }

  add(other: Money): Money {
    return Money.ofYen(this.yen + other.yen);
  }

  multiply(quantity: number): Money {
    if (!Number.isFinite(quantity)) {
      throw validationError('数量が不正です');
    }
    return Money.ofYen(Math.trunc(this.yen * quantity));
  }

  tax(ratePercent = DEFAULT_TAX_RATE_PERCENT): Money {
    return Money.ofYen(calcTax(this.yen, ratePercent));
  }

  format(): string {
    return formatYen(this.yen);
  }
}

export function calcTax(subtotalYen: number, ratePercent = DEFAULT_TAX_RATE_PERCENT): number {
  if (!Number.isSafeInteger(subtotalYen)) {
    throw validationError('課税対象額は整数で指定してください');
  }
  if (subtotalYen < 0) {
    throw validationError('金額は0以上で指定してください');
  }
  if (!Number.isFinite(ratePercent) || ratePercent < 0) {
    throw validationError('税率が不正です');
  }
  return Math.floor((subtotalYen * ratePercent) / 100);
}

export function calcTotalWithTax(
  subtotalYen: number,
  ratePercent = DEFAULT_TAX_RATE_PERCENT,
): { subtotalYen: number; taxYen: number; totalYen: number } {
  const taxYen = calcTax(subtotalYen, ratePercent);
  return {
    subtotalYen,
    taxYen,
    totalYen: subtotalYen + taxYen,
  };
}

export function sumYen(values: readonly number[]): number {
  let total = 0;
  for (const v of values) {
    if (!Number.isSafeInteger(v)) {
      throw validationError('金額は整数で指定してください');
    }
    total += v;
  }
  return total;
}

export function formatYen(yen: number): string {
  return new Intl.NumberFormat('ja-JP', {
    style: 'currency',
    currency: 'JPY',
    maximumFractionDigits: 0,
  }).format(yen);
}
