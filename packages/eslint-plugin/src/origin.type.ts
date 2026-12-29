import type { TSESLint, TSESTree } from '@typescript-eslint/utils';
import type { Invocation } from './invocation.type.ts';

export type PropertyName = TSESTree.Identifier['name'];

export type ValueOrigin = {
  readonly node: TSESTree.Node;
  readonly path: readonly (PropertyName | null)[];
};

export type HeldVariable = Pick<TSESLint.Scope.Variable, 'name' | 'defs' | 'references'>;

export type TraceOptions = {
  readonly mutable?: boolean;
};

export type KeyState = {
  readonly sourceCode: Readonly<TSESLint.SourceCode>;
  readonly resolving: ReadonlySet<TSESLint.Scope.Variable>;
};

export type TraceSource =
  (ValueOrigin & { readonly kind: 'value' | 'end' | 'cut' }) | { readonly kind: 'none' };

export type TraceSources = readonly [TraceSource, ...(readonly TraceSource[])];

export type TraceState = {
  readonly sourceCode: Readonly<TSESLint.SourceCode>;
  readonly mutable: boolean;
  readonly view: 'values' | 'callee' | 'hidden';
};

export type VariablePath = {
  readonly variable: HeldVariable;
  readonly path: ValueOrigin['path'];
};

export type HiddenValue = ValueOrigin & {
  readonly isOpen: boolean;
};

export type CalleeState = TraceState & {
  readonly visited: ReadonlySet<TSESTree.Node | HeldVariable>;
  readonly budget: CalleeState['trail']['length'];
  readonly trail: readonly TSESTree.Node[];
};

export type CalleeSplit = {
  readonly values: readonly TraceSource[];
  readonly branches: ReadonlySet<TraceSource>;
};

type BoundCallee = {
  readonly kind: 'bind';
  readonly binding: Invocation;
  readonly state: CalleeState;
};

export type CalleeStep = { readonly trail: CalleeState['trail'] } & (
  | BoundCallee
  | { readonly kind: 'unbound' | 'untraced' }
);

export type CalleeTarget =
  BoundCallee | { readonly kind: 'unbound' | 'untraced'; readonly callee: TSESTree.Node };

export type ModuleExport = {
  readonly source: PropertyName;
  readonly name: PropertyName;
  readonly path: ValueOrigin['path'];
};

export type FirstArgumentCall = Pick<Invocation, 'callee' | 'thisArgument'> & {
  readonly firstArgument: TSESTree.CallExpressionArgument;
};

export type ModulePath = {
  readonly source: PropertyName;
  readonly path: ValueOrigin['path'];
};
