import { type IdempotencyKey, IdempotencyKeySchema } from '@keel/runtime/idempotency';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { errAsync, Result, ResultAsync } from 'neverthrow';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  isConflictError,
  refreshAffectedQueries,
  settleAffectedQueries,
} from './affected-queries.ts';
import { newFieldErrorMap } from './api-error.ts';
import type { ApiError, ApiErrorMessage, FieldErrorMap, NotSentReason } from './api-error.type.ts';
import { readApiMutationContent, sendApiMutation } from './api-request.ts';
import type {
  ApiMutationContent,
  ApiMutationMethod,
  NonDeleteApiMutationMethod,
} from './api-request.type.ts';
import { useToastActions } from './toast.tsx';
import {
  type AppMutationContext,
  type AppMutationFlight,
  type AppMutationInvocation,
  type AppMutationOptions,
  type AppMutationResult,
  type AppMutationState,
  type AppMutationTask,
  MutationRequestSeqSchema,
} from './use-app-mutation.type.ts';

const UNEXPECTED_RESPONSE_MESSAGE = '通信エラーが発生しました。時間をおいて再度お試しください。';

const NETWORK_ERROR_MESSAGE =
  'ネットワークに接続できませんでした。接続を確認して再度お試しください。';

const NOT_SENT_MESSAGES: Readonly<Record<NotSentReason, string>> = {
  RequestInFlight:
    '前の操作を処理しているため、この操作は実行しませんでした。完了してからもう一度お試しください。',
  InvalidRequest:
    '送信する内容を作成できなかったため、この操作は実行しませんでした。画面を読み込み直してもう一度お試しください。',
};

const REQUEST_THREW_MESSAGE =
  'useAppMutation の request が例外を投げたため、送信しませんでした。request は例外を投げずに apiMutation の記述を返し、組み立てられない入力は mutate を呼ぶ前に検証してください';

const EMPTY_FIELD_ERROR_MAP: FieldErrorMap = new Map<string, ApiErrorMessage>();

const IDLE_MUTATION_STATE: AppMutationState<never> = { kind: 'idle' };

const PENDING_MUTATION_STATE: AppMutationState<never> = { kind: 'pending' };

const newDefaultIdempotencyKey = (): IdempotencyKey =>
  IdempotencyKeySchema.parse(crypto.randomUUID());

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
    case 'NotSent':
      return NOT_SENT_MESSAGES[error.reason];
  }
};

const shouldResetIdempotencyKeyOnError = (error: ApiError): boolean =>
  error.kind === 'ApiError' && !error.retryable;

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

const reportRequestException = (thrown: unknown): ApiError => {
  console.error(REQUEST_THREW_MESSAGE, thrown);
  return { kind: 'NotSent', reason: 'InvalidRequest' };
};

const newAppMutationTask = <TData, TVariables, TMethod extends ApiMutationMethod>(
  options: AppMutationOptions<TData, TVariables, TMethod>,
  variables: TVariables,
): AppMutationTask<TData> => {
  if (options.request === undefined) {
    const { mutationFn } = options;
    return { content: null, run: (idempotencyKey) => mutationFn(variables, { idempotencyKey }) };
  }
  return Result.fromThrowable(
    options.request,
    reportRequestException,
  )(variables).match<AppMutationTask<TData>>(
    (request) => ({
      content: readApiMutationContent(request),
      run: (idempotencyKey) => sendApiMutation(request, idempotencyKey),
    }),
    (error) => ({ content: null, run: () => errAsync(error) }),
  );
};

export const useAppMutation = <
  TData,
  TVariables = void,
  TMethod extends ApiMutationMethod = NonDeleteApiMutationMethod,
