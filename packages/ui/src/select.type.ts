import type { ComponentProps, ReactNode } from 'react';
import type { TestIdProps } from './test-id.type.js';

export type SelectOption<TValue extends string = string> = {
  readonly value: TValue;
  readonly label: ReactNode;
};

export type SelectProps<TValue extends string = string> = TestIdProps &
  Omit<ComponentProps<'select'>, 'data-testid' | 'children'> & {
    readonly label: ReactNode;
    readonly options: readonly SelectOption<TValue>[];
    readonly error?: ReactNode;
  };
