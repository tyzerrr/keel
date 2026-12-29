import type { PropertyName } from '../origin.type.ts';

export type BypassGroup =
  | 'wrapper'
  | 'branch'
  | 'await'
  | 'alias'
  | 'cycle'
  | 'member'
  | 'container'
  | 'invocation'
  | 'receiver'
  | 'copy';

export type SourceText = PropertyName;

export type BypassSubject = {
  readonly target: SourceText;
  readonly member: { readonly owner: SourceText; readonly property: SourceText } | null;
  readonly args: SourceText | null;
};

export type ValueRendering = {
  readonly setup?: SourceText;
  readonly value: SourceText;
};

export type CallRendering = {
  readonly setup?: SourceText;
  readonly call: SourceText;
};

export type BypassRendering =
  (ValueRendering & { readonly kind: 'value' }) | (CallRendering & { readonly kind: 'call' });

export type BypassVariant = {
  readonly group: BypassGroup;
  readonly render: (subject: BypassSubject) => BypassRendering | null;
};
