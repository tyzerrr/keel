import { AST_NODE_TYPES, ASTUtils, TSESLint, type TSESTree } from '@typescript-eslint/utils';
import {
  readImportedName,
  readMemberPropertyName,
  readPropertyKeyName,
  readStaticString,
} from './ast.ts';
import { listPossibleValues } from './expression.ts';
import { readInvocation } from './invocation.ts';
import type { ModuleExport, TraceOptions, TraceState, ValueOrigin } from './origin.type.ts';

const MAX_TRACED_VARIABLES = 8;

const TRACED_ASSIGNMENT_OPERATORS: ReadonlySet<string> = new Set(['=', '??=', '||=', '&&=']);

export const readResolvedMemberName = (
  member: TSESTree.MemberExpression,
  sourceCode: TraceState['sourceCode'],
): string | null =>
  readMemberPropertyName(member) ??
  (member.computed ? readStaticStringValue(member.property, sourceCode) : null);

export const readResolvedPropertyKeyName = (
  property: TSESTree.Property,
  sourceCode: TraceState['sourceCode'],
): string | null =>
  readPropertyKeyName(property) ??
  (property.computed ? readStaticStringValue(property.key, sourceCode) : null);

const traceObjectLiteral = (
  object: TSESTree.ObjectExpression,
  path: ValueOrigin['path'],
  state: TraceState,
): readonly ValueOrigin[] => {
  const [key, ...rest] = path;
  const origins: ValueOrigin[] = [];
  for (const property of object.properties.toReversed()) {
    if (property.type === AST_NODE_TYPES.SpreadElement) {
      origins.push(...traceNode(property.argument, path, state));
    } else if (key !== null && readResolvedPropertyKeyName(property, state.sourceCode) === key) {
      return [...origins, ...traceNode(property.value, rest, state)];
    }
  }
  return origins;
};

const traceBinding = (
  target: TSESTree.Node,
  path: ValueOrigin['path'],
  state: TraceState,
): readonly ValueOrigin[] => {
  const { parent } = target;
  switch (parent?.type) {
    case AST_NODE_TYPES.AssignmentPattern:
      return [...traceNode(parent.right, path, state), ...traceBinding(parent, path, state)];
    case AST_NODE_TYPES.Property: {
      const key = readResolvedPropertyKeyName(parent, state.sourceCode);
      return traceBinding(parent.parent, [key, ...path], state);
    }
    case AST_NODE_TYPES.RestElement:
      return parent.parent.type === AST_NODE_TYPES.ObjectPattern
        ? traceBinding(parent.parent, path, state)
        : [];
    case AST_NODE_TYPES.ArrayPattern:
      return traceBinding(parent, [null, ...path], state);
    case AST_NODE_TYPES.VariableDeclarator:
      return parent.init === null ? [] : traceNode(parent.init, path, state);
    case AST_NODE_TYPES.AssignmentExpression:
      return TRACED_ASSIGNMENT_OPERATORS.has(parent.operator)
        ? traceNode(parent.right, path, state)
        : [];
    case AST_NODE_TYPES.ArrowFunctionExpression:
    case AST_NODE_TYPES.FunctionExpression:
    case AST_NODE_TYPES.FunctionDeclaration:
      return [{ node: target, path }];
    default:
      return [];
  }
};

const traceDefinition = (
  definition: TSESLint.Scope.Definition,
  path: ValueOrigin['path'],
  state: TraceState,
): readonly ValueOrigin[] => {
  if (definition.type === TSESLint.Scope.DefinitionType.ImportBinding) {
    return [{ node: definition.node, path }];
  }
  const isTraceable =
    definition.type === TSESLint.Scope.DefinitionType.Parameter ||
    (definition.type === TSESLint.Scope.DefinitionType.Variable &&
      (state.mutable || definition.parent.kind === 'const'));
  return isTraceable ? traceBinding(definition.name, path, state) : [];
};

const traceVariable = (
  identifier: TSESTree.Identifier,
  path: ValueOrigin['path'],
  state: TraceState,
): readonly ValueOrigin[] => {
  const variable = ASTUtils.findVariable(state.sourceCode.getScope(identifier), identifier);
  if (
    variable === null ||
    state.visited.has(variable) ||
    state.visited.size >= MAX_TRACED_VARIABLES
  ) {
    return [];
  }
  const next: TraceState = { ...state, visited: new Set([...state.visited, variable]) };
  const reassignments = state.mutable
    ? variable.references.filter((reference) => reference.isWrite() && reference.init !== true)
    : [];
  return [
    ...variable.defs.flatMap((definition) => traceDefinition(definition, path, next)),
    ...reassignments.flatMap((reference) => traceBinding(reference.identifier, path, next)),
  ];
};

