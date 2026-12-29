import type { TSESLint, TSESTree } from '@typescript-eslint/utils';
import type { readMemberPropertyName, readPropertyKeyName } from './ast.ts';

export const CALL_KEY: unique symbol = Symbol('call');

export type HeldVariable = Pick<TSESLint.Scope.Variable, 'name' | 'defs' | 'references'>;

export type KeyReader = {
  readonly sourceCode: Readonly<TSESLint.SourceCode>;
  readonly readMemberName: typeof readMemberPropertyName;
  readonly readPropertyKey: typeof readPropertyKeyName;
};

export type TracePathKey = TSESTree.Identifier['name'] | typeof CALL_KEY | null;

export type TraceOrigin = {
  readonly node: TSESTree.Node;
  readonly path: readonly TracePathKey[];
};

export type HeldPath = {
  readonly path: TraceOrigin['path'];
  readonly shared: TraceOrigin['path']['length'];
};

export type AliasUse = HeldPath & {
  readonly kind: 'alias';
  readonly variable: HeldVariable;
  readonly isContainer: boolean;
};

export type InsertedValue = TraceOrigin & { readonly kind: 'value' };

export type ReturnedValue = TraceOrigin & { readonly kind: 'value' | 'cut' };

export type ObjectUse =
  | AliasUse
  | InsertedValue
  | (TraceOrigin & { readonly kind: 'write' })
  | { readonly kind: 'escape' | 'unknown'; readonly node: TSESTree.Node };

export type UseCache = WeakMap<HeldVariable, Map<string, readonly ObjectUse[]>>;

export type FunctionNode =
  TSESTree.ArrowFunctionExpression | TSESTree.FunctionDeclaration | TSESTree.FunctionExpression;
