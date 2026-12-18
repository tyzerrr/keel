import { err, ok, type Result } from 'neverthrow';
import {
  IsoDateTimeErrorMessageSchema,
  IsoDateTimeSchema,
  type DateTimeProps,
  type InvalidIsoDateTimeError,
  type IsoDateTime,
} from './date-time.type.js';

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

export const parseIsoDateTime = (
  value: string,
): Result<IsoDateTime, InvalidIsoDateTimeError> => {
  const parsed = IsoDateTimeSchema.safeParse(value);
  if (!parsed.success) {
    return err({
      kind: 'InvalidIsoDateTime',
      message: IsoDateTimeErrorMessageSchema.parse(
        parsed.error.issues[0]?.message ?? '有効な日時ではありません',
      ),
    });
  }
  return ok(parsed.data);
};

export const DateTime = ({
  testId,
  value,
  format = 'datetime',
  fallback = '-',
}: DateTimeProps) => {
  if (value === null || value === undefined) {
    return <span data-testid={testId}>{fallback}</span>;
  }
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    return <span data-testid={testId}>{fallback}</span>;
  }
  const formatted =
    format === 'date' ? jstDateFormatter.format(date) : jstDateTimeFormatter.format(date);
  return (
    <time dateTime={date.toISOString()} data-testid={testId}>
      {formatted}
    </time>
  );
};
