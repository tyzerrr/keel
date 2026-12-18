import type { ReactNode } from 'react';
import type { TestIdProps } from './test-id.type.js';

export type ModalProps = TestIdProps & {
  readonly open: boolean;
  readonly title: ReactNode;
  readonly onClose: () => void;
  readonly children: ReactNode;
};
