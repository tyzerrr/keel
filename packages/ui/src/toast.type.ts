import type { ReactNode } from 'react';
import { z } from 'zod';

export const ToastIdSchema = z
  .number()
  .int('トースト ID は整数で指定してください')
  .min(1, 'トースト ID は 1 以上で指定してください')
  .safe('トースト ID が範囲外です')
  .brand<'ToastId'>();

export type ToastId = z.infer<typeof ToastIdSchema>;

export type ToastKind = 'success' | 'error' | 'info';

export type ToastItem = {
  readonly id: ToastId;
  readonly kind: ToastKind;
  readonly message: ReactNode;
};

export type ToastContextValue = {
  readonly toasts: readonly ToastItem[];
  readonly push: (kind: ToastKind, message: ReactNode) => void;
  readonly dismiss: (id: ToastId) => void;
};

export type ToastProviderProps = {
  readonly children: ReactNode;
};

export type ToastProviderState = {
  readonly nextId: ToastId;
  readonly toasts: readonly ToastItem[];
};
