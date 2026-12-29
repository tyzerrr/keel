import { AST_NODE_TYPES, ASTUtils, TSESLint, type TSESTree } from '@typescript-eslint/utils';
import {
  findEnclosingFunction,
  findObjectProperty,
  readMemberPropertyName,
  readStaticString,
} from './ast.ts';
import { climbWrappers, listPossibleValues, unwrapExpression } from './expression.ts';
import {
  type AliasUse,
  CALL_KEY,
  type FunctionNode,
  type HeldPath,
  type HeldVariable,
  type InsertedValue,
  type KeyReader,
  type ObjectUse,
  type ReturnedValue,
  type TracePathKey,
} from './object-use.type.ts';

export const serializeTracePath = (path: readonly TracePathKey[]): string =>
  JSON.stringify(path.map((segment) => (segment === CALL_KEY ? 0 : segment)));

const ARRAY_INDEX_PATTERN = /^\d+$/;

const TRACED_ASSIGNMENT_OPERATORS: ReadonlySet<string> = new Set(['=', '??=', '||=', '&&=']);

const PROMISE_METHODS: ReadonlySet<string | null> = new Set(['then', 'catch', 'finally']);

const FIRST_INSERTED_ARGUMENTS: ReadonlyMap<string | null, number> = new Map([
  ['push', 0],
  ['unshift', 0],
  ['fill', 0],
  ['splice', 2],
]);

const ELEMENT_METHODS: ReadonlySet<string | null> = new Set([
  'at',
  'pop',
  'shift',
  'find',
  'findLast',
]);

const ELEMENT_COPY_METHODS: ReadonlySet<string | null> = new Set([
  'concat',
  'filter',
  'slice',
  'splice',
  'toReversed',
  'toSorted',
  'toSpliced',
  'values',
  'with',
]);

const SAME_ARRAY_METHODS: ReadonlySet<string | null> = new Set([
  'copyWithin',
  'fill',
  'reverse',
  'sort',
]);

const GLOBAL_OBJECT_NAMES: ReadonlySet<string | null> = new Set([
  'globalThis',
  'global',
  'window',
  'self',
]);

export const isTracedAssignment = ({ operator }: TSESTree.AssignmentExpression): boolean =>
  TRACED_ASSIGNMENT_OPERATORS.has(operator);

export const isElementKey = (key: TracePathKey | undefined): boolean =>
  key === null || (typeof key === 'string' && ARRAY_INDEX_PATTERN.test(key));

const isWriteTarget = (node: TSESTree.Node): boolean => {
  const { parent } = node;
  switch (parent?.type) {
    case AST_NODE_TYPES.AssignmentExpression:
    case AST_NODE_TYPES.AssignmentPattern:
    case AST_NODE_TYPES.ForOfStatement:
    case AST_NODE_TYPES.ForInStatement:
      return parent.left === node;
    case AST_NODE_TYPES.Property:
      return parent.parent.type === AST_NODE_TYPES.ObjectPattern && parent.value === node;
    case AST_NODE_TYPES.ArrayPattern:
    case AST_NODE_TYPES.RestElement:
    case AST_NODE_TYPES.UpdateExpression:
      return true;
    default:
      return false;
  }
};

const isCallee = (node: TSESTree.Node): boolean =>
  node.parent?.type === AST_NODE_TYPES.CallExpression && node.parent.callee === node;

const isDeleted = ({ parent }: TSESTree.Node): boolean =>
  parent?.type === AST_NODE_TYPES.UnaryExpression && parent.operator === 'delete';

const matchesKey = ({ path: [key] }: HeldPath, name: string | null): boolean =>
  key === null || name === null || key === name;

const enterKey = ({ path, shared }: HeldPath): HeldPath => ({
  path: path.slice(1),
  shared: Math.min(shared, path.length - 1),
});

const storeUnder = (key: TracePathKey, { path, shared }: HeldPath): HeldPath => ({
  path: [key, ...path],
  shared,
});

const copyProperties = ({ path, shared }: HeldPath): HeldPath => ({
  path,
  shared: Math.min(shared, path.length - 1),
});

const copyElements = (held: HeldPath): HeldPath => copyProperties(storeUnder(null, enterKey(held)));

const undeclaredVariables = new WeakMap<KeyReader['sourceCode'], Map<string, HeldVariable>>();

