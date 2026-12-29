import { z } from 'zod';

const INVALID_RECORD_ID = 'レコード ID は UUID 形式で指定してください';
const INVALID_RECORD_VERSION = 'バージョンは1以上の整数で指定してください';

export const RecordIdValueSchema = z
  .string({ invalid_type_error: INVALID_RECORD_ID })
  .uuid(INVALID_RECORD_ID)
  .brand<'RecordId'>()
  .brand<'TableRecordId'>();

export type SingleRecordTableName<
  TName extends string,
  TAll extends string = TName,
> = TName extends ''
  ? never
  : [TAll] extends [TName]
    ? Readonly<Record<never, never>> extends Readonly<Record<TName, true>>
      ? never
      : TName
    : never;

export type RecordId<TName extends string> = TName extends string
  ? string & z.BRAND<'RecordId'> & z.BRAND<'TableRecordId'> & z.BRAND<`RecordId:${TName}`>
  : never;

export type AnyTableRecordId = RecordId<string>;

export type RecordIdZodSchema<TName extends string> = z.ZodBranded<
  typeof RecordIdValueSchema,
  `RecordId:${TName}`
>;

export const RecordVersionSchema = z
  .number({ invalid_type_error: INVALID_RECORD_VERSION })
  .int(INVALID_RECORD_VERSION)
  .min(1, INVALID_RECORD_VERSION)
  .safe(INVALID_RECORD_VERSION)
  .brand<'RecordVersion'>();

export type RecordVersion = z.infer<typeof RecordVersionSchema>;
