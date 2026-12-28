import type { TSESLint, TSESTree } from '@typescript-eslint/utils';

export type PropertyName = TSESTree.Identifier['name'];

export type ValueOrigin = {
  readonly node: TSESTree.Node;
  readonly path: readonly (PropertyName | null)[];
};

export type TraceOptions = {
  readonly mutable?: boolean;
};

export type TraceState = {
  readonly sourceCode: Readonly<TSESLint.SourceCode>;
  readonly mutable: boolean;
  readonly visited: ReadonlySet<TSESLint.Scope.Variable>;
};

export type ModuleExport = {
  readonly source: PropertyName;
  readonly name: PropertyName;
  readonly path: ValueOrigin['path'];
};