const readUndeclaredVariable = (
  name: string,
  sourceCode: KeyReader['sourceCode'],
): HeldVariable => {
  const variables = undeclaredVariables.get(sourceCode) ?? new Map<string, HeldVariable>();
  undeclaredVariables.set(sourceCode, variables);
  const variable = variables.get(name) ?? {
    name,
    defs: [],
    references: (sourceCode.scopeManager?.globalScope?.through ?? []).filter(
      ({ identifier }) => identifier.name === name,
    ),
  };
  variables.set(name, variable);
  return variable;
};

export const findHeldVariable = (
  identifier: TSESTree.Identifier,
  sourceCode: KeyReader['sourceCode'],
): HeldVariable =>
  ASTUtils.findVariable(sourceCode.getScope(identifier), identifier) ??
  readUndeclaredVariable(identifier.name, sourceCode);

const listAliases = (
  identifier: TSESTree.Identifier,
  held: HeldPath,
  { sourceCode }: KeyReader,
  isContainer: boolean,
): readonly ObjectUse[] => [
  { ...held, kind: 'alias', variable: findHeldVariable(identifier, sourceCode), isContainer },
];

const isStoredHere = ({ path, shared }: HeldPath): boolean => path.length <= shared + 1;

const listLiteralContainers = (
  literal: TSESTree.ObjectExpression | TSESTree.ArrayExpression,
  held: HeldPath,
  reader: KeyReader,
): readonly ObjectUse[] => {
  if (isStoredHere(held)) {
    return [];
  }
  if (literal.type === AST_NODE_TYPES.ArrayExpression) {
    return literal.elements.flatMap((element) => {
      if (element === null || !isElementKey(held.path[0])) {
        return [];
      }
      return element.type === AST_NODE_TYPES.SpreadElement
        ? listContainerUses(element.argument, copyElements(held), reader)
        : listContainerUses(element, enterKey(held), reader);
    });
  }
  return literal.properties.flatMap((property) => {
    if (property.type === AST_NODE_TYPES.SpreadElement) {
      return listContainerUses(property.argument, held, reader);
    }
    const key = reader.readPropertyKey(property);
    if (key === '__proto__' && !property.computed && property.kind === 'init') {
      return listContainerUses(property.value, held, reader);
    }
    if (!matchesKey(held, key)) {
      return [];
    }
    return property.kind === 'init'
      ? listContainerUses(property.value, enterKey(held), reader)
      : [{ kind: 'unknown', node: property }];
  });
};

const listReturnedContainers = (
  call: TSESTree.CallExpression,
  held: HeldPath,
  reader: KeyReader,
): readonly ObjectUse[] => {
  const [target, ...sources] = call.arguments;
  switch (readBuiltinName(call, reader.sourceCode)) {
    case 'Object.freeze':
    case 'Object.seal':
    case 'Object.preventExtensions':
    case 'Object.assign':
      return [target, ...(isStoredHere(held) ? [] : sources)]
        .filter((argument) => argument !== undefined)
        .flatMap((argument) => listContainerUses(argument, held, reader));
    default:
      return [{ kind: 'unknown', node: call }];
  }
};

const listContainerUses = (
  container: TSESTree.Node,
  held: HeldPath,
  reader: KeyReader,
): readonly ObjectUse[] =>
  listPossibleValues(container, { awaited: true }).flatMap((value) => {
    switch (value.type) {
      case AST_NODE_TYPES.Identifier:
        return listAliases(value, held, reader, true);
      case AST_NODE_TYPES.MemberExpression: {
        const name = reader.readMemberName(value);
        return listContainerUses(
          value.object,
          name === '__proto__' ? held : storeUnder(name, held),
          reader,
        );
      }
      case AST_NODE_TYPES.ObjectExpression:
      case AST_NODE_TYPES.ArrayExpression:
        return listLiteralContainers(value, held, reader);
      case AST_NODE_TYPES.CallExpression:
        return listReturnedContainers(value, held, reader);
      case AST_NODE_TYPES.Literal:
        return [];
      case AST_NODE_TYPES.ArrowFunctionExpression:
      case AST_NODE_TYPES.FunctionExpression:
      case AST_NODE_TYPES.ClassExpression:
        return isStoredHere(held) ? [] : [{ kind: 'unknown', node: value }];
      default:
        return [{ kind: 'unknown', node: value }];
    }
  });

