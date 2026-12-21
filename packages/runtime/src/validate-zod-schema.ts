import { err, ok, type Result } from 'neverthrow';
import type { z } from 'zod';
import { newInvalidArgumentError } from './errors.ts';
import type { InvalidArgumentError } from './errors.type.ts';

export const validateZodSchema = <T>(
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  value: unknown,
): Result<T, InvalidArgumentError> => {
  const parsed = schema.safeParse(value);
  return parsed.success
    ? ok(parsed.data)
    : err(newInvalidArgumentError(parsed.error.issues[0]?.message ?? '入力内容を確認してください'));
};
