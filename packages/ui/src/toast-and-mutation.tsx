import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { useMutation, type UseMutationOptions, type UseMutationResult } from '@tanstack/react-query';
import { ApiErrorResponseSchema, type ApiErrorResponse } from '@keel/runtime';

export interface ToastItem {
  readonly id: number;
  readonly kind: 'success' | 'error' | 'info';
  readonly message: string;
}

interface ToastContextValue {
  readonly toasts: readonly ToastItem[];
  readonly push: (kind: ToastItem['kind'], message: string) => void;
  readonly dismiss: (id: number) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

let toastSeq = 1;

export function ToastProvider({ children }: { readonly children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const dismiss = useCallback((id: number) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const push = useCallback((kind: ToastItem['kind'], message: string) => {
    const id = toastSeq++;
    setToasts((prev) => [...prev, { id, kind, message }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 5000);
  }, []);

  const value = useMemo(() => ({ toasts, push, dismiss }), [toasts, push, dismiss]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="keel-toast-viewport" data-testid="keel.toast-viewport" aria-live="polite">
        {toasts.map((toast) => (
          <div
            key={toast.id}
            role="status"
            data-testid={`keel.toast.${toast.kind}`}
            className={`keel-toast keel-toast--${toast.kind}`}
          >
            {toast.message}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    throw new Error('useToast must be used within ToastProvider');
  }
  return ctx;
}

export class ApiClientError extends Error {
  readonly status: number;
  readonly payload: ApiErrorResponse | null;

  constructor(status: number, message: string, payload: ApiErrorResponse | null) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.payload = payload;
  }
}

export async function parseApiError(response: Response): Promise<ApiClientError> {
  try {
    const json: unknown = await response.json();
    const parsed = ApiErrorResponseSchema.safeParse(json);
    if (parsed.success) {
      return new ApiClientError(response.status, parsed.data.error.message, parsed.data);
    }
  } catch {
    // ignore invalid json body
  }
  return new ApiClientError(response.status, `HTTP ${response.status}`, null);
}

export type AppMutationResult<TData, TError, TVariables, TOnMutateResult> = UseMutationResult<
  TData,
  TError,
  TVariables,
  TOnMutateResult
> & {
  readonly fieldErrors: Readonly<Record<string, string>>;
  readonly clearFieldErrors: () => void;
};

export function useAppMutation<
  TData = unknown,
  TError = ApiClientError,
  TVariables = void,
  TOnMutateResult = unknown,
>(
  options: UseMutationOptions<TData, TError, TVariables, TOnMutateResult> & {
    readonly successMessage?: string;
  },
): AppMutationResult<TData, TError, TVariables, TOnMutateResult> {
  const toast = useToast();
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const clearFieldErrors = useCallback(() => {
    setFieldErrors({});
  }, []);

  const mutation = useMutation<TData, TError, TVariables, TOnMutateResult>({
    ...options,
    onMutate: async (variables, context) => {
      setFieldErrors({});
      return options.onMutate ? options.onMutate(variables, context) : (undefined as TOnMutateResult);
    },
    onSuccess: (data, variables, onMutateResult, context) => {
      if (options.successMessage) {
        toast.push('success', options.successMessage);
      }
      options.onSuccess?.(data, variables, onMutateResult, context);
    },
    onError: (error, variables, onMutateResult, context) => {
      if (error instanceof ApiClientError) {
        toast.push('error', error.message);
        if (error.payload) {
          const next: Record<string, string> = {};
          for (const fe of error.payload.error.fieldErrors) {
            next[fe.field] = fe.message;
          }
          setFieldErrors(next);
        }
      } else if (error instanceof Error) {
        toast.push('error', error.message);
      } else {
        toast.push('error', 'エラーが発生しました');
      }
      options.onError?.(error, variables, onMutateResult, context);
    },
  });

  return {
    ...mutation,
    fieldErrors,
    clearFieldErrors,
  };
}
