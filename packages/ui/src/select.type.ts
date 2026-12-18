import type { ComponentProps, ReactNode } from 'react';
import type { TestIdProps } from './test-id.type.js';

export type SelectLabel = Exclude<ReactNode, null | undefined | boolean>;

export type SelectErrorContent = Exclude<ReactNode, boolean>;

export type SelectOptionLabel = Extract<ReactNode, string>;

export type SelectOption<TValue extends string = string> = {
  readonly value: TValue;
  readonly label: SelectOptionLabel;
};

export type SelectProps<TValue extends string = string> = TestIdProps &
  Omit<
    ComponentProps<'select'>,
    'data-testid' | 'children' | 'value' | 'defaultValue' | 'multiple'
  > & {
    readonly label: SelectLabel;
    readonly options: readonly SelectOption<TValue>[];
    readonly value?: NoInfer<TValue>;
    readonly defaultValue?: NoInfer<TValue>;
    readonly multiple?: never;
    readonly onValueChange?: (value: NoInfer<TValue>) => void;
    readonly error?: SelectErrorContent;
    readonly 'data-testid'?: never;
  };
