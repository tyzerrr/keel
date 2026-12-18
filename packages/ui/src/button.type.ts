import type { ComponentProps, ReactNode } from 'react';
import type { TestIdProps } from './test-id.type.js';

export type ButtonVariant = 'primary' | 'secondary' | 'danger';

export type ButtonProps = TestIdProps &
  Omit<ComponentProps<'button'>, 'data-testid' | 'children'> & {
    readonly variant?: ButtonVariant;
    readonly loading?: boolean;
    readonly children: ReactNode;
  };