const traceValue = (
  value: TSESTree.Node,
  path: ValueOrigin['path'],
  state: TraceState,
): readonly ValueOrigin[] => {
  if (value.type === AST_NODE_TYPES.MemberExpression) {
    return traceNode(
      value.object,
      [readResolvedMemberName(value, state.sourceCode), ...path],
      state,
    );
  }
  const origin: ValueOrigin = { node: value, path };
  if (value.type === AST_NODE_TYPES.Identifier) {
    return [origin, ...traceVariable(value, path, state)];
  }
  if (value.type === AST_NODE_TYPES.ObjectExpression && path.length > 0) {
    return [origin, ...traceObjectLiteral(value, path, state)];
  }
  if (value.type === AST_NODE_TYPES.CallExpression && path.length === 0) {
    const { kind, callee } = readInvocation(value);
    return kind === 'bind' ? [origin, ...traceNode(callee, path, state)] : [origin];
  }
  return [origin];
};

const traceNode = (
  node: TSESTree.Node,
  path: ValueOrigin['path'],
  state: TraceState,
): readonly ValueOrigin[] =>
  listPossibleValues(node, { awaited: true }).flatMap((value) => traceValue(value, path, state));

const newTraceState = (
  sourceCode: TraceState['sourceCode'],
  options: TraceOptions,
): TraceState => ({ sourceCode, mutable: options.mutable === true, visited: new Set() });

export const traceOrigins = (
  node: TSESTree.Node,
  sourceCode: TraceState['sourceCode'],
  options: TraceOptions = {},
): readonly ValueOrigin[] => traceNode(node, [], newTraceState(sourceCode, options));

export const traceBindingTarget = (
  target: TSESTree.Node,
  sourceCode: TraceState['sourceCode'],
  options: TraceOptions = {},
): readonly ValueOrigin[] => traceBinding(target, [], newTraceState(sourceCode, options));

export const readStaticStringValue = (
  node: TSESTree.Node,
  sourceCode: TraceState['sourceCode'],
): string | null => {
  const values = traceOrigins(node, sourceCode)
    .filter(({ path }) => path.length === 0)
    .map((origin) => readStaticString(origin.node))
    .filter((value) => value !== null);
  const [value] = values;
  return values.length === 1 && value !== undefined ? value : null;
};

const readDynamicModuleSource = (node: TSESTree.Node): string | null => {
  if (node.type === AST_NODE_TYPES.ImportExpression) {
    return readStaticString(node.source);
  }
  return node.type === AST_NODE_TYPES.CallExpression &&
    node.callee.type === AST_NODE_TYPES.Identifier &&
    node.callee.name === 'require'
    ? readStaticString(node.arguments[0])
    : null;
};

const readNamespaceExport = (
  source: string | null,
  path: ValueOrigin['path'],
): ModuleExport | null => {
  const [name, ...rest] = path;
  return source === null || name === undefined || name === null
    ? null
    : { source, name, path: rest };
};

export const readModuleExport = ({ node, path }: ValueOrigin): ModuleExport | null => {
  if (
    node.type !== AST_NODE_TYPES.ImportSpecifier &&
    node.type !== AST_NODE_TYPES.ImportDefaultSpecifier &&
    node.type !== AST_NODE_TYPES.ImportNamespaceSpecifier
  ) {
    return readNamespaceExport(readDynamicModuleSource(node), path);
  }
  const declaration = node.parent;
  if (declaration.type !== AST_NODE_TYPES.ImportDeclaration || declaration.importKind === 'type') {
    return null;
  }
  const source = declaration.source.value;
  if (node.type === AST_NODE_TYPES.ImportNamespaceSpecifier) {
    return readNamespaceExport(source, path);
  }
  if (node.type === AST_NODE_TYPES.ImportDefaultSpecifier) {
    return { source, name: 'default', path };
  }
  return node.importKind === 'type' ? null : { source, name: readImportedName(node), path };
};

export const isModuleExportReference = (
  node: TSESTree.Node | null | undefined,
  sourceCode: TraceState['sourceCode'],
  matchesModule: (source: string) => boolean,
  exportName: string,
): boolean =>
  !!node &&
  traceOrigins(node, sourceCode, { mutable: true }).some((origin) => {
    const moduleExport = readModuleExport(origin);
    return (
      moduleExport !== null &&
      moduleExport.path.length === 0 &&
      moduleExport.name === exportName &&
      matchesModule(moduleExport.source)
    );
  });
