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

export type TraceState = {
  readonly sourceCode: Readonly<TSESLint.SourceCode>;
  readonly mutable: boolean;
  readonly visited: ReadonlySet<TSESLint.Scope.Variable>;
  readonly binding: 'enter' | 'stop';
  readonly trail: readonly TSESTree.Node[];
};

export type TraceStep = ValueOrigin & {
  readonly state: TraceState;
  readonly isTerminal: boolean;
};

export type CalleeTarget =
  | {
      readonly kind: 'bind';
      readonly binding: Invocation;
      readonly state: TraceState;
    }
  | {
      readonly kind: 'unbound' | 'mixed';
      readonly callee: TSESTree.Node;
    };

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