>(
  options: AppMutationOptions<TData, TVariables, TMethod>,
): AppMutationResult<TData, TVariables> => {
  const toast = useToastActions();
  const queryClient = useQueryClient();
  const [fieldErrors, setFieldErrors] = useState<FieldErrorMap>(EMPTY_FIELD_ERROR_MAP);
  const latestRequestSeq = useRef(0);
  const inFlightRef = useRef<AppMutationFlight<TData> | null>(null);
  const idempotencyKeyRef = useRef<IdempotencyKey | null>(null);
  const lastContentRef = useRef<ApiMutationContent | null>(null);
  const optionsRef = useRef(options);
  const concurrency = options.concurrency ?? 'dropWhilePending';

  useEffect(() => {
    optionsRef.current = options;
  });

  const clearFieldErrors = useCallback(() => {
    setFieldErrors(keepEmptyFieldErrors);
  }, []);

  const resetIdempotencyKey = useCallback(() => {
    idempotencyKeyRef.current = null;
  }, []);

  const { newIdempotencyKey } = options;

  const createIdempotencyKey = useCallback(
    (): IdempotencyKey => (newIdempotencyKey ?? newDefaultIdempotencyKey)(),
    [newIdempotencyKey],
  );

  const ensureIdempotencyKey = useCallback((): IdempotencyKey => {
    const existing = idempotencyKeyRef.current;
    if (existing !== null) {
      return existing;
    }
    const generated = createIdempotencyKey();
    idempotencyKeyRef.current = generated;
    return generated;
  }, [createIdempotencyKey]);

  const releaseFlightLock = useCallback((input: AppMutationInvocation<TData, TVariables>): void => {
    if (input.releaseFlightLock) {
      inFlightRef.current = null;
    }
  }, []);

  const mutation = useMutation<
    Result<TData, ApiError>,
    never,
    AppMutationInvocation<TData, TVariables>,
    AppMutationContext | undefined
  >({
    mutationFn: async ({ run, idempotencyKey }) => run(idempotencyKey),
    onMutate: () => {
      const nextRequestSeq = latestRequestSeq.current + 1;
      latestRequestSeq.current = nextRequestSeq;
      setFieldErrors(keepEmptyFieldErrors);
      const parsedRequestSeq = MutationRequestSeqSchema.safeParse(nextRequestSeq);
      return parsedRequestSeq.success ? { requestSeq: parsedRequestSeq.data } : undefined;
    },
    onSuccess: (result, input, context) => {
      result.match(
        (data) => {
          if (input.releaseFlightLock && idempotencyKeyRef.current === input.idempotencyKey) {
            idempotencyKeyRef.current = null;
          }
          releaseFlightLock(input);
          const hasMessage =
            options.successMessage !== undefined &&
            options.successMessage !== null &&
            options.successMessage !== false &&
            options.successMessage !== '';
          if (hasMessage) {
            toast.push('success', options.successMessage);
          }
          if (options.affectedQueries !== undefined) {
            settleAffectedQueries(queryClient, options.affectedQueries(input.variables));
          }
          options.onSuccess?.(data, input.variables);
        },
        (error) => {
          if (
            input.releaseFlightLock &&
            shouldResetIdempotencyKeyOnError(error) &&
            idempotencyKeyRef.current === input.idempotencyKey
          ) {
            idempotencyKeyRef.current = null;
          }
          releaseFlightLock(input);
          toast.push('error', errorToastMessageOf(error));
          if (context?.requestSeq === latestRequestSeq.current) {
            const nextErrors = newFieldErrorMap(error);
            setFieldErrors((prev) =>
              prev.size === 0 && nextErrors.size === 0 ? prev : nextErrors,
            );
          }
          if (options.affectedQueries !== undefined && isConflictError(error)) {
            refreshAffectedQueries(queryClient, options.affectedQueries(input.variables));
          }
          options.onError?.(error, input.variables);
        },
      );
    },
    onError: (_error, input) => {
      releaseFlightLock(input);
    },
  });

  const { mutateAsync: runMutationAsync } = mutation;

  const startMutation = useCallback(
    (
      { content, run }: AppMutationTask<TData>,
      variables: TVariables,
    ): ResultAsync<TData, ApiError> => {
      const shouldLockFlight = concurrency === 'dropWhilePending';
      if (content !== null && content !== lastContentRef.current) {
        lastContentRef.current = content;
        idempotencyKeyRef.current = null;
      }
      const idempotencyKey = shouldLockFlight ? ensureIdempotencyKey() : createIdempotencyKey();
      const result = ResultAsync.fromPromise(
        runMutationAsync({ variables, run, idempotencyKey, releaseFlightLock: shouldLockFlight }),
        (): ApiError => ({ kind: 'NetworkError' }),
      ).andThen((settled) => settled);
      if (shouldLockFlight) {
        inFlightRef.current = { content, result };
      }
      return result;
    },
    [concurrency, createIdempotencyKey, ensureIdempotencyKey, runMutationAsync],
  );

  const rejectWhileInFlight = useCallback(
    (variables: TVariables): ResultAsync<TData, ApiError> => {
      const error: ApiError = { kind: 'NotSent', reason: 'RequestInFlight' };
      toast.push('error', errorToastMessageOf(error));
      optionsRef.current.onError?.(error, variables);
      return errAsync(error);
    },
    [toast],
  );

  const mutateAsync = useCallback(
    (variables: TVariables): ResultAsync<TData, ApiError> => {
      const task = newAppMutationTask(optionsRef.current, variables);
      const flight = inFlightRef.current;
      if (flight === null) {
        return startMutation(task, variables);
      }
      return flight.content === task.content ? flight.result : rejectWhileInFlight(variables);
    },
    [startMutation, rejectWhileInFlight],
  );

  const mutate = useCallback(
    (variables: TVariables) => {
      void mutateAsync(variables);
    },
    [mutateAsync],
  );

  const { isPending, data } = mutation;
  const state = useMemo(() => newAppMutationState(isPending, data), [isPending, data]);

  return useMemo<AppMutationResult<TData, TVariables>>(
    () => ({ mutate, mutateAsync, resetIdempotencyKey, state, fieldErrors, clearFieldErrors }),
    [mutate, mutateAsync, resetIdempotencyKey, state, fieldErrors, clearFieldErrors],
  );
};
