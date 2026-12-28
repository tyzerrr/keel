import { AST_NODE_TYPES, ASTUtils, TSESLint, type TSESTree } from '@typescript-eslint/utils';
import {
  readImportedName,
  readMemberPropertyName,
  readPropertyKeyName,
  readStaticString,
} from './ast.ts';
import { listPossibleValues, unwrapExpression } from './expression.ts';
import { isImmediatelyInvoked, readInvocation } from './invocation.ts';
import type { Invocation } from './invocation.type.ts';
import type {
  FirstArgumentCall,
  ModuleExport,
  TraceOptions,
  TraceState,
  ValueOrigin,
} from './origin.type.ts';

const MAX_TRACED_VARIABLES = 8;

const TRACED_ASSIGNMENT_OPERATORS: ReadonlySet<string> = new Set(['=', '??=', '||=', '&&=']);

const resolveMemberName = (member: TSESTree.MemberExpression, state: TraceState): string | null =>
  readMemberPropertyName(member) ??
  (member.computed ? resolveStaticString(member.property, [], state) : null);

const resolvePropertyKeyName = (property: TSESTree.Property, state: TraceState): string | null =>
  readPropertyKeyName(property) ??
  (property.computed ? resolveStaticString(property.key, [], state) : null);

const visitVariable = (
  identifier: TSESTree.Identifier,
  state: TraceState,
): { readonly variable: TSESLint.Scope.Variable; readonly next: TraceState } | null => {
  const variable = ASTUtils.findVariable(state.sourceCode.getScope(identifier), identifier);
  return variable === null ||
    state.visited.has(variable) ||
    state.visited.size >= MAX_TRACED_VARIABLES
    ? null
    : { variable, next: { ...state, visited: new Set([...state.visited, variable]) } };
};

const resolveObjectPropertyString = (
  object: TSESTree.ObjectExpression,
  path: ValueOrigin['path'],
  state: TraceState,
): string | null => {
  const [key, ...rest] = path;
  for (const property of object.properties.toReversed()) {
    const propertyKey =
      property.type === AST_NODE_TYPES.SpreadElement
        ? null
        : resolvePropertyKeyName(property, state);
    if (property.type === AST_NODE_TYPES.SpreadElement || propertyKey === null) {
      return null;
    }
    if (propertyKey === key) {
      return resolveStaticString(property.value, rest, state);
    }
  }
  return null;
};

const resolveBindingString = (
  target: TSESTree.Node,
  path: ValueOrigin['path'],
  state: TraceState,
): string | null => {
  const { parent } = target;
  if (parent?.type === AST_NODE_TYPES.Property) {
    return resolveBindingString(
      parent.parent,
      [resolvePropertyKeyName(parent, state), ...path],
      state,
    );
  }
  return parent?.type === AST_NODE_TYPES.VariableDeclarator && parent.init !== null
    ? resolveStaticString(parent.init, path, state)
    : null;
};

const resolveVariableString = (
  identifier: TSESTree.Identifier,
  path: ValueOrigin['path'],
  state: TraceState,
): string | null => {
  const visit = visitVariable(identifier, state);
  const definition = visit?.variable.defs.length === 1 ? visit.variable.defs[0] : undefined;
  return visit !== null &&
    definition?.type === TSESLint.Scope.DefinitionType.Variable &&
    definition.parent.kind === 'const'
    ? resolveBindingString(definition.name, path, visit.next)
    : null;
};

const resolveStaticString = (
  node: TSESTree.Node,
  path: ValueOrigin['path'],
  state: TraceState,
): string | null => {
  const value = unwrapExpression(node);
  if (value.type === AST_NODE_TYPES.MemberExpression) {
    return resolveStaticString(value.object, [resolveMemberName(value, state), ...path], state);
  }
  if (value.type === AST_NODE_TYPES.Identifier) {
    return resolveVariableString(value, path, state);
  }
  if (path.length === 0) {
    return readStaticString(value);
  }
  return value.type === AST_NODE_TYPES.ObjectExpression
    ? resolveObjectPropertyString(value, path, state)
    : null;
};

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
    } else if (key !== null && resolvePropertyKeyName(property, state) === key) {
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
      const key = resolvePropertyKeyName(parent, state);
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
  const visit = visitVariable(identifier, state);
  if (visit === null) {
    return [];
  }
  const { variable, next } = visit;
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
    return traceNode(value.object, [resolveMemberName(value, state), ...path], state);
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
): string | null => resolveStaticString(node, [], newTraceState(sourceCode, {}));

