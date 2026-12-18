import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import { normalizeFilename, readMemberPropertyName } from '../ast.js';
import { createRule } from '../create-rule.js';

const FORBIDDEN_DATE_METHODS: ReadonlySet<string> = new Set([
  'toLocaleDateString',
  'toLocaleString',
  'toLocaleTimeString',
]);

const isIntlObject = (expression: TSESTree.Expression): boolean => {
  if (expression.type === AST_NODE_TYPES.Identifier) {
    return expression.name === 'Intl';
  }
  if (expression.type === AST_NODE_TYPES.MemberExpression) {
    return (
      expression.object.type === AST_NODE_TYPES.Identifier &&
      (expression.object.name === 'globalThis' || expression.object.name === 'window') &&
      readMemberPropertyName(expression) === 'Intl'
    );
  }
  return false;
};

export const noRawDateFormatRule = createRule({
  name: 'no-raw-date-format',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow raw Date locale formatting and direct Intl.DateTimeFormat in app code; use <DateTime> from @keel/ui',
    },
    schema: [],
    messages: {
      noRawDateFormat:
        '日時の直接フォーマット (.{{method}}()) は禁止されています。@keel/ui の <DateTime> を使用してください。',
      noIntlDateTimeFormat:
        'Intl.DateTimeFormat の直接使用は禁止されています。@keel/ui の <DateTime> を使用してください。',
    },
  },
  create(context) {
    const normalizedFilename = normalizeFilename(context.filename);
    if (normalizedFilename.includes('packages/ui/') || normalizedFilename.includes('apps/api/')) {
      return {};
    }

    return {
      CallExpression(node) {
        if (node.callee.type !== AST_NODE_TYPES.MemberExpression) {
          return;
        }
        const method = readMemberPropertyName(node.callee);
        if (method !== null && FORBIDDEN_DATE_METHODS.has(method)) {
          context.report({
            node,
            messageId: 'noRawDateFormat',
            data: { method },
          });
        }
      },
      MemberExpression(node) {
        if (
          isIntlObject(node.object) &&
          readMemberPropertyName(node) === 'DateTimeFormat'
        ) {
          context.report({
            node,
            messageId: 'noIntlDateTimeFormat',
          });
        }
      },
    };
  },
});
