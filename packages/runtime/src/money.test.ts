import { err, ok } from 'neverthrow';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { newInvalidArgumentError } from './errors.ts';
import {
  addMoney,
  calcTax,
  calcTotalWithTax,
  formatYen,
  multiplyMoney,
  parseMoney,
  sumMoney,
} from './money.ts';
import {
  type LineQuantity,
  LineQuantitySchema,
  MAX_LINE_QUANTITY,
  MAX_UNIT_PRICE,
  type Money,
  MoneySchema,
  type UnitPrice,
  UnitPriceSchema,
} from './money.type.ts';
import { validateZodSchema } from './validate-zod-schema.ts';

const yen = (value: number): Money => parseMoney(value)._unsafeUnwrap();

describe('parseMoney', () => {
  it('整数の金額から作れる', () => {
    expect(parseMoney(1000)).toEqual(ok(1000));
  });

  it('小数の金額は作れない', () => {
    expect(parseMoney(1.5)).toEqual(err(newInvalidArgumentError('金額は整数で指定してください')));
  });

  it('安全な整数の範囲を超える金額は作れない', () => {
    expect(parseMoney(Number.MAX_SAFE_INTEGER + 1)).toEqual(
      err(newInvalidArgumentError('金額は整数で指定してください')),
    );
  });

  it('NaN からは作れない', () => {
    expect(parseMoney(Number.NaN)).toEqual(
      err(newInvalidArgumentError('金額は整数で指定してください')),
    );
  });

  it('-0 は 0 に正規化される', () => {
    expect(parseMoney(-0).map((value) => Object.is(value, 0))).toEqual(ok(true));
  });
});

describe('Money の表現', () => {
  it('JSON では数値のまま書き出される', () => {
    expect(JSON.stringify({ total: yen(1100), discount: yen(-100) })).toBe(
      '{"total":1100,"discount":-100}',
    );
  });

  it.each([Number.MIN_SAFE_INTEGER, -1, 0, 1, Number.MAX_SAFE_INTEGER])(
    'MoneySchema は %d を同じ数値のまま受け付ける',
    (value) => {
      expect(validateZodSchema(MoneySchema, value)).toEqual(ok(value));
    },
  );

  it.each([
    Number.MIN_SAFE_INTEGER - 1,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    '100',
    100n,
    null,
  ])('MoneySchema は %s を受け付けない', (value) => {
    expect(validateZodSchema(MoneySchema, value)).toEqual(
      err(newInvalidArgumentError('金額は整数で指定してください')),
    );
  });
});

describe('addMoney', () => {
  it('2 つの金額を足す', () => {
    expect(addMoney(yen(100), yen(250))).toEqual(ok(350));
  });

  it('合計が安全な整数の範囲を超えるとエラーになる', () => {
    expect(addMoney(yen(Number.MAX_SAFE_INTEGER), yen(1))).toEqual(
      err(newInvalidArgumentError('金額は整数で指定してください')),
    );
  });

  it('負方向の合計が安全な整数の範囲を超えるとエラーになる', () => {
    expect(addMoney(yen(Number.MIN_SAFE_INTEGER), yen(-1))).toEqual(
      err(newInvalidArgumentError('金額は整数で指定してください')),
    );
  });
});

describe('multiplyMoney', () => {
  it('数量を掛けて 1 円未満を切り捨てる', () => {
    expect(multiplyMoney(yen(333), 1.5)).toEqual(ok(499));
  });

  it('浮動小数点誤差で切り捨て結果がずれない', () => {
    expect(multiplyMoney(yen(100), 1.15)).toEqual(ok(115));
  });

  it('負の小数数量でも 0 方向に正しく切り捨てる', () => {
    expect(multiplyMoney(yen(100), -0.5)).toEqual(ok(-50));
  });

  it.each([
    [-333, 1.5, -499],
    [333, 0, 0],
    [0, -1, 0],
    [20_000_000, 1e-7, 2],
    [Number.MAX_SAFE_INTEGER, 1, Number.MAX_SAFE_INTEGER],
  ])('%d 円 × %d は %d 円', (money, quantity, expected) => {
    expect(multiplyMoney(yen(money), quantity)).toEqual(ok(expected));
  });

  it.each([2, 1e21])('%d 倍して安全な整数の範囲を超えるとエラーになる', (quantity) => {
    expect(multiplyMoney(yen(Number.MAX_SAFE_INTEGER), quantity)).toEqual(
      err(newInvalidArgumentError('金額は整数で指定してください')),
    );
  });

  it('数量が数値として不正ならエラーになる', () => {
    expect(multiplyMoney(yen(100), Number.NaN)).toEqual(
      err(newInvalidArgumentError('数量が不正です')),
    );
  });
});

