import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import {
  findObjectProperty,
  readImportedName,
  readPropertyKeyName,
  readStaticString,
} from '../ast.ts';
import { createRule } from '../create-rule.ts';
import { unwrapExpression } from '../expression.ts';
import { isGlobalReference } from '../global-object.ts';
import {
  isModuleReference,
  listPossibleInvocations,
  readResolvedPropertyKeyName,
} from '../origin.ts';
import type { TraceOptions } from '../origin.type.ts';

const REQUIRED_STRING_FIELDS: readonly string[] = ['featureId', 'title', 'seedScenario'];
const ROUTER_MODULE = '@tanstack/react-router';
const CREATE_FILE_ROUTE = 'createFileRoute';
const TRACE_OPTIONS: TraceOptions = { mutable: true };

const isRouterModule = (source: string): boolean => source === ROUTER_MODULE;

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

const isDirectCreateFileRouteCallee = (
  call: TSESTree.CallExpression,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  if (
    call.optional ||
    call.callee.type !== AST_NODE_TYPES.Identifier ||
    call.callee.name !== CREATE_FILE_ROUTE
  ) {
    return false;
  }
  const variable = ASTUtils.findVariable(sourceCode.getScope(call.callee), call.callee);
  if (variable === null || variable.defs.length === 0) {
    return true;
  }
  return variable.defs.some(
    (definition) =>
      definition.node.type === AST_NODE_TYPES.ImportSpecifier &&
      definition.node.importKind !== 'type' &&
      definition.parent?.type === AST_NODE_TYPES.ImportDeclaration &&
      definition.parent.importKind !== 'type' &&
      isRouterModule(definition.parent.source.value) &&
      readImportedName(definition.node) === CREATE_FILE_ROUTE,
  );
};

const isCreateFileRouteReference = (
  node: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean =>
  isModuleReference(node, sourceCode, isRouterModule, [CREATE_FILE_ROUTE], TRACE_OPTIONS) ||
  isGlobalReference(node, sourceCode, [CREATE_FILE_ROUTE], TRACE_OPTIONS);

const isCreateFileRouteDestructuring = (
  declarator: TSESTree.VariableDeclarator,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean =>
  declarator.id.type === AST_NODE_TYPES.ObjectPattern &&
  declarator.init !== null &&
  isModuleReference(declarator.init, sourceCode, isRouterModule, [], TRACE_OPTIONS) &&
  declarator.id.properties.some(
    (property) =>
      property.type === AST_NODE_TYPES.Property &&
      readResolvedPropertyKeyName(property, sourceCode) === CREATE_FILE_ROUTE,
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
    const { sourceCode } = context;
    const reportedAliasVariables = new Set<TSESLint.Scope.Variable>();
    const pendingCalls: TSESTree.CallExpression[] = [];

    const markReportedAlias = (node: TSESTree.Node): void => {
      for (const variable of sourceCode.getDeclaredVariables(node)) {
        reportedAliasVariables.add(variable);
      }
    };

    const isReportedAliasIdentifier = (node: TSESTree.Node): boolean => {
      const target = unwrapExpression(node);
      if (target.type !== AST_NODE_TYPES.Identifier) {
        return false;
      }
      const variable = ASTUtils.findVariable(sourceCode.getScope(target), target);
      return variable !== null && reportedAliasVariables.has(variable);
    };

    const checkCall = (node: TSESTree.CallExpression): void => {
      if (isReportedAliasIdentifier(node.callee)) {
        return;
      }
      const matched = listPossibleInvocations(node, sourceCode, TRACE_OPTIONS).find(
        ({ kind, callee }) => kind !== 'bind' && isCreateFileRouteReference(callee, sourceCode),
      );
      if (matched === undefined) {
        return;
      }
      if (matched.kind !== 'direct' || !isDirectCreateFileRouteCallee(node, sourceCode)) {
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
    };

    return {
      VariableDeclarator(node) {
        if (node.id.type === AST_NODE_TYPES.Identifier && node.init !== null) {
          if (isReportedAliasIdentifier(node.init)) {
            markReportedAlias(node);
            return;
          }
          if (isCreateFileRouteReference(node.init, sourceCode)) {
            markReportedAlias(node);
            context.report({ node, messageId: 'aliasedCreateFileRoute' });
          }
          return;
        }
        if (isCreateFileRouteDestructuring(node, sourceCode)) {
          markReportedAlias(node);
          context.report({ node, messageId: 'aliasedCreateFileRoute' });
        }
      },
      CallExpression(node) {
        pendingCalls.push(node);
      },
      'Program:exit'() {
        pendingCalls.forEach(checkCall);
      },
    };
  },
});
