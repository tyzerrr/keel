import { QueryClient } from '@tanstack/react-query';
import { err, ok, type Result } from 'neverthrow';
import type { HttpStatusCode } from './api-error.type.js';
import {
  CauseHttpStatusErrorSchema,
  DirectHttpStatusErrorSchema,
  type InvalidKeelQueryRetryLimitError,
  type KeelQueryClientOptions,
  type KeelQueryRetryLimit,
  KeelQueryRetryLimitErrorMessageSchema,
  KeelQueryRetryLimitSchema,
  ResponseHttpStatusErrorSchema,
} from './query-client.type.js';

const INVALID_QUERY_RETRY_LIMIT = 'クエリのリトライ回数は 0 以上 2 以下の整数で指定してください';
const HTTP_SERVER_ERROR_MIN = 500;

const DEFAULT_KEEL_QUERY_RETRIES: KeelQueryRetryLimit = KeelQueryRetryLimitSchema.parse(2);

const newInvalidKeelQueryRetryLimitError = (message: string): InvalidKeelQueryRetryLimitError => ({
  kind: 'InvalidKeelQueryRetryLimit',
  message: KeelQueryRetryLimitErrorMessageSchema.parse(message),
});

export const parseKeelQueryRetryLimit = (
  value: unknown,
): Result<KeelQueryRetryLimit, InvalidKeelQueryRetryLimitError> => {
  const parsed = KeelQueryRetryLimitSchema.safeParse(value);
  if (!parsed.success) {
    return err(
      newInvalidKeelQueryRetryLimitError(
        parsed.error.issues[0]?.message ?? INVALID_QUERY_RETRY_LIMIT,
      ),
    );
  }
  return ok(parsed.data);
};

const extractHttpStatus = (error: unknown): HttpStatusCode | undefined => {
  const direct = DirectHttpStatusErrorSchema.safeParse(error);
  if (direct.success) {
    return direct.data.status;
  }
  const nestedResponse = ResponseHttpStatusErrorSchema.safeParse(error);
  if (nestedResponse.success) {
    return nestedResponse.data.response.status;
  }
  const nestedCause = CauseHttpStatusErrorSchema.safeParse(error);
  if (nestedCause.success) {
    return nestedCause.data.cause.status;
  }
  return undefined;
};

export const shouldRetryKeelQuery = (
  failureCount: number,
  error: unknown,
  maxRetries: KeelQueryRetryLimit = DEFAULT_KEEL_QUERY_RETRIES,
): boolean => {
  const status = extractHttpStatus(error);
  if (status !== undefined && status < HTTP_SERVER_ERROR_MIN) {
    return false;
  }
  const parsedLimit = KeelQueryRetryLimitSchema.safeParse(maxRetries);
  if (!parsedLimit.success) {
    return false;
  }
  return Number.isInteger(failureCount) && failureCount >= 0 && failureCount < parsedLimit.data;
};

export const createKeelQueryClient = (options: KeelQueryClientOptions = {}): QueryClient => {
  const maxRetries = options.maxRetries ?? DEFAULT_KEEL_QUERY_RETRIES;
  return new QueryClient({
    defaultOptions: {
      queries: {
        ...options.queries,
        retry: (failureCount, error) => shouldRetryKeelQuery(failureCount, error, maxRetries),
      },
      mutations: {
        ...options.mutations,
        retry: false,
      },
    },
  });
};
