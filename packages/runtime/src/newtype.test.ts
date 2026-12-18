import { describe, expectTypeOf, it } from 'vitest';
import type { newtype } from './newtype.type.js';

type UserId = newtype<'UserId', string>;
type OrderId = newtype<'OrderId', string>;

describe('newtype', () => {
  it('素の値はブランド型として扱えない', () => {
    expectTypeOf<string>().not.toExtend<UserId>();
  });

  it('元の型が同じでもブランドが違えば取り違えられない', () => {
    expectTypeOf<OrderId>().not.toExtend<UserId>();
  });

  it('ブランド型は元の型として使える', () => {
    expectTypeOf<UserId>().toExtend<string>();
  });
});
