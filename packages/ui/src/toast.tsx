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
  type ToastItem,
  type ToastProviderProps,
} from './toast.type.js';

const TOAST_AUTO_DISMISS_MS = 5000;
const MISSING_PROVIDER_MESSAGE = 'useToast は ToastProvider の内部で使用してください';

const fallbackToastContextValue: ToastContextValue = {
  toasts: [],
  push: () => {
    console.error(MISSING_PROVIDER_MESSAGE);
    return null;
  },
  dismiss: () => {
    console.error(MISSING_PROVIDER_MESSAGE);
  },
};

const ToastContext = createContext<ToastContextValue | null>(null);

export const ToastProvider = ({ children }: ToastProviderProps) => {
  const [toasts, setToasts] = useState<readonly ToastItem[]>([]);
  const nextCounterRef = useRef(1);
  const timersRef = useRef<Map<ToastId, ReturnType<typeof setTimeout>>>(new Map());

  const dismiss = useCallback((id: ToastId) => {
    const timer = timersRef.current.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      timersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const push = useCallback((kind: ToastKind, message: ReactNode): ToastId | null => {
    const parsedId = ToastIdSchema.safeParse(nextCounterRef.current);
    if (!parsedId.success) {
      return null;
    }
    const id = parsedId.data;
    nextCounterRef.current = id + 1;
    setToasts((prev) => [...prev, { id, kind, message }]);
    return id;
  }, []);

  useEffect(() => {
    const activeIds = new Set(toasts.map((item) => item.id));
    for (const [id, timer] of timersRef.current.entries()) {
      if (!activeIds.has(id)) {
        clearTimeout(timer);
        timersRef.current.delete(id);
      }
    }
    for (const toast of toasts) {
      if (!timersRef.current.has(toast.id)) {
        const timer = setTimeout(() => {
          timersRef.current.delete(toast.id);
          setToasts((prev) => prev.filter((item) => item.id !== toast.id));
        }, TOAST_AUTO_DISMISS_MS);
        timersRef.current.set(toast.id, timer);
      }
    }
  }, [toasts]);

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
    () => ({ toasts, push, dismiss }),
    [toasts, push, dismiss],
  );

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
};

export const useToast = (): ToastContextValue => {
  const context = useContext(ToastContext);
  useEffect(() => {
    if (context === null) {
      console.error(MISSING_PROVIDER_MESSAGE);
    }
  }, [context]);
  return context ?? fallbackToastContextValue;
};
