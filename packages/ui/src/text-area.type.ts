import type { ComponentProps, ReactNode } from 'react';
import type { TestIdProps } from './test-id.type.js';

export type TextAreaProps = TestIdProps &
  Omit<ComponentProps<'textarea'>, 'data-testid'> & {
    readonly label: ReactNode;
    readonly error?: ReactNode;
  };
