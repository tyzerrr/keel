import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import { readMemberPropertyName, readStaticString } from '../ast.ts';
import { createRule } from '../create-rule.ts';
import type { TestIdAttributeState } from './static-testid.type.ts';

const PASCAL_CASE_NAME_PATTERN = /^[A-Z][A-Za-z0-9]*$/;

export const KEEL_UI_TESTID_EXEMPT_COMPONENTS: ReadonlySet<string> = new Set(['ToastProvider']);

const isInteractiveKeelUiComponent = (name: string): boolean =>
  PASCAL_CASE_NAME_PATTERN.test(name) && !KEEL_UI_TESTID_EXEMPT_COMPONENTS.has(name);

const VALID_TEST_ID_PATTERN = /^[^\s.]+(?:\.[^\s.]+)+$/;

const resolveTestIdAttribute = (
  attributes: readonly (TSESTree.JSXAttribute | TSESTree.JSXSpreadAttribute)[],
): TestIdAttributeState =>
  attributes.reduce<TestIdAttributeState>(
    (state, attribute) => {
      if (attribute.type === AST_NODE_TYPES.JSXSpreadAttribute) {
        return state.kind === 'missing' ? state : { kind: 'overwritten', node: attribute };
      }
      if (
        attribute.name.type === AST_NODE_TYPES.JSXIdentifier &&
        attribute.name.name === 'testId'
      ) {
        return { kind: 'found', node: attribute };
      }
      return state;
    },
    { kind: 'missing' },
  );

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
    isInteractiveKeelUiComponent(name.property.name)
  ) {
    return `${name.object.name}.${name.property.name}`;
  }
  return null;
};

const readModuleExportName = (name: TSESTree.Identifier | TSESTree.StringLiteral): string =>
  name.type === AST_NODE_TYPES.Identifier ? name.name : name.value;

const readBindingName = (value: TSESTree.Property['value']): string | null => {
  if (value.type === AST_NODE_TYPES.Identifier) {
    return value.name;
  }
  if (
    value.type === AST_NODE_TYPES.AssignmentPattern &&
    value.left.type === AST_NODE_TYPES.Identifier
  ) {
    return value.left.name;
  }
  return null;
};

const readPropertyKeyName = (property: TSESTree.Property): string | null => {
  if (!property.computed && property.key.type === AST_NODE_TYPES.Identifier) {
    return property.key.name;
  }
  return readStaticString(property.key);
};

