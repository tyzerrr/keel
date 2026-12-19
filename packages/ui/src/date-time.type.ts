import type { ReactNode } from 'react';
import { z } from 'zod';
import type { TestIdProps } from './test-id.type.js';

export const IsoDateTimeSchema = z
  .string()
  .datetime({ offset: true, message: 'タイムゾーン付きの ISO-8601 日時形式で指定してください' })
  .regex(
    /(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/,
    'タイムゾーンオフセットは Z または ±HH:MM 形式で指定してください',
  )
  .refine((value) => !Number.isNaN(Date.parse(value)), {
    message: '有効な日時ではありません',
  })
  .brand<'IsoDateTime'>();

export type IsoDateTime = z.infer<typeof IsoDateTimeSchema>;

export const IsoDateTimeErrorMessageSchema = z.string().brand<'IsoDateTimeErrorMessage'>();

export type IsoDateTimeErrorMessage = z.infer<typeof IsoDateTimeErrorMessageSchema>;

export type InvalidIsoDateTimeError = {
  readonly kind: 'InvalidIsoDateTime';
  readonly message: IsoDateTimeErrorMessage;
};

export type DateTimeFormat = 'date' | 'datetime';

export type DateTimeProps<T extends string> = TestIdProps<T> & {
  readonly value: IsoDateTime | null | undefined;
  readonly format?: DateTimeFormat;
  readonly fallback?: ReactNode;
};
