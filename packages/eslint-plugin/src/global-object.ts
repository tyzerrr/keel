import { AST_NODE_TYPES, ASTUtils, TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { traceOrigins } from './origin.ts';
import type { TraceOptions, TraceState, ValueOrigin } from './origin.type.ts';

const GLOBAL_OBJECT_NAMES: ReadonlySet<string | null> = new Set([
  'globalThis',
  'global',
  'window',
  'self',
]);

const isTypeOnlyImport = (node: TSESTree.Node): boolean =>
  ((node.type === AST_NODE_TYPES.ImportSpecifier ||
    node.type === AST_NODE_TYPES.TSImportEqualsDeclaration) &&
    node.importKind === 'type') ||
  (node.parent?.type === AST_NODE_TYPES.ImportDeclaration && node.parent.importKind === 'type');

const isDeclarableNode = ASTUtils.isNodeOfTypes([
  AST_NODE_TYPES.TSDeclareFunction,
  AST_NODE_TYPES.ClassDeclaration,
  AST_NODE_TYPES.TSModuleDeclaration,
  AST_NODE_TYPES.TSEnumDeclaration,
]);

const isAmbientDefinition = ({ node, parent }: TSESLint.Scope.Definition): boolean =>
  (isDeclarableNode(node) && node.declare) ||
  (parent?.type === AST_NODE_TYPES.VariableDeclaration && parent.declare);

const hasValueDefinition = (scope: TSESLint.Scope.Scope | null, name: string): boolean => {
  if (scope === null) {
    return false;
  }
  const hasLocalValue = (scope.set.get(name)?.defs ?? []).some(
    (definition) =>
      definition.type !== TSESLint.Scope.DefinitionType.Type &&
      !isTypeOnlyImport(definition.node) &&
      !isAmbientDefinition(definition),
  );
  return hasLocalValue || hasValueDefinition(scope.upper, name);
};

const isUnresolved = (
  identifier: TSESTree.Identifier,
  sourceCode: TraceState['sourceCode'],
): boolean => !hasValueDefinition(sourceCode.getScope(identifier), identifier.name);

const readGlobalPath = (
  { node, path }: ValueOrigin,
  sourceCode: TraceState['sourceCode'],
): ValueOrigin['path'] | null => {
  if (node.type !== AST_NODE_TYPES.Identifier || !isUnresolved(node, sourceCode)) {
    return null;
  }
  const names = [node.name, ...path];
  const start = names.findIndex((name) => !GLOBAL_OBJECT_NAMES.has(name));
  return start === -1 ? [] : names.slice(start);
};

export const isGlobalReference = (
  node: TSESTree.Node,
  sourceCode: TraceState['sourceCode'],
  path: readonly string[],
  options: TraceOptions = {},
): boolean =>
  traceOrigins(node, sourceCode, options).some((origin) => {
    const globalPath = readGlobalPath(origin, sourceCode);
    return (
      globalPath !== null &&
      globalPath.length === path.length &&
      globalPath.every((name, index) => name === path[index])
    );
  });

export const isGlobalObject = (
  node: TSESTree.Node,
  sourceCode: TraceState['sourceCode'],
  options: TraceOptions = {},
): boolean => isGlobalReference(node, sourceCode, [], options);