const listObjectPatternUses = (
  { properties }: TSESTree.ObjectPattern,
  held: HeldPath,
  reader: KeyReader,
): readonly ObjectUse[] =>
  properties.flatMap((property) => {
    if (property.type === AST_NODE_TYPES.RestElement) {
      return listPatternUses(property.argument, copyProperties(held), reader);
    }
    const key = reader.readPropertyKey(property);
    if (key === '__proto__') {
      return listPatternUses(property.value, held, reader);
    }
    return matchesKey(held, key) ? listPatternUses(property.value, enterKey(held), reader) : [];
  });

const listPatternUses = (
  pattern: TSESTree.Node,
  held: HeldPath,
  reader: KeyReader,
): readonly ObjectUse[] => {
  if (held.shared === 0) {
    return [];
  }
  const target = unwrapExpression(pattern);
  switch (target.type) {
    case AST_NODE_TYPES.Identifier:
      return listAliases(target, held, reader, false);
    case AST_NODE_TYPES.MemberExpression:
      return listContainerUses(target, held, reader);
    case AST_NODE_TYPES.AssignmentPattern:
      return listPatternUses(target.left, held, reader);
    case AST_NODE_TYPES.VariableDeclaration:
      return target.declarations.flatMap(({ id }) => listPatternUses(id, held, reader));
    case AST_NODE_TYPES.ObjectPattern:
      return listObjectPatternUses(target, held, reader);
    case AST_NODE_TYPES.ArrayPattern:
      return isElementKey(held.path[0])
        ? target.elements.flatMap((element) => {
            if (element === null) {
              return [];
            }
            return element.type === AST_NODE_TYPES.RestElement
              ? listPatternUses(element.argument, copyElements(held), reader)
              : listPatternUses(element, enterKey(held), reader);
          })
        : [];
    default:
      return [{ kind: 'unknown', node: target }];
  }
};

const listFunctionUses = (
  fn: FunctionNode,
  held: HeldPath,
  reader: KeyReader,
): readonly ObjectUse[] => {
  if (fn.generator) {
    return [{ kind: 'unknown', node: fn }];
  }
  const result = storeUnder(CALL_KEY, held);
  const named = reader.sourceCode
    .getDeclaredVariables(fn)
    .filter(({ defs }) =>
      defs.some(({ type }) => type === TSESLint.Scope.DefinitionType.FunctionName),
    )
    .map(
      (variable): AliasUse => ({
        ...result,
        kind: 'alias',
        variable,
        isContainer: false,
      }),
    );
  return [
    ...named,
    ...(fn.type === AST_NODE_TYPES.FunctionDeclaration ? [] : listObjectUses(fn, result, reader)),
  ];
};

const listReturnUses = (
  statement: TSESTree.ReturnStatement,
  held: HeldPath,
  reader: KeyReader,
): readonly ObjectUse[] => {
  const fn = findEnclosingFunction(statement);
  return fn === null ? [{ kind: 'unknown', node: statement }] : listFunctionUses(fn, held, reader);
};

const listPropertyUses = (
  property: TSESTree.Property,
  held: HeldPath,
  reader: KeyReader,
): readonly ObjectUse[] => {
  const key = reader.readPropertyKey(property);
  if (property.kind === 'set') {
    return [];
  }
  if (key === '__proto__' && !property.computed) {
    return listObjectUses(property.parent, copyProperties(held), reader);
  }
  const value = property.kind === 'get' ? enterKey(held) : held;
  return listObjectUses(property.parent, storeUnder(key, value), reader);
};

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

export const isGlobalName = (
  identifier: TSESTree.Identifier,
  sourceCode: KeyReader['sourceCode'],
): boolean => !hasValueDefinition(sourceCode.getScope(identifier), identifier.name);

const readGlobalName = (
  node: TSESTree.Node,
  sourceCode: KeyReader['sourceCode'],
): string | null => {
  const target = unwrapExpression(node);
  if (target.type === AST_NODE_TYPES.Identifier) {
    return isGlobalName(target, sourceCode) ? target.name : null;
  }
  return target.type === AST_NODE_TYPES.MemberExpression &&
    GLOBAL_OBJECT_NAMES.has(readGlobalName(target.object, sourceCode))
    ? readMemberPropertyName(target)
    : null;
};

