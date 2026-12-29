import { err, errAsync, ok, okAsync, Result, ResultAsync } from 'neverthrow';
import type { ZodType, ZodTypeDef } from 'zod';
import {
  type ApiError,
  type ApiErrorMessage,
  type FieldErrorMap,
  type HttpStatusCode,
  HttpStatusCodeSchema,
  type NetworkApiError,
  ParsedApiErrorPayloadSchema,
  type UnexpectedResponseError,
} from './api-error.type.ts';

export const newNetworkError = (): NetworkApiError => ({ kind: 'NetworkError' });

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

export const parseApiResponse = <T>(
  response: Response,
  schema: ZodType<T, ZodTypeDef, unknown>,
): ResultAsync<T, ApiError> => {
  if (!response.ok) {
    return ResultAsync.fromSafePromise(parseApiError(response)).andThen((error) => err(error));
  }
  const parsedStatus = HttpStatusCodeSchema.safeParse(response.status);
  if (!parsedStatus.success) {
    return errAsync(newNetworkError());
  }
  const status = parsedStatus.data;
  return ResultAsync.fromPromise<unknown, ApiError>(response.json(), () =>
    newUnexpectedResponseError(status),
  ).andThen((body) =>
    Result.fromThrowable(
      () => schema.safeParse(body),
      () => newUnexpectedResponseError(status),
    )().andThen((parsed) =>
      parsed.success ? ok(parsed.data) : err(newUnexpectedResponseError(status)),
    ),
  );
};

const NO_CONTENT_STATUS = 204;

export const parseNoContentResponse = (response: Response): ResultAsync<undefined, ApiError> => {
  if (!response.ok) {
    return ResultAsync.fromSafePromise(parseApiError(response)).andThen((error) => err(error));
  }
  if (response.status === NO_CONTENT_STATUS) {
    return okAsync(undefined);
  }
  const parsedStatus = HttpStatusCodeSchema.safeParse(response.status);
  return errAsync(
    parsedStatus.success ? newUnexpectedResponseError(parsedStatus.data) : newNetworkError(),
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
