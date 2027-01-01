import { AST_NODE_TYPES, ASTUtils, TSESLint, type TSESTree } from '@typescript-eslint/utils';
import {
  isDeclarationName,
  readImportedName,
  readMemberPropertyName,
  readPropertyKeyName,
  readStaticString,
} from './ast.ts';
import { listPossibleValues, unwrapExpression } from './expression.ts';
import { isImmediatelyInvoked, readInvocation } from './invocation.ts';
import type { Invocation } from './invocation.type.ts';
import {
  findHeldVariable,
  isGlobalName,
  isElementKey,
  isTracedAssignment,
  listContainerSources,
  listObjectUses,
  listReturnedArguments,
  serializeTracePath,
} from './object-use.ts';
import {
  type AliasUse,
  CALL_KEY,
  type HeldVariable,
  type KeyReader,
  type ObjectUse,
  type TraceOrigin,
  type UseCache,
} from './object-use.type.ts';
import type {
  CalleeSplit,
  CalleeState,
  CalleeStep,
  CalleeTarget,
  FirstArgumentCall,
  HiddenValue,
  KeyState,
  ModuleExport,
  ModulePath,
  TraceOptions,
  TraceState,
  TraceSource,
  TraceSources,
  ValueOrigin,
  VariablePath,
} from './origin.type.ts';

const MAX_TRACED_VARIABLES = 8;

const MAX_HIDDEN_PATH_GROWTH = 2;

const MAX_REVISITED_PATHS = 64;

const MAX_HIDDEN_REVISITS = 16;

const MAX_HIDDEN_VALUES = 10_000;

const MAX_TRACED_BRANCHES = 1024;

const MAX_ALIASES = 1000;

const MAX_ALIAS_PATH_GROWTH = 16;

const resolveMemberName = (member: TSESTree.MemberExpression, state: KeyState): string | null =>
  readMemberPropertyName(member) ??
  (member.computed ? resolveStaticString(member.property, [], state) : null);

const resolvePropertyKeyName = (property: TSESTree.Property, state: KeyState): string | null =>
  readPropertyKeyName(property) ??
  (property.computed ? resolveStaticString(property.key, [], state) : null);

const resolveObjectPropertyString = (
  object: TSESTree.ObjectExpression,
  path: ValueOrigin['path'],
  state: KeyState,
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
  state: KeyState,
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
  { sourceCode, resolving }: KeyState,
): string | null => {
  const variable = ASTUtils.findVariable(sourceCode.getScope(identifier), identifier);
  if (variable === null || resolving.has(variable) || resolving.size >= MAX_TRACED_VARIABLES) {
    return null;
  }
  const definition = variable.defs.length === 1 ? variable.defs[0] : undefined;
  const rewrites = listVariableUses(
    { variable, path },
    { sourceCode, readMemberName: readMemberPropertyName, readPropertyKey: readPropertyKeyName },
    writtenUses,
  );
  return rewrites.length === 0 &&
    definition?.type === TSESLint.Scope.DefinitionType.Variable &&
    definition.parent.kind === 'const'
    ? resolveBindingString(definition.name, path, {
        sourceCode,
        resolving: new Set([...resolving, variable]),
      })
    : null;
};