const readBuiltinName = (
  call: TSESTree.CallExpression,
  sourceCode: KeyReader['sourceCode'],
): string | null => {
  const callee = unwrapExpression(call.callee);
  if (callee.type !== AST_NODE_TYPES.MemberExpression) {
    return null;
  }
  const names = [readGlobalName(callee.object, sourceCode), readMemberPropertyName(callee)];
  return names.includes(null) ? null : names.join('.');
};

const listArgumentValues = (
  args: readonly TSESTree.CallExpressionArgument[],
  path: HeldPath['path'],
): readonly InsertedValue[] =>
  args.map((argument) =>
    argument.type === AST_NODE_TYPES.SpreadElement
      ? { kind: 'value', node: argument.argument, path: [null, ...path] }
      : { kind: 'value', node: argument, path },
  );

const readDescriptorValue = (node: TSESTree.Node | undefined): TSESTree.Node | undefined => {
  const descriptor = unwrapExpression(node);
  const property =
    descriptor?.type === AST_NODE_TYPES.ObjectExpression
      ? findObjectProperty(descriptor, 'value')
      : undefined;
  return property?.kind === 'init' ? property.value : undefined;
};

const listDefinedValues = (
  call: TSESTree.CallExpression,
  path: HeldPath['path'],
): readonly ReturnedValue[] => {
  const [, key, descriptor] = call.arguments;
  const name = readStaticString(unwrapExpression(key));
  if (path.length === 0 || !matchesKey({ path, shared: path.length }, name)) {
    return [];
  }
  const value = readDescriptorValue(descriptor);
  return [
    value ? { kind: 'value', node: value, path: path.slice(1) } : { kind: 'cut', node: call, path },
  ];
};

const listCreatedValues = (
  call: TSESTree.CallExpression,
  path: HeldPath['path'],
): readonly ReturnedValue[] => {
  const prototypes = listArgumentValues(call.arguments.slice(0, 1), path);
  return call.arguments.length > 1 && path.length > 0
    ? [...prototypes, { kind: 'cut', node: call, path }]
    : prototypes;
};

const listElementValues = (
  iterable: readonly TSESTree.CallExpressionArgument[],
  path: HeldPath['path'],
): readonly ReturnedValue[] =>
  isElementKey(path[0]) ? listArgumentValues(iterable, [null, ...path.slice(1)]) : [];

export const listReturnedArguments = (
  call: TSESTree.CallExpression,
  path: HeldPath['path'],
  sourceCode: KeyReader['sourceCode'],
): readonly ReturnedValue[] => {
  const { arguments: args } = call;
  switch (readBuiltinName(call, sourceCode)) {
    case 'Object.freeze':
    case 'Object.seal':
    case 'Object.preventExtensions':
      return listArgumentValues(args.slice(0, 1), path);
    case 'Object.defineProperty':
      return [...listArgumentValues(args.slice(0, 1), path), ...listDefinedValues(call, path)];
    case 'Object.defineProperties':
      return [
        ...listArgumentValues(args.slice(0, 1), path),
        ...(path.length === 0 ? [] : [{ kind: 'cut' as const, node: call, path }]),
      ];
    case 'Object.assign':
      return listArgumentValues(path.length === 0 ? args.slice(0, 1) : args, path);
    case 'Object.setPrototypeOf':
      return listArgumentValues(args.slice(0, path.length === 0 ? 1 : 2), path);
    case 'Object.create':
      return listCreatedValues(call, path);
    case 'Object.values':
      return listElementValues(args.slice(0, 1), path);
    case 'Array.from':
      return args.length === 1 ? listElementValues(args, path) : [];
    case 'Array.of':
      return isElementKey(path[0]) ? listArgumentValues(args, path.slice(1)) : [];
    default:
      return [];
  }
};

const listInsertedValues = (
  { parent }: TSESTree.Node,
  name: string | null,
  held: HeldPath,
): readonly ObjectUse[] => {
  const first = FIRST_INSERTED_ARGUMENTS.get(name);
  return first !== undefined &&
    isElementKey(held.path[0]) &&
    held.shared === held.path.length &&
    parent?.type === AST_NODE_TYPES.CallExpression
    ? listArgumentValues(parent.arguments.slice(first), held.path.slice(1))
    : [];
};

