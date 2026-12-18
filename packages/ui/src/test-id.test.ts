import { describe, expectTypeOf, it } from 'vitest';
import type { TestId, TestIdProps } from './test-id.type';

describe('TestId', () => {
  it('accepts dot-separated identifiers whose segments start with a lowercase letter', () => {
    expectTypeOf<'invoice.save'>().toExtend<TestId>();
    expectTypeOf<'invoice.edit.save-btn'>().toExtend<TestId>();
  });

  it('rejects identifiers with an empty segment', () => {
    expectTypeOf<'.'>().not.toExtend<TestId>();
    expectTypeOf<'.save'>().not.toExtend<TestId>();
    expectTypeOf<'invoice.'>().not.toExtend<TestId>();
  });

  it('rejects identifiers without a dot', () => {
    expectTypeOf<'invoice'>().not.toExtend<TestId>();
  });

  it('rejects dynamically joined strings', () => {
    expectTypeOf<`${string}.${string}`>().not.toExtend<TestId>();
    expectTypeOf<string>().not.toExtend<TestId>();
  });
});

describe('TestIdProps', () => {
  it('requires testId', () => {
    expectTypeOf<{ readonly testId: 'invoice.save' }>().toExtend<TestIdProps>();
    expectTypeOf<Record<never, never>>().not.toExtend<TestIdProps>();
  });

  it('rejects a raw data-testid alongside testId', () => {
    expectTypeOf<{
      readonly testId: 'invoice.save';
      readonly 'data-testid': string;
    }>().not.toExtend<TestIdProps>();
  });
});
