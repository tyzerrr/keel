import type { ReactNode } from 'react';
import type { TestIdProps } from './test-id.type.js';

export type ModalTitle = Exclude<ReactNode, null | undefined | boolean>;

export type ModalProps = TestIdProps & {
  readonly open: boolean;
  readonly title: ModalTitle;
  readonly onClose: () => void;
  readonly children: ReactNode;
  readonly 'data-testid'?: never;
};
