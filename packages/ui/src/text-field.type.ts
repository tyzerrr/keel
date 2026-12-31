import type { ComponentProps, ReactNode } from 'react';
import type { TestIdProps } from './test-id.type.ts';

export type FieldLabel = Exclude<ReactNode, null | undefined | boolean>;

export type FieldErrorContent = Exclude<ReactNode, boolean | Iterable<ReactNode>> | string;

export type TextFieldInputType =
  | 'text'
  | 'email'
  | 'password'
  | 'search'
  | 'tel'
  | 'url'
  | 'number'
  | 'date'
  | 'datetime-local'
  | 'month'
  | 'time'
  | 'week';

export type TextFieldProps<T extends string> = TestIdProps<T> &
  Omit<ComponentProps<'input'>, 'type' | 'children' | 'aria-invalid'> & {
    readonly children?: never;
    readonly 'aria-invalid'?: never;
    readonly type?: TextFieldInputType;
    readonly label: FieldLabel;
    readonly error?: FieldErrorContent;
  };
