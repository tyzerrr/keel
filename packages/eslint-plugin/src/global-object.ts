import { AST_NODE_TYPES, ASTUtils, TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { traceOrigins } from './origin.ts';
import type { TraceOptions, TraceState, ValueOrigin } from './origin.type.ts';

const GLOBAL_OBJECT_NAMES: ReadonlySet<string | null> = new Set([
  'globalThis',
  'global',
  'window',
  'self',
]);

const isUnresolved = (
  identifier: TSESTree.Identifier,
  sourceCode: TraceState['sourceCode'],
): boolean =>
  (ASTUtils.findVariable(sourceCode.getScope(identifier), identifier)?.defs ?? []).every(
    (definition) => definition.type === TSESLint.Scope.DefinitionType.Type,
  );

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
