import type { ComponentProps, ReactNode } from 'react';
import type { TestIdProps } from './test-id.type.js';

export type TextFieldProps = TestIdProps &
  Omit<ComponentProps<'input'>, 'data-testid'> & {
    readonly label: ReactNode;
    readonly error?: ReactNode;
  };
