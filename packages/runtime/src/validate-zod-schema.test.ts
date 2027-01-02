import { err, ok } from 'neverthrow';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import { newInvalidArgumentError } from './errors.ts';
import { validateZodSchema } from './validate-zod-schema.ts';

describe('validateZodSchema', () => {
  it('検証に通れば値を ok で返す', () => {
    const schema = z.string().min(1, '入力してください');

    expect(validateZodSchema(schema, 'keel')).toEqual(ok('keel'));
  });

  it('検証に失敗したら最初の違反メッセージで InvalidArgument を返す', () => {
    const schema = z.string().min(1, '入力してください').max(0, '使われない文言');

    expect(validateZodSchema(schema, '')).toEqual(err(newInvalidArgumentError('入力してください')));
  });

  it.each([
    {
      name: 'transform の中の new URL が例外を投げる',
      schema: z.string().transform((value) => new URL(value).href),
    },
    {
      name: 'refine の中の BigInt が例外を投げる',
      schema: z.string().refine((value) => BigInt(value) > 0n),
    },
    {
      name: 'refine が非同期で同期の検証では扱えない',
      schema: z.string().refine(() => Promise.resolve(true)),
    },
    {
      name: 'transform が非同期で同期の検証では扱えない',
      schema: z.string().transform((value) => Promise.resolve(value)),
    },
  ])('$name スキーマでも投げず、例外の内容を含まない InvalidArgument を返す', ({ schema }) => {
    expect(validateZodSchema(schema, 'keel')).toEqual(
      err(newInvalidArgumentError('入力内容を確認してください')),
    );
  });
});

describe('validateZodSchema の結果の型', () => {
  it('ブランドつきのスキーマなら、そのブランドの型になる', () => {
    const schema = z.string().brand<'ClientName'>();
    const value = validateZodSchema(schema, 'keel')._unsafeUnwrap();

    expectTypeOf(value).not.toBeAny();
    expectTypeOf(value).toEqualTypeOf<z.output<typeof schema>>();
    expectTypeOf(value).toEqualTypeOf<string & z.BRAND<'ClientName'>>();
    expectTypeOf(value).not.toExtend<string & z.BRAND<'ProjectName'>>();
    expect(value).toBe('keel');
  });

  it('transform のスキーマなら、変換した後の型になる', () => {
    const schema = z.string().transform((text) => text.length);
    const value = validateZodSchema(schema, 'keel')._unsafeUnwrap();

    expectTypeOf(value).not.toBeAny();
    expectTypeOf(value).toEqualTypeOf<z.output<typeof schema>>();
    expectTypeOf(value).toEqualTypeOf<number>();
    expect(value).toBe(4);
  });

  it('refine のスキーマなら、元のスキーマの出力の型になる', () => {
    const schema = z.string().refine((text) => text.startsWith('k'));
    const value = validateZodSchema(schema, 'keel')._unsafeUnwrap();

    expectTypeOf(value).not.toBeAny();
    expectTypeOf(value).toEqualTypeOf<z.output<typeof schema>>();
    expectTypeOf(value).toEqualTypeOf<string>();
    expect(value).toBe('keel');
  });

  it('object のスキーマなら、ブランドつきの欄の型を保つ', () => {
    const schema = z.object({ id: z.string().brand<'ClientId'>(), count: z.number() });
    const value = validateZodSchema(schema, { id: 'c1', count: 2 })._unsafeUnwrap();

    expectTypeOf(value).not.toBeAny();
    expectTypeOf(value).toEqualTypeOf<z.output<typeof schema>>();
    expectTypeOf(value.id).toEqualTypeOf<string & z.BRAND<'ClientId'>>();
    expect(value).toEqual({ id: 'c1', count: 2 });
  });

  it('optional のスキーマなら、undefined を含む型になる', () => {
    const schema = z.string().brand<'ClientName'>().optional();
    const value = validateZodSchema(schema, undefined)._unsafeUnwrap();

    expectTypeOf(value).not.toBeAny();
    expectTypeOf(value).toEqualTypeOf<z.output<typeof schema>>();
    expectTypeOf(value).toEqualTypeOf<(string & z.BRAND<'ClientName'>) | undefined>();
    expect(value).toBeUndefined();
  });

  it('nullable のスキーマなら、null を含む型になる', () => {
    const schema = z.string().brand<'ClientName'>().nullable();
    const value = validateZodSchema(schema, null)._unsafeUnwrap();

    expectTypeOf(value).not.toBeAny();
    expectTypeOf(value).toEqualTypeOf<z.output<typeof schema>>();
    expectTypeOf(value).toEqualTypeOf<(string & z.BRAND<'ClientName'>) | null>();
    expect(value).toBeNull();
  });

  it('default のスキーマなら、undefined を含まない型になる', () => {
    const schema = z.string().default('keel');
    const value = validateZodSchema(schema, undefined)._unsafeUnwrap();

    expectTypeOf(value).not.toBeAny();
    expectTypeOf(value).toEqualTypeOf<z.output<typeof schema>>();
    expectTypeOf(value).toEqualTypeOf<string>();
    expect(value).toBe('keel');
  });

  it('union のスキーマなら、それぞれの出力の型の和になる', () => {
    const schema = z.union([z.string().brand<'ClientName'>(), z.number()]);
    const value = validateZodSchema(schema, 3)._unsafeUnwrap();

    expectTypeOf(value).not.toBeAny();
    expectTypeOf(value).toEqualTypeOf<z.output<typeof schema>>();
    expectTypeOf(value).toEqualTypeOf<(string & z.BRAND<'ClientName'>) | number>();
    expect(value).toBe(3);
  });

  it('array のスキーマなら、要素のブランドを保つ', () => {
    const schema = z.array(z.string().brand<'ClientName'>());
    const value = validateZodSchema(schema, ['keel'])._unsafeUnwrap();

    expectTypeOf(value).not.toBeAny();
    expectTypeOf(value).toEqualTypeOf<z.output<typeof schema>>();
    expectTypeOf(value).toEqualTypeOf<(string & z.BRAND<'ClientName'>)[]>();
    expect(value).toEqual(['keel']);
  });

  it('z.unknown() なら、any ではなく unknown になる', () => {
    const schema = z.unknown();
    const value = validateZodSchema(schema, 'keel')._unsafeUnwrap();

    expectTypeOf(value).not.toBeAny();
    expectTypeOf(value).toEqualTypeOf<z.output<typeof schema>>();
    expectTypeOf(value).toBeUnknown();
    expect(value).toBe('keel');
  });
});
