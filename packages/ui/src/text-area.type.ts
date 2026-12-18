import type { ComponentProps, ReactNode } from 'react';
import type { TestIdProps } from './test-id.type.js';

export type TextAreaLabel = Exclude<ReactNode, null | undefined | boolean>;

export type TextAreaErrorContent = Exclude<ReactNode, boolean | Iterable<ReactNode>> | string;

export type TextAreaProps = TestIdProps &
  Omit<ComponentProps<'textarea'>, 'children'> & {
    readonly children?: never;
    readonly 'data-testid'?: never;
    readonly label: TextAreaLabel;
    readonly error?: TextAreaErrorContent;
  };
