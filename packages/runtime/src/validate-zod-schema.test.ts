import { err, ok } from 'neverthrow';
import { describe, expect, it } from 'vitest';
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
    expect(validateZodSchema<unknown>(schema, 'keel')).toEqual(
      err(newInvalidArgumentError('入力内容を確認してください')),
    );
  });
});
