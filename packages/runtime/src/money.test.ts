import { err, ok } from 'neverthrow';
import { describe, expect, it } from 'vitest';
import { newInvalidArgumentError } from './errors.js';
import {
  addMoney,
  calcTax,
  calcTotalWithTax,
  formatYen,
  multiplyMoney,
  parseMoney,
  sumMoney,
} from './money.js';
import type { Money } from './money.type.js';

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
    expect(parseMoney(Number.NaN)).toEqual(err(newInvalidArgumentError('金額は整数で指定してください')));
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
});

describe('multiplyMoney', () => {
  it('数量を掛けて 1 円未満を切り捨てる', () => {
    expect(multiplyMoney(yen(333), 1.5)).toEqual(ok(499));
  });

  it('数量が数値として不正ならエラーになる', () => {
    expect(multiplyMoney(yen(100), Number.NaN)).toEqual(err(newInvalidArgumentError('数量が不正です')));
  });
});

describe('calcTax', () => {
  it('税率を省略すると 10% で計算し、1 円未満を切り捨てる', () => {
    expect(calcTax(yen(1099))).toEqual(ok(109));
  });

  it('税率を指定して計算できる', () => {
    expect(calcTax(yen(1000), 8)).toEqual(ok(80));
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
});

describe('formatYen', () => {
  it('日本円の通貨表記にする', () => {
    expect(formatYen(yen(1234))).toBe('￥1,234');
  });
});