const listAssignUses = (
  call: TSESTree.CallExpression,
  isTarget: boolean,
  held: HeldPath,
  reader: KeyReader,
): readonly ObjectUse[] => {
  const [target, ...sources] = call.arguments;
  if (!isTarget) {
    const copied = copyProperties(held);
    return copied.shared === 0 || target === undefined
      ? []
      : [...listContainerUses(target, copied, reader), ...listObjectUses(call, copied, reader)];
  }
  return [
    ...(held.shared === held.path.length ? listArgumentValues(sources, held.path) : []),
    ...listObjectUses(call, held, reader),
  ];
};

const listReplacedValues = (
  call: TSESTree.CallExpression,
  path: HeldPath['path'],
  { sourceCode }: KeyReader,
): readonly ObjectUse[] => {
  const replacement = call.arguments[2];
  const value = readDescriptorValue(replacement);
  switch (readBuiltinName(call, sourceCode)) {
    case 'Reflect.set':
      return [
        replacement ? { kind: 'value', node: replacement, path } : { kind: 'unknown', node: call },
      ];
    case 'Reflect.deleteProperty':
      return [{ kind: 'unknown', node: call }];
    default:
      return [value ? { kind: 'value', node: value, path } : { kind: 'unknown', node: call }];
  }
};

const listKeyedUses = (
  call: TSESTree.CallExpression,
  argument: TSESTree.Node,
  held: HeldPath,
  reader: KeyReader,
): readonly ObjectUse[] => {
  const [target, key, replacement] = call.arguments;
  const name = readStaticString(unwrapExpression(key));
  const builtin = readBuiltinName(call, reader.sourceCode);
  if (argument === target) {
    const value = enterKey(held);
    return [
      ...(matchesKey(held, name) && value.path.length < held.shared
        ? listReplacedValues(call, value.path, reader)
        : []),
      ...(builtin === 'Object.defineProperty' ? listObjectUses(call, held, reader) : []),
    ];
  }
  if (target === undefined || argument !== replacement || builtin === 'Reflect.deleteProperty') {
    return [{ kind: 'unknown', node: argument }];
  }
  if (builtin === 'Reflect.set') {
    return listContainerUses(target, storeUnder(name, held), reader);
  }
  if (held.path[0] !== 'value') {
    return [{ kind: 'unknown', node: argument }];
  }
  const stored = storeUnder(name, enterKey(held));
  return [
    ...listContainerUses(target, stored, reader),
    ...(builtin === 'Object.defineProperty' ? listObjectUses(call, stored, reader) : []),
  ];
};

const listPrototypeUses = (
  call: TSESTree.CallExpression,
  argument: TSESTree.Node,
  held: HeldPath,
  reader: KeyReader,
): readonly ObjectUse[] => {
  const [target, prototype] = call.arguments;
  if (argument !== target) {
    const inherited = copyProperties(held);
    return target === undefined || inherited.shared === 0
      ? []
      : [
          ...listContainerUses(target, inherited, reader),
          ...listObjectUses(call, inherited, reader),
        ];
  }
  return [
    ...(held.shared === held.path.length && prototype !== undefined
      ? listArgumentValues([prototype], held.path)
      : []),
    ...listObjectUses(call, held, reader),
  ];
};

const isArrayLiteral = (node: TSESTree.Node, { sourceCode }: KeyReader): boolean => {
  const variable =
    node.type === AST_NODE_TYPES.Identifier
      ? ASTUtils.findVariable(sourceCode.getScope(node), node)
      : null;
  const definition = variable?.defs.length === 1 ? variable.defs[0]?.node : undefined;
  return (
    definition?.type === AST_NODE_TYPES.VariableDeclarator &&
    definition.parent.kind === 'const' &&
    unwrapExpression(definition.init)?.type === AST_NODE_TYPES.ArrayExpression
  );
};

const listInsertionUses = (
  call: TSESTree.CallExpression,
  argument: TSESTree.Node,
  held: HeldPath,
  reader: KeyReader,
): readonly ObjectUse[] => {
  const callee = unwrapExpression(call.callee);
  const first =
    callee.type === AST_NODE_TYPES.MemberExpression
      ? FIRST_INSERTED_ARGUMENTS.get(reader.readMemberName(callee))
      : undefined;
  return first !== undefined &&
    call.arguments.findIndex((candidate) => candidate === argument) >= first &&
    callee.type === AST_NODE_TYPES.MemberExpression &&
    isArrayLiteral(callee.object, reader)
    ? listContainerUses(callee.object, storeUnder(null, held), reader)
    : [{ kind: 'escape', node: argument }];
};

