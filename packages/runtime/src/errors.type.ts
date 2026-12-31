import { z } from 'zod';

export const ErrorMessageSchema = z.string().brand<'ErrorMessage'>();

export type ErrorMessage = z.infer<typeof ErrorMessageSchema>;

export const FieldPathSchema = z.string().brand<'FieldPath'>();

export type FieldPath = z.infer<typeof FieldPathSchema>;

export type FieldError = {
  readonly field: FieldPath;
  readonly message: ErrorMessage;
};

export type InvalidArgumentError = {
  readonly kind: 'InvalidArgument';
  readonly message: ErrorMessage;
  readonly fieldErrors: readonly FieldError[];
};

export type FailedPreconditionError = {
  readonly kind: 'FailedPrecondition';
  readonly message: ErrorMessage;
};

export type UnauthenticatedError = {
  readonly kind: 'Unauthenticated';
  readonly message: ErrorMessage;
};

export type PermissionDeniedError = {
  readonly kind: 'PermissionDenied';
  readonly message: ErrorMessage;
};

export type NotFoundError = {
  readonly kind: 'NotFound';
  readonly message: ErrorMessage;
};

export type AlreadyExistsError = {
  readonly kind: 'AlreadyExists';
  readonly message: ErrorMessage;
};

export type StateConflictError = {
  readonly kind: 'StateConflict';
  readonly message: ErrorMessage;
};

export type AbortedError = {
  readonly kind: 'Aborted';
  readonly message: ErrorMessage;
};

export type InternalError = {
  readonly kind: 'Internal';
  readonly cause: unknown;
};

export type UnavailableError = {
  readonly kind: 'Unavailable';
  readonly message: ErrorMessage;
};

export type AppError =
  | InvalidArgumentError
  | FailedPreconditionError
  | UnauthenticatedError
  | PermissionDeniedError
  | NotFoundError
  | AlreadyExistsError
  | StateConflictError
  | AbortedError
  | InternalError
  | UnavailableError;
