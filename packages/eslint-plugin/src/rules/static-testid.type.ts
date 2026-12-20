import type { TSESTree } from '@typescript-eslint/utils';

export type TestIdAttributeState =
  | { readonly kind: 'missing' }
  | { readonly kind: 'overwritten'; readonly node: TSESTree.JSXSpreadAttribute }
  | { readonly kind: 'found'; readonly node: TSESTree.JSXAttribute };
