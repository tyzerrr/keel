import { err, ok, Result } from 'neverthrow';
import type { z } from 'zod';
import { newInvalidArgumentError } from './errors.ts';
import type { InvalidArgumentError } from './errors.type.ts';

const FALLBACK_MESSAGE = '入力内容を確認してください';

export const validateZodSchema = <TSchema extends z.ZodTypeAny>(
  schema: TSchema,
  value: unknown,
): Result<z.output<TSchema>, InvalidArgumentError> =>
  Result.fromThrowable(
    () => schema.safeParse(value),
    () => newInvalidArgumentError(FALLBACK_MESSAGE),
  )().andThen((parsed) =>
    parsed.success
      ? ok(parsed.data)
      : err(newInvalidArgumentError(parsed.error.issues[0]?.message ?? FALLBACK_MESSAGE)),
  );
