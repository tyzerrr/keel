import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import {
  ToastIdSchema,
  type ToastActions,
  type ToastContextValue,
  type ToastId,
  type ToastKind,
  type ToastItem,
  type ToastProviderProps,
} from './toast.type.ts';

const TOAST_AUTO_DISMISS_MS = 5000;
const MISSING_PROVIDER_MESSAGE = 'useToast は ToastProvider の内部で使用してください';

const fallbackToastActions: ToastActions = {
  push: () => {
    console.error(MISSING_PROVIDER_MESSAGE);
    return null;
  },
  dismiss: () => {
    console.error(MISSING_PROVIDER_MESSAGE);
  },
};

const fallbackToastContextValue: ToastContextValue = {
  toasts: [],
  ...fallbackToastActions,
};

const ToastActionsContext = createContext<ToastActions | null>(null);
const ToastStateContext = createContext<readonly ToastItem[]>([]);

const withoutToast = (toasts: readonly ToastItem[], id: ToastId): readonly ToastItem[] =>
  toasts.some((item) => item.id === id) ? toasts.filter((item) => item.id !== id) : toasts;

export const ToastProvider = ({ children }: ToastProviderProps): ReactElement => {
  const [toasts, setToasts] = useState<readonly ToastItem[]>([]);
  const nextCounterRef = useRef(1);
  const timersRef = useRef<Map<ToastId, ReturnType<typeof setTimeout>>>(new Map());

  const dismiss = useCallback((id: ToastId) => {
    const timer = timersRef.current.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      timersRef.current.delete(id);
    }
    setToasts((prev) => withoutToast(prev, id));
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
          setToasts((prev) => withoutToast(prev, toast.id));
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

  const actions = useMemo<ToastActions>(() => ({ push, dismiss }), [push, dismiss]);

  return (
    <ToastActionsContext.Provider value={actions}>
      <ToastStateContext.Provider value={toasts}>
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
      </ToastStateContext.Provider>
    </ToastActionsContext.Provider>
  );
};

const useMissingProviderWarning = (actions: ToastActions | null): void => {
  useEffect(() => {
    if (actions === null) {
      console.error(MISSING_PROVIDER_MESSAGE);
    }
  }, [actions]);
};

export const useToastActions = (): ToastActions => {
  const actions = useContext(ToastActionsContext);
  useMissingProviderWarning(actions);
  return actions ?? fallbackToastActions;
};

export const useToast = (): ToastContextValue => {
  const actions = useContext(ToastActionsContext);
  const toasts = useContext(ToastStateContext);
  useMissingProviderWarning(actions);
  return useMemo<ToastContextValue>(
    () =>
      actions === null
        ? fallbackToastContextValue
        : { toasts, push: actions.push, dismiss: actions.dismiss },
    [actions, toasts],
  );
};
