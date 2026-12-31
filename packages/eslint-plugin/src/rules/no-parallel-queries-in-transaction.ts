import { AST_NODE_TYPES, ASTUtils, TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { findEnclosingFunction, readImportedName, readMemberPropertyName } from '../ast.ts';
import { createRule } from '../create-rule.ts';
import { climbWrappers } from '../expression.ts';
import { isApiProductionFile, isQaFile } from '../file-target.ts';
import { isGlobalReference } from '../global-object.ts';
import { isImmediatelyInvoked } from '../invocation.ts';
import {
  isModuleReference,
  listPossibleInvocations,
  readResolvedPropertyKeyName,
  readTypeModulePath,
  traceOrigins,
} from '../origin.ts';
import type { ModulePath, TraceState, ValueOrigin } from '../origin.type.ts';
import { SCOPED_REPO_FACTORIES } from '../scoped-repo-factory.ts';

const TX_METHODS: ReadonlySet<string | null | undefined> = new Set([
  'readOnlyTransaction',
  'readWriteTransaction',
]);

const TX_CONTEXT_TYPES: ReadonlySet<string | null | undefined> = new Set([
  'RoTxContext',
  'RwTxContext',
]);

const RUNTIME_MODULE = '@keel/runtime';

const ROUTE_MODULES: ReadonlySet<string> = new Set([RUNTIME_MODULE, `${RUNTIME_MODULE}/http`]);

const MUTATION_ROUTE_FACTORY = 'keelMutationRoute';

const COMBINE_METHODS = ['combine', 'combineWithAllErrors'];

const PROMISE_PARALLEL_METHODS = ['all', 'allSettled'];

const TRACE_OPTIONS = { mutable: true };

const isTargetFile = (filename: string): boolean =>
  isApiProductionFile(filename) && !isQaFile(filename);

const isTxMethodOrigin = ({ node, path }: ValueOrigin): boolean => {
  if (path.length > 0) {
    return TX_METHODS.has(path.at(-1));
  }
  return (
    (node.type === AST_NODE_TYPES.Identifier && TX_METHODS.has(node.name)) ||
    (node.type === AST_NODE_TYPES.ImportSpecifier && TX_METHODS.has(readImportedName(node)))
  );
};

const isParallelQueryMethod = (
  node: TSESTree.Node,
  sourceCode: TraceState['sourceCode'],
): boolean =>
  COMBINE_METHODS.some((method) =>
    isModuleReference(
      node,
      sourceCode,
      (source) => source === 'neverthrow',
      ['ResultAsync', method],
      TRACE_OPTIONS,
    ),
  ) ||
  PROMISE_PARALLEL_METHODS.some((method) =>
    isGlobalReference(node, sourceCode, ['Promise', method], TRACE_OPTIONS),
  );

const isParallelQueryCall = (
  call: TSESTree.CallExpression,
  sourceCode: TraceState['sourceCode'],
): boolean =>
  listPossibleInvocations(call, sourceCode, TRACE_OPTIONS).some(
    ({ kind, callee }) =>
      !(kind === 'bind' && isImmediatelyInvoked(call)) && isParallelQueryMethod(callee, sourceCode),
  );

const listDeclaredFunctions = (
  identifier: TSESTree.Identifier,
  sourceCode: TraceState['sourceCode'],
): readonly TSESTree.Node[] =>
  (ASTUtils.findVariable(sourceCode.getScope(identifier), identifier)?.defs ?? [])
    .filter(({ type }) => type === TSESLint.Scope.DefinitionType.FunctionName)
    .map(({ node }) => node);

const listFunctionValues = (
  node: TSESTree.Node,
  sourceCode: TraceState['sourceCode'],
): readonly TSESTree.Node[] =>
  traceOrigins(node, sourceCode, TRACE_OPTIONS).flatMap((origin) => {
    if (origin.path.length > 0) {
      return [];
    }
    if (origin.node.type === AST_NODE_TYPES.Identifier) {
      return listDeclaredFunctions(origin.node, sourceCode);
    }
    return ASTUtils.isFunction(origin.node) ? [origin.node] : [];
  });

const listTxCallbacks = (
  call: TSESTree.CallExpression,
  sourceCode: TraceState['sourceCode'],
): readonly TSESTree.Node[] =>
  listPossibleInvocations(call, sourceCode, TRACE_OPTIONS)
    .filter(({ callee }) =>
      traceOrigins(callee, sourceCode, TRACE_OPTIONS).some((origin) => isTxMethodOrigin(origin)),
    )
    .flatMap((invocation) => invocation.arguments ?? call.arguments)
    .flatMap((argument) => listFunctionValues(argument, sourceCode));

const listHandlerValues = (
  config: TSESTree.Node,
  sourceCode: TraceState['sourceCode'],
  visited: ReadonlySet<TSESTree.Node> = new Set(),
): readonly TSESTree.Node[] =>
  traceOrigins(config, sourceCode, TRACE_OPTIONS).flatMap(({ node, path }) => {
    if (path.length > 0 || node.type !== AST_NODE_TYPES.ObjectExpression || visited.has(node)) {
      return [];
    }
    const next = new Set([...visited, node]);
    return node.properties.reduce<readonly TSESTree.Node[]>((handlers, property) => {
      if (property.type === AST_NODE_TYPES.SpreadElement) {
        return [...handlers, ...listHandlerValues(property.argument, sourceCode, next)];
      }
      return readResolvedPropertyKeyName(property, sourceCode) === 'handler'
        ? [property.value]
        : handlers;
    }, []);
  });

const listMutationHandlers = (
  call: TSESTree.CallExpression,
  sourceCode: TraceState['sourceCode'],
): readonly TSESTree.Node[] =>
  listPossibleInvocations(call, sourceCode, TRACE_OPTIONS)
    .filter(({ callee }) =>
      isModuleReference(
        callee,
        sourceCode,
        (source) => ROUTE_MODULES.has(source),
        [MUTATION_ROUTE_FACTORY],
        TRACE_OPTIONS,
      ),
    )
    .flatMap((invocation) => invocation.arguments?.slice(0, 1) ?? [])
    .flatMap((config) => listHandlerValues(config, sourceCode))
    .flatMap((handler) => listFunctionValues(handler, sourceCode));

const listReachableFunctions = (
  call: TSESTree.CallExpression,
  sourceCode: TraceState['sourceCode'],
): readonly TSESTree.Node[] =>
  listPossibleInvocations(call, sourceCode, TRACE_OPTIONS)
    .flatMap((invocation) => [invocation.callee, ...(invocation.arguments ?? call.arguments)])
    .flatMap((node) => listFunctionValues(node, sourceCode));

const findLocalTypeNodes = (
  scope: TSESLint.Scope.Scope | null,
  name: string,
): readonly TSESTree.Node[] => {
  if (scope === null) {
    return [];
  }
  const types = (scope.set.get(name)?.defs ?? [])
    .filter(({ type }) => type === TSESLint.Scope.DefinitionType.Type)
    .map(({ node }) => node);
  return types.length > 0 ? types : findLocalTypeNodes(scope.upper, name);
};

const listComposedTypes = (
  type: TSESTree.Node,
  sourceCode: TraceState['sourceCode'],
): readonly TSESTree.Node[] => {
  switch (type.type) {
    case AST_NODE_TYPES.TSTypeAliasDeclaration:
      return [type.typeAnnotation];
    case AST_NODE_TYPES.TSUnionType:
    case AST_NODE_TYPES.TSIntersectionType:
      return type.types;
    case AST_NODE_TYPES.TSTypeLiteral:
      return type.members;
    case AST_NODE_TYPES.TSInterfaceDeclaration:
      return [...type.body.body, ...type.extends];
    case AST_NODE_TYPES.TSTypeReference:
    case AST_NODE_TYPES.TSInterfaceHeritage: {
      const name = type.type === AST_NODE_TYPES.TSTypeReference ? type.typeName : type.expression;
      return name.type === AST_NODE_TYPES.Identifier
        ? findLocalTypeNodes(sourceCode.getScope(type), name.name)
        : [];
    }
    default:
      return [];
  }
};

const listContainedTypes = (type: TSESTree.Node): readonly TSESTree.Node[] => {
  switch (type.type) {
    case AST_NODE_TYPES.TSTypeAnnotation:
    case AST_NODE_TYPES.TSOptionalType:
    case AST_NODE_TYPES.TSRestType:
      return [type.typeAnnotation];
    case AST_NODE_TYPES.TSPropertySignature:
      return type.typeAnnotation === undefined ? [] : [type.typeAnnotation];
    case AST_NODE_TYPES.TSTypeOperator:
      return type.operator === 'readonly' && type.typeAnnotation !== undefined
        ? [type.typeAnnotation]
        : [];
    case AST_NODE_TYPES.TSTupleType:
      return type.elementTypes;
    case AST_NODE_TYPES.TSNamedTupleMember:
    case AST_NODE_TYPES.TSArrayType:
      return [type.elementType];
    case AST_NODE_TYPES.TSTypeReference:
    case AST_NODE_TYPES.TSInterfaceHeritage:
    case AST_NODE_TYPES.TSImportType:
      return type.typeArguments?.params ?? [];
    default:
      return [];
  }
};

const readHeritagePath = (
  expression: TSESTree.Node,
  sourceCode: TraceState['sourceCode'],
  path: ModulePath['path'] = [],
): ModulePath | null => {
  if (expression.type === AST_NODE_TYPES.Identifier) {
    return readTypeModulePath(expression, sourceCode, path);
  }
  return expression.type === AST_NODE_TYPES.MemberExpression
    ? readHeritagePath(expression.object, sourceCode, [readMemberPropertyName(expression), ...path])
    : null;
};

const readQualifierPath = (qualifier: TSESTree.EntityName | null): ModulePath['path'] => {
  if (qualifier?.type === AST_NODE_TYPES.TSQualifiedName) {
    return [...readQualifierPath(qualifier.left), qualifier.right.name];
  }
  return qualifier?.type === AST_NODE_TYPES.Identifier ? [qualifier.name] : [];
};

const readModuleTypePath = (
  type: TSESTree.Node,
  sourceCode: TraceState['sourceCode'],
): ModulePath | null => {
  switch (type.type) {
    case AST_NODE_TYPES.TSTypeReference:
      return readTypeModulePath(type.typeName, sourceCode);
    case AST_NODE_TYPES.TSInterfaceHeritage:
      return readHeritagePath(type.expression, sourceCode);
    case AST_NODE_TYPES.TSImportType:
      return { source: type.source.value, path: readQualifierPath(type.qualifier) };
    default:
      return null;
  }
};

const isTxContextType = (type: TSESTree.Node, sourceCode: TraceState['sourceCode']): boolean => {
  const modulePath = readModuleTypePath(type, sourceCode);
  return (
    modulePath?.source === RUNTIME_MODULE &&
    modulePath.path.length === 1 &&
    TX_CONTEXT_TYPES.has(modulePath.path[0])
  );
};

const holdsTxContext = (
  type: TSESTree.Node,
  sourceCode: TraceState['sourceCode'],
  visited: ReadonlySet<TSESTree.Node> = new Set(),
): boolean => {
  if (visited.has(type)) {
    return false;
  }
  if (isTxContextType(type, sourceCode)) {
    return true;
  }
  const next = new Set([...visited, type]);
  return [...listComposedTypes(type, sourceCode), ...listContainedTypes(type)].some((part) =>
    holdsTxContext(part, sourceCode, next),
  );
};

const isTxParameter = (
  parameter: TSESTree.Parameter,
  sourceCode: TraceState['sourceCode'],
): boolean => {
  const target = parameter.type === AST_NODE_TYPES.AssignmentPattern ? parameter.left : parameter;
  return (
    'typeAnnotation' in target &&
    target.typeAnnotation !== undefined &&
    holdsTxContext(target.typeAnnotation, sourceCode)
  );
};

const listAncestorsWithin = (
  node: TSESTree.Node,
  outermost: TSESTree.Node,
): readonly TSESTree.Node[] =>
  node === outermost || node.parent === undefined
    ? []
    : [node.parent, ...listAncestorsWithin(node.parent, outermost)];

const listDeclaredTypes = (fn: TSESTree.Node): readonly TSESTree.Node[] => {
  const outermost = climbWrappers(fn, { branches: true });
  const asserted = listAncestorsWithin(fn, outermost).flatMap((node) =>
    node.type === AST_NODE_TYPES.TSSatisfiesExpression ||
    node.type === AST_NODE_TYPES.TSAsExpression ||
    node.type === AST_NODE_TYPES.TSTypeAssertion
      ? [node.typeAnnotation]
      : [],
  );
  const annotation =
    outermost.parent?.type === AST_NODE_TYPES.VariableDeclarator
      ? outermost.parent.id.typeAnnotation
      : undefined;
  return annotation === undefined ? asserted : [...asserted, annotation.typeAnnotation];
};

const listSignatureParameters = (
  type: TSESTree.Node,
  sourceCode: TraceState['sourceCode'],
  visited: ReadonlySet<TSESTree.Node> = new Set(),
): readonly TSESTree.Parameter[] => {
  if (visited.has(type)) {
    return [];
  }
  if (
    type.type === AST_NODE_TYPES.TSFunctionType ||
    type.type === AST_NODE_TYPES.TSCallSignatureDeclaration
  ) {
    return type.params;
  }
  const next = new Set([...visited, type]);
  return listComposedTypes(type, sourceCode).flatMap((part) =>
    listSignatureParameters(part, sourceCode, next),
  );
};

const listDeclaredParameters = (
  fn: TSESTree.Node,
  sourceCode: TraceState['sourceCode'],
): readonly TSESTree.Parameter[] =>
  listDeclaredTypes(fn).flatMap((type) => listSignatureParameters(type, sourceCode));

const takesTxContext = (fn: TSESTree.FunctionLike, sourceCode: TraceState['sourceCode']): boolean =>
  [...fn.params, ...listDeclaredParameters(fn, sourceCode)].some((parameter) =>
    isTxParameter(parameter, sourceCode),
  );

const isScopedRepoFactory = (
  callee: TSESTree.Node,
  sourceCode: TraceState['sourceCode'],
): boolean =>
  SCOPED_REPO_FACTORIES.some(({ source, factory }) =>
    isModuleReference(
      callee,
      sourceCode,
      (importedFrom) => importedFrom === source,
      [factory],
      TRACE_OPTIONS,
    ),
  );

const listSourceParameters = (
  node: TSESTree.Node,
  sourceCode: TraceState['sourceCode'],
): readonly TSESTree.Node[] =>
  traceOrigins(node, sourceCode, TRACE_OPTIONS).flatMap((origin) =>
    ASTUtils.isFunction(origin.node.parent) ? [origin.node] : [],
  );

const isCalledWithin = (node: TSESTree.Node, owner: TSESTree.Node | undefined): boolean => {
  const enclosing = findEnclosingFunction(node);
  return enclosing !== null && (enclosing === owner || isCalledWithin(enclosing, owner));
};

const listScopedRepoInvocations = (
  call: TSESTree.CallExpression,
  sourceCode: TraceState['sourceCode'],
): ReturnType<typeof listPossibleInvocations> =>
  listPossibleInvocations(call, sourceCode, TRACE_OPTIONS).filter(({ callee }) =>
    isScopedRepoFactory(callee, sourceCode),
  );

const listLocalArgumentBindings = (
  call: TSESTree.CallExpression,
  sourceCode: TraceState['sourceCode'],
): readonly { readonly parameter: TSESTree.Node; readonly argument: TSESTree.Node }[] =>
  listPossibleInvocations(call, sourceCode, TRACE_OPTIONS).flatMap((invocation) => {
    const supplied = invocation.arguments ?? [];
    const spreadIndex = supplied.findIndex(({ type }) => type === AST_NODE_TYPES.SpreadElement);
    const positional = spreadIndex === -1 ? supplied : supplied.slice(0, spreadIndex);
    return listFunctionValues(invocation.callee, sourceCode).flatMap((fn) =>
      positional.flatMap((argument, index) => {
        const parameter = ASTUtils.isFunction(fn) ? fn.params[index] : undefined;
        return parameter === undefined || parameter.type === AST_NODE_TYPES.RestElement
          ? []
          : [{ parameter, argument }];
      }),
    );
  });

const expandTxArguments = (
  known: ReadonlySet<TSESTree.Node>,
  bindings: ReturnType<typeof listLocalArgumentBindings>,
  sourceCode: TraceState['sourceCode'],
): ReadonlySet<TSESTree.Node> => {
  const txParameters = new Set(
    [...known].flatMap((argument) =>
      listSourceParameters(argument, sourceCode).filter(({ parent }) =>
        isCalledWithin(argument, parent),
      ),
    ),
  );
  const expanded = new Set([
    ...known,
    ...bindings.flatMap(({ parameter, argument }) =>
      txParameters.has(parameter) ? [argument] : [],
    ),
  ]);
  return expanded.size === known.size ? known : expandTxArguments(expanded, bindings, sourceCode);
};

const listScopedRepoUsers = (
  calls: readonly TSESTree.CallExpression[],
  sourceCode: TraceState['sourceCode'],
): readonly TSESTree.Node[] => {
  const factoryCalls = calls.flatMap((call) => {
    const invocations = listScopedRepoInvocations(call, sourceCode);
    return invocations.length === 0 ? [] : [{ call, invocations }];
  });
  if (factoryCalls.length === 0) {
    return [];
  }
  const txArguments = expandTxArguments(
    new Set(
      factoryCalls.flatMap(({ invocations }) =>
        invocations.flatMap((invocation) => invocation.arguments?.slice(0, 1) ?? []),
      ),
    ),
    calls.flatMap((call) => listLocalArgumentBindings(call, sourceCode)),
    sourceCode,
  );
  const enclosing = factoryCalls.map(({ call }) => findEnclosingFunction(call));
  const owners = [...txArguments]
    .flatMap((argument) => listSourceParameters(argument, sourceCode))
    .map(({ parent }) => parent);
  return [...enclosing, ...owners].flatMap((fn) => (fn ? [fn] : []));
};

const isInsideAny = (node: TSESTree.Node, functions: ReadonlySet<TSESTree.Node>): boolean => {
  const enclosing = findEnclosingFunction(node);
  return enclosing !== null && (functions.has(enclosing) || isInsideAny(enclosing, functions));
};

const expandTxFunctions = (
  known: ReadonlySet<TSESTree.Node>,
  calls: readonly TSESTree.CallExpression[],
  sourceCode: TraceState['sourceCode'],
): ReadonlySet<TSESTree.Node> => {
  const inside = calls.filter((call) => isInsideAny(call, known));
  const expanded = new Set([
    ...known,
    ...inside.flatMap((call) => listReachableFunctions(call, sourceCode)),
  ]);
  return expanded.size === known.size
    ? known
    : expandTxFunctions(
        expanded,
        calls.filter((call) => !inside.includes(call)),
        sourceCode,
      );
};

export const noParallelQueriesInTransactionRule = createRule<[], 'parallelQueriesInTransaction'>({
  name: 'no-parallel-queries-in-transaction',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow ResultAsync.combine, ResultAsync.combineWithAllErrors, Promise.all, and Promise.allSettled inside readOnlyTransaction or readWriteTransaction callbacks, keelMutationRoute handlers, and functions that take a transaction context or call createScopedReader, createScopedRepo, or createScopedArchiveReader',
    },
    schema: [],
    messages: {
      parallelQueriesInTransaction:
        'readOnlyTransaction / readWriteTransaction 内や、keelMutationRoute の handler、RoTxContext / RwTxContext を引数に取る関数、createScopedReader / createScopedRepo / createScopedArchiveReader を呼ぶ関数の中で ResultAsync.combine / ResultAsync.combineWithAllErrors / Promise.all / Promise.allSettled を使うと単一トランザクション接続上でクエリが並行実行され、異常時のロールバック競合や 25P02 エラーの原因になります。.andThen(...) で直列に連結してください。',
    },
  },
  defaultOptions: [],
  create(context) {
    if (!isTargetFile(context.filename)) {
      return {};
    }
    const { sourceCode } = context;
    const calls: TSESTree.CallExpression[] = [];
    const txTakers: TSESTree.Node[] = [];
    const collectTxTaker = (fn: TSESTree.FunctionLike): void => {
      if (takesTxContext(fn, sourceCode)) {
        txTakers.push(fn);
      }
    };
    return {
      ArrowFunctionExpression: collectTxTaker,
      FunctionDeclaration: collectTxTaker,
      FunctionExpression: collectTxTaker,
      CallExpression(node) {
        calls.push(node);
      },
      'Program:exit'() {
        const parallelCalls = calls.filter((call) => isParallelQueryCall(call, sourceCode));
        if (parallelCalls.length === 0) {
          return;
        }
        const txFunctions = expandTxFunctions(
          new Set([
            ...txTakers,
            ...calls.flatMap((call) => [
              ...listTxCallbacks(call, sourceCode),
              ...listMutationHandlers(call, sourceCode),
            ]),
            ...listScopedRepoUsers(calls, sourceCode),
          ]),
          calls,
          sourceCode,
        );
        for (const node of parallelCalls.filter((call) => isInsideAny(call, txFunctions))) {
          context.report({ node, messageId: 'parallelQueriesInTransaction' });
        }
      },
    };
  },
});
