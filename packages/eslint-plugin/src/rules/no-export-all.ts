import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import { createRule } from '../create-rule.ts';
import { unwrapExpression } from '../expression.ts';
import { traceOrigins } from '../origin.ts';
import type { TraceOptions, ValueOrigin } from '../origin.type.ts';

const TRACE_OPTIONS: TraceOptions = { mutable: true };

const isNamespaceOrigin = ({ node, path }: ValueOrigin): boolean =>
  path.length === 0 && node.type === AST_NODE_TYPES.ImportNamespaceSpecifier;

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
    const { sourceCode } = context;

    const reportIfNamespace = (node: TSESTree.Node | null | undefined): void => {
      if (!node) {
        return;
      }
      const expression = unwrapExpression(node);
      if (traceOrigins(expression, sourceCode, TRACE_OPTIONS).some(isNamespaceOrigin)) {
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
            sourceCode.getDeclaredVariables(declarator).forEach(({ identifiers }) => {
              identifiers.forEach((identifier) => {
                reportIfNamespace(identifier);
              });
            });
          });
        }
      },
      ExportDefaultDeclaration(node) {
        reportIfNamespace(node.declaration);
      },
    };
  },
});
