import type { DefaultOptions } from '@tanstack/react-query';
import { z } from 'zod';
import { HttpStatusCodeSchema } from './api-error.type.ts';

const INVALID_QUERY_RETRY_LIMIT = 'クエリのリトライ回数は 0 以上 2 以下の整数で指定してください';

export const MAX_KEEL_QUERY_RETRIES = 2;

export const KeelQueryRetryLimitSchema = z
  .number({ invalid_type_error: INVALID_QUERY_RETRY_LIMIT })
  .int(INVALID_QUERY_RETRY_LIMIT)
  .min(0, INVALID_QUERY_RETRY_LIMIT)
  .max(MAX_KEEL_QUERY_RETRIES, INVALID_QUERY_RETRY_LIMIT)
  .brand<'KeelQueryRetryLimit'>();

export type KeelQueryRetryLimit = z.infer<typeof KeelQueryRetryLimitSchema>;

export const KeelQueryRetryLimitErrorMessageSchema = z
  .string()
  .brand<'KeelQueryRetryLimitErrorMessage'>();

export type KeelQueryRetryLimitErrorMessage = z.infer<typeof KeelQueryRetryLimitErrorMessageSchema>;

export type InvalidKeelQueryRetryLimitError = {
  readonly kind: 'InvalidKeelQueryRetryLimit';
  readonly message: KeelQueryRetryLimitErrorMessage;
};

export const DirectHttpStatusErrorSchema = z.object({
  status: HttpStatusCodeSchema,
});

export const ResponseHttpStatusErrorSchema = z.object({
  response: z.object({
    status: HttpStatusCodeSchema,
  }),
});

export const CauseHttpStatusErrorSchema = z.object({
  cause: z.object({
    status: HttpStatusCodeSchema,
  }),
});

export type KeelQueryDefaultOptions = Omit<NonNullable<DefaultOptions['queries']>, 'retry'>;

export type KeelMutationDefaultOptions = Omit<NonNullable<DefaultOptions['mutations']>, 'retry'>;

export type KeelQueryClientOptions = {
  readonly maxRetries?: KeelQueryRetryLimit;
  readonly queries?: KeelQueryDefaultOptions;
  readonly mutations?: KeelMutationDefaultOptions;
};
