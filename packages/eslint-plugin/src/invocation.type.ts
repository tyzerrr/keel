import type { TSESTree } from '@typescript-eslint/utils';

export type Invocation = {
  readonly kind: 'direct' | 'call' | 'apply' | 'bind' | 'bound';
  readonly callee: TSESTree.Node;
  readonly arguments: readonly TSESTree.CallExpressionArgument[] | null;
};
