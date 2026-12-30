import { describe, expectTypeOf, it } from 'vitest';
import type { TestId, TestIdProps, ValidTestId } from './test-id.type.ts';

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

describe('ValidTestId', () => {
  it('keeps identifiers whose every segment starts with a lowercase letter', () => {
    expectTypeOf<ValidTestId<'invoice.save'>>().toEqualTypeOf<'invoice.save'>();
    expectTypeOf<ValidTestId<'invoice.edit.save-btn'>>().toEqualTypeOf<'invoice.edit.save-btn'>();
  });

  it('rejects an empty segment at any position', () => {
    expectTypeOf<ValidTestId<'.'>>().toBeNever();
    expectTypeOf<ValidTestId<'.save'>>().toBeNever();
    expectTypeOf<ValidTestId<'invoice.'>>().toBeNever();
    expectTypeOf<ValidTestId<'invoice..save'>>().toBeNever();
    expectTypeOf<ValidTestId<'invoice.save.'>>().toBeNever();
    expectTypeOf<ValidTestId<'invoice.save..x'>>().toBeNever();
  });

  it('rejects a segment that does not start with a lowercase letter', () => {
    expectTypeOf<ValidTestId<'invoice.Save Btn'>>().toBeNever();
    expectTypeOf<ValidTestId<'invoice.edit.1st'>>().toBeNever();
  });

  it('rejects identifiers without a dot', () => {
    expectTypeOf<ValidTestId<'invoice'>>().toBeNever();
  });

  it('rejects dynamically joined strings', () => {
    expectTypeOf<ValidTestId<`${string}.${string}`>>().toBeNever();
    expectTypeOf<ValidTestId<`invoice.${string}`>>().toBeNever();
    expectTypeOf<ValidTestId<string>>().toBeNever();
  });
});

describe('TestIdProps', () => {
  it('requires testId', () => {
    expectTypeOf<{ readonly testId: 'invoice.save' }>().toExtend<TestIdProps<'invoice.save'>>();
    expectTypeOf<Record<never, never>>().not.toExtend<TestIdProps<'invoice.save'>>();
  });

  it('leaves no assignable testId for an identifier with an empty segment', () => {
    expectTypeOf<TestIdProps<'invoice..save'>['testId']>().toBeNever();
    expectTypeOf<TestIdProps<'invoice.save.'>['testId']>().toBeNever();
    expectTypeOf<TestIdProps<string>['testId']>().toBeNever();
  });

  it('infers the literal identifier from a generic component prop', () => {
    const render = <T extends string>(props: TestIdProps<T>): TestIdProps<T> => props;
    expectTypeOf(render({ testId: 'invoice.edit.save-btn' })).toEqualTypeOf<
      TestIdProps<'invoice.edit.save-btn'>
    >();
  });

  it('rejects a raw data-testid alongside testId', () => {
    expectTypeOf<{
      readonly testId: 'invoice.save';
      readonly 'data-testid': string;
    }>().not.toExtend<TestIdProps<'invoice.save'>>();
  });
});
