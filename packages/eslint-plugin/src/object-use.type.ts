import type { TSESLint, TSESTree } from '@typescript-eslint/utils';
import type { readMemberPropertyName, readPropertyKeyName } from './ast.ts';
import type { HeldVariable, ValueOrigin } from './origin.type.ts';

export type KeyReader = {
  readonly sourceCode: Readonly<TSESLint.SourceCode>;
  readonly readMemberName: typeof readMemberPropertyName;
  readonly readPropertyKey: typeof readPropertyKeyName;
};

export type HeldPath = {
  readonly path: ValueOrigin['path'];
  readonly shared: ValueOrigin['path']['length'];
};

export type AliasUse = HeldPath & {
  readonly kind: 'alias';
  readonly variable: HeldVariable;
  readonly isContainer: boolean;
};

export type InsertedValue = ValueOrigin & { readonly kind: 'value' };

export type ReturnedValue = ValueOrigin & { readonly kind: 'value' | 'cut' };

export type ObjectUse =
  | AliasUse
  | InsertedValue
  | (ValueOrigin & { readonly kind: 'write' })
  | { readonly kind: 'escape' | 'unknown'; readonly node: TSESTree.Node };

export type UseCache = WeakMap<HeldVariable, Map<string, readonly ObjectUse[]>>;

export type FunctionNode =
  TSESTree.ArrowFunctionExpression | TSESTree.FunctionDeclaration | TSESTree.FunctionExpression;
