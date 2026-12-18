import { AST_NODE_TYPES, TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { isFunctionValue } from '../ast.js';
import { createRule } from '../create-rule.js';

const TO_PREFIX_PATTERN = /^to[A-Z]/;

const STANDARD_OBJECT_METHODS: ReadonlySet<string> = new Set([
  'toJSON',
  'toLocaleString',
  'toString',
]);

const isDirectFunctionNode = (node: TSESTree.Node | null | undefined): boolean => {
  if (!node) {
    return false;
  }
  if (node.type === AST_NODE_TYPES.ConditionalExpression) {
    return isDirectFunctionNode(node.consequent) || isDirectFunctionNode(node.alternate);
  }
  return isFunctionValue(node);
};

const findVariable = (
  scope: TSESLint.Scope.Scope | null,
  name: string,
): TSESLint.Scope.Variable | undefined => {
  if (!scope) {
    return undefined;
  }
  return scope.set.get(name) ?? findVariable(scope.upper, name);
};

const isFunctionDefinition = (definition: TSESLint.Scope.Definition): boolean => {
  if (definition.type === TSESLint.Scope.DefinitionType.FunctionName) {
    return true;
  }
  if (definition.type === TSESLint.Scope.DefinitionType.Variable) {
    return isDirectFunctionNode(definition.node.init);
  }
  return false;
};

const readPropertyKeyName = (property: TSESTree.Property): string | null => {
  if (property.computed) {
    return null;
  }
  if (property.key.type === AST_NODE_TYPES.Identifier) {
    return property.key.name;
  }
  if (property.key.type === AST_NODE_TYPES.Literal && typeof property.key.value === 'string') {
    return property.key.value;
  }
  return null;
};

const readBindingName = (node: TSESTree.Node): string | null => {
  if (node.type === AST_NODE_TYPES.VariableDeclarator && node.id.type === AST_NODE_TYPES.Identifier) {
    return node.id.name;
  }
  if (node.type === AST_NODE_TYPES.Property) {
    return readPropertyKeyName(node);
  }
  return null;
};

export const noToPrefixFunctionsRule = createRule<
  [{ readonly allow?: readonly 'toHttpResponse'[] }],
  'noToPrefix'
>({
  name: 'no-to-prefix-functions',
  meta: {
    type: 'suggestion',
    docs: {
      description: 'Disallow toXxx-prefixed function names; use newXxx or parseXxx instead',
    },
    defaultOptions: [{ allow: [] }],
    schema: [
      {
        type: 'object',
        properties: {
          allow: {
            type: 'array',
            items: { type: 'string', enum: ['toHttpResponse'] },
            uniqueItems: true,
          },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      noToPrefix:
        '関数名 "{{name}}" のような toXxx 形式は使わず、失敗しない生成は newXxx、検証を伴い Result を返す生成は parseXxx を使用してください。',
    },
  },
  create(context, [options]) {
    const allowedNames: ReadonlySet<string> = new Set(options.allow ?? []);

    const checkName = (name: string): boolean =>
      TO_PREFIX_PATTERN.test(name) && !allowedNames.has(name);

    const isFunctionReference = (node: TSESTree.Node | null | undefined): boolean => {
      if (node?.type !== AST_NODE_TYPES.Identifier) {
        return false;
      }
      const variable = findVariable(context.sourceCode.getScope(node), node.name);
      return variable?.defs.some(isFunctionDefinition) ?? false;
    };

    const isFunctionLike = (node: TSESTree.Node | null | undefined): boolean =>
      isDirectFunctionNode(node) || isFunctionReference(node);

    const report = (node: TSESTree.Node, name: string): void => {
      context.report({ node, messageId: 'noToPrefix', data: { name } });
    };

    return {
      FunctionDeclaration(node) {
        if (node.id && checkName(node.id.name)) {
          report(node.id, node.id.name);
        }
      },
      FunctionExpression(node) {
        if (!node.id || !checkName(node.id.name) || readBindingName(node.parent) === node.id.name) {
          return;
        }
        report(node.id, node.id.name);
      },
      VariableDeclarator(node) {
        if (
          node.id.type === AST_NODE_TYPES.Identifier &&
          checkName(node.id.name) &&
          isFunctionLike(node.init)
        ) {
          report(node.id, node.id.name);
        }
      },
      Property(node) {
        if (node.parent.type !== AST_NODE_TYPES.ObjectExpression || node.kind !== 'init') {
          return;
        }
        const name = readPropertyKeyName(node);
        if (
          name === null ||
          STANDARD_OBJECT_METHODS.has(name) ||
          !checkName(name) ||
          !(node.method || isFunctionLike(node.value))
        ) {
          return;
        }
        report(node.key, name);
      },
      ExportSpecifier(node) {
        if (
          node.exportKind === 'type' ||
          node.parent.source !== null ||
          node.local.type !== AST_NODE_TYPES.Identifier ||
          node.exported.type !== AST_NODE_TYPES.Identifier ||
          node.local.name === node.exported.name ||
          !checkName(node.exported.name) ||
          !isFunctionReference(node.local)
        ) {
          return;
        }
        report(node.exported, node.exported.name);
      },
    };
  },
});
