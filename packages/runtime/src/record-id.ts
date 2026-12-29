import type { Result } from 'neverthrow';
import type { z } from 'zod';
import type { InvalidArgumentError } from './errors.type.ts';
import {
  RecordIdValueSchema,
  type RecordIdZodSchema,
  type SingleRecordTableName,
} from './record-id.type.ts';
import { validateZodSchema } from './validate-zod-schema.ts';

export {
  RecordVersionSchema,
  type AnyTableRecordId,
  type RecordId,
  type RecordIdZodSchema,
  type RecordVersion,
  type SingleRecordTableName,
} from './record-id.type.ts';

export const newRecordIdSchema = <TName extends string>(
  _tableName: SingleRecordTableName<TName>,
): RecordIdZodSchema<TName> => RecordIdValueSchema.brand<`RecordId:${TName}`>();

export const parseRecordId = <TName extends string>(
  tableName: SingleRecordTableName<TName>,
  value: string,
): Result<z.output<RecordIdZodSchema<TName>>, InvalidArgumentError> =>
  validateZodSchema(newRecordIdSchema<TName>(tableName), value);
