import type { z } from 'zod';
import {
  ErrorMessageSchema,
  FieldPathSchema,
  type AbortedError,
  type AlreadyExistsError,
  type ErrorMessage,
  type FailedPreconditionError,
  type FieldError,
  type InternalError,
  type InvalidArgumentError,
  type NotFoundError,
  type PermissionDeniedError,
  type StateConflictError,
  type UnauthenticatedError,
  type UnavailableError,
} from './errors.type.ts';

const newErrorMessage = (message: string): ErrorMessage => ErrorMessageSchema.parse(message);

const newFieldError = (fieldError: {
  readonly field: string;
  readonly message: string;
}): FieldError => ({
  field: FieldPathSchema.parse(fieldError.field),
  message: newErrorMessage(fieldError.message),
});

export const newInvalidArgumentError = (
  message: string,
  fieldErrors: readonly { readonly field: string; readonly message: string }[] = [],
): InvalidArgumentError => ({
  kind: 'InvalidArgument',
  message: newErrorMessage(message),
  fieldErrors: fieldErrors.map(newFieldError),
});

export const newFailedPreconditionError = (message: string): FailedPreconditionError => ({
  kind: 'FailedPrecondition',
  message: newErrorMessage(message),
});

export const newUnauthenticatedError = (
  message = 'ログインしてください',
): UnauthenticatedError => ({
  kind: 'Unauthenticated',
  message: newErrorMessage(message),
});

export const newPermissionDeniedError = (
  message = 'この操作を行う権限がありません',
): PermissionDeniedError => ({ kind: 'PermissionDenied', message: newErrorMessage(message) });

export const newNotFoundError = (message = '対象データが見つかりません'): NotFoundError => ({
  kind: 'NotFound',
  message: newErrorMessage(message),
});

export const newAlreadyExistsError = (message = '既に登録されています'): AlreadyExistsError => ({
  kind: 'AlreadyExists',
  message: newErrorMessage(message),
});

export const newStateConflictError = (message: string): StateConflictError => ({
  kind: 'StateConflict',
  message: newErrorMessage(message),
});

export const newAbortedError = (
  message = '他のユーザーによって更新されています。画面を再読み込みして再度お試しください',
): AbortedError => ({ kind: 'Aborted', message: newErrorMessage(message) });

export const newInternalError = (cause: unknown): InternalError => ({
  kind: 'Internal',
  cause,
});

export const newUnavailableError = (
  message = '一時的に利用できません。しばらくしてから再度お試しください',
): UnavailableError => ({
  kind: 'Unavailable',
  message: newErrorMessage(message),
});

export const fromZodError = (error: z.ZodError): InvalidArgumentError =>
  newInvalidArgumentError(
    '入力内容を確認してください',
    error.issues.map((issue) => ({ field: issue.path.join('.'), message: issue.message })),
  );
