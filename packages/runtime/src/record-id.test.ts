import { err, ok } from 'neverthrow';
import { describe, expect, expectTypeOf, it } from 'vitest';
import type { z } from 'zod';
import type { TenantId } from './auth-context.type.ts';
import { newInvalidArgumentError } from './errors.ts';
import { newRecordIdSchema, parseRecordId, RecordVersionSchema } from './record-id.ts';
import type { AnyTableRecordId, RecordId } from './record-id.type.ts';
import { validateZodSchema } from './validate-zod-schema.ts';

const ID = '550e8400-e29b-41d4-a716-446655440000';

const INVALID_ID = err(newInvalidArgumentError('レコード ID は UUID 形式で指定してください'));

describe('newRecordIdSchema', () => {
  it('UUID 文字列を、指定したテーブルの ID として受理する', () => {
    const schema = newRecordIdSchema('clients');

    expect(validateZodSchema(schema, ID)).toEqual(ok(ID));
    expectTypeOf<z.infer<typeof schema>>().toEqualTypeOf<RecordId<'clients'>>();
  });

  it('単一の空でないリテラルでないテーブル名は、型エラーになる', () => {
    expectTypeOf<Parameters<typeof newRecordIdSchema<'clients'>>>().toEqualTypeOf<['clients']>();
    expectTypeOf<Parameters<typeof newRecordIdSchema<'clients' | 'invoices'>>>().toEqualTypeOf<
      [never]
    >();
    expectTypeOf<Parameters<typeof newRecordIdSchema<''>>>().toEqualTypeOf<[never]>();
    expectTypeOf<Parameters<typeof newRecordIdSchema<string>>>().toEqualTypeOf<[never]>();
    expectTypeOf<Parameters<typeof newRecordIdSchema<`${string}`>>>().toEqualTypeOf<[never]>();
    expectTypeOf<Parameters<typeof newRecordIdSchema<`app_${string}`>>>().toEqualTypeOf<[never]>();
    expectTypeOf<Parameters<typeof newRecordIdSchema<never>>>().toEqualTypeOf<[never]>();
  });

  it.each([
    ['UUID でない文字列', 'not-a-uuid'],
    ['空文字', ''],
    ['数値', 1],
  ])('%s は InvalidArgument になる', (_label, value) => {
    expect(validateZodSchema(newRecordIdSchema('clients'), value)).toEqual(INVALID_ID);
  });
});

describe('parseRecordId', () => {
  it('UUID 文字列から、指定したテーブルの ID を作れる', () => {
    const parsed = parseRecordId('clients', ID);

    expect(parsed).toEqual(ok(ID));
    expectTypeOf(parsed._unsafeUnwrap()).toEqualTypeOf<RecordId<'clients'>>();
  });

  it('UUID でない文字列は InvalidArgument を返す', () => {
    expect(parseRecordId('clients', 'not-a-uuid')).toEqual(INVALID_ID);
    expect(parseRecordId('clients', '')).toEqual(INVALID_ID);
  });

  it('単一の空でないリテラルでないテーブル名は、型エラーになる', () => {
    expectTypeOf<Parameters<typeof parseRecordId<'clients'>>>().toEqualTypeOf<
      ['clients', string]
    >();
    expectTypeOf<Parameters<typeof parseRecordId<'clients' | 'invoices'>>>().toEqualTypeOf<
      [never, string]
    >();
    expectTypeOf<Parameters<typeof parseRecordId<''>>>().toEqualTypeOf<[never, string]>();
    expectTypeOf<Parameters<typeof parseRecordId<string>>>().toEqualTypeOf<[never, string]>();
  });

  it('引数の順序を取り違えると、目的のテーブルの ID にならない', () => {
    expectTypeOf(parseRecordId(ID, 'clients')).not.toEqualTypeOf(parseRecordId('clients', ID));
  });
});

describe('RecordId', () => {
  it('別テーブルの ID・テーブル名のない ID・TenantId・素の文字列と取り違えられない', () => {
    expectTypeOf<RecordId<'invoices'>>().not.toExtend<RecordId<'clients'>>();
    expectTypeOf<RecordId<string>>().not.toExtend<RecordId<'clients'>>();
    expectTypeOf<string & z.BRAND<'RecordId'>>().not.toExtend<RecordId<'clients'>>();
    expectTypeOf<TenantId>().not.toExtend<RecordId<string>>();
    expectTypeOf<RecordId<'clients'>>().not.toExtend<TenantId>();
    expectTypeOf<string>().not.toExtend<RecordId<string>>();
  });

  it('テーブル名のユニオンは、どちらかのテーブルの ID として扱う', () => {
    expectTypeOf<RecordId<'clients' | 'invoices'>>().not.toExtend<RecordId<'clients'>>();
    expectTypeOf<RecordId<'clients' | 'invoices'>>().not.toExtend<RecordId<'invoices'>>();
    expectTypeOf<RecordId<'clients'>>().toExtend<RecordId<'clients' | 'invoices'>>();
    expectTypeOf<RecordId<never>>().toEqualTypeOf<never>();
  });

  it('テーブル名がほかのブランドの名前と同じでも、そのブランドと混ざらない', () => {
    expectTypeOf<RecordId<'TenantId'>>().not.toExtend<TenantId>();
    expectTypeOf<TenantId>().not.toExtend<RecordId<'TenantId'>>();
    expectTypeOf<string & z.BRAND<'RecordId'>>().not.toExtend<RecordId<'RecordId'>>();
    expectTypeOf<string & z.BRAND<'RecordId'>>().not.toExtend<RecordId<string>>();
  });

  it('どのテーブルの ID も、テーブルを問わない RecordId<string> として扱える', () => {
    expectTypeOf<RecordId<'clients'>>().toExtend<RecordId<string>>();
    expectTypeOf<AnyTableRecordId>().toEqualTypeOf<RecordId<string>>();
  });
});

describe('RecordVersionSchema', () => {
  it('1 以上の整数だけを受理する', () => {
    expect(validateZodSchema(RecordVersionSchema, 1)).toEqual(ok(1));
    expect(validateZodSchema(RecordVersionSchema, 0)).toEqual(
      err(newInvalidArgumentError('バージョンは1以上の整数で指定してください')),
    );
  });
});