const listArgumentUses = (
  call: TSESTree.CallExpression,
  argument: TSESTree.Node,
  held: HeldPath,
  reader: KeyReader,
): readonly ObjectUse[] => {
  switch (readBuiltinName(call, reader.sourceCode)) {
    case 'Object.assign':
      return listAssignUses(call, call.arguments[0] === argument, held, reader);
    case 'Object.freeze':
    case 'Object.seal':
    case 'Object.preventExtensions':
      return listObjectUses(call, held, reader);
    case 'Object.defineProperty':
    case 'Reflect.defineProperty':
    case 'Reflect.deleteProperty':
    case 'Reflect.set':
      return listKeyedUses(call, argument, held, reader);
    case 'Object.setPrototypeOf':
    case 'Reflect.setPrototypeOf':
      return listPrototypeUses(call, argument, held, reader);
    case 'Object.defineProperties':
      return [{ kind: 'unknown', node: argument }];
    case 'Object.keys':
    case 'Object.hasOwn':
    case 'Array.isArray':
      return [];
    default:
      return listInsertionUses(call, argument, held, reader);
  }
};

const listResultUses = (
  call: TSESTree.Node,
  held: HeldPath,
  reader: KeyReader,
): readonly ObjectUse[] =>
  held.path[0] === CALL_KEY ? listObjectUses(call, enterKey(held), reader) : [];

const listFunctionMemberUses = (
  property: TSESTree.Node,
  name: string | null,
  held: HeldPath,
  reader: KeyReader,
): readonly ObjectUse[] => {
  const call = isCallee(property) ? property.parent : undefined;
  switch (name) {
    case 'bind':
      return call ? listObjectUses(call, held, reader) : [{ kind: 'unknown', node: property }];
    case 'call':
    case 'apply':
      return call ? listResultUses(call, held, reader) : [{ kind: 'unknown', node: property }];
    case null:
      return call
        ? [...listObjectUses(call, held, reader), ...listResultUses(call, held, reader)]
        : [{ kind: 'unknown', node: property }];
    default:
      return [];
  }
};

const listElementResults = (
  { parent }: TSESTree.Node,
  name: string | null,
  held: HeldPath,
  reader: KeyReader,
): readonly ObjectUse[] => {
  if (parent?.type !== AST_NODE_TYPES.CallExpression || !isElementKey(held.path[0])) {
    return [];
  }
  if (ELEMENT_METHODS.has(name)) {
    return listObjectUses(parent, enterKey(held), reader);
  }
  if (SAME_ARRAY_METHODS.has(name)) {
    return listObjectUses(parent, held, reader);
  }
  if (name === 'entries') {
    return listObjectUses(parent, storeUnder(null, copyElements(held)), reader);
  }
  if (name === 'flat') {
    return [{ kind: 'unknown', node: parent }];
  }
  return ELEMENT_COPY_METHODS.has(name) ? listObjectUses(parent, copyElements(held), reader) : [];
};

const listMemberUses = (
  member: TSESTree.MemberExpression,
  held: HeldPath,
  reader: KeyReader,
): readonly ObjectUse[] => {
  const name = reader.readMemberName(member);
  const property = climbWrappers(member);
  const isCalled = isCallee(property);
  const [key] = held.path;
  if (key === CALL_KEY) {
    return listFunctionMemberUses(property, name, held, reader);
  }
  if (name === '__proto__' && isWriteTarget(property)) {
    return [{ kind: 'unknown', node: property }];
  }
  if (name === '__proto__') {
    return listObjectUses(property, held, reader);
  }
  const inserted = isCalled
    ? [
        ...listInsertedValues(property, name, held),
        ...listElementResults(property, name, held, reader),
      ]
    : [];
  if (!matchesKey(held, name)) {
    return isCalled && PROMISE_METHODS.has(name) ? [{ kind: 'escape', node: property }] : inserted;
  }
  const value = enterKey(held);
  const isShared = value.path.length < held.shared;
  if (isShared && isDeleted(property)) {
    return [{ kind: 'unknown', node: property }];
  }
  if (isCalled && FIRST_INSERTED_ARGUMENTS.has(name) && key === null) {
    return inserted;
  }
  if (isCalled && key === null && value.shared > 0) {
    return [...inserted, { kind: 'escape', node: property }];
  }
  return [
    ...inserted,
    ...(isShared && isWriteTarget(property)
      ? [{ kind: 'write' as const, node: property, path: value.path }]
      : []),
    ...listObjectUses(property, value, reader),
  ];
};

