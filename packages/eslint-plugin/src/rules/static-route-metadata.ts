import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import { findObjectProperty, readStaticString } from '../ast.js';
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
        'createFileRoute には Feature Map 用の staticData ({ featureId, title, allowedRoles, seedScenario }) をオブジェクトリテラルで指定してください。',
      invalidField:
        'staticData.{{field}} は静的解析のため空でない文字列リテラル（allowedRoles は空でない文字列リテラル配列）にしてください。',
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        if (
          node.callee.type !== AST_NODE_TYPES.CallExpression ||
          node.callee.callee.type !== AST_NODE_TYPES.Identifier ||
          node.callee.callee.name !== 'createFileRoute'
        ) {
          return;
        }
        const configArg = node.arguments[0];
        if (!configArg || configArg.type !== AST_NODE_TYPES.ObjectExpression) {
          context.report({ node, messageId: 'missingStaticData' });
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
