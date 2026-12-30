import type { TSESTree } from '@typescript-eslint/utils';
import type { PropertyName, ValueOrigin } from './origin.type.ts';

export type MethodReceiverInvocation = {
  readonly methodName: PropertyName;
  readonly receivers: readonly ValueOrigin[];
  readonly args: readonly TSESTree.CallExpressionArgument[] | null;
};
