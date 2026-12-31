import type { ComponentProps } from 'react';
import type { TestIdProps } from './test-id.type.ts';
import type { FieldErrorContent, FieldLabel } from './text-field.type.ts';

export type RadioGroupLabel = FieldLabel;

export type RadioGroupErrorContent = FieldErrorContent;

export type RadioOptionLabel = FieldLabel;

export type RadioOption<TValue extends string = string> = {
  readonly value: TValue;
  readonly label: RadioOptionLabel;
  readonly disabled?: boolean;
};

export type RadioGroupProps<T extends string, TValue extends string = string> = TestIdProps<T> &
  Omit<
    ComponentProps<'fieldset'>,
    'children' | 'onChange' | 'role' | 'defaultValue' | 'aria-invalid'
  > &
  Pick<ComponentProps<'input'>, 'required' | 'onChange'> & {
    readonly children?: never;
    readonly role?: never;
    readonly 'aria-invalid'?: never;
    readonly label: RadioGroupLabel;
    readonly options: readonly RadioOption<TValue>[];
    readonly value?: NoInfer<TValue> | null;
    readonly defaultValue?: NoInfer<TValue>;
    readonly onValueChange?: (value: NoInfer<TValue>) => void;
    readonly error?: RadioGroupErrorContent;
  };
