import { type IdempotencyKey, IdempotencyKeySchema } from '@keel/runtime/idempotency';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { errAsync, Result } from 'neverthrow';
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
  type AppMutationCallbackName,
  type AppMutationFlight,
  type AppMutationInvocation,
  type AppMutationOptions,
  type AppMutationResult,
  type AppMutationState,
  type AppMutationTask,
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

const CALLBACK_THREW_MESSAGES: Readonly<Record<AppMutationCallbackName, string>> = {
  affectedQueries:
    'useAppMutation の affectedQueries が例外を投げたため、影響するクエリを取り直していません。更新の結果はそのまま扱います。affectedQueries は例外を投げずに、影響するクエリのキーを返してください',
  onSuccess:
    'useAppMutation の onSuccess が例外を投げました。更新は成功しているので、結果は成功のまま扱います。onSuccess は例外を投げないように直してください',
  onError:
    'useAppMutation の onError が例外を投げました。更新の失敗は、そのまま画面に知らせます。onError は例外を投げないように直してください',
};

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

const runCallback = (name: AppMutationCallbackName, callback: () => void): void => {
  Result.fromThrowable(callback, (thrown) => thrown)().match(
    () => undefined,
    (thrown) => {
      console.error(CALLBACK_THREW_MESSAGES[name], thrown);
    },
  );
};

const newAppMutationTask = <TData, TVariables, TMethod extends ApiMutationMethod>(
  options: AppMutationOptions<TData, TVariables, TMethod>,
  variables: TVariables,
): AppMutationTask<TData> =>
  Result.fromThrowable(
    options.request,
    reportRequestException,
  )(variables).match<AppMutationTask<TData>>(
    (request) => ({
      content: readApiMutationContent(request),
      run: (idempotencyKey) => sendApiMutation(request, idempotencyKey),
    }),
    (error) => ({ content: null, run: () => errAsync(error) }),
  );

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
  const inFlightRef = useRef<AppMutationFlight | null>(null);
  const idempotencyKeyRef = useRef<IdempotencyKey | null>(null);
  const lastContentRef = useRef<ApiMutationContent | null>(null);
  const optionsRef = useRef(options);

  useEffect(() => {
    optionsRef.current = options;
  });

  const clearFieldErrors = useCallback(() => {
    setFieldErrors(keepEmptyFieldErrors);
  }, []);

  const { newIdempotencyKey } = options;

  const ensureIdempotencyKey = useCallback((): IdempotencyKey => {
    const existing = idempotencyKeyRef.current;
    if (existing !== null) {
      return existing;
    }
    const generated = (newIdempotencyKey ?? newDefaultIdempotencyKey)();
    idempotencyKeyRef.current = generated;
    return generated;
  }, [newIdempotencyKey]);

  const mutation = useMutation<
    Result<TData, ApiError>,
    never,
    AppMutationInvocation<TData, TVariables>
  >({
    mutationFn: async ({ run, idempotencyKey }) => run(idempotencyKey),
    onMutate: () => {
      setFieldErrors(keepEmptyFieldErrors);
    },
    onSuccess: (result, { variables }) => {
      inFlightRef.current = null;
      result.match(
        (data) => {
          idempotencyKeyRef.current = null;
          const hasMessage =
            options.successMessage !== undefined &&
            options.successMessage !== null &&
            options.successMessage !== false &&
            options.successMessage !== '';
          if (hasMessage) {
            toast.push('success', options.successMessage);
          }
          runCallback('affectedQueries', () => {
            settleAffectedQueries(queryClient, options.affectedQueries(variables));
          });
          runCallback('onSuccess', () => options.onSuccess?.(data, variables));
        },
        (error) => {
          if (shouldResetIdempotencyKeyOnError(error)) {
            idempotencyKeyRef.current = null;
          }
          toast.push('error', errorToastMessageOf(error));
          const nextErrors = newFieldErrorMap(error);
          setFieldErrors((prev) => (prev.size === 0 && nextErrors.size === 0 ? prev : nextErrors));
          if (isConflictError(error)) {
            runCallback('affectedQueries', () => {
              refreshAffectedQueries(queryClient, options.affectedQueries(variables));
            });
          }
          runCallback('onError', () => options.onError?.(error, variables));
        },
      );
    },
    onError: () => {
      inFlightRef.current = null;
    },
  });

  const { mutate: runMutation } = mutation;

  const startMutation = useCallback(
    ({ content, run }: AppMutationTask<TData>, variables: TVariables): void => {
      if (content !== null && content !== lastContentRef.current) {
        lastContentRef.current = content;
        idempotencyKeyRef.current = null;
      }
      const idempotencyKey = ensureIdempotencyKey();
      inFlightRef.current = { content };
      runMutation({ variables, run, idempotencyKey });
    },
    [ensureIdempotencyKey, runMutation],
  );

  const rejectWhileInFlight = useCallback(
    (variables: TVariables): void => {
      const error: ApiError = { kind: 'NotSent', reason: 'RequestInFlight' };
      toast.push('error', errorToastMessageOf(error));
      runCallback('onError', () => optionsRef.current.onError?.(error, variables));
    },
    [toast],
  );

  const mutate = useCallback(
    (variables: TVariables): void => {
      const task = newAppMutationTask(optionsRef.current, variables);
      const flight = inFlightRef.current;
      if (flight === null) {
        startMutation(task, variables);
        return;
      }
      if (flight.content !== task.content) {
        rejectWhileInFlight(variables);
      }
    },
    [startMutation, rejectWhileInFlight],
  );

  const { isPending, data } = mutation;
  const state = useMemo(() => newAppMutationState(isPending, data), [isPending, data]);

  return useMemo<AppMutationResult<TData, TVariables>>(
    () => ({ mutate, state, fieldErrors, clearFieldErrors }),
    [mutate, state, fieldErrors, clearFieldErrors],
  );
};
