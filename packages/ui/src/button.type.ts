import type { ComponentProps, ReactNode } from 'react';
import type { TestIdProps } from './test-id.type.js';

export type ButtonVariant = 'primary' | 'secondary' | 'danger';

export type ButtonContent = Exclude<ReactNode, null | undefined | boolean>;

export type ButtonProps<T extends string> = TestIdProps<T> &
  Omit<ComponentProps<'button'>, 'children'> & {
    readonly variant?: ButtonVariant;
    readonly loading?: boolean;
    readonly children: ButtonContent;
  };
