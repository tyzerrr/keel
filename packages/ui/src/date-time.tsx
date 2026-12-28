import { err, ok, type Result } from 'neverthrow';
import type { ReactElement } from 'react';
import {
  IsoDateTimeErrorMessageSchema,
  IsoDateTimeSchema,
  type DateTimeProps,
  type InvalidIsoDateTimeError,
  type IsoDateTime,
} from './date-time.type.ts';

const jstDateFormatter = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const jstDateTimeFormatter = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const invalidDateTimeMessage = '有効な日時ではありません';

const newInvalidIsoDateTimeError = (message: string): InvalidIsoDateTimeError => ({
  kind: 'InvalidIsoDateTime',
  message: IsoDateTimeErrorMessageSchema.parse(message),
});

export const parseIsoDateTime = (value: string): Result<IsoDateTime, InvalidIsoDateTimeError> => {
  const parsed = IsoDateTimeSchema.safeParse(value);
  if (!parsed.success) {
    return err(
      newInvalidIsoDateTimeError(parsed.error.issues[0]?.message ?? invalidDateTimeMessage),
    );
  }
  return ok(parsed.data);
};

export const parseIsoDateTimeFromDate = (
  value: Date,
): Result<IsoDateTime, InvalidIsoDateTimeError> =>
  Number.isNaN(value.getTime())
    ? err(newInvalidIsoDateTimeError(invalidDateTimeMessage))
    : parseIsoDateTime(value.toISOString());

export const DateTime = <T extends string>({
  testId,
  value,
  format = 'datetime',
  fallback = '-',
}: DateTimeProps<T>): ReactElement => {
  if (value === null || value === undefined) {
    return <span data-testid={testId}>{fallback}</span>;
  }
  const date = new Date(value);
  const formatted =
    format === 'date' ? jstDateFormatter.format(date) : jstDateTimeFormatter.format(date);
  return (
    <time dateTime={date.toISOString()} data-testid={testId}>
      {formatted}
    </time>
  );
};
