import type { ComponentProps, ReactNode } from 'react';
import type { TestIdProps } from './test-id.type.js';

export type FieldLabel = Exclude<ReactNode, null | undefined | boolean>;

export type FieldErrorContent = Exclude<ReactNode, boolean>;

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

export type TextFieldProps = TestIdProps &
  Omit<ComponentProps<'input'>, 'data-testid' | 'type' | 'children'> & {
    readonly type?: TextFieldInputType;
    readonly label: FieldLabel;
    readonly error?: FieldErrorContent;
    readonly 'data-testid'?: never;
  };
