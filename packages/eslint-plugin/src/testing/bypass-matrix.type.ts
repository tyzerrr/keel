import type { PropertyName } from '../origin.type.ts';

export type BypassGroup =
  'wrapper' | 'branch' | 'await' | 'alias' | 'member' | 'container' | 'invocation' | 'copy';

export type SourceText = PropertyName;

export type BypassSubject = {
  readonly target: SourceText;
  readonly member: { readonly owner: SourceText; readonly property: SourceText } | null;
  readonly args: SourceText | null;
};

export type BypassRendering = {
  readonly setup?: SourceText;
  readonly value?: SourceText;
  readonly call?: SourceText;
};

export type BypassVariant = {
  readonly group: BypassGroup;
  readonly render: (subject: BypassSubject) => BypassRendering | null;
};
