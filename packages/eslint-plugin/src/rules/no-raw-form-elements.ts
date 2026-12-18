import { ASTUtils, AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import { normalizeFilename, readMemberPropertyName, readStaticString } from '../ast.js';
import { createRule } from '../create-rule.js';

const ELEMENT_REPLACEMENTS: ReadonlyMap<string, string> = new Map([
  ['button', 'Button'],
  ['input', 'TextField'],
  ['select', 'Select'],
  ['textarea', 'TextArea'],
]);

const CREATE_ELEMENT_CALLEES: ReadonlySet<string> = new Set([
  'createElement',
  'jsx',
  'jsxs',
  'jsxDEV',
]);

const UI_PACKAGE_PATH_PATTERN = /(?:^|\/)packages\/ui\//;

const readCalleeName = (callee: TSESTree.Expression): string | null => {
  if (callee.type === AST_NODE_TYPES.Identifier) {
    return callee.name;
  }
  if (callee.type === AST_NODE_TYPES.MemberExpression) {
    return readMemberPropertyName(callee);
  }
  return null;
};

const readConstStringInit = (variable: ReturnType<typeof ASTUtils.findVariable>): string | null => {
  const definitionNode = variable?.defs[0]?.node;
  if (
    definitionNode?.type !== AST_NODE_TYPES.VariableDeclarator ||
    definitionNode.parent.kind !== 'const'
  ) {
    return null;
  }
  return readStaticString(definitionNode.init);
};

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
        '生の <{{name}}> は禁止されています。@keel/ui の <{{replacement}}>（testId 必須）を使用してください。',
    },
  },
  create(context) {
    const normalizedFilename = normalizeFilename(context.filename);
    if (UI_PACKAGE_PATH_PATTERN.test(normalizedFilename)) {
      return {};
    }

    const reportIfForbidden = (node: TSESTree.Node, rawName: string | null): void => {
      if (rawName === null) {
        return;
      }
      const replacement = ELEMENT_REPLACEMENTS.get(rawName);
      if (replacement !== undefined) {
        context.report({
          node,
          messageId: 'noRawElement',
          data: { name: rawName, replacement },
        });
      }
    };

    const resolveJsxTagName = (node: TSESTree.JSXOpeningElement): string | null => {
      if (node.name.type !== AST_NODE_TYPES.JSXIdentifier) {
        return null;
      }
      if (ELEMENT_REPLACEMENTS.has(node.name.name)) {
        return node.name.name;
      }
      const variable = ASTUtils.findVariable(
        context.sourceCode.getScope(node),
        node.name.name,
      );
      return readConstStringInit(variable);
    };

    return {
      JSXOpeningElement(node) {
        reportIfForbidden(node, resolveJsxTagName(node));
      },
      CallExpression(node) {
        const calleeName = readCalleeName(node.callee);
        if (calleeName === null || !CREATE_ELEMENT_CALLEES.has(calleeName)) {
          return;
        }
        reportIfForbidden(node, readStaticString(node.arguments[0]));
      },
    };
  },
});
