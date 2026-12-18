import { ApiErrorResponseSchema } from '@keel/runtime/http-error';
import { ResultAsync } from 'neverthrow';
import {
  ApiErrorMessageSchema,
  ApiFieldPathSchema,
  HttpStatusCodeSchema,
  type ApiError,
  type ApiErrorMessage,
  type FieldErrorMap,
  type HttpStatusCode,
  type UnexpectedResponseError,
} from './api-error.type.js';

const FALLBACK_STATUS_CODE = HttpStatusCodeSchema.parse(500);

const resolveHttpStatusCode = (status: number): HttpStatusCode => {
  const parsed = HttpStatusCodeSchema.safeParse(status);
  return parsed.success ? parsed.data : FALLBACK_STATUS_CODE;
};

export const parseApiError = (response: Response): Promise<ApiError> => {
  const status = resolveHttpStatusCode(response.status);
  return ResultAsync.fromPromise<unknown, UnexpectedResponseError>(response.json(), () => ({
    kind: 'UnexpectedResponse',
    status,
  })).match<ApiError>(
    (body) => {
      const parsed = ApiErrorResponseSchema.safeParse(body);
      if (!parsed.success) {
        return {
          kind: 'UnexpectedResponse',
          status,
        };
      }
      return {
        kind: 'ApiError',
        status,
        code: parsed.data.error.code,
        message: ApiErrorMessageSchema.parse(parsed.data.error.message),
        fieldErrors: parsed.data.error.fieldErrors.map((item) => ({
          field: ApiFieldPathSchema.parse(item.field),
          message: ApiErrorMessageSchema.parse(item.message),
        })),
        retryable: parsed.data.error.retryable,
      };
    },
    (unexpected) => unexpected,
  );
};

export const newFieldErrorMap = (error: ApiError): FieldErrorMap => {
  if (error.kind !== 'ApiError') {
    return new Map<string, ApiErrorMessage>();
  }
  return new Map<string, ApiErrorMessage>(
    error.fieldErrors.map((item) => [item.field, item.message]),
  );
};
