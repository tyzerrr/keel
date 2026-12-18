import { useMutation } from '@tanstack/react-query';
import type { Result } from 'neverthrow';
import { useCallback, useState } from 'react';
import { newFieldErrorMap } from './api-error.js';
import type { ApiError, ApiErrorMessage, FieldErrorMap } from './api-error.type.js';
import { useToast } from './toast.js';
import type { AppMutationOptions, AppMutationResult } from './use-app-mutation.type.js';

const UNEXPECTED_RESPONSE_MESSAGE =
  '通信エラーが発生しました。時間をおいて再度お試しください。';

const newEmptyFieldErrorMap = (): FieldErrorMap => new Map<string, ApiErrorMessage>();

export const useAppMutation = <TData, TVariables = void>(
  options: AppMutationOptions<TData, TVariables>,
): AppMutationResult<TData, TVariables> => {
  const toast = useToast();
  const [fieldErrors, setFieldErrors] = useState<FieldErrorMap>(newEmptyFieldErrorMap);

  const clearFieldErrors = useCallback(() => {
    setFieldErrors(newEmptyFieldErrorMap());
  }, []);

  const mutation = useMutation<Result<TData, ApiError>, never, TVariables>({
    mutationFn: async (variables) => options.mutationFn(variables),
    onMutate: () => {
      setFieldErrors(newEmptyFieldErrorMap());
    },
    onSuccess: (result, variables) => {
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
          const message =
            error.kind === 'ApiError' ? error.message : UNEXPECTED_RESPONSE_MESSAGE;
          toast.push('error', message);
          setFieldErrors(newFieldErrorMap(error));
          options.onError?.(error, variables);
        },
      );
    },
  });

  const mutate = useCallback(
    (variables: TVariables) => {
      mutation.mutate(variables);
    },
    [mutation.mutate],
  );

  const mutateAsync = useCallback(
    (variables: TVariables): Promise<Result<TData, ApiError>> =>
      mutation.mutateAsync(variables),
    [mutation.mutateAsync],
  );

  return {
    mutate,
    mutateAsync,
    isPending: mutation.isPending,
    result: mutation.data,
    fieldErrors,
    clearFieldErrors,
  };
};
