import { useMutation } from '@tanstack/react-query';
import { type Result, ResultAsync } from 'neverthrow';
import { useCallback, useMemo, useRef, useState } from 'react';
import { newFieldErrorMap } from './api-error.ts';
import type { ApiError, ApiErrorMessage, FieldErrorMap } from './api-error.type.ts';
import { useToastActions } from './toast.tsx';
import {
  type AppMutationContext,
  type AppMutationOptions,
  type AppMutationResult,
  type AppMutationState,
  MutationRequestSeqSchema,
} from './use-app-mutation.type.ts';

const UNEXPECTED_RESPONSE_MESSAGE = '通信エラーが発生しました。時間をおいて再度お試しください。';

const NETWORK_ERROR_MESSAGE =
  'ネットワークに接続できませんでした。接続を確認して再度お試しください。';

const EMPTY_FIELD_ERROR_MAP: FieldErrorMap = new Map<string, ApiErrorMessage>();

const IDLE_MUTATION_STATE: AppMutationState<never> = { kind: 'idle' };

const PENDING_MUTATION_STATE: AppMutationState<never> = { kind: 'pending' };

const keepEmptyFieldErrors = (prev: FieldErrorMap): FieldErrorMap =>
  prev.size === 0 ? prev : EMPTY_FIELD_ERROR_MAP;

const errorToastMessageOf = (error: ApiError): string => {
  switch (error.kind) {
    case 'ApiError':
      return error.message;
    case 'UnexpectedResponse':
      return UNEXPECTED_RESPONSE_MESSAGE;
    case 'NetworkError':
      return NETWORK_ERROR_MESSAGE;
  }
};

const newAppMutationState = <TData>(
  isPending: boolean,
  result: Result<TData, ApiError> | undefined,
): AppMutationState<TData> => {
  if (isPending) {
    return PENDING_MUTATION_STATE;
  }
  if (result === undefined) {
    return IDLE_MUTATION_STATE;
  }
  return result.match<AppMutationState<TData>>(
    (data) => ({ kind: 'success', data }),
    (error) => ({ kind: 'error', error }),
  );
};

export const useAppMutation = <TData, TVariables = void>(
  options: AppMutationOptions<TData, TVariables>,
): AppMutationResult<TData, TVariables> => {
  const toast = useToastActions();
  const [fieldErrors, setFieldErrors] = useState<FieldErrorMap>(EMPTY_FIELD_ERROR_MAP);
  const latestRequestSeq = useRef(0);

  const clearFieldErrors = useCallback(() => {
    setFieldErrors(keepEmptyFieldErrors);
  }, []);

  const mutation = useMutation<
    Result<TData, ApiError>,
    never,
    TVariables,
    AppMutationContext | undefined
  >({
    mutationFn: async (variables) => options.mutationFn(variables),
    onMutate: () => {
      const nextRequestSeq = latestRequestSeq.current + 1;
      latestRequestSeq.current = nextRequestSeq;
      setFieldErrors(keepEmptyFieldErrors);
      const parsedRequestSeq = MutationRequestSeqSchema.safeParse(nextRequestSeq);
      return parsedRequestSeq.success ? { requestSeq: parsedRequestSeq.data } : undefined;
    },
    onSuccess: (result, variables, context) => {
      result.match(
        (data) => {
          const hasMessage =
            options.successMessage !== undefined &&
            options.successMessage !== null &&
            options.successMessage !== false &&
            options.successMessage !== '';
          if (hasMessage) {
            toast.push('success', options.successMessage);
          }
          options.onSuccess?.(data, variables);
        },
        (error) => {
          toast.push('error', errorToastMessageOf(error));
          if (context?.requestSeq === latestRequestSeq.current) {
            const nextErrors = newFieldErrorMap(error);
            setFieldErrors((prev) =>
              prev.size === 0 && nextErrors.size === 0 ? prev : nextErrors,
            );
          }
          options.onError?.(error, variables);
        },
      );
    },
  });

  const { mutate: runMutation, mutateAsync: runMutationAsync } = mutation;

  const mutate = useCallback(
    (variables: TVariables) => {
      runMutation(variables);
    },
    [runMutation],
  );

  const mutateAsync = useCallback(
    (variables: TVariables): ResultAsync<TData, ApiError> =>
      ResultAsync.fromSafePromise(runMutationAsync(variables)).andThen((result) => result),
    [runMutationAsync],
  );

  const { isPending, data } = mutation;
  const state = useMemo(() => newAppMutationState(isPending, data), [isPending, data]);

  return useMemo<AppMutationResult<TData, TVariables>>(
    () => ({ mutate, mutateAsync, state, fieldErrors, clearFieldErrors }),
    [mutate, mutateAsync, state, fieldErrors, clearFieldErrors],
  );
};