export const readResolvedMemberName = (
  member: TSESTree.MemberExpression,
  sourceCode: TraceState['sourceCode'],
): string | null => resolveMemberName(member, newTraceState(sourceCode, {}));

export const readResolvedPropertyKeyName = (
  property: TSESTree.Property,
  sourceCode: TraceState['sourceCode'],
): string | null => resolvePropertyKeyName(property, newTraceState(sourceCode, {}));

export const isMethodReference = (
  node: TSESTree.Node,
  sourceCode: TraceState['sourceCode'],
  methodName: string,
): boolean =>
  traceOrigins(node, sourceCode, { mutable: true }).some(({ path }) => path.at(-1) === methodName);

const listBindings = (
  callee: TSESTree.Node,
  sourceCode: TraceState['sourceCode'],
  options: TraceOptions,
): readonly Invocation[] =>
  traceOrigins(callee, sourceCode, options).flatMap(({ node, path }) => {
    const invocation =
      path.length === 0 && node.type === AST_NODE_TYPES.CallExpression
        ? readInvocation(node)
        : null;
    return invocation?.kind === 'bind' ? [invocation] : [];
  });

export const listPossibleInvocations = (
  call: TSESTree.CallExpression,
  sourceCode: TraceState['sourceCode'],
  options: TraceOptions = {},
): readonly Invocation[] => {
  const invocation = readInvocation(call);
  const bindings =
    invocation.kind === 'bind' ? [] : listBindings(invocation.callee, sourceCode, options);
  if (bindings.length === 0) {
    return [invocation];
  }
  return bindings.map((binding) => {
    const isRebound = listBindings(binding.callee, sourceCode, options).length > 0;
    return {
      ...binding,
      kind: 'bound',
      arguments:
        isRebound || binding.arguments === null || invocation.arguments === null
          ? null
          : [...binding.arguments, ...invocation.arguments],
    };
  });
};

export const listFirstArgumentCalls = (
  call: TSESTree.CallExpression,
  sourceCode: TraceState['sourceCode'],
  options: TraceOptions = {},
): readonly FirstArgumentCall[] => {
  const { kind, arguments: supplied } = readInvocation(call);
  if (supplied === null || (kind === 'bind' && isImmediatelyInvoked(call))) {
    return [];
  }
  return listPossibleInvocations(call, sourceCode, options).flatMap(
    ({ callee, thisArgument, arguments: args }) => {
      const firstArgument = args?.[0];
      return firstArgument !== undefined && supplied.includes(firstArgument)
        ? [{ callee, thisArgument, firstArgument }]
        : [];
    },
  );
};

export const reachesOrigin = (
  origins: readonly ValueOrigin[],
  matches: (origin: ValueOrigin) => boolean,
  expand: (node: ValueOrigin['node']) => readonly ValueOrigin[],
  expanded: ReadonlySet<ValueOrigin['node']> = new Set(),
): boolean => {
  if (origins.some(matches)) {
    return true;
  }
  const pending = new Set(
    origins
      .filter(({ node, path }) => path.length === 0 && !expanded.has(node))
      .map(({ node }) => node),
  );
  return (
    pending.size > 0 &&
    reachesOrigin([...pending].flatMap(expand), matches, expand, new Set([...expanded, ...pending]))
  );
};

const readDynamicModuleSource = (node: TSESTree.Node): string | null => {
  if (node.type === AST_NODE_TYPES.ImportExpression) {
    return readStaticString(unwrapExpression(node.source));
  }
  if (node.type !== AST_NODE_TYPES.CallExpression) {
    return null;
  }
  const { kind, callee, arguments: args } = readInvocation(node);
  const target = unwrapExpression(callee);
  return kind !== 'bind' && target.type === AST_NODE_TYPES.Identifier && target.name === 'require'
    ? readStaticString(unwrapExpression(args?.[0]))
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
