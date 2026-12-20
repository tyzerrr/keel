import type { ASTUtils } from '@typescript-eslint/utils';

export type ScopeVariable = ReturnType<typeof ASTUtils.findVariable>;
