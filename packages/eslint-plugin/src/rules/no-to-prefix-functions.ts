import { AST_NODE_TYPES, ASTUtils, TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { readModuleExportName } from '../ast.ts';
import { createRule } from '../create-rule.ts';
import { climbWrappers, unwrapExpression } from '../expression.ts';
import { readModuleExport, readResolvedPropertyKeyName, traceOrigins } from '../origin.ts';
import type { ValueOrigin } from '../origin.type.ts';

const TO_PREFIX_PATTERN = /^to[A-Z]/;

const STANDARD_OBJECT_METHODS: ReadonlySet<string> = new Set([
  'toJSON',
  'toLocaleString',
  'toString',
]);

const isFunctionOrigin = (
  { node, path }: ValueOrigin,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  if (path.length > 0) {
    return false;
  }
  if (node.type !== AST_NODE_TYPES.Identifier) {
    return ASTUtils.isFunction(node);
  }
  const definitions = ASTUtils.findVariable(sourceCode.getScope(node), node)?.defs ?? [];
  return definitions.some(
    (definition) => definition.type === TSESLint.Scope.DefinitionType.FunctionName,
  );
};

const isImportedValue = (
  node: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  const target = unwrapExpression(node);
  if (target.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const definitions = ASTUtils.findVariable(sourceCode.getScope(target), target)?.defs ?? [];
  return definitions.some(
    (definition) => readModuleExport({ node: definition.node, path: [] }) !== null,
  );
};

const readBindingName = (
  node: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): string | null => {
  if (
    node.type === AST_NODE_TYPES.VariableDeclarator &&
    node.id.type === AST_NODE_TYPES.Identifier
  ) {
    return node.id.name;
  }
  if (node.type === AST_NODE_TYPES.Property) {
    return readResolvedPropertyKeyName(node, sourceCode);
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

    const isFunctionLike = (node: TSESTree.Node | null): boolean =>
      node !== null &&
      (isImportedValue(node, context.sourceCode) ||
        traceOrigins(node, context.sourceCode, { mutable: true }).some((origin) =>
          isFunctionOrigin(origin, context.sourceCode),
        ));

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
        const holder = climbWrappers(node, { awaited: true, branches: true }).parent;
        if (
          !node.id ||
          !checkName(node.id.name) ||
          (holder && readBindingName(holder, context.sourceCode) === node.id.name)
        ) {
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
        const name = readResolvedPropertyKeyName(node, context.sourceCode);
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
          node.parent.exportKind === 'type' ||
          node.exported.type !== AST_NODE_TYPES.Identifier ||
          readModuleExportName(node.local) === node.exported.name ||
          !checkName(node.exported.name) ||
          (node.parent.source === null && !isFunctionLike(node.local))
        ) {
          return;
        }
        report(node.exported, node.exported.name);
      },
    };
  },
});
