import type { TSESTree } from '@typescript-eslint/utils';

export type Invocation = {
  readonly kind: 'direct' | 'call' | 'apply' | 'bind' | 'bound';
  readonly callee: TSESTree.Node;
  readonly thisArgument: TSESTree.CallExpressionArgument | null;
  readonly arguments: readonly TSESTree.CallExpressionArgument[] | null;
};
