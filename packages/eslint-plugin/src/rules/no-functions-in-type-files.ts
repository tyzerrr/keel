import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import { isFunctionValue, isTypeFile } from '../ast.js';
import { createRule } from '../create-rule.js';

const OBJECT_WRAPPER_METHODS: ReadonlySet<string> = new Set(['assign', 'freeze', 'seal']);

const isObjectWrapperCall = (call: TSESTree.CallExpression): boolean =>
  call.callee.type === AST_NODE_TYPES.MemberExpression &&
  call.callee.object.type === AST_NODE_TYPES.Identifier &&
  call.callee.object.name === 'Object' &&
  call.callee.property.type === AST_NODE_TYPES.Identifier &&
  OBJECT_WRAPPER_METHODS.has(call.callee.property.name);

const isInlineCallback = (
  node: TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression,
): boolean =>
  node.parent.type === AST_NODE_TYPES.CallExpression &&
  node.parent.callee !== node &&
  !isObjectWrapperCall(node.parent) &&
  !isFunctionValue(node.body);

export const noFunctionsInTypeFilesRule = createRule({
  name: 'no-functions-in-type-files',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow functions in *.type.ts(x) files except inline callbacks passed to calls such as Zod refine / transform',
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

    const reportUnlessInlineCallback = (
      node: TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression,
    ): void => {
      if (!isInlineCallback(node)) {
        context.report({ node, messageId: 'noFunctionInTypeFile' });
      }
    };

    return {
      FunctionDeclaration(node) {
        context.report({ node, messageId: 'noFunctionInTypeFile' });
      },
      TSDeclareFunction(node) {
        context.report({ node, messageId: 'noFunctionInTypeFile' });
      },
      ArrowFunctionExpression: reportUnlessInlineCallback,
      FunctionExpression: reportUnlessInlineCallback,
    };
  },
});
