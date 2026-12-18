import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import { isFunctionValue, isTypeFile, readMemberPropertyName } from '../ast.js';
import { createRule } from '../create-rule.js';

const SCHEMA_CALLBACK_METHODS: ReadonlySet<string> = new Set([
  'refine',
  'superRefine',
  'transform',
  'lazy',
  'preprocess',
  'custom',
  'default',
  'catch',
  'check',
]);

const isSchemaMethodCall = (call: TSESTree.CallExpression): boolean =>
  call.callee.type === AST_NODE_TYPES.MemberExpression &&
  SCHEMA_CALLBACK_METHODS.has(readMemberPropertyName(call.callee) ?? '');

const isInlineSchemaCallback = (
  node: TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression,
): boolean =>
  node.parent.type === AST_NODE_TYPES.CallExpression &&
  node.parent.callee !== node &&
  isSchemaMethodCall(node.parent) &&
  !isFunctionValue(node.body);

export const noFunctionsInTypeFilesRule = createRule({
  name: 'no-functions-in-type-files',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow functions in *.type.ts(x) files except inline callbacks passed to Zod schema methods such as refine / transform',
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

    const reportUnlessSchemaCallback = (
      node: TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression,
    ): void => {
      if (!isInlineSchemaCallback(node)) {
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
      ArrowFunctionExpression: reportUnlessSchemaCallback,
      FunctionExpression: reportUnlessSchemaCallback,
    };
  },
});
