import { AST_NODE_TYPES } from '@typescript-eslint/utils';
import { findObjectProperty } from '../ast.js';
import { createRule } from '../create-rule.js';

export const noNaiveTimestampRule = createRule({
  name: 'no-naive-timestamp',
  meta: {
    type: 'problem',
    docs: {
      description: 'Require { withTimezone: true } on Drizzle PostgreSQL timestamp() columns',
    },
    schema: [],
    messages: {
      requireTimezone:
        'Drizzle の timestamp() には { withTimezone: true } を必ず指定してください（UTC 保存規約）。',
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        if (node.callee.type !== AST_NODE_TYPES.Identifier || node.callee.name !== 'timestamp') {
          return;
        }
        const optionsArg = node.arguments[1];
        if (!optionsArg || optionsArg.type !== AST_NODE_TYPES.ObjectExpression) {
          context.report({ node, messageId: 'requireTimezone' });
          return;
        }
        const timezoneProp = findObjectProperty(optionsArg, 'withTimezone');
        const hasWithTimezoneTrue =
          timezoneProp !== undefined &&
          timezoneProp.value.type === AST_NODE_TYPES.Literal &&
          timezoneProp.value.value === true;
        if (!hasWithTimezoneTrue) {
          context.report({ node, messageId: 'requireTimezone' });
        }
      },
    };
  },
});
