import { AST_NODE_TYPES } from '@typescript-eslint/utils';
import { normalizeFilename } from '../ast.js';
import { createRule } from '../create-rule.js';

const FORBIDDEN_RAW_ELEMENTS: ReadonlySet<string> = new Set([
  'button',
  'input',
  'select',
  'textarea',
]);

export const noRawFormElementsRule = createRule({
  name: 'no-raw-form-elements',
  meta: {
    type: 'problem',
    docs: {
      description: 'Disallow raw HTML form/button elements; use @keel/ui components with testId',
    },
    schema: [],
    messages: {
      noRawElement:
        '生の <{{name}}> は禁止されています。@keel/ui の共通コンポーネント（testId 必須）を使用してください。',
    },
  },
  create(context) {
    const normalizedFilename = normalizeFilename(context.filename);
    if (normalizedFilename.includes('packages/ui/')) {
      return {};
    }

    return {
      JSXOpeningElement(node) {
        if (
          node.name.type === AST_NODE_TYPES.JSXIdentifier &&
          FORBIDDEN_RAW_ELEMENTS.has(node.name.name)
        ) {
          context.report({
            node,
            messageId: 'noRawElement',
            data: { name: node.name.name },
          });
        }
      },
    };
  },
});
