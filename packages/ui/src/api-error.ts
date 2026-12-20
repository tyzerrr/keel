import { ResultAsync } from 'neverthrow';
import {
  type ApiError,
  type ApiErrorMessage,
  type FieldErrorMap,
  type HttpStatusCode,
  HttpStatusCodeSchema,
  type NetworkApiError,
  ParsedApiErrorPayloadSchema,
  type UnexpectedResponseError,
} from './api-error.type.js';

const newNetworkError = (): NetworkApiError => ({ kind: 'NetworkError' });

const newUnexpectedResponseError = (status: HttpStatusCode): UnexpectedResponseError => ({
  kind: 'UnexpectedResponse',
  status,
});

const parseHttpErrorBody = (status: HttpStatusCode, body: unknown): ApiError => {
  const parsed = ParsedApiErrorPayloadSchema.safeParse(body);
  if (!parsed.success) {
    return newUnexpectedResponseError(status);
  }
  return {
    kind: 'ApiError',
    status,
    code: parsed.data.error.code,
    message: parsed.data.error.message,
    fieldErrors: parsed.data.error.fieldErrors,
    retryable: parsed.data.error.retryable,
  };
};

export const parseApiError = (response: Response): Promise<ApiError> => {
  const parsedStatus = HttpStatusCodeSchema.safeParse(response.status);
  if (!parsedStatus.success) {
    return Promise.resolve(newNetworkError());
  }
  const status = parsedStatus.data;
  return ResultAsync.fromPromise<unknown, UnexpectedResponseError>(response.json(), () =>
    newUnexpectedResponseError(status),
  ).match<ApiError>(
    (body) => parseHttpErrorBody(status, body),
    () => newUnexpectedResponseError(status),
  );
};

export const newFieldErrorMap = (error: ApiError): FieldErrorMap => {
  if (error.kind !== 'ApiError') {
    return new Map<string, ApiErrorMessage>();
  }
  return new Map<string, ApiErrorMessage>(
    error.fieldErrors
      .filter((item, index, all) => all.findIndex((other) => other.field === item.field) === index)
      .map((item) => [item.field, item.message]),
  );
};
