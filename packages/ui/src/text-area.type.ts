import type { ComponentProps } from 'react';
import type { TestIdProps } from './test-id.type.ts';
import type { FieldErrorContent, FieldLabel } from './text-field.type.ts';

export type TextAreaLabel = FieldLabel;

export type TextAreaErrorContent = FieldErrorContent;

export type TextAreaProps<T extends string> = TestIdProps<T> &
  Omit<ComponentProps<'textarea'>, 'children' | 'aria-invalid'> & {
    readonly children?: never;
    readonly 'aria-invalid'?: never;
    readonly label: TextAreaLabel;
    readonly error?: TextAreaErrorContent;
  };