const listSpreadUses = (
  spread: TSESTree.SpreadElement,
  held: HeldPath,
  reader: KeyReader,
): readonly ObjectUse[] => {
  switch (spread.parent.type) {
    case AST_NODE_TYPES.ObjectExpression:
      return listObjectUses(spread.parent, copyProperties(held), reader);
    case AST_NODE_TYPES.ArrayExpression:
      return isElementKey(held.path[0])
        ? listObjectUses(spread.parent, copyElements(held), reader)
        : [];
    default:
      return [{ kind: 'escape', node: spread }];
  }
};

export const listObjectUses = (
  node: TSESTree.Node,
  held: HeldPath,
  reader: KeyReader,
): readonly ObjectUse[] => {
  const { parent } = node;
  if (held.shared === 0) {
    return [];
  }
  switch (parent?.type) {
    case AST_NODE_TYPES.TSAsExpression:
    case AST_NODE_TYPES.TSSatisfiesExpression:
    case AST_NODE_TYPES.TSNonNullExpression:
    case AST_NODE_TYPES.TSTypeAssertion:
    case AST_NODE_TYPES.TSInstantiationExpression:
    case AST_NODE_TYPES.ChainExpression:
    case AST_NODE_TYPES.AwaitExpression:
      return listObjectUses(parent, held, reader);
    case AST_NODE_TYPES.SequenceExpression:
      return parent.expressions.at(-1) === node ? listObjectUses(parent, held, reader) : [];
    case AST_NODE_TYPES.ConditionalExpression:
      return parent.test === node ? [] : listObjectUses(parent, held, reader);
    case AST_NODE_TYPES.LogicalExpression:
      return parent.operator === '&&' && parent.left === node
        ? []
        : listObjectUses(parent, held, reader);
    case AST_NODE_TYPES.AssignmentExpression:
      return isTracedAssignment(parent)
        ? [
            ...(parent.right === node ? listPatternUses(parent.left, held, reader) : []),
            ...listObjectUses(parent, held, reader),
          ]
        : [];
    case AST_NODE_TYPES.VariableDeclarator:
      return parent.init === node ? listPatternUses(parent.id, held, reader) : [];
    case AST_NODE_TYPES.AssignmentPattern:
      return parent.right === node ? listPatternUses(parent.left, held, reader) : [];
    case AST_NODE_TYPES.ForOfStatement:
      return parent.right === node && isElementKey(held.path[0])
        ? listPatternUses(parent.left, enterKey(held), reader)
        : [];
    case AST_NODE_TYPES.MemberExpression:
      return parent.object === node ? listMemberUses(parent, held, reader) : [];
    case AST_NODE_TYPES.Property:
      return parent.value === node && parent.parent.type === AST_NODE_TYPES.ObjectExpression
        ? listPropertyUses(parent, held, reader)
        : [];
    case AST_NODE_TYPES.ArrayExpression:
      return listObjectUses(parent, storeUnder(null, held), reader);
    case AST_NODE_TYPES.SpreadElement:
      return listSpreadUses(parent, held, reader);
    case AST_NODE_TYPES.ReturnStatement:
      return listReturnUses(parent, held, reader);
    case AST_NODE_TYPES.ArrowFunctionExpression:
      return listFunctionUses(parent, held, reader);
    case AST_NODE_TYPES.CallExpression:
      return parent.callee === node
        ? listResultUses(parent, held, reader)
        : listArgumentUses(parent, node, held, reader);
    case AST_NODE_TYPES.TaggedTemplateExpression:
      return listResultUses(parent, held, reader);
    case AST_NODE_TYPES.NewExpression:
      return parent.callee === node
        ? listResultUses(parent, held, reader)
        : [{ kind: 'escape', node }];
    case AST_NODE_TYPES.TemplateLiteral:
      return parent.parent.type === AST_NODE_TYPES.TaggedTemplateExpression
        ? [{ kind: 'escape', node }]
        : [];
    case AST_NODE_TYPES.JSXExpressionContainer:
    case AST_NODE_TYPES.JSXSpreadAttribute:
      return [{ kind: 'escape', node }];
    case AST_NODE_TYPES.ExportSpecifier:
    case AST_NODE_TYPES.ExportDefaultDeclaration:
    case AST_NODE_TYPES.ArrayPattern:
    case AST_NODE_TYPES.RestElement:
    case AST_NODE_TYPES.UpdateExpression:
    case AST_NODE_TYPES.UnaryExpression:
    case AST_NODE_TYPES.BinaryExpression:
    case AST_NODE_TYPES.ExpressionStatement:
    case AST_NODE_TYPES.IfStatement:
    case AST_NODE_TYPES.WhileStatement:
    case AST_NODE_TYPES.DoWhileStatement:
    case AST_NODE_TYPES.ForStatement:
    case AST_NODE_TYPES.ForInStatement:
    case AST_NODE_TYPES.SwitchStatement:
    case AST_NODE_TYPES.SwitchCase:
    case AST_NODE_TYPES.ImportExpression:
    case AST_NODE_TYPES.JSXOpeningElement:
    case AST_NODE_TYPES.JSXClosingElement:
    case AST_NODE_TYPES.JSXMemberExpression:
    case AST_NODE_TYPES.TSTypeQuery:
    case AST_NODE_TYPES.TSQualifiedName:
      return [];
    default:
      return [{ kind: 'unknown', node }];
  }
};

