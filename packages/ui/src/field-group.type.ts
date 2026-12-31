import type { ReactNode } from 'react';
import type { TestIdProps } from './test-id.type.ts';
import type { FieldErrorContent, FieldLabel } from './text-field.type.ts';

export type FieldGroupLabel = FieldLabel;

export type FieldGroupErrorContent = FieldErrorContent;

export type FieldGroupProps<T extends string> = TestIdProps<T> & {
  readonly label: FieldGroupLabel;
  readonly error: FieldGroupErrorContent | undefined;
  readonly children: ReactNode;
  readonly 'aria-invalid'?: never;
};