describe('calcTax', () => {
  it('税率を省略すると 10% で計算し、1 円未満を切り捨てる', () => {
    expect(calcTax(yen(1099))).toEqual(ok(109));
  });

  it('税率を指定して計算できる', () => {
    expect(calcTax(yen(1000), 8)).toEqual(ok(80));
  });

  it('小数税率でも浮動小数点誤差なく切り捨てる', () => {
    expect(calcTax(yen(1500), 8.2)).toEqual(ok(123));
  });

  it('大きな金額でも浮動小数点誤差なく切り捨てる', () => {
    expect(calcTax(yen(9007199254740009))).toEqual(ok(900719925474000));
    expect(calcTax(yen(8000000000000009))).toEqual(ok(800000000000000));
  });

  it.each([
    [0, 10, 0],
    [9, 10, 0],
    [10, 10, 1],
    [1000, 0, 0],
  ])('%d 円に対する %d%% の税額は %d 円', (subtotal, rate, expected) => {
    expect(calcTax(yen(subtotal), rate)).toEqual(ok(expected));
  });

  it('課税対象額が負ならエラーになる', () => {
    expect(calcTax(yen(-1))).toEqual(err(newInvalidArgumentError('金額は0以上で指定してください')));
  });

  it('税率が負ならエラーになる', () => {
    expect(calcTax(yen(1000), -1)).toEqual(err(newInvalidArgumentError('税率が不正です')));
  });
});

describe('calcTotalWithTax', () => {
  it('小計・税額・合計を返す', () => {
    expect(calcTotalWithTax(yen(1000))).toEqual(ok({ subtotal: 1000, tax: 100, total: 1100 }));
  });

  it('小数税率でも正確な税額と合計を返す', () => {
    expect(calcTotalWithTax(yen(1500), 8.2)).toEqual(ok({ subtotal: 1500, tax: 123, total: 1623 }));
  });

  it('税込合計が安全な整数の範囲を超えるとエラーになる', () => {
    expect(calcTotalWithTax(yen(Number.MAX_SAFE_INTEGER), 10)).toEqual(
      err(newInvalidArgumentError('金額は整数で指定してください')),
    );
  });

  it('税額の計算に失敗したらそのエラーを返す', () => {
    expect(calcTotalWithTax(yen(-1))).toEqual(
      err(newInvalidArgumentError('金額は0以上で指定してください')),
    );
  });
});

describe('sumMoney', () => {
  it('空の配列の合計は 0 円', () => {
    expect(sumMoney([])).toEqual(ok(0));
  });

  it('すべての金額を合計する', () => {
    expect(sumMoney([yen(100), yen(200), yen(300)])).toEqual(ok(600));
  });

  it('途中で安全な整数の範囲を超えるとエラーになる', () => {
    expect(sumMoney([yen(Number.MAX_SAFE_INTEGER), yen(1), yen(-1)])).toEqual(
      err(newInvalidArgumentError('金額は整数で指定してください')),
    );
  });
});

describe('formatYen', () => {
  it('日本円の通貨表記にする', () => {
    expect(formatYen(yen(1234))).toBe('￥1,234');
  });

  it('負の金額は符号を付けて表記する', () => {
    expect(formatYen(yen(-1234))).toBe('-￥1,234');
  });

  it('-0 から作った金額は符号なしの 0 円と表記する', () => {
    expect(formatYen(yen(-0))).toBe('￥0');
  });
});

describe('UnitPriceSchema', () => {
  const INVALID_UNIT_PRICE = newInvalidArgumentError(
    '単価は0以上99,999,999以下の整数で指定してください',
  );

  it('上限値は 99,999,999', () => {
    expect(MAX_UNIT_PRICE).toBe(99_999_999);
  });

  it.each([0, 1, 99_999_999])('%d を単価として受け付ける', (value) => {
    expect(validateZodSchema(UnitPriceSchema, value)).toEqual(ok(value));
  });

  it('-0 は 0 に正規化される', () => {
    expect(validateZodSchema(UnitPriceSchema, -0).map((value) => Object.is(value, 0))).toEqual(
      ok(true),
    );
  });

  it.each([
    -1,
    100_000_000,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    Number.MAX_SAFE_INTEGER + 1,
    '100',
    null,
  ])('%s は単価として受け付けない', (value) => {
    expect(validateZodSchema(UnitPriceSchema, value)).toEqual(err(INVALID_UNIT_PRICE));
  });
});

describe('LineQuantitySchema', () => {
  const INVALID_LINE_QUANTITY = newInvalidArgumentError(
    '数量は1以上99,999以下の整数で指定してください',
  );

  it('上限値は 99,999', () => {
    expect(MAX_LINE_QUANTITY).toBe(99_999);
  });

  it.each([1, 2, 99_999])('%d を数量として受け付ける', (value) => {
    expect(validateZodSchema(LineQuantitySchema, value)).toEqual(ok(value));
  });

  it.each([
    0,
    -0,
    -1,
    100_000,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    '1',
    undefined,
  ])('%s は数量として受け付けない', (value) => {
    expect(validateZodSchema(LineQuantitySchema, value)).toEqual(err(INVALID_LINE_QUANTITY));
  });
});

describe('有界な金額・数量のブランド型', () => {
  it('UnitPrice / LineQuantity / Money は互いに代入できない', () => {
    expectTypeOf<UnitPrice>().toExtend<number>();
    expectTypeOf<LineQuantity>().toExtend<number>();
    expectTypeOf<number>().not.toExtend<UnitPrice>();
    expectTypeOf<number>().not.toExtend<LineQuantity>();
    expectTypeOf<UnitPrice>().not.toExtend<Money>();
    expectTypeOf<Money>().not.toExtend<UnitPrice>();
    expectTypeOf<UnitPrice>().not.toExtend<LineQuantity>();
    expectTypeOf<LineQuantity>().not.toExtend<UnitPrice>();
  });
});
