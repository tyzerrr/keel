import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import { readStaticString } from '../ast.js';
import { createRule } from '../create-rule.js';

const KEEL_UI_INTERACTIVE: ReadonlySet<string> = new Set([
  'Button',
  'TextField',
  'TextArea',
  'Select',
  'Modal',
  'Table',
  'DateTime',
]);

const resolveTargetComponentName = (
  name: TSESTree.JSXTagNameExpression,
  importedComponents: ReadonlySet<string>,
  namespaceImports: ReadonlySet<string>,
): string | null => {
  if (name.type === AST_NODE_TYPES.JSXIdentifier) {
    return importedComponents.has(name.name) ? name.name : null;
  }
  if (
    name.type === AST_NODE_TYPES.JSXMemberExpression &&
    name.object.type === AST_NODE_TYPES.JSXIdentifier &&
    namespaceImports.has(name.object.name) &&
    KEEL_UI_INTERACTIVE.has(name.property.name)
  ) {
    return `${name.object.name}.${name.property.name}`;
  }
  return null;
};

export const staticTestIdRule = createRule({
  name: 'static-testid',
  meta: {
    type: 'problem',
    docs: {
      description: 'Require static string literal testId prop on @keel/ui interactive components',
    },
    schema: [],
    messages: {
      missingTestId: '<{{name}}> には静的な文字列リテラルの testId prop が必須です。',
      dynamicTestId:
        'testId は Feature Map の静的解析のため空でない文字列リテラル限定です（変数・式・埋め込みテンプレートは不可）。',
    },
  },
  create(context) {
    const importedComponents = new Set<string>();
    const namespaceImports = new Set<string>();

    return {
      ImportDeclaration(node) {
        if (node.source.value !== '@keel/ui') {
          return;
        }
        for (const specifier of node.specifiers) {
          if (specifier.type === AST_NODE_TYPES.ImportSpecifier) {
            const importedName =
              specifier.imported.type === AST_NODE_TYPES.Identifier
                ? specifier.imported.name
                : specifier.imported.value;
            if (KEEL_UI_INTERACTIVE.has(importedName)) {
              importedComponents.add(specifier.local.name);
            }
          } else if (specifier.type === AST_NODE_TYPES.ImportNamespaceSpecifier) {
            namespaceImports.add(specifier.local.name);
          }
        }
      },
      JSXOpeningElement(node) {
        const componentName = resolveTargetComponentName(
          node.name,
          importedComponents,
          namespaceImports,
        );
        if (!componentName) {
          return;
        }
        const testIdAttribute = node.attributes.find(
          (attribute): attribute is TSESTree.JSXAttribute =>
            attribute.type === AST_NODE_TYPES.JSXAttribute &&
            attribute.name.type === AST_NODE_TYPES.JSXIdentifier &&
            attribute.name.name === 'testId',
        );
        if (!testIdAttribute) {
          context.report({
            node,
            messageId: 'missingTestId',
            data: { name: componentName },
          });
          return;
        }
        const staticValue = readStaticString(testIdAttribute.value);
        if (staticValue === null || staticValue.trim().length === 0) {
          context.report({
            node: testIdAttribute,
            messageId: 'dynamicTestId',
          });
        }
      },
    };
  },
});
