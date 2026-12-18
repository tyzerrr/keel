import type { z } from 'zod';
import type {
  AbortedError,
  AlreadyExistsError,
  FailedPreconditionError,
  FieldError,
  InternalError,
  InvalidArgumentError,
  NotFoundError,
  PermissionDeniedError,
  UnauthenticatedError,
} from './errors.type.js';

export const invalidArgumentError = (
  message: string,
  fieldErrors: readonly FieldError[] = [],
): InvalidArgumentError => ({ kind: 'InvalidArgument', message, fieldErrors });

export const failedPreconditionError = (message: string): FailedPreconditionError => ({
  kind: 'FailedPrecondition',
  message,
});

export const unauthenticatedError = (message = 'ログインしてください'): UnauthenticatedError => ({
  kind: 'Unauthenticated',
  message,
});

export const permissionDeniedError = (
  message = 'この操作を行う権限がありません',
): PermissionDeniedError => ({ kind: 'PermissionDenied', message });

export const notFoundError = (message = '対象データが見つかりません'): NotFoundError => ({
  kind: 'NotFound',
  message,
});

export const alreadyExistsError = (message = '既に登録されています'): AlreadyExistsError => ({
  kind: 'AlreadyExists',
  message,
});

export const abortedError = (
  message = '他のユーザーによって更新されています。画面を再読み込みして再度お試しください',
): AbortedError => ({ kind: 'Aborted', message });

export const internalError = (cause: unknown): InternalError => ({
  kind: 'Internal',
  cause,
});

export const fromZodError = (error: z.ZodError): InvalidArgumentError =>
  invalidArgumentError(
    '入力内容を確認してください',
    error.issues.map((issue) => ({ field: issue.path.join('.'), message: issue.message })),
  );
