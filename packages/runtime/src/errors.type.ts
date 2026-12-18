export type FieldError = {
  readonly field: string;
  readonly message: string;
};

export type InvalidArgumentError = {
  readonly kind: 'InvalidArgument';
  readonly message: string;
  readonly fieldErrors: readonly FieldError[];
};

export type FailedPreconditionError = {
  readonly kind: 'FailedPrecondition';
  readonly message: string;
};

export type UnauthenticatedError = {
  readonly kind: 'Unauthenticated';
  readonly message: string;
};

export type PermissionDeniedError = {
  readonly kind: 'PermissionDenied';
  readonly message: string;
};

export type NotFoundError = {
  readonly kind: 'NotFound';
  readonly message: string;
};

export type AlreadyExistsError = {
  readonly kind: 'AlreadyExists';
  readonly message: string;
};

export type AbortedError = {
  readonly kind: 'Aborted';
  readonly message: string;
};

export type InternalError = {
  readonly kind: 'Internal';
  readonly cause: unknown;
};

export type AppError =
  | InvalidArgumentError
  | FailedPreconditionError
  | UnauthenticatedError
  | PermissionDeniedError
  | NotFoundError
  | AlreadyExistsError
  | AbortedError
  | InternalError;
