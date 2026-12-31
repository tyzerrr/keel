import type { ComponentProps, ReactNode } from 'react';
import type { TestIdProps } from './test-id.type.ts';

export type SelectLabel = Exclude<ReactNode, null | undefined | boolean>;

export type SelectErrorContent = Exclude<ReactNode, boolean>;

export type SelectOptionLabel = Extract<ReactNode, string>;

export type SelectOption<TValue extends string = string> = {
  readonly value: TValue;
  readonly label: SelectOptionLabel;
};

export type SelectProps<T extends string, TValue extends string = string> = TestIdProps<T> &
  Omit<
    ComponentProps<'select'>,
    'children' | 'value' | 'defaultValue' | 'multiple' | 'aria-invalid'
  > & {
    readonly children?: never;
    readonly 'aria-invalid'?: never;
    readonly label: SelectLabel;
    readonly options: readonly SelectOption<TValue>[];
    readonly value?: NoInfer<TValue>;
    readonly defaultValue?: NoInfer<TValue>;
    readonly multiple?: never;
    readonly onValueChange?: (value: NoInfer<TValue>) => void;
    readonly error?: SelectErrorContent;
  };
