import type { z } from 'zod';
import type {
  AbortedError,
  AlreadyExistsError,
  ErrorMessage,
  FailedPreconditionError,
  FieldError,
  FieldPath,
  InternalError,
  InvalidArgumentError,
  NotFoundError,
  PermissionDeniedError,
  UnauthenticatedError,
} from './errors.type.js';

const toErrorMessage = (message: string): ErrorMessage => message as ErrorMessage;

const toFieldError = (fieldError: {
  readonly field: string;
  readonly message: string;
}): FieldError => ({
  field: fieldError.field as FieldPath,
  message: toErrorMessage(fieldError.message),
});

export const invalidArgumentError = (
  message: string,
  fieldErrors: readonly { readonly field: string; readonly message: string }[] = [],
): InvalidArgumentError => ({
  kind: 'InvalidArgument',
  message: toErrorMessage(message),
  fieldErrors: fieldErrors.map(toFieldError),
});

export const failedPreconditionError = (message: string): FailedPreconditionError => ({
  kind: 'FailedPrecondition',
  message: toErrorMessage(message),
});

export const unauthenticatedError = (message = 'ログインしてください'): UnauthenticatedError => ({
  kind: 'Unauthenticated',
  message: toErrorMessage(message),
});

export const permissionDeniedError = (
  message = 'この操作を行う権限がありません',
): PermissionDeniedError => ({ kind: 'PermissionDenied', message: toErrorMessage(message) });

export const notFoundError = (message = '対象データが見つかりません'): NotFoundError => ({
  kind: 'NotFound',
  message: toErrorMessage(message),
});

export const alreadyExistsError = (message = '既に登録されています'): AlreadyExistsError => ({
  kind: 'AlreadyExists',
  message: toErrorMessage(message),
});

export const abortedError = (
  message = '他のユーザーによって更新されています。画面を再読み込みして再度お試しください',
): AbortedError => ({ kind: 'Aborted', message: toErrorMessage(message) });

export const internalError = (cause: unknown): InternalError => ({
  kind: 'Internal',
  cause,
});

export const fromZodError = (error: z.ZodError): InvalidArgumentError =>
  invalidArgumentError(
    '入力内容を確認してください',
    error.issues.map((issue) => ({ field: issue.path.join('.'), message: issue.message })),
  );
