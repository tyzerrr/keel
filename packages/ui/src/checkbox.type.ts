import type { ComponentProps } from 'react';
import type { TestIdProps } from './test-id.type.ts';
import type { FieldErrorContent, FieldLabel } from './text-field.type.ts';

export type CheckboxLabel = FieldLabel;

export type CheckboxErrorContent = FieldErrorContent;

export type CheckboxChange = {
  readonly checked: boolean;
};

export type CheckboxProps<T extends string> = TestIdProps<T> &
  Omit<ComponentProps<'input'>, 'type' | 'children'> & {
    readonly type?: never;
    readonly children?: never;
    readonly label: CheckboxLabel;
    readonly onCheckedChange?: (change: CheckboxChange) => void;
    readonly error?: CheckboxErrorContent;
  };