const readDeclaredNames = (declaration: TSESTree.NamedExportDeclarations): readonly string[] => {
  if (declaration.type !== AST_NODE_TYPES.VariableDeclaration) {
    return [];
  }
  return declaration.declarations.flatMap((declarator) => {
    if (declarator.id.type === AST_NODE_TYPES.Identifier) {
      return [declarator.id.name];
    }
    if (declarator.id.type === AST_NODE_TYPES.ObjectPattern) {
      return declarator.id.properties.flatMap((property) => {
        if (property.type !== AST_NODE_TYPES.Property) {
          return [];
        }
        const bindingName = readBindingName(property.value);
        return bindingName === null ? [] : [bindingName];
      });
    }
    return [];
  });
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
      missingTestId:
        '<{{name}}> にはドット区切りの静的文字列リテラル testId prop（例: testId="invoice.save"）が必須です。',
      dynamicTestId:
        'testId は Feature Map の静的解析のためドット区切りの文字列リテラル限定です（例: testId="invoice.save"。変数・式・埋め込みテンプレート・空白・空セグメントは不可）。',
      overwrittenTestId:
        '<{{name}}> の testId がスプレッド属性で上書きされる可能性があります。スプレッド属性より後ろに静的な testId（例: testId="invoice.save"）を置いてください。',
      reexportInteractive:
        '@keel/ui の操作系コンポーネントを再 export すると static-testid の検査を迂回できるため、利用側で @keel/ui から直接 import してください。',
    },
  },
  create(context) {
    const importedComponents = new Set<string>();
    const namespaceImports = new Set<string>();
    const localExports = new Map<TSESTree.Node, readonly string[]>();
    const openingElements: TSESTree.JSXOpeningElement[] = [];

    const checkOpeningElement = (node: TSESTree.JSXOpeningElement): void => {
      const componentName = resolveTargetComponentName(
        node.name,
        importedComponents,
        namespaceImports,
      );
      if (!componentName) {
        return;
      }
      const testIdAttribute = resolveTestIdAttribute(node.attributes);
      if (testIdAttribute.kind === 'missing') {
        context.report({
          node,
          messageId: 'missingTestId',
          data: { name: componentName },
        });
        return;
      }
      if (testIdAttribute.kind === 'overwritten') {
        context.report({
          node: testIdAttribute.node,
          messageId: 'overwrittenTestId',
          data: { name: componentName },
        });
        return;
      }
      const staticValue = readStaticString(testIdAttribute.node.value);
      if (staticValue === null || !VALID_TEST_ID_PATTERN.test(staticValue)) {
        context.report({
          node: testIdAttribute.node,
          messageId: 'dynamicTestId',
        });
      }
    };

    return {
      ImportDeclaration(node) {
        if (node.source.value !== '@keel/ui' || node.importKind === 'type') {
          return;
        }
        for (const specifier of node.specifiers) {
          if (specifier.type === AST_NODE_TYPES.ImportSpecifier) {
            if (
              specifier.importKind !== 'type' &&
              isInteractiveKeelUiComponent(readModuleExportName(specifier.imported))
            ) {
              importedComponents.add(specifier.local.name);
            }
          } else if (specifier.type === AST_NODE_TYPES.ImportNamespaceSpecifier) {
            namespaceImports.add(specifier.local.name);
          }
        }
      },
      VariableDeclarator(node) {
        const init = node.init;
        if (!init) {
          return;
        }
        if (
          node.id.type === AST_NODE_TYPES.ObjectPattern &&
          init.type === AST_NODE_TYPES.Identifier &&
          namespaceImports.has(init.name)
        ) {
          for (const property of node.id.properties) {
            if (property.type !== AST_NODE_TYPES.Property) {
              continue;
            }
            const keyName = readPropertyKeyName(property);
            const bindingName = readBindingName(property.value);
            if (keyName !== null && bindingName !== null && isInteractiveKeelUiComponent(keyName)) {
              importedComponents.add(bindingName);
            }
          }
          return;
        }
        if (node.id.type !== AST_NODE_TYPES.Identifier) {
          return;
        }
        if (init.type === AST_NODE_TYPES.Identifier) {
          if (importedComponents.has(init.name)) {
            importedComponents.add(node.id.name);
          } else if (namespaceImports.has(init.name)) {
            namespaceImports.add(node.id.name);
          }
          return;
        }
        if (
          init.type === AST_NODE_TYPES.MemberExpression &&
          init.object.type === AST_NODE_TYPES.Identifier &&
          namespaceImports.has(init.object.name)
        ) {
          const propertyName = readMemberPropertyName(init);
          if (propertyName !== null && isInteractiveKeelUiComponent(propertyName)) {
            importedComponents.add(node.id.name);
          }
        }
      },
      ExportNamedDeclaration(node) {
        if (node.exportKind === 'type') {
          return;
        }
        if (node.source === null) {
          localExports.set(node, [
            ...node.specifiers
              .filter((specifier) => specifier.exportKind !== 'type')
              .map((specifier) => readModuleExportName(specifier.local)),
            ...(node.declaration ? readDeclaredNames(node.declaration) : []),
          ]);
          return;
        }
        if (node.source.value !== '@keel/ui') {
          return;
        }
        const reexportsInteractive = node.specifiers.some(
          (specifier) =>
            specifier.exportKind !== 'type' &&
            isInteractiveKeelUiComponent(readModuleExportName(specifier.local)),
        );
        if (reexportsInteractive) {
          context.report({ node, messageId: 'reexportInteractive' });
        }
      },
      ExportDefaultDeclaration(node) {
        if (node.declaration.type === AST_NODE_TYPES.Identifier) {
          localExports.set(node, [node.declaration.name]);
        }
      },
      'Program:exit'() {
        for (const [node, localNames] of localExports) {
          if (
            localNames.some((name) => importedComponents.has(name) || namespaceImports.has(name))
          ) {
            context.report({ node, messageId: 'reexportInteractive' });
          }
        }
        openingElements.forEach(checkOpeningElement);
      },
      ExportAllDeclaration(node) {
        if (node.source.value !== '@keel/ui' || node.exportKind === 'type') {
          return;
        }
        context.report({ node, messageId: 'reexportInteractive' });
      },
      JSXOpeningElement(node) {
        openingElements.push(node);
      },
    };
  },
});
