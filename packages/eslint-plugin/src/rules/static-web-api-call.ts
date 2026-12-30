import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { readImportedName, readModuleExportName, readPropertyKeyName } from '../ast.ts';
import { createRule } from '../create-rule.ts';
import {
  isDeclarationFile,
  isTestFile,
  isWebFeatureApiSource,
  isWebSourceFile,
} from '../file-target.ts';
import { readStaticStringValue } from '../origin.ts';

const KEEL_UI_SOURCE = '@keel/ui';
const API_MUTATION = 'apiMutation';
const API_CALLS: ReadonlySet<string> = new Set(['apiGet', API_MUTATION]);
const PATH_KEY = 'path';
const METHOD_KEY = 'method';

const findDirectCall = (reference: TSESTree.Node): TSESTree.CallExpression | null => {
  const { parent } = reference;
  return parent?.type === AST_NODE_TYPES.CallExpression &&
    parent.callee === reference &&
    !parent.optional
    ? parent
    : null;
};

const readRequestObject = (call: TSESTree.CallExpression): TSESTree.ObjectExpression | null => {
  const [request] = call.arguments;
  return call.arguments.length === 1 && request?.type === AST_NODE_TYPES.ObjectExpression
    ? request
    : null;
};

const isStringLiteralProperty = (property: TSESTree.Property): boolean =>
  property.value.type === AST_NODE_TYPES.Literal && typeof property.value.value === 'string';

const isTypeOnlySpecifier = (
  specifier: TSESTree.ImportClause | TSESTree.ExportSpecifier,
): boolean =>
  (specifier.type === AST_NODE_TYPES.ImportSpecifier && specifier.importKind === 'type') ||
  (specifier.type === AST_NODE_TYPES.ExportSpecifier && specifier.exportKind === 'type');

export const staticWebApiCallRule = createRule({
  name: 'static-web-api-call',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require apiGet / apiMutation calls in apps/web to be direct calls with an inline object whose path and method are string literals, so that keel featuremap can read them',
    },
    schema: [],
    messages: {
      indirectReference:
        '{{name}} は、import した名前のまま直接呼んでください。別名・変数への代入・bind / call・値として渡す・再エクスポートをすると、ページがどの API を呼ぶかを keel featuremap が追えなくなります。',
      namespaceUi:
        '@keel/ui は名前空間 import・動的 import・export * を使わず、使うものを名前つきで import してください。apiGet / apiMutation の呼び出しを keel featuremap が追えなくなります。',
      namespaceApi:
        'API モジュール ({{source}}) を名前空間で import しないでください。どの API 関数を使っているかを keel featuremap が追えるよう、使う関数を名前つきで import してください。',
      invalidRequest:
        "{{name}} には、その場に書いたオブジェクトリテラルを 1 つだけ渡してください。例: {{name}}({ path: '/api/clients', ... })",
      dynamicRequestKey:
        '{{name}} の引数では、スプレッド構文と計算プロパティ名を使わず、通常のキーで書いてください。',
      invalidProperty:
        "{{name}} の {{key}} は、その場に書いた文字列リテラルにしてください (変数・三項演算子・テンプレート文字列は不可)。パスの変わる部分は path: '/api/clients/{id}' と params に、検索条件は query に分け、method が変わる更新は別の関数にしてください。",
    },
  },
  create(context) {
    const { filename, sourceCode } = context;
    if (!isWebSourceFile(filename) || isTestFile(filename) || isDeclarationFile(filename)) {
      return {};
    }

    const checkLiteralProperty = (
      request: TSESTree.ObjectExpression,
      name: string,
      key: string,
    ): void => {
      const properties = request.properties
        .filter((property) => property.type === AST_NODE_TYPES.Property)
        .filter((property) => readPropertyKeyName(property) === key);
      if (properties.length !== 1 || !properties.every(isStringLiteralProperty)) {
        context.report({
          node: properties[0] ?? request,
          messageId: 'invalidProperty',
          data: { name, key },
        });
      }
    };

    const checkCall = (call: TSESTree.CallExpression, name: string): void => {
      const request = readRequestObject(call);
      if (request === null) {
        context.report({ node: call, messageId: 'invalidRequest', data: { name } });
        return;
      }
      const dynamicMember = request.properties.find(
        (property) => property.type === AST_NODE_TYPES.SpreadElement || property.computed,
      );
      if (dynamicMember !== undefined) {
        context.report({ node: dynamicMember, messageId: 'dynamicRequestKey', data: { name } });
        return;
      }
      checkLiteralProperty(request, name, PATH_KEY);
      if (name === API_MUTATION) {
        checkLiteralProperty(request, name, METHOD_KEY);
      }
    };

    const checkReference = (identifier: TSESTree.Node, name: string): void => {
      if (identifier.parent?.type === AST_NODE_TYPES.TSTypeQuery) {
        return;
      }
      const call = findDirectCall(identifier);
      if (call === null) {
        context.report({ node: identifier, messageId: 'indirectReference', data: { name } });
        return;
      }
      checkCall(call, name);
    };

    const checkVariable = (variable: TSESLint.Scope.Variable, name: string): void => {
      variable.references.forEach(({ identifier }) => {
        checkReference(identifier, name);
      });
    };

    const checkUiSpecifier = (specifier: TSESTree.ImportClause): void => {
      if (specifier.type !== AST_NODE_TYPES.ImportSpecifier) {
        context.report({ node: specifier, messageId: 'namespaceUi' });
        return;
      }
      const name = readImportedName(specifier);
      if (!API_CALLS.has(name)) {
        return;
      }
      if (specifier.local.name !== name) {
        context.report({ node: specifier, messageId: 'indirectReference', data: { name } });
      }
      sourceCode.getDeclaredVariables(specifier).forEach((variable) => {
        checkVariable(variable, name);
      });
    };

    return {
      ImportDeclaration(node) {
        if (node.importKind === 'type') {
          return;
        }
        const source = node.source.value;
        const specifiers = node.specifiers.filter((specifier) => !isTypeOnlySpecifier(specifier));
        if (source === KEEL_UI_SOURCE) {
          specifiers.forEach(checkUiSpecifier);
          return;
        }
        if (isWebFeatureApiSource({ filename, source })) {
          specifiers
            .filter(({ type }) => type === AST_NODE_TYPES.ImportNamespaceSpecifier)
            .forEach((specifier) => {
              context.report({ node: specifier, messageId: 'namespaceApi', data: { source } });
            });
        }
      },
      ImportExpression(node) {
        if (readStaticStringValue(node.source, sourceCode) === KEEL_UI_SOURCE) {
          context.report({ node, messageId: 'namespaceUi' });
        }
      },
      ExportAllDeclaration(node) {
        if (node.exportKind !== 'type' && node.source.value === KEEL_UI_SOURCE) {
          context.report({ node, messageId: 'namespaceUi' });
        }
      },
      ExportNamedDeclaration(node) {
        if (node.exportKind === 'type' || node.source?.value !== KEEL_UI_SOURCE) {
          return;
        }
        node.specifiers
          .filter((specifier) => !isTypeOnlySpecifier(specifier))
          .forEach((specifier) => {
            const name = readModuleExportName(specifier.local);
            if (API_CALLS.has(name)) {
              context.report({ node: specifier, messageId: 'indirectReference', data: { name } });
            }
          });
      },
    };
  },
});
