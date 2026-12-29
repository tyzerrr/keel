import type { ReactNode } from 'react';
import type { ButtonContent } from './button.type.ts';
import type { ModalTitle } from './modal.type.ts';
import type { TestIdProps } from './test-id.type.ts';

export type ConfirmDialogVariant = 'primary' | 'danger';

export type ConfirmDialogDescription = Exclude<ReactNode, null | undefined | boolean>;

export type ConfirmDialogProps<T extends string> = TestIdProps<T> & {
  readonly open: boolean;
  readonly title: ModalTitle;
  readonly description: ConfirmDialogDescription;
  readonly confirmLabel?: ButtonContent;
  readonly cancelLabel?: ButtonContent;
  readonly confirmVariant?: ConfirmDialogVariant;
  readonly loading?: boolean;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
  readonly children?: never;
};
