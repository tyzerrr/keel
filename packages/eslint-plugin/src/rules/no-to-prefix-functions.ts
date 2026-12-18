import { AST_NODE_TYPES } from '@typescript-eslint/utils';
import { isFunctionValue } from '../ast.js';
import { createRule } from '../create-rule.js';

const TO_PREFIX_PATTERN = /^to[A-Z]/;

export const noToPrefixFunctionsRule = createRule<
  [{ readonly allow?: readonly string[] }],
  'noToPrefix'
>({
  name: 'no-to-prefix-functions',
  meta: {
    type: 'suggestion',
    docs: {
      description: 'Disallow toXxx-prefixed function names; use newXxx or parseXxx instead',
    },
    defaultOptions: [{ allow: [] }],
    schema: [
      {
        type: 'object',
        properties: {
          allow: {
            type: 'array',
            items: { type: 'string' },
          },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      noToPrefix:
        '関数名 "{{name}}" のような toXxx 形式は使わず、失敗しない生成は newXxx、検証を伴い Result を返す生成は parseXxx を使用してください。',
    },
  },
  create(context, [options]) {
    const allowedNames: ReadonlySet<string> = new Set(options.allow ?? []);

    const checkName = (name: string): boolean =>
      TO_PREFIX_PATTERN.test(name) && !allowedNames.has(name);

    return {
      FunctionDeclaration(node) {
        if (node.id && checkName(node.id.name)) {
          context.report({
            node: node.id,
            messageId: 'noToPrefix',
            data: { name: node.id.name },
          });
        }
      },
      VariableDeclarator(node) {
        if (
          node.id.type === AST_NODE_TYPES.Identifier &&
          isFunctionValue(node.init) &&
          checkName(node.id.name)
        ) {
          context.report({
            node: node.id,
            messageId: 'noToPrefix',
            data: { name: node.id.name },
          });
        }
      },
    };
  },
});
