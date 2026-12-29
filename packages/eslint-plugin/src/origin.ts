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
  CalleeTarget,
  FirstArgumentCall,
  ModuleExport,
  ModulePath,
  TraceOptions,
  TraceState,
  TraceStep,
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
): readonly TraceStep[] => {
  const [key, ...rest] = path;
  const origins: TraceStep[] = [];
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
): readonly TraceStep[] => {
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
      return [{ node: target, path, state, isTerminal: true }];
    default:
      return [];
  }
};

const traceDefinition = (
  definition: TSESLint.Scope.Definition,
  path: ValueOrigin['path'],
  state: TraceState,
): readonly TraceStep[] => {
  if (definition.type === TSESLint.Scope.DefinitionType.ImportBinding) {
    return [{ node: definition.node, path, state, isTerminal: true }];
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
): readonly TraceStep[] => {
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

const readBinding = ({ node, path }: ValueOrigin): Invocation | null => {
  if (path.length > 0 || node.type !== AST_NODE_TYPES.CallExpression) {
    return null;
  }
  const invocation = readInvocation(node);
  return invocation.kind === 'bind' ? invocation : null;
};

const traceInnerValue = (
  value: TSESTree.Node,
  path: ValueOrigin['path'],
  state: TraceState,
): readonly TraceStep[] => {
  if (value.type === AST_NODE_TYPES.Identifier) {
    return traceVariable(value, path, state);
  }
  if (value.type === AST_NODE_TYPES.ObjectExpression && path.length > 0) {
    return traceObjectLiteral(value, path, state);
  }
  const binding = state.binding === 'enter' ? readBinding({ node: value, path }) : null;
  return binding === null ? [] : traceNode(binding.callee, path, state);
};

const traceValue = (
  value: TSESTree.Node,
  path: ValueOrigin['path'],
  state: TraceState,
): readonly TraceStep[] => {
  if (value.type === AST_NODE_TYPES.MemberExpression) {
    return traceNode(value.object, [resolveMemberName(value, state), ...path], state);
  }
  const inner = traceInnerValue(value, path, state);
  return [{ node: value, path, state, isTerminal: inner.length === 0 }, ...inner];
};

const traceNode = (
  node: TSESTree.Node,
  path: ValueOrigin['path'],
  state: TraceState,
): readonly TraceStep[] =>
  listPossibleValues(node, { awaited: true }).flatMap((value) =>
    traceValue(
      value,
      path,
      path.length === 0 ? { ...state, trail: [...state.trail, value] } : state,
    ),
  );

const newTraceState = (
  sourceCode: TraceState['sourceCode'],
  options: TraceOptions,
): TraceState => ({
  sourceCode,
  mutable: options.mutable === true,
  visited: new Set(),
  binding: 'enter',
  trail: [],
});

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

const listCalleeTargets = (callee: TSESTree.Node, state: TraceState): readonly CalleeTarget[] => {
  const traced = traceNode(callee, [], { ...state, binding: 'stop', trail: [callee] }).map(
    (origin) => ({ origin, binding: readBinding(origin) }),
  );
  const boundNodes = new Set(
    traced.flatMap(({ origin, binding }) => (binding === null ? [] : origin.state.trail)),
  );
  const listed = new Set<TSESTree.Node>();
  return traced.flatMap(({ origin, binding }): readonly CalleeTarget[] => {
    if (binding !== null) {
      return [{ kind: 'bind', binding, state: origin.state }];
    }
    const { trail } = origin.state;
    const unbound = trail.find((node) => !boundNodes.has(node));
    const target = unbound ?? trail.at(-1) ?? callee;
    if (!origin.isTerminal || listed.has(target)) {
      return [];
    }
    listed.add(target);
    return [{ kind: unbound === undefined ? 'mixed' : 'unbound', callee: target }];
  });
};

const joinArguments = (
  leading: Invocation['arguments'],
  trailing: Invocation['arguments'],
): Invocation['arguments'] =>
  leading === null || trailing === null ? null : [...leading, ...trailing];

const hasUntracedBinding = (target: CalleeTarget, state: TraceState): boolean =>
  target.kind === 'unbound' &&
  state.visited.size > 0 &&
  traceNode(target.callee, [], { ...state, visited: new Set() }).some(
    (origin) => readBinding(origin) !== null,
  );

const expandInvocation = (invocation: Invocation, state: TraceState): readonly Invocation[] =>
  listCalleeTargets(invocation.callee, state).flatMap((target) =>
    target.kind === 'bind'
      ? expandInvocation(
          {
            ...target.binding,
            kind: invocation.kind === 'bind' ? 'bind' : 'bound',
            arguments: joinArguments(target.binding.arguments, invocation.arguments),
          },
          target.state,
        )
      : [
          {
            ...invocation,
            callee: target.callee,
            arguments: hasUntracedBinding(target, state) ? null : invocation.arguments,
          },
        ],
  );

export const listPossibleInvocations = (
  call: TSESTree.CallExpression,
  sourceCode: TraceState['sourceCode'],
  options: TraceOptions = {},
): readonly Invocation[] =>
  expandInvocation(readInvocation(call), newTraceState(sourceCode, options));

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

const isAmbientDefinition = ({ node, parent }: TSESLint.Scope.Definition): boolean =>
  (node.type === AST_NODE_TYPES.TSDeclareFunction && node.declare) ||
  (parent?.type === AST_NODE_TYPES.VariableDeclaration && parent.declare);

const findValueDefinitions = (
  scope: TSESLint.Scope.Scope | null,
  name: string,
): readonly TSESLint.Scope.Definition[] => {
  if (scope === null) {
    return [];
  }
  const definitions = (scope.set.get(name)?.defs ?? []).filter(
    (definition) =>
      definition.type !== TSESLint.Scope.DefinitionType.Type &&
      !isTypeOnlyImport(definition.node) &&
      !isAmbientDefinition(definition),
  );
  return definitions.length > 0 ? definitions : findValueDefinitions(scope.upper, name);
};

const readDynamicModuleSource = (
  node: TSESTree.Node,
  sourceCode?: TraceState['sourceCode'],
): string | null => {
  if (node.type === AST_NODE_TYPES.ImportExpression) {
    return readStaticString(unwrapExpression(node.source));
  }
  if (node.type !== AST_NODE_TYPES.CallExpression) {
    return null;
  }
  const { kind, callee, arguments: args } = readInvocation(node);
  const target = unwrapExpression(callee);
  return kind !== 'bind' &&
    target.type === AST_NODE_TYPES.Identifier &&
    target.name === 'require' &&
    (sourceCode === undefined ||
      findValueDefinitions(sourceCode.getScope(target), target.name).length === 0)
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

const readOriginExport = (
  { node, path }: ValueOrigin,
  sourceCode?: TraceState['sourceCode'],
): ModuleExport | null => {
  if (
    node.type !== AST_NODE_TYPES.ImportSpecifier &&
    node.type !== AST_NODE_TYPES.ImportDefaultSpecifier &&
    node.type !== AST_NODE_TYPES.ImportNamespaceSpecifier
  ) {
    return readNamespaceExport(readDynamicModuleSource(node, sourceCode), path);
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

export const readModuleExport = (origin: ValueOrigin): ModuleExport | null =>
  readOriginExport(origin);

export const isModuleExportReference = (
  node: TSESTree.Node | null | undefined,
  sourceCode: TraceState['sourceCode'],
  matchesModule: (source: string) => boolean,
  exportName: string,
): boolean =>
  !!node &&
  traceOrigins(node, sourceCode, { mutable: true }).some((origin) => {
    const moduleExport = readOriginExport(origin, sourceCode);
    return (
      moduleExport !== null &&
      moduleExport.path.length === 0 &&
      moduleExport.name === exportName &&
      matchesModule(moduleExport.source)
    );
  });

export const isSamePath = (path: ValueOrigin['path'], expected: readonly string[]): boolean =>
  path.length === expected.length && path.every((name, index) => name === expected[index]);

const newModulePath = (source: string, path: ValueOrigin['path']): ModulePath => ({
  source,
  path: path[0] === 'default' ? path.slice(1) : path,
});

const readImportPath = (node: TSESTree.Node, path: ValueOrigin['path']): ModulePath | null => {
  if (node.parent?.type !== AST_NODE_TYPES.ImportDeclaration) {
    return null;
  }
  const source = node.parent.source.value;
  return node.type === AST_NODE_TYPES.ImportSpecifier
    ? newModulePath(source, [readImportedName(node), ...path])
    : newModulePath(source, path);
};

const isTypeOnlyImport = (node: TSESTree.Node): boolean =>
  (node.type === AST_NODE_TYPES.ImportSpecifier && node.importKind === 'type') ||
  (node.parent?.type === AST_NODE_TYPES.ImportDeclaration && node.parent.importKind === 'type');

const readModulePath = (
  { node, path }: ValueOrigin,
  sourceCode: TraceState['sourceCode'],
): ModulePath | null => {
  const dynamicSource = readDynamicModuleSource(node, sourceCode);
  if (dynamicSource !== null) {
    return newModulePath(dynamicSource, path);
  }
  return isTypeOnlyImport(node) ? null : readImportPath(node, path);
};

export const isModuleReference = (
  node: TSESTree.Node,
  sourceCode: TraceState['sourceCode'],
  matchesModule: (source: string) => boolean,
  path: readonly string[],
  options: TraceOptions = {},
): boolean =>
  traceOrigins(node, sourceCode, options).some((origin) => {
    const modulePath = readModulePath(origin, sourceCode);
    return (
      modulePath !== null && matchesModule(modulePath.source) && isSamePath(modulePath.path, path)
    );
  });

const VALUE_ONLY_DEFINITION_TYPES: ReadonlySet<TSESLint.Scope.Definition['type']> = new Set([
  TSESLint.Scope.DefinitionType.Variable,
  TSESLint.Scope.DefinitionType.Parameter,
  TSESLint.Scope.DefinitionType.FunctionName,
  TSESLint.Scope.DefinitionType.CatchClause,
  TSESLint.Scope.DefinitionType.ImplicitGlobalVariable,
]);

const findTypeDefinitions = (
  scope: TSESLint.Scope.Scope | null,
  name: string,
): readonly TSESLint.Scope.Definition[] => {
  if (scope === null) {
    return [];
  }
  const definitions = (scope.set.get(name)?.defs ?? []).filter(
    ({ type }) => !VALUE_ONLY_DEFINITION_TYPES.has(type),
  );
  return definitions.length > 0 ? definitions : findTypeDefinitions(scope.upper, name);
};

export const readTypeModulePath = (
  typeName: TSESTree.EntityName,
  sourceCode: TraceState['sourceCode'],
  path: ValueOrigin['path'] = [],
): ModulePath | null => {
  if (typeName.type === AST_NODE_TYPES.TSQualifiedName) {
    return readTypeModulePath(typeName.left, sourceCode, [typeName.right.name, ...path]);
  }
  if (typeName.type !== AST_NODE_TYPES.Identifier) {
    return null;
  }
  const definitions = findTypeDefinitions(sourceCode.getScope(typeName), typeName.name);
  const [definition] = definitions;
  return definition === undefined || definitions.length > 1
    ? null
    : readImportPath(definition.node, path);
};
