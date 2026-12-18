import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  ToastIdSchema,
  type ToastContextValue,
  type ToastId,
  type ToastKind,
  type ToastProviderProps,
  type ToastProviderState,
} from './toast.type.js';

const INITIAL_TOAST_ID = ToastIdSchema.parse(1);
const TOAST_AUTO_DISMISS_MS = 5000;
const MISSING_PROVIDER_MESSAGE = 'useToast は ToastProvider の内部で使用してください';

const defaultToastContextValue: ToastContextValue = {
  toasts: [],
  push: () => {
    console.error(MISSING_PROVIDER_MESSAGE);
  },
  dismiss: () => {
    console.error(MISSING_PROVIDER_MESSAGE);
  },
};

const ToastContext = createContext<ToastContextValue>(defaultToastContextValue);

export const ToastProvider = ({ children }: ToastProviderProps) => {
  const [state, setState] = useState<ToastProviderState>({
    nextId: INITIAL_TOAST_ID,
    toasts: [],
  });
  const timersRef = useRef<Map<ToastId, ReturnType<typeof setTimeout>>>(new Map());

  const dismiss = useCallback((id: ToastId) => {
    const timer = timersRef.current.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      timersRef.current.delete(id);
    }
    setState((prev) => ({
      ...prev,
      toasts: prev.toasts.filter((item) => item.id !== id),
    }));
  }, []);

  const push = useCallback((kind: ToastKind, message: ReactNode) => {
    setState((prev) => {
      const id = prev.nextId;
      const nextId = ToastIdSchema.parse(id + 1);
      return {
        nextId,
        toasts: [...prev.toasts, { id, kind, message }],
      };
    });
  }, []);

  useEffect(() => {
    const activeIds = new Set(state.toasts.map((item) => item.id));
    for (const [id, timer] of timersRef.current.entries()) {
      if (!activeIds.has(id)) {
        clearTimeout(timer);
        timersRef.current.delete(id);
      }
    }
    for (const toast of state.toasts) {
      if (!timersRef.current.has(toast.id)) {
        const timer = setTimeout(() => {
          timersRef.current.delete(toast.id);
          setState((prev) => ({
            ...prev,
            toasts: prev.toasts.filter((item) => item.id !== toast.id),
          }));
        }, TOAST_AUTO_DISMISS_MS);
        timersRef.current.set(toast.id, timer);
      }
    }
  }, [state.toasts]);

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timer of timers.values()) {
        clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  const value = useMemo<ToastContextValue>(
    () => ({ toasts: state.toasts, push, dismiss }),
    [state.toasts, push, dismiss],
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="keel-toast-viewport" data-testid="keel.toast-viewport" aria-live="polite">
        {state.toasts.map((toast) => (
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
};

export const useToast = (): ToastContextValue => useContext(ToastContext);
