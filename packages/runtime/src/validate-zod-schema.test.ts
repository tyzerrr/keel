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
});
