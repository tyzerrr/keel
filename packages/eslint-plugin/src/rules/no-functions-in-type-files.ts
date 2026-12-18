import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import { isFunctionValue, isTypeFile } from '../ast.js';
import { createRule } from '../create-rule.js';

const isModuleLevelVariableDeclaration = (node: TSESTree.VariableDeclaration): boolean => {
  const parent = node.parent;
  if (parent.type === AST_NODE_TYPES.Program) {
    return true;
  }
  return (
    parent.type === AST_NODE_TYPES.ExportNamedDeclaration &&
    parent.parent.type === AST_NODE_TYPES.Program
  );
};

export const noFunctionsInTypeFilesRule = createRule({
  name: 'no-functions-in-type-files',
  meta: {
    type: 'problem',
    docs: {
      description: 'Disallow function declarations and module-level functions in *.type.ts(x) files',
    },
    schema: [],
    messages: {
      noFunctionInTypeFile:
        '*.type.ts / *.type.tsx には関数を定義できません。実装は対応する *.ts / *.tsx ファイルに分離してください。',
    },
  },
  create(context) {
    if (!isTypeFile(context.filename)) {
      return {};
    }

    return {
      FunctionDeclaration(node) {
        context.report({
          node,
          messageId: 'noFunctionInTypeFile',
        });
      },
      VariableDeclaration(node) {
        if (!isModuleLevelVariableDeclaration(node)) {
          return;
        }
        for (const declarator of node.declarations) {
          if (isFunctionValue(declarator.init)) {
            context.report({
              node: declarator,
              messageId: 'noFunctionInTypeFile',
            });
          }
        }
      },
      ExportDefaultDeclaration(node) {
        if (isFunctionValue(node.declaration)) {
          context.report({
            node: node.declaration,
            messageId: 'noFunctionInTypeFile',
          });
        }
      },
    };
  },
});
