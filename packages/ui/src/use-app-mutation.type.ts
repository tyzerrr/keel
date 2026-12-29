import type { IdempotencyKey } from '@keel/runtime/idempotency';
import type { QueryKey } from '@tanstack/react-query';
import type { ResultAsync } from 'neverthrow';
import type { ReactNode } from 'react';
import { z } from 'zod';
import type { ApiError, FieldErrorMap } from './api-error.type.ts';
import type {
  ApiMutationContent,
  ApiMutationMethod,
  ApiMutationRequest,
  NonDeleteApiMutationMethod,
} from './api-request.type.ts';

export type AppMutationConcurrency = 'dropWhilePending' | 'allow';

export type AppMutationExecutionMeta = {
  readonly idempotencyKey: IdempotencyKey;
};

export type AppMutationTask<TData> = {
  readonly content: ApiMutationContent | null;
  readonly run: (idempotencyKey: IdempotencyKey) => ResultAsync<TData, ApiError>;
};

export type AppMutationFlight<TData> = {
  readonly content: AppMutationTask<TData>['content'];
  readonly result: ResultAsync<TData, ApiError>;
};

export type AppMutationInvocation<TData, TVariables> = {
  readonly variables: TVariables;
  readonly run: AppMutationTask<TData>['run'];
  readonly idempotencyKey: IdempotencyKey;
  readonly releaseFlightLock: boolean;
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

type RequestSource<TData, TVariables, TMethod extends ApiMutationMethod> = {
  readonly request: (variables: TVariables) => ApiMutationRequest<TData, TMethod>;
  readonly affectedQueries: (variables: TVariables) => AffectedQueriesFor<TMethod>;
  readonly mutationFn?: never;
  readonly concurrency?: never;
};

type MutationFnSource<TData, TVariables> = {
  readonly mutationFn: (
    variables: TVariables,
    meta: AppMutationExecutionMeta,
  ) => ResultAsync<TData, ApiError>;
  readonly request?: never;
  readonly concurrency?: AppMutationConcurrency;
  readonly affectedQueries?: never;
};

export type AppMutationOptions<
  TData,
  TVariables = void,
  TMethod extends ApiMutationMethod = NonDeleteApiMutationMethod,
> = {
  readonly newIdempotencyKey?: () => IdempotencyKey;
  readonly successMessage?: ReactNode;
  readonly onSuccess?: (data: TData, variables: TVariables) => void;
  readonly onError?: (error: ApiError, variables: TVariables) => void;
} & (MutationFnSource<TData, TVariables> | RequestSource<TData, TVariables, TMethod>);

export type AppMutationState<TData> =
  | { readonly kind: 'idle' }
  | { readonly kind: 'pending' }
  | { readonly kind: 'success'; readonly data: TData }
  | { readonly kind: 'error'; readonly error: ApiError };

export const MutationRequestSeqSchema = z
  .number()
  .int('ミューテーションの要求番号は整数で指定してください')
  .min(0, 'ミューテーションの要求番号は 0 以上で指定してください')
  .safe('ミューテーションの要求番号が範囲外です')
  .brand<'MutationRequestSeq'>();

export type MutationRequestSeq = z.infer<typeof MutationRequestSeqSchema>;

export type AppMutationContext = {
  readonly requestSeq: MutationRequestSeq;
};

export type AppMutationResult<TData, TVariables = void> = {
  readonly mutate: (variables: TVariables) => void;
  readonly mutateAsync: (variables: TVariables) => ResultAsync<TData, ApiError>;
  readonly resetIdempotencyKey: () => void;
  readonly state: AppMutationState<TData>;
  readonly fieldErrors: FieldErrorMap;
  readonly clearFieldErrors: () => void;
};
