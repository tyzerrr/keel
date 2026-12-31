import type { AppError } from './errors.type.ts';
import type { HttpErrorMapping, HttpErrorResponse } from './http-error.type.ts';

export const HTTP_ERROR_MAPPING = {
  InvalidArgument: { status: 400, code: 'INVALID_ARGUMENT', retryable: false },
  FailedPrecondition: { status: 400, code: 'FAILED_PRECONDITION', retryable: false },
  Unauthenticated: { status: 401, code: 'UNAUTHENTICATED', retryable: false },
  PermissionDenied: { status: 403, code: 'PERMISSION_DENIED', retryable: false },
  NotFound: { status: 404, code: 'NOT_FOUND', retryable: false },
  AlreadyExists: { status: 409, code: 'ALREADY_EXISTS', retryable: false },
  StateConflict: { status: 409, code: 'STATE_CONFLICT', retryable: false },
  Aborted: { status: 409, code: 'ABORTED', retryable: true },
  Internal: { status: 500, code: 'INTERNAL', retryable: false },
  Unavailable: { status: 503, code: 'UNAVAILABLE', retryable: true },
} as const satisfies HttpErrorMapping;

export const toHttpResponse = (error: AppError): HttpErrorResponse => {
  const { status, code, retryable } = HTTP_ERROR_MAPPING[error.kind];
  return {
    status,
    body: {
      error: {
        code,
        message: error.kind === 'Internal' ? 'サーバーエラーが発生しました' : error.message,
        fieldErrors: error.kind === 'InvalidArgument' ? error.fieldErrors : [],
        retryable,
      },
    },
  };
};
