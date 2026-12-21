import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { createRule } from '../create-rule.ts';

const unwrapExpression = (node: TSESTree.Node | null | undefined): TSESTree.Node | null => {
  if (!node) {
    return null;
  }
  if (
    node.type === AST_NODE_TYPES.TSSatisfiesExpression ||
    node.type === AST_NODE_TYPES.TSNonNullExpression
  ) {
    return unwrapExpression(node.expression);
  }
  return node;
};

const isNamespaceBinding = (
  identifier: TSESTree.Identifier,
  scope: TSESLint.Scope.Scope,
  visited: ReadonlySet<TSESTree.Identifier>,
): boolean => {
  if (visited.has(identifier)) {
    return false;
  }
  const definitions = ASTUtils.findVariable(scope, identifier)?.defs ?? [];
  const nextVisited = new Set([...visited, identifier]);
  return definitions.some((definition) => {
    if (definition.node.type === AST_NODE_TYPES.ImportNamespaceSpecifier) {
      return true;
    }
    if (
      definition.node.type !== AST_NODE_TYPES.VariableDeclarator ||
      definition.node.id.type !== AST_NODE_TYPES.Identifier
    ) {
      return false;
    }
    const init = unwrapExpression(definition.node.init);
    return init?.type === AST_NODE_TYPES.Identifier && isNamespaceBinding(init, scope, nextVisited);
  });
};

export const noExportAllRule = createRule({
  name: 'no-export-all',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow export * / export * as ns re-exports and re-exporting import * namespaces so that every public symbol is listed explicitly',
    },
    schema: [],
    messages: {
      noExportAll:
        'export * は内部のスキーマや型を意図せず公開してしまうため禁止です。export { foo, type Bar } from "..." のように公開するシンボルを明示的に列挙してください。',
      noNamespaceReExport:
        'import * as ns で取り込んだ名前空間をそのまま export すると export * と同様にモジュール全体を公開してしまうため禁止です。export { foo, type Bar } from "..." のように公開するシンボルを明示的に列挙してください。',
    },
  },
  create(context) {
    const reportIfNamespace = (node: TSESTree.Node | null | undefined): void => {
      const expression = unwrapExpression(node);
      if (
        expression?.type === AST_NODE_TYPES.Identifier &&
        isNamespaceBinding(expression, context.sourceCode.getScope(expression), new Set())
      ) {
        context.report({ node: expression, messageId: 'noNamespaceReExport' });
      }
    };

    return {
      ExportAllDeclaration(node) {
        context.report({ node, messageId: 'noExportAll' });
      },
      ExportNamedDeclaration(node) {
        if (node.source) {
          return;
        }
        node.specifiers.forEach((specifier) => {
          reportIfNamespace(specifier.local);
        });
        if (node.declaration?.type === AST_NODE_TYPES.VariableDeclaration) {
          node.declaration.declarations.forEach((declarator) => {
            reportIfNamespace(declarator.init);
          });
        }
      },
      ExportDefaultDeclaration(node) {
        reportIfNamespace(node.declaration);
      },
    };
  },
});
