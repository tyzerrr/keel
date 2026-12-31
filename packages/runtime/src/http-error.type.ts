import { z } from 'zod';
import type { AppError } from './errors.type.ts';

export const ErrorCodeSchema = z.enum([
  'INVALID_ARGUMENT',
  'FAILED_PRECONDITION',
  'UNAUTHENTICATED',
  'PERMISSION_DENIED',
  'NOT_FOUND',
  'ALREADY_EXISTS',
  'STATE_CONFLICT',
  'ABORTED',
  'INTERNAL',
  'UNAVAILABLE',
]);

export type ErrorCode = z.infer<typeof ErrorCodeSchema>;

export const ApiErrorResponseSchema = z
  .object({
    error: z
      .object({
        code: ErrorCodeSchema,
        message: z.string(),
        fieldErrors: z
          .array(z.object({ field: z.string(), message: z.string() }).readonly())
          .readonly()
          .default([]),
        retryable: z.boolean(),
      })
      .readonly(),
  })
  .readonly();

export type ApiErrorResponse = z.infer<typeof ApiErrorResponseSchema>;

export type HttpErrorStatus = 400 | 401 | 403 | 404 | 409 | 500 | 503;

export type HttpErrorResponse = {
  readonly status: HttpErrorStatus;
  readonly body: ApiErrorResponse;
};

export type HttpErrorMapping = {
  readonly [Kind in AppError['kind']]: {
    readonly status: HttpErrorStatus;
    readonly code: ErrorCode;
    readonly retryable: boolean;
  };
};
