import { z } from 'zod';

export const ErrorCodeSchema = z.enum([
  'VALIDATION_ERROR',
  'UNAUTHORIZED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
  'UNPROCESSABLE_ENTITY',
  'INTERNAL_ERROR',
]);

export type ErrorCode = z.infer<typeof ErrorCodeSchema>;

export const FieldErrorSchema = z.object({
  field: z.string(),
  message: z.string(),
});

export type FieldError = z.infer<typeof FieldErrorSchema>;

export const ApiErrorResponseSchema = z.object({
  error: z.object({
    code: ErrorCodeSchema,
    message: z.string(),
    fieldErrors: z.array(FieldErrorSchema).default([]),
  }),
});

export type ApiErrorResponse = z.infer<typeof ApiErrorResponseSchema>;

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly fieldErrors: readonly FieldError[];

  constructor(params: {
    code: ErrorCode;
    status: number;
    message: string;
    fieldErrors?: readonly FieldError[];
  }) {
    super(params.message);
    this.name = 'AppError';
    this.code = params.code;
    this.status = params.status;
    this.fieldErrors = params.fieldErrors ?? [];
  }

  toResponse(): ApiErrorResponse {
    return {
      error: {
        code: this.code,
        message: this.message,
        fieldErrors: [...this.fieldErrors],
      },
    };
  }
}

export function validationError(
  message: string,
  fieldErrors: readonly FieldError[] = [],
): AppError {
  return new AppError({
    code: 'VALIDATION_ERROR',
    status: 400,
    message,
    fieldErrors,
  });
}

export function notFoundError(message = '対象データが見つかりません'): AppError {
  return new AppError({
    code: 'NOT_FOUND',
    status: 404,
    message,
  });
}

export function conflictError(
  message = '他のユーザーによって更新されています。画面を再読み込みして再度お試しください',
): AppError {
  return new AppError({
    code: 'CONFLICT',
    status: 409,
    message,
  });
}

export function forbiddenError(message = 'この操作を行う権限がありません'): AppError {
  return new AppError({
    code: 'FORBIDDEN',
    status: 403,
    message,
  });
}

export function toApiErrorResponse(err: unknown): { status: number; body: ApiErrorResponse } {
  if (err instanceof AppError) {
    return { status: err.status, body: err.toResponse() };
  }
  if (err instanceof z.ZodError) {
    const fieldErrors: FieldError[] = err.issues.map((issue) => ({
      field: issue.path.join('.'),
      message: issue.message,
    }));
    return {
      status: 400,
      body: {
        error: {
          code: 'VALIDATION_ERROR',
          message: '入力内容を確認してください',
          fieldErrors,
        },
      },
    };
  }
  return {
    status: 500,
    body: {
      error: {
        code: 'INTERNAL_ERROR',
        message: 'サーバーエラーが発生しました',
        fieldErrors: [],
      },
    },
  };
}