const listLoopContainers = (
  declaration: TSESTree.VariableDeclaration,
  held: HeldPath,
  reader: KeyReader,
): readonly ObjectUse[] => {
  const { parent } = declaration;
  return parent.type === AST_NODE_TYPES.ForOfStatement && parent.left === declaration
    ? listContainerUses(parent.right, storeUnder(null, held), reader)
    : [];
};

const listBoundContainers = (
  target: TSESTree.Node,
  held: HeldPath,
  reader: KeyReader,
): readonly ObjectUse[] => {
  const { parent } = target;
  switch (parent?.type) {
    case AST_NODE_TYPES.AssignmentPattern:
      return [
        ...listContainerUses(parent.right, held, reader),
        ...listBoundContainers(parent, held, reader),
      ];
    case AST_NODE_TYPES.Property: {
      const key = reader.readPropertyKey(parent);
      return listBoundContainers(
        parent.parent,
        key === '__proto__' ? held : storeUnder(key, held),
        reader,
      );
    }
    case AST_NODE_TYPES.ArrayPattern:
      return listBoundContainers(parent, storeUnder(null, held), reader);
    case AST_NODE_TYPES.RestElement:
      return isStoredHere(held)
        ? []
        : listBoundContainers(
            parent.parent,
            parent.parent.type === AST_NODE_TYPES.ArrayPattern ? copyElements(held) : held,
            reader,
          );
    case AST_NODE_TYPES.VariableDeclarator:
      return parent.init === null
        ? listLoopContainers(parent.parent, held, reader)
        : listContainerUses(parent.init, held, reader);
    case AST_NODE_TYPES.ForOfStatement:
      return listContainerUses(parent.right, storeUnder(null, held), reader);
    case AST_NODE_TYPES.AssignmentExpression:
      return isTracedAssignment(parent) ? listContainerUses(parent.right, held, reader) : [];
    case AST_NODE_TYPES.ForInStatement:
    case AST_NODE_TYPES.UpdateExpression:
      return [];
    default:
      return [{ kind: 'unknown', node: target }];
  }
};

export const listContainerSources = (
  { variable, path, shared }: AliasUse,
  reader: KeyReader,
): readonly ObjectUse[] => {
  const defined = variable.defs
    .filter(
      ({ type }) =>
        type === TSESLint.Scope.DefinitionType.Variable ||
        type === TSESLint.Scope.DefinitionType.Parameter ||
        type === TSESLint.Scope.DefinitionType.CatchClause,
    )
    .map(({ name }) => name);
  const assigned = variable.references
    .filter((reference) => reference.isWrite() && reference.init !== true)
    .map(({ identifier }) => identifier);
  return [...defined, ...assigned].flatMap((target) =>
    listBoundContainers(target, { path, shared }, reader),
  );
};