const resolveStaticString = (
  node: TSESTree.Node,
  path: ValueOrigin['path'],
  state: KeyState,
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

const newKeyState = (sourceCode: KeyState['sourceCode']): KeyState => ({
  sourceCode,
  resolving: new Set(),
});

export const readStaticStringValue = (
  node: TSESTree.Node,
  sourceCode: KeyState['sourceCode'],
): string | null => resolveStaticString(node, [], newKeyState(sourceCode));

export const readResolvedMemberName = (
  member: TSESTree.MemberExpression,
  sourceCode: KeyState['sourceCode'],
): string | null => resolveMemberName(member, newKeyState(sourceCode));

export const readResolvedPropertyKeyName = (
  property: TSESTree.Property,
  sourceCode: KeyState['sourceCode'],
): string | null => resolvePropertyKeyName(property, newKeyState(sourceCode));

const newSources = (sources: readonly TraceSource[], absent: TraceSource): TraceSources => {
  const [first, ...rest] = sources;
  return first === undefined ? [absent] : [first, ...rest];
};

const readPropertySource = (
  property: TSESTree.Property,
  path: TraceOrigin['path'],
  scope: TraceState,
): TraceSource => {
  const rest = path.slice(1);
  if (property.kind === 'get') {
    return scope.view === 'hidden'
      ? { kind: 'value', node: property.value, path: [CALL_KEY, ...rest] }
      : { kind: 'cut', node: property.parent, path };
  }
  return property.kind === 'set'
    ? { kind: 'none' }
    : { kind: 'value', node: property.value, path: rest };
};

const isPrototypeSetter = (property: TSESTree.Property, key: string | null): boolean =>
  key === '__proto__' &&
  !property.computed &&
  !property.shorthand &&
  !property.method &&
  property.kind === 'init';

const listPrototypeSources = (
  { value }: TSESTree.Property,
  path: TraceOrigin['path'],
): readonly TraceSource[] => {
  const [key, ...rest] = path;
  if (key === '__proto__') {
    return [{ kind: 'value', node: value, path: rest }];
  }
  const inherited: TraceSource = { kind: 'value', node: value, path };
  return key === null ? [{ kind: 'value', node: value, path: rest }, inherited] : [inherited];
};

const listObjectSources = (
  object: TSESTree.ObjectExpression,
  path: TraceOrigin['path'],
  scope: TraceState,
): TraceSources => {
  const [key] = path;
  const sources: TraceSource[] = [];
  const setters: TSESTree.Property[] = [];
  for (const property of object.properties.toReversed()) {
    if (property.type === AST_NODE_TYPES.SpreadElement) {
      sources.push({ kind: 'value', node: property.argument, path });
      continue;
    }
    const propertyKey = readResolvedPropertyKeyName(property, scope.sourceCode);
    if (isPrototypeSetter(property, propertyKey)) {
      sources.push(...listPrototypeSources(property, path));
    } else if (propertyKey === null || key === null) {
      sources.push(readPropertySource(property, path, scope));
    } else if (propertyKey === key && property.kind === 'set') {
      setters.push(property);
    } else if (propertyKey === key) {
      const isReplaced = setters.length > 0 && property.kind === 'init';
      const match: TraceSource = isReplaced
        ? { kind: 'none' }
        : readPropertySource(property, path, scope);
      return newSources([...sources, match], match);
    }
  }
  const isInherited = key !== null && key !== undefined && Object.hasOwn(Object.prototype, key);
  return newSources(sources, isInherited ? { kind: 'end', node: object, path } : { kind: 'none' });
};

const listArraySources = (
  array: TSESTree.ArrayExpression,
  path: TraceOrigin['path'],
): TraceSources => {
  const [index, ...rest] = path;
  const isElement = isElementKey(index);
  const sources = array.elements.flatMap((element): readonly TraceSource[] => {
    if (element === null) {
      return [];
    }
    return element.type === AST_NODE_TYPES.SpreadElement
      ? [{ kind: 'value', node: element.argument, path }]
      : [{ kind: 'value', node: element, path: rest }];
  });
  return newSources(isElement ? sources : [], { kind: 'end', node: array, path });
};

const listDeclaratorSources = (
  declarator: TSESTree.VariableDeclarator,
  path: TraceOrigin['path'],
): TraceSources => {
  if (declarator.init !== null) {
    return [{ kind: 'value', node: declarator.init, path }];
  }
  const declaration = declarator.parent;
  const loop = declaration.parent;
  if (loop.type === AST_NODE_TYPES.ForOfStatement && loop.left === declaration) {
    return [{ kind: 'value', node: loop.right, path: [null, ...path] }];
  }
  const isGivenElsewhere =
    declaration.declare ||
    (loop.type === AST_NODE_TYPES.ForInStatement && loop.left === declaration);
  return [isGivenElsewhere ? { kind: 'end', node: declarator.id, path } : { kind: 'none' }];
};

const listMethodBindings = (
  property: TSESTree.Property,
  path: TraceOrigin['path'],
  scope: TraceState,
): readonly TraceSource[] => {
  if (path[0] !== CALL_KEY) {
    return [];
  }
  return path.length === 1
    ? [{ kind: 'cut', node: property, path }]
    : [path.slice(1), path].flatMap((held) => listBindingSources(property.parent, held, scope));
};

const listBindingSources = (
  target: TSESTree.Node,
  path: TraceOrigin['path'],
  scope: TraceState,
): TraceSources => {
  const { parent } = target;
  switch (parent?.type) {
    case AST_NODE_TYPES.AssignmentPattern:
      return [
        { kind: 'value', node: parent.right, path },
        ...listBindingSources(parent, path, scope),
      ];
    case AST_NODE_TYPES.Property: {
      const key = readResolvedPropertyKeyName(parent, scope.sourceCode);
      const isDynamic =
        key === null && parent.computed && parent.key.type !== AST_NODE_TYPES.Literal;
      return [
        ...listBindingSources(parent.parent, [key, ...path], scope),
        ...(isDynamic && scope.view === 'hidden' ? listMethodBindings(parent, path, scope) : []),
      ];
    }
    case AST_NODE_TYPES.RestElement:
      if (parent.parent.type === AST_NODE_TYPES.ArrayPattern) {
        const shifted = isElementKey(path[0]) ? [null, ...path.slice(1)] : path;
        return listBindingSources(parent.parent, shifted, scope);
      }
      return parent.parent.type === AST_NODE_TYPES.ObjectPattern
        ? listBindingSources(parent.parent, path, scope)
        : listBindingSources(parent, path, scope);
    case AST_NODE_TYPES.ArrayPattern:
      return listBindingSources(parent, [null, ...path], scope);
    case AST_NODE_TYPES.VariableDeclarator:
      return listDeclaratorSources(parent, path);
    case AST_NODE_TYPES.ForOfStatement:
      return [{ kind: 'value', node: parent.right, path: [null, ...path] }];
    case AST_NODE_TYPES.AssignmentExpression:
      return [
        isTracedAssignment(parent)
          ? { kind: 'value', node: parent.right, path }
          : { kind: 'end', node: target, path },
      ];
    case AST_NODE_TYPES.ArrowFunctionExpression:
    case AST_NODE_TYPES.FunctionExpression:
    case AST_NODE_TYPES.FunctionDeclaration:
    case AST_NODE_TYPES.TSParameterProperty:
    case AST_NODE_TYPES.CatchClause:
    case AST_NODE_TYPES.ForInStatement:
    case AST_NODE_TYPES.UpdateExpression:
      return [{ kind: 'end', node: target, path }];
    default:
      return [{ kind: 'cut', node: target, path }];
  }
};

const isLetVariable = (definition: TSESLint.Scope.Definition): boolean =>
  definition.type === TSESLint.Scope.DefinitionType.Variable && definition.parent.kind !== 'const';

const listDefinitionSources = (
  definition: TSESLint.Scope.Definition,
  path: TraceOrigin['path'],
  scope: TraceState,
): TraceSources => {
  switch (definition.type) {
    case TSESLint.Scope.DefinitionType.Variable:
    case TSESLint.Scope.DefinitionType.Parameter:
    case TSESLint.Scope.DefinitionType.CatchClause:
      return listBindingSources(definition.name, path, scope);
    case TSESLint.Scope.DefinitionType.Type:
      return [{ kind: 'none' }];
    case TSESLint.Scope.DefinitionType.FunctionName:
    case TSESLint.Scope.DefinitionType.ClassName:
      return [{ kind: scope.view === 'hidden' ? 'value' : 'cut', node: definition.node, path }];
    default:
      return [{ kind: 'end', node: definition.node, path }];
  }
};

const newUseCache = (): UseCache => new WeakMap();

const writtenUses = newUseCache();

const resolvedUses = newUseCache();

const searchVariableUses = (
  { variable, path }: VariablePath,
  reader: KeyReader,
): readonly ObjectUse[] => {
  const uses: ObjectUse[] = [];
  const entered = newVisitLog();
  const isEntered = (alias: AliasUse): boolean =>
    alias.shared > 0 && entered.visit(alias.variable, alias.path, -alias.shared);
  const pending: AliasUse[] = [];
  const collect = (found: readonly ObjectUse[]): void => {
    for (const use of found) {
      if (use.kind !== 'alias') {
        uses.push(use);
      } else if (isEntered(use)) {
        pending.push(use);
      }
    }
  };
  collect([{ kind: 'alias', variable, path, shared: path.length, isContainer: false }]);
  for (const alias of pending) {
    if (pending.length > MAX_ALIASES || alias.path.length > path.length + MAX_ALIAS_PATH_GROWTH) {
      return [...uses, { kind: 'unknown', node: reader.sourceCode.ast }];
    }
    const holdsObject = alias.path.length <= path.length;
    for (const { identifier, isValueReference } of alias.variable.references) {
      const isDeclaration = isDeclarationName(identifier, alias.variable);
      const found =
        isValueReference && !isDeclaration ? listObjectUses(identifier, alias, reader) : [];
      collect(holdsObject ? found : found.filter(({ kind }) => kind !== 'escape'));
    }
    collect(alias.isContainer ? listContainerSources(alias, reader) : []);
  }
  return uses;
};

const listVariableUses = (
  { variable, path }: VariablePath,
  reader: KeyReader,
  cache: UseCache,
): readonly ObjectUse[] => {
  if (path.length === 0) {
    return [];
  }
  const cached = cache.get(variable) ?? new Map<string, readonly ObjectUse[]>();
  cache.set(variable, cached);
  const key = serializeTracePath(path);
  const uses = cached.get(key) ?? searchVariableUses({ variable, path }, reader);
  cached.set(key, uses);
  return uses;
};

const isObjectLiteral = ({ defs }: HeldVariable): boolean =>
  defs.some(
    ({ node }) =>
      node.type === AST_NODE_TYPES.VariableDeclarator &&
      node.init !== null &&
      listPossibleValues(node.init).some(({ type }) => type === AST_NODE_TYPES.ObjectExpression),
  );

const listUseSources = (
  use: ObjectUse,
  variable: HeldVariable,
  { node, path }: TraceOrigin,
  scope: TraceState,
): readonly TraceSource[] => {
  switch (use.kind) {
    case 'write':
      return listBindingSources(use.node, use.path, scope);
    case 'value':
      return [use];
    case 'unknown':
      return [{ kind: 'cut', node, path }];
    default:
      return scope.view !== 'values' && isObjectLiteral(variable)
        ? [{ kind: 'cut', node, path }]
        : [];
  }
};

const listVariableSources = (
  variable: HeldVariable,
  { node, path }: TraceOrigin,
  scope: TraceState,
): TraceSources => {
  const rebinds = variable.references.filter(
    (reference) => reference.isWrite() && reference.init !== true,
  );
  const followed = scope.mutable
    ? variable.defs
    : variable.defs.filter((definition) => !isLetVariable(definition));
  const isFollowed =
    scope.mutable || (rebinds.length === 0 && followed.length === variable.defs.length);
  const isDeclared = variable.defs.length > 0;
  return newSources(
    [
      ...(isDeclared ? [] : [{ kind: 'end' as const, node, path }]),
      ...followed.flatMap((definition) => listDefinitionSources(definition, path, scope)),
      ...(isFollowed
        ? rebinds.flatMap(({ identifier }) => listBindingSources(identifier, path, scope))
        : [{ kind: 'cut' as const, node, path }]),
      ...listVariableUses(
        { variable, path },
        {
          sourceCode: scope.sourceCode,
          readMemberName: (member) => readResolvedMemberName(member, scope.sourceCode),
          readPropertyKey: (property) => readResolvedPropertyKeyName(property, scope.sourceCode),
        },
        resolvedUses,
      ).flatMap((use) => listUseSources(use, variable, { node, path }, scope)),
    ],
    { kind: 'end', node, path },
  );
};

export const readCall = (
  call: TSESTree.CallExpression,
  sourceCode: TraceState['sourceCode'],
): Invocation => {
  const invocation = readInvocation(call);
  const callee = unwrapExpression(call.callee);
  const receiver =
    invocation.callee === call.arguments[0] && callee.type === AST_NODE_TYPES.MemberExpression
      ? unwrapExpression(callee.object)
      : null;
  return receiver?.type === AST_NODE_TYPES.Identifier && !isGlobalName(receiver, sourceCode)
    ? { kind: 'direct', callee: call.callee, thisArgument: null, arguments: call.arguments }
    : invocation;
};

const readBinding = ({ node, path }: TraceOrigin): Invocation | null => {
  if (path.length > 0 || node.type !== AST_NODE_TYPES.CallExpression) {
    return null;
  }
  const invocation = readInvocation(node);
  return invocation.kind === 'bind' ? invocation : null;
};

const listReturnedValues = (
  statement: TSESTree.Statement | null | undefined,
): readonly TSESTree.Node[] => {
  switch (statement?.type) {
    case AST_NODE_TYPES.ReturnStatement:
      return statement.argument === null ? [] : [statement.argument];
    case AST_NODE_TYPES.BlockStatement:
      return statement.body.flatMap(listReturnedValues);
    case AST_NODE_TYPES.IfStatement:
      return [statement.consequent, statement.alternate].flatMap(listReturnedValues);
    case AST_NODE_TYPES.SwitchStatement:
      return statement.cases.flatMap(({ consequent }) => consequent.flatMap(listReturnedValues));
    case AST_NODE_TYPES.TryStatement:
      return [statement.block, statement.handler?.body, statement.finalizer].flatMap(
        listReturnedValues,
      );
    case AST_NODE_TYPES.ForStatement:
    case AST_NODE_TYPES.ForInStatement:
    case AST_NODE_TYPES.ForOfStatement:
    case AST_NODE_TYPES.WhileStatement:
    case AST_NODE_TYPES.DoWhileStatement:
    case AST_NODE_TYPES.LabeledStatement:
      return listReturnedValues(statement.body);
    default:
      return [];
  }
};

const listFunctionResults = (
  fn: Extract<TSESTree.Node, { readonly body: unknown; readonly params: unknown }>,
): readonly TSESTree.Node[] => {
  if (!fn.body) {
    return [];
  }
  return fn.body.type === AST_NODE_TYPES.BlockStatement ? listReturnedValues(fn.body) : [fn.body];
};

const listClassSources = (
  { body, superClass }: TSESTree.ClassDeclaration | TSESTree.ClassExpression,
  path: TraceOrigin['path'],
): readonly TraceSource[] => {
  const rest = path.slice(1);
  const isConstructed = path[0] === CALL_KEY;
  const members = body.body.flatMap((member): readonly TraceSource[] => {
    if (
      (member.type !== AST_NODE_TYPES.PropertyDefinition &&
        member.type !== AST_NODE_TYPES.MethodDefinition) ||
      member.value === null
    ) {
      return [];
    }
    if (isConstructed) {
      return member.type === AST_NODE_TYPES.MethodDefinition && member.kind === 'constructor'
        ? [{ kind: 'value', node: member.value, path }]
        : [];
    }
    const isGetter = member.type === AST_NODE_TYPES.MethodDefinition && member.kind === 'get';
    return [{ kind: 'value', node: member.value, path: isGetter ? [CALL_KEY, ...rest] : rest }];
  });
  return superClass === null ? members : [...members, { kind: 'value', node: superClass, path }];
};

const listHiddenSources = (
  value: TSESTree.Node,
  path: TraceOrigin['path'],
  { sourceCode }: TraceState,
): readonly TraceSource[] => {
  switch (value.type) {
    case AST_NODE_TYPES.CallExpression: {
      const { kind, callee } = readCall(value, sourceCode);
      return [{ kind: 'value', node: callee, path: kind === 'bind' ? path : [CALL_KEY, ...path] }];
    }
    case AST_NODE_TYPES.NewExpression:
      return [
        { kind: 'value', node: value.callee, path },
        { kind: 'value', node: value.callee, path: [CALL_KEY, ...path] },
      ];
    case AST_NODE_TYPES.ArrowFunctionExpression:
    case AST_NODE_TYPES.FunctionExpression:
    case AST_NODE_TYPES.FunctionDeclaration:
      return path[0] === CALL_KEY
        ? listFunctionResults(value).map((node) => ({ kind: 'value', node, path: path.slice(1) }))
        : [];
    case AST_NODE_TYPES.ClassDeclaration:
    case AST_NODE_TYPES.ClassExpression:
      return path.length === 0 ? [] : listClassSources(value, path);
    default:
      return [];
  }
};

const listValueSources = (
  value: TSESTree.Node,
  path: TraceOrigin['path'],
  scope: TraceState,
): TraceSources => {
  if (value.type === AST_NODE_TYPES.MemberExpression) {
    const name = readResolvedMemberName(value, scope.sourceCode);
    return [{ kind: 'value', node: value.object, path: [name, ...path] }];
  }
  if (value.type === AST_NODE_TYPES.Identifier) {
    const variable = findHeldVariable(value, scope.sourceCode);
    return listVariableSources(variable, { node: value, path }, scope);
  }
  if (value.type === AST_NODE_TYPES.ObjectExpression && path.length > 0 && path[0] !== CALL_KEY) {
    return listObjectSources(value, path, scope);
  }
  if (value.type === AST_NODE_TYPES.ArrayExpression && path.length > 0) {
    return listArraySources(value, path);
  }
  const [returned, ...others] =
    value.type === AST_NODE_TYPES.CallExpression
      ? listReturnedArguments(value, path, scope.sourceCode)
      : [];
  if (returned !== undefined) {
    return [returned, ...others];
  }
  return scope.view === 'hidden'
    ? newSources(listHiddenSources(value, path, scope), { kind: 'end', node: value, path })
    : [{ kind: 'cut', node: value, path }];
};

const listSourceValues = ({ node, path }: TraceOrigin): readonly TraceOrigin[] =>
  listPossibleValues(node, { awaited: true }).map((value) => ({ node: value, path }));

const readIdentity = (
  node: TSESTree.Node,
  sourceCode: TraceState['sourceCode'],
): TSESTree.Node | HeldVariable =>
  node.type === AST_NODE_TYPES.Identifier ? findHeldVariable(node, sourceCode) : node;

const newVisitLog = () => {
  const visits = new Map<TSESTree.Node | HeldVariable, Map<string, number>>();
  return {
    isRunaway: (
      target: TSESTree.Node | HeldVariable,
      depth: number,
      limit = MAX_REVISITED_PATHS,
    ): boolean => {
      const depths = [...(visits.get(target)?.values() ?? [])];
      return depths.length >= limit && Math.min(...depths) < depth;
    },
    visit: (
      target: TSESTree.Node | HeldVariable,
      path: TraceOrigin['path'],
      depth = 0,
    ): boolean => {
      const depths = visits.get(target) ?? new Map<string, number>();
      const key = serializeTracePath(path);
      const known = depths.get(key);
      const isWorthVisiting = known === undefined || depth < known;
      if (isWorthVisiting) {
        visits.set(target, depths.set(key, depth));
      }
      return isWorthVisiting;
    },
  };
};

const listReachableOrigins = (sources: TraceSources, state: TraceState): readonly TraceOrigin[] => {
  const origins: TraceOrigin[] = [];
  const listed = newVisitLog();
  const followed = newVisitLog();
  const followValue = (value: TraceOrigin, depth: number): void => {
    const { node, path } = value;
    if (node.type !== AST_NODE_TYPES.MemberExpression && listed.visit(node, path)) {
      origins.push({ node, path });
    }
    const identity = readIdentity(node, state.sourceCode);
    const nextDepth = identity === node ? depth : depth + 1;
    if (
      nextDepth > MAX_TRACED_VARIABLES ||
      followed.isRunaway(identity, depth) ||
      !followed.visit(identity, path, depth)
    ) {
      return;
    }
    const binding = readBinding(value);
    followSources(
      binding === null
        ? listValueSources(node, path, state)
        : [{ kind: 'value', node: binding.callee, path }],
      nextDepth,
    );
  };
  const followSources = (followedSources: TraceSources, depth: number): void => {
    for (const source of followedSources) {
      if (source.kind === 'value') {
        for (const value of listSourceValues(source)) {
          followValue(value, depth);
        }
      } else if (source.kind !== 'none' && listed.visit(source.node, source.path)) {
        origins.push({ node: source.node, path: source.path });
      }
    }
  };
  followSources(sources, 0);
  return origins;
};

const newValueOrigin = ({ node, path }: TraceOrigin): ValueOrigin => ({
  node,
  path: path.map((key) => (key === CALL_KEY ? null : key)),
});

const newTraceState = (
  sourceCode: TraceState['sourceCode'],
  options: TraceOptions,
): TraceState => ({ sourceCode, mutable: options.mutable === true, view: 'values' });

export const traceOrigins = (
  node: TSESTree.Node,
  sourceCode: TraceState['sourceCode'],
  options: TraceOptions = {},
): readonly ValueOrigin[] =>
  listReachableOrigins([{ kind: 'value', node, path: [] }], newTraceState(sourceCode, options)).map(
    newValueOrigin,
  );

export const traceBindingTarget = (
  target: TSESTree.Node,
  sourceCode: TraceState['sourceCode'],
  options: TraceOptions = {},
): readonly ValueOrigin[] => {
  const scope = newTraceState(sourceCode, options);
  return listReachableOrigins(listBindingSources(target, [], scope), scope).map(newValueOrigin);
};

export const isMethodReference = (
  node: TSESTree.Node,
  sourceCode: TraceState['sourceCode'],
  methodName: string,
): boolean =>
  traceOrigins(node, sourceCode, { mutable: true }).some(({ path }) => path.at(-1) === methodName);

const newHiddenValue = (
  { node, path }: TraceOrigin,
  isOpen: boolean,
  maxLength: number,
): HiddenValue =>
  path.length > maxLength
    ? { node, path: path.slice(0, maxLength), isOpen: true }
    : { node, path, isOpen };

const isDynamicMember = (node: TSESTree.Node, sourceCode: TraceState['sourceCode']): boolean =>
  node.type === AST_NODE_TYPES.MemberExpression &&
  node.computed &&
  node.property.type !== AST_NODE_TYPES.Literal &&
  readResolvedMemberName(node, sourceCode) === null;

const isBoundFunction = (
  { node, path, isOpen }: HiddenValue,
  sourceCode: TraceState['sourceCode'],
): boolean =>
  readBinding({ node, path }) !== null ||
  (path[0] === 'bind' &&
    (path.length === 1 ? isOpen : path[1] === CALL_KEY && path.length === 2)) ||
  (path[0] === CALL_KEY && path.length === 1 && isDynamicMember(node, sourceCode));

const listMethodResults = (
  { node, path }: TraceOrigin,
  sourceCode: TraceState['sourceCode'],
): readonly TraceSource[] => {
  const [key, ...rest] = path;
  if (key === CALL_KEY) {
    return node.type === AST_NODE_TYPES.MemberExpression && isDynamicMember(node, sourceCode)
      ? [rest, path].map((held) => ({ kind: 'value', node: node.object, path: held }))
      : [];
  }
  if (rest[0] !== CALL_KEY) {
    return [];
  }
  switch (key) {
    case 'bind':
      return [{ kind: 'value', node, path: rest.slice(1) }];
    case 'call':
    case 'apply':
      return [{ kind: 'value', node, path: rest }];
    default:
      return [];
  }
};

const searchHiddenBinding = (
  origin: TraceOrigin,
  sourceCode: TraceState['sourceCode'],
): boolean => {
  const scope: TraceState = { sourceCode, mutable: true, view: 'hidden' };
  const maxLength = origin.path.length + MAX_HIDDEN_PATH_GROWTH;
  const queue: HiddenValue[] = [];
  const queued = { open: newVisitLog(), closed: newVisitLog() };
  const followed = newVisitLog();
  const enqueue = (value: HiddenValue): void => {
    const log = queued[value.isOpen ? 'open' : 'closed'];
    if (log.visit(readIdentity(value.node, sourceCode), value.path)) {
      queue.push(value);
    }
  };
  const enqueueAll = ({ node, path }: TraceOrigin, isOpen: boolean): void => {
    for (const value of listPossibleValues(node, { awaited: true })) {
      enqueue(newHiddenValue({ node: value, path }, isOpen, maxLength));
      if (isOpen && path.length === 0) {
        enqueue({ node: value, path: [null], isOpen });
        enqueue({ node: value, path: [CALL_KEY], isOpen });
      }
    }
  };
  enqueueAll(origin, false);
  for (const value of queue) {
    const identity = readIdentity(value.node, sourceCode);
    if (
      isBoundFunction(value, sourceCode) ||
      queue.length > MAX_HIDDEN_VALUES ||
      followed.isRunaway(identity, value.path.length, MAX_HIDDEN_REVISITS)
    ) {
      return true;
    }
    followed.visit(identity, value.path, value.path.length);
    const sources = [
      ...listValueSources(value.node, value.path, scope),
      ...listMethodResults(value, sourceCode),
    ];
    for (const source of sources) {
      if (source.kind === 'cut') {
        return true;
      }
      if (source.kind === 'value') {
        enqueueAll(source, value.isOpen);
      }
    }
  }
  return false;
};

const hiddenBindings = new WeakMap<
  TraceState['sourceCode'],
  WeakMap<TSESTree.Node | HeldVariable, Map<string, boolean>>
>();

const hidesBinding = (origin: TraceOrigin, sourceCode: TraceState['sourceCode']): boolean => {
  const searched = hiddenBindings.get(sourceCode) ?? new WeakMap();
  hiddenBindings.set(sourceCode, searched);
  const identity = readIdentity(origin.node, sourceCode);
  const results = searched.get(identity) ?? new Map<string, boolean>();
  searched.set(identity, results);
  const key = serializeTracePath(origin.path);
  const result = results.get(key) ?? searchHiddenBinding(origin, sourceCode);
  results.set(key, result);
  return result;
};

const listUnboundSteps = (
  origin: TraceOrigin,
  { sourceCode, trail }: CalleeState,
): readonly CalleeStep[] => {
  const scope: TraceState = { sourceCode, mutable: true, view: 'values' };
  const maxLength = origin.path.length + MAX_TRACED_VARIABLES;
  const steps: CalleeStep[] = [];
  const queue: TraceOrigin[] = [origin];
  const queued = newVisitLog();
  for (const { node, path } of queue) {
    if (path.length === 0) {
      steps.push({ kind: 'unbound', trail: [...trail, node] });
    } else if (path.length > maxLength || queue.length > MAX_HIDDEN_VALUES) {
      steps.push({ kind: 'untraced', trail });
    } else if (queued.visit(readIdentity(node, sourceCode), path)) {
      for (const source of listValueSources(node, path, scope)) {
        if (source.kind === 'value') {
          queue.push(...listSourceValues(source));
        } else if (source.kind !== 'none') {
          steps.push({ kind: 'unbound', trail });
        }
      }
    }
  }
  return steps;
};

const listDistinctValues = (
  values: readonly TraceSource[],
  sourceCode: TraceState['sourceCode'],
): readonly TraceSource[] => {
  const listed = newVisitLog();
  return values.filter(
    (value) =>
      value.kind !== 'value' || listed.visit(readIdentity(value.node, sourceCode), value.path),
  );
};

const splitCalleeSources = (
  sources: TraceSources,
  sourceCode: TraceState['sourceCode'],
): CalleeSplit => {
  const values = sources.flatMap((source): readonly TraceSource[] =>
    source.kind === 'value'
      ? listSourceValues(source).map((value) => ({ kind: 'value', ...value }))
      : [source],
  );
  const bindingValues = new Set(
    values.filter((source) => source.kind === 'value' && hidesBinding(source, sourceCode)),
  );
  const branches = new Set(listDistinctValues([...bindingValues], sourceCode));
  return {
    values: values.filter((source) => !bindingValues.has(source) || branches.has(source)),
    branches,
  };
};

const calleeSplits = new WeakMap<TSESTree.Node | HeldVariable, Map<string, CalleeSplit>>();

const readCalleeSplit = ({ node, path }: TraceOrigin, state: CalleeState): CalleeSplit => {
  const identity = readIdentity(node, state.sourceCode);
  const splits = calleeSplits.get(identity) ?? new Map<string, CalleeSplit>();
  calleeSplits.set(identity, splits);
  const key = `${state.mutable} ${serializeTracePath(path)}`;
  const split =
    splits.get(key) ?? splitCalleeSources(listValueSources(node, path, state), state.sourceCode);
  splits.set(key, split);
  return split;
};

const traceCalleeSplit = (
  { values, branches }: CalleeSplit,
  state: CalleeState,
): readonly CalleeStep[] => {
  const { sourceCode, trail } = state;
  const budget = Math.floor(state.budget / Math.max(branches.size, 1));
  const [firstBranch] = branches;
  return values.flatMap((source): readonly CalleeStep[] => {
    if (source.kind === 'none') {
      return [];
    }
    if (source.kind !== 'value') {
      const isUntraced = source.kind === 'cut' && hidesBinding(source, sourceCode);
      return [{ kind: isUntraced ? 'untraced' : 'unbound', trail }];
    }
    if (!branches.has(source)) {
      return listUnboundSteps(source, state);
    }
    if (budget < 1) {
      return source === firstBranch ? [{ kind: 'untraced', trail }] : [];
    }
    return traceCalleeValue(source, { ...state, budget });
  });
};

const returnsUnbound = (
  { node, path }: TraceOrigin,
  sourceCode: TraceState['sourceCode'],
): boolean =>
  node.type === AST_NODE_TYPES.CallExpression &&
  readCall(node, sourceCode).kind === 'direct' &&
  listPossibleValues(node.callee, { awaited: true }).some(
    (callee) => !hidesBinding({ node: callee, path: [CALL_KEY, ...path] }, sourceCode),
  );

const traceCalleeValue = (
  { node, path }: TraceOrigin,
  state: CalleeState,
): readonly CalleeStep[] => {
  const trail = path.length === 0 ? [...state.trail, node] : state.trail;
  const binding = readBinding({ node, path });
  if (binding !== null) {
    return [{ kind: 'bind', trail, binding, state }];
  }
  const untraced: readonly CalleeStep[] = [{ kind: 'untraced', trail }];
  const identity = readIdentity(node, state.sourceCode);
  const isVariable = identity !== node;
  if (isVariable && (state.visited.has(identity) || state.visited.size >= MAX_TRACED_VARIABLES)) {
    return untraced;
  }
  const steps = traceCalleeSplit(readCalleeSplit({ node, path }, state), {
    ...state,
    trail,
    visited: isVariable ? new Set([...state.visited, identity]) : state.visited,
  });
  const isUnbound =
    steps.every(({ kind }) => kind === 'untraced') &&
    returnsUnbound({ node, path }, state.sourceCode);
  return [
    ...(steps.length === 0 ? untraced : steps),
    ...(isUnbound ? [{ kind: 'unbound' as const, trail }] : []),
  ];
};

const listCalleeTargets = (callee: TSESTree.Node, state: CalleeState): readonly CalleeTarget[] => {
  const split = splitCalleeSources([{ kind: 'value', node: callee, path: [] }], state.sourceCode);
  const steps = traceCalleeSplit(split, { ...state, trail: [callee] });
  const splitNodes = new Set(steps.flatMap(({ kind, trail }) => (kind === 'unbound' ? [] : trail)));
  const listed = { unbound: new Set<TSESTree.Node>(), untraced: new Set<TSESTree.Node>() };
  const targets = steps.flatMap((step): readonly CalleeTarget[] => {
    if (step.kind === 'bind') {
      return [step];
    }
    const { kind, trail } = step;
    const target = trail.find((node) => !splitNodes.has(node)) ?? trail.at(-1) ?? callee;
    if (listed[kind].has(target)) {
      return [];
    }
    listed[kind].add(target);
    return [{ kind, callee: target }];
  });
  return targets.length === 0 ? [{ kind: 'unbound', callee }] : targets;
};

const joinArguments = (
  leading: Invocation['arguments'],
  trailing: Invocation['arguments'],
): Invocation['arguments'] =>
  leading === null || trailing === null ? null : [...leading, ...trailing];

const listBudgetedTargets = (
  callee: TSESTree.Node,
  state: CalleeState,
): readonly CalleeTarget[] => {
  const targets = listCalleeTargets(callee, state);
  return state.budget < MAX_TRACED_BRANCHES && targets.length > state.budget
    ? [{ kind: 'untraced', callee }]
    : targets;
};

const expandInvocation = (invocation: Invocation, state: CalleeState): readonly Invocation[] =>
  listBudgetedTargets(invocation.callee, state).flatMap((target) =>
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
            arguments: target.kind === 'untraced' ? null : invocation.arguments,
          },
        ],
  );

const readNodeKey = (node: TSESTree.Node | null): readonly unknown[] =>
  node === null ? [] : [node.type, ...node.range];

const newInvocationKey = ({ kind, callee, thisArgument, arguments: args }: Invocation): string =>
  JSON.stringify([
    kind,
    readNodeKey(callee),
    readNodeKey(thisArgument),
    args?.map(readNodeKey) ?? null,
  ]);

export const listPossibleInvocations = (
  call: TSESTree.CallExpression,
  sourceCode: TraceState['sourceCode'],
  options: TraceOptions = {},
): readonly Invocation[] => {
  const invocations = expandInvocation(readCall(call, sourceCode), {
    ...newTraceState(sourceCode, options),
    view: 'callee',
    visited: new Set(),
    budget: MAX_TRACED_BRANCHES,
    trail: [],
  });
  return [
    ...new Map(
      invocations.map((invocation) => [newInvocationKey(invocation), invocation]),
    ).values(),
  ];
};

export const listFirstArgumentCalls = (
  call: TSESTree.CallExpression,
  sourceCode: TraceState['sourceCode'],
  options: TraceOptions = {},
): readonly FirstArgumentCall[] => {
  const { kind, arguments: supplied } = readCall(call, sourceCode);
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
