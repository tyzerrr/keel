import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { findObjectProperty, readMemberPropertyName, readStaticString } from '../ast.ts';
import { createRule } from '../create-rule.ts';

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

const isRouterNamespace = (identifier: TSESTree.Identifier, scope: TSESLint.Scope.Scope): boolean =>
  findRouterImport(findDefinitionNode(identifier, scope))?.type ===
  AST_NODE_TYPES.ImportNamespaceSpecifier;

const isCreateFileRouteReference = (
  node: TSESTree.Expression,
  scope: TSESLint.Scope.Scope,
): boolean => {
  if (node.type === AST_NODE_TYPES.Identifier) {
    const definitionNode = findDefinitionNode(node, scope);
    if (!definitionNode) {
      return node.name === CREATE_FILE_ROUTE;
    }
    const routerImport = findRouterImport(definitionNode);
    return (
      routerImport?.type === AST_NODE_TYPES.ImportSpecifier &&
      readImportedName(routerImport) === CREATE_FILE_ROUTE
    );
  }
  if (
    node.type === AST_NODE_TYPES.MemberExpression &&
    node.object.type === AST_NODE_TYPES.Identifier
  ) {
    return (
      readMemberPropertyName(node) === CREATE_FILE_ROUTE && isRouterNamespace(node.object, scope)
    );
  }
  return false;
};

const readPropertyKeyName = (property: TSESTree.Property): string | null => {
  if (!property.computed && property.key.type === AST_NODE_TYPES.Identifier) {
    return property.key.name;
  }
  return readStaticString(property.key);
};

const isCreateFileRouteDestructuring = (
  declarator: TSESTree.VariableDeclarator,
  scope: TSESLint.Scope.Scope,
): boolean =>
  declarator.id.type === AST_NODE_TYPES.ObjectPattern &&
  declarator.init?.type === AST_NODE_TYPES.Identifier &&
  isRouterNamespace(declarator.init, scope) &&
  declarator.id.properties.some(
    (property) =>
      property.type === AST_NODE_TYPES.Property &&
      readPropertyKeyName(property) === CREATE_FILE_ROUTE,
  );

const isOverridingMember = (property: TSESTree.ObjectLiteralElement): boolean =>
  property.type === AST_NODE_TYPES.SpreadElement || property.computed;

const findPlainProperty = (
  objectExpression: TSESTree.ObjectExpression,
  keyName: string,
): TSESTree.Property | undefined => {
  for (const property of objectExpression.properties.toReversed()) {
    if (
      property.type === AST_NODE_TYPES.Property &&
      !property.computed &&
      readPropertyKeyName(property) === keyName
    ) {
      return property;
    }
  }
  return undefined;
};

const hasOverridingMember = (objectExpression: TSESTree.ObjectExpression): boolean =>
  objectExpression.properties.some(isOverridingMember);

const hasOverridingMemberAfter = (
  objectExpression: TSESTree.ObjectExpression,
  target: TSESTree.Property,
): boolean =>
  objectExpression.properties
    .slice(objectExpression.properties.findIndex((property) => property === target) + 1)
    .some(isOverridingMember);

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
        "staticData はスプレッドや計算キーで上書きできません。staticData 内と staticData より後ろのスプレッド・計算キー（['allowedRoles'] のような静的な計算キーも含む）を取り除き、通常のキーで書いてください。",
      aliasedCreateFileRoute:
        "createFileRoute を変数へ代入・分割代入したり、別名 import（import { createFileRoute as route }）や名前空間経由（Router.createFileRoute）で呼び出したりせず、import { createFileRoute } from '@tanstack/react-router' した createFileRoute を直接呼び出してください。例: export const Route = createFileRoute('/invoices')({ staticData: { ... } })",
      invalidField:
        'staticData.{{field}} は静的解析のため空でない文字列リテラル（allowedRoles は空でない文字列リテラル配列）にしてください。',
    },
  },
  create(context) {
    return {
      VariableDeclarator(node) {
        const scope = context.sourceCode.getScope(node);
        const isAliasedReference =
          node.id.type === AST_NODE_TYPES.Identifier &&
          node.init !== null &&
          isCreateFileRouteReference(node.init, scope);
        if (isAliasedReference || isCreateFileRouteDestructuring(node, scope)) {
          context.report({ node, messageId: 'aliasedCreateFileRoute' });
        }
      },
      CallExpression(node) {
        if (!isCreateFileRouteReference(node.callee, context.sourceCode.getScope(node))) {
          return;
        }
        if (
          node.callee.type !== AST_NODE_TYPES.Identifier ||
          node.callee.name !== CREATE_FILE_ROUTE
        ) {
          context.report({ node, messageId: 'aliasedCreateFileRoute' });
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
        const staticDataProp = findPlainProperty(configArg, 'staticData');
        if (!staticDataProp) {
          context.report({ node: configArg, messageId: 'missingStaticData' });
          return;
        }
        if (staticDataProp.value.type !== AST_NODE_TYPES.ObjectExpression) {
          context.report({ node: staticDataProp.value, messageId: 'missingStaticData' });
          return;
        }

        const staticDataObject = staticDataProp.value;

        if (
          hasOverridingMember(staticDataObject) ||
          hasOverridingMemberAfter(configArg, staticDataProp)
        ) {
          context.report({ node: staticDataObject, messageId: 'dynamicStaticData' });
          return;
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
