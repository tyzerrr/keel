import type { Result, ResultAsync } from 'neverthrow';
import type { ReactNode } from 'react';
import type { ApiError, FieldErrorMap } from './api-error.type.js';

export type AppMutationOptions<TData, TVariables = void> = {
  readonly mutationFn: (variables: TVariables) => ResultAsync<TData, ApiError>;
  readonly successMessage?: ReactNode;
  readonly onSuccess?: (data: TData, variables: TVariables) => void;
  readonly onError?: (error: ApiError, variables: TVariables) => void;
};

export type AppMutationResult<TData, TVariables = void> = {
  readonly mutate: (variables: TVariables) => void;
  readonly mutateAsync: (variables: TVariables) => Promise<Result<TData, ApiError>>;
  readonly isPending: boolean;
  readonly result: Result<TData, ApiError> | undefined;
  readonly fieldErrors: FieldErrorMap;
  readonly clearFieldErrors: () => void;
};
