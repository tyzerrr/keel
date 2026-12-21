import type { ResultAsync } from 'neverthrow';
import type { ReactNode } from 'react';
import { z } from 'zod';
import type { ApiError, FieldErrorMap } from './api-error.type.ts';

export type AppMutationOptions<TData, TVariables = void> = {
  readonly mutationFn: (variables: TVariables) => ResultAsync<TData, ApiError>;
  readonly successMessage?: ReactNode;
  readonly onSuccess?: (data: TData, variables: TVariables) => void;
  readonly onError?: (error: ApiError, variables: TVariables) => void;
};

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
  readonly state: AppMutationState<TData>;
  readonly fieldErrors: FieldErrorMap;
  readonly clearFieldErrors: () => void;
};
