import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { findObjectProperty, readMemberPropertyName, readStaticString } from '../ast.js';
import { createRule } from '../create-rule.js';

const REQUIRED_STRING_FIELDS: readonly string[] = ['featureId', 'title', 'seedScenario'];

const isNonEmptyStaticString = (node: TSESTree.Node | null | undefined): boolean => {
  const value = readStaticString(node);
  return value !== null && value.trim().length > 0;
};

const isStaticRolesArray = (node: TSESTree.Node | null | undefined): boolean => {
  if (!node || node.type !== AST_NODE_TYPES.ArrayExpression || node.elements.length === 0) {
    return false;
  }
  return node.elements.every(
    (element) =>
      element !== null &&
      element.type !== AST_NODE_TYPES.SpreadElement &&
      isNonEmptyStaticString(element),
  );
};

const ROUTER_MODULE = '@tanstack/react-router';
const CREATE_FILE_ROUTE = 'createFileRoute';

const readImportedName = (specifier: TSESTree.ImportSpecifier): string =>
  specifier.imported.type === AST_NODE_TYPES.Identifier
    ? specifier.imported.name
    : specifier.imported.value;

const findDefinitionNode = (
  identifier: TSESTree.Identifier,
  scope: TSESLint.Scope.Scope,
): TSESTree.Node | undefined => ASTUtils.findVariable(scope, identifier)?.defs[0]?.node;

const findRouterImport = (
  definitionNode: TSESTree.Node | undefined,
): TSESTree.ImportSpecifier | TSESTree.ImportNamespaceSpecifier | undefined => {
  if (
    definitionNode?.type !== AST_NODE_TYPES.ImportSpecifier &&
    definitionNode?.type !== AST_NODE_TYPES.ImportNamespaceSpecifier
  ) {
    return undefined;
  }
  return definitionNode.parent.source?.value === ROUTER_MODULE ? definitionNode : undefined;
};

const isCreateFileRouteCallee = (
  callee: TSESTree.Expression,
  scope: TSESLint.Scope.Scope,
): boolean => {
  if (callee.type === AST_NODE_TYPES.Identifier) {
    const definitionNode = findDefinitionNode(callee, scope);
    if (!definitionNode) {
      return callee.name === CREATE_FILE_ROUTE;
    }
    const routerImport = findRouterImport(definitionNode);
    return (
      routerImport?.type === AST_NODE_TYPES.ImportSpecifier &&
      readImportedName(routerImport) === CREATE_FILE_ROUTE
    );
  }
  if (
    callee.type === AST_NODE_TYPES.MemberExpression &&
    callee.object.type === AST_NODE_TYPES.Identifier
  ) {
    return (
      readMemberPropertyName(callee) === CREATE_FILE_ROUTE &&
      findRouterImport(findDefinitionNode(callee.object, scope))?.type ===
        AST_NODE_TYPES.ImportNamespaceSpecifier
    );
  }
  return false;
};

const hasSpreadOrDynamicKey = (objectExpression: TSESTree.ObjectExpression): boolean =>
  objectExpression.properties.some(
    (property) =>
      property.type === AST_NODE_TYPES.SpreadElement ||
      (property.computed && readStaticString(property.key) === null),
  );

const hasSpreadAfter = (
  objectExpression: TSESTree.ObjectExpression,
  target: TSESTree.Property,
): boolean =>
  objectExpression.properties
    .slice(objectExpression.properties.findIndex((property) => property === target) + 1)
    .some((property) => property.type === AST_NODE_TYPES.SpreadElement);

export const staticRouteMetadataRule = createRule({
  name: 'static-route-metadata',
  meta: {
    type: 'problem',
    docs: {
      description: 'Require static staticData metadata on TanStack Router createFileRoute calls',
    },
    schema: [],
    messages: {
      missingStaticData:
        "createFileRoute には Feature Map 用の staticData ({ featureId, title, allowedRoles, seedScenario }) を同じ式のカリー化呼び出しでオブジェクトリテラルとして指定してください。例: createFileRoute('/invoices')({ staticData: { featureId: 'invoice.list', title: '請求書一覧', allowedRoles: ['admin'], seedScenario: 'default' }, component: Page })",
      dynamicRoutePath:
        "createFileRoute のルートパスは静的解析のため空でない文字列リテラルにしてください。例: createFileRoute('/invoices')",
      dynamicStaticData:
        'staticData はスプレッドや動的な計算キーで上書きできません。staticData 内のスプレッド・計算キーと、staticData より後ろのスプレッドを取り除いてください。',
      invalidField:
        'staticData.{{field}} は静的解析のため空でない文字列リテラル（allowedRoles は空でない文字列リテラル配列）にしてください。',
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        if (!isCreateFileRouteCallee(node.callee, context.sourceCode.getScope(node))) {
          return;
        }
        if (!isNonEmptyStaticString(node.arguments[0])) {
          context.report({ node, messageId: 'dynamicRoutePath' });
        }
        const outerCall = node.parent;
        if (outerCall.type !== AST_NODE_TYPES.CallExpression || outerCall.callee !== node) {
          context.report({ node, messageId: 'missingStaticData' });
          return;
        }
        const configArg = outerCall.arguments[0];
        if (!configArg || configArg.type !== AST_NODE_TYPES.ObjectExpression) {
          context.report({ node: outerCall, messageId: 'missingStaticData' });
          return;
        }
        const staticDataProp = findObjectProperty(configArg, 'staticData');
        if (!staticDataProp) {
          context.report({ node: configArg, messageId: 'missingStaticData' });
          return;
        }
        if (staticDataProp.value.type !== AST_NODE_TYPES.ObjectExpression) {
          context.report({ node: staticDataProp.value, messageId: 'missingStaticData' });
          return;
        }

        const staticDataObject = staticDataProp.value;

        if (hasSpreadOrDynamicKey(staticDataObject) || hasSpreadAfter(configArg, staticDataProp)) {
          context.report({ node: staticDataObject, messageId: 'dynamicStaticData' });
        }

        for (const field of REQUIRED_STRING_FIELDS) {
          const fieldProp = findObjectProperty(staticDataObject, field);
          if (!isNonEmptyStaticString(fieldProp?.value)) {
            context.report({
              node: fieldProp?.value ?? staticDataObject,
              messageId: 'invalidField',
              data: { field },
            });
          }
        }

        const rolesProp = findObjectProperty(staticDataObject, 'allowedRoles');
        if (!isStaticRolesArray(rolesProp?.value)) {
          context.report({
            node: rolesProp?.value ?? staticDataObject,
            messageId: 'invalidField',
            data: { field: 'allowedRoles' },
          });
        }
      },
    };
  },
});
