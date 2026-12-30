import type { IdempotencyKey } from '@keel/runtime/idempotency';
import type { QueryKey } from '@tanstack/react-query';
import type { ResultAsync } from 'neverthrow';
import type { ReactNode } from 'react';
import type { ApiError, FieldErrorMap } from './api-error.type.ts';
import type {
  ApiMutationContent,
  ApiMutationMethod,
  ApiMutationRequest,
  NonDeleteApiMutationMethod,
} from './api-request.type.ts';

export type AppMutationCallbackName = 'affectedQueries' | 'onSuccess' | 'onError';

export type AppMutationTask<TData> = {
  readonly content: ApiMutationContent | null;
  readonly run: (idempotencyKey: IdempotencyKey) => ResultAsync<TData, ApiError>;
};

export type AppMutationFlight = {
  readonly content: ApiMutationContent | null;
};

export type AppMutationInvocation<TData, TVariables> = {
  readonly variables: TVariables;
  readonly run: AppMutationTask<TData>['run'];
  readonly idempotencyKey: IdempotencyKey;
};

export type AffectedQuery = {
  readonly queryKey: QueryKey;
};

export type AffectedQueries = {
  readonly invalidate: readonly AffectedQuery[];
  readonly remove?: readonly AffectedQuery[];
};

export type AffectedQueriesFor<TMethod extends ApiMutationMethod> = 'DELETE' extends TMethod
  ? Required<AffectedQueries>
  : AffectedQueries;

export type AppMutationOptions<
  TData,
  TVariables = void,
  TMethod extends ApiMutationMethod = NonDeleteApiMutationMethod,
> = {
  readonly request: (variables: TVariables) => ApiMutationRequest<TData, TMethod>;
  readonly affectedQueries: (variables: TVariables) => AffectedQueriesFor<TMethod>;
  readonly newIdempotencyKey?: () => IdempotencyKey;
  readonly successMessage?: ReactNode;
  readonly onSuccess?: (data: TData, variables: TVariables) => void;
  readonly onError?: (error: ApiError, variables: TVariables) => void;
};

export type AppMutationState<TData> =
  | { readonly kind: 'idle' }
  | { readonly kind: 'pending' }
  | { readonly kind: 'success'; readonly data: TData }
  | { readonly kind: 'error'; readonly error: ApiError };

export type AppMutationResult<TData, TVariables = void> = {
  readonly mutate: (variables: TVariables) => void;
  readonly state: AppMutationState<TData>;
  readonly fieldErrors: FieldErrorMap;
  readonly clearFieldErrors: () => void;
};
