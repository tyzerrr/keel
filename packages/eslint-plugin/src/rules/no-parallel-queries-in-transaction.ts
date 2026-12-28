import { AST_NODE_TYPES, ASTUtils, TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { findEnclosingFunction, readImportedName } from '../ast.ts';
import { createRule } from '../create-rule.ts';
import { climbWrappers } from '../expression.ts';
import { isApiProductionFile, isQaFile } from '../file-target.ts';
import { isGlobalReference } from '../global-object.ts';
import { isImmediatelyInvoked } from '../invocation.ts';
import {
  isModuleReference,
  listPossibleInvocations,
  readTypeModulePath,
  traceOrigins,
} from '../origin.ts';
import type { TraceState, ValueOrigin } from '../origin.type.ts';

const TX_METHODS: ReadonlySet<string | null | undefined> = new Set([
  'readOnlyTransaction',
  'readWriteTransaction',
]);

const TX_CONTEXT_TYPES: ReadonlySet<string | null | undefined> = new Set([
  'RoTxContext',
  'RwTxContext',
]);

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

const listReachableFunctions = (
  call: TSESTree.CallExpression,
  sourceCode: TraceState['sourceCode'],
): readonly TSESTree.Node[] =>
  listPossibleInvocations(call, sourceCode, TRACE_OPTIONS)
    .flatMap((invocation) => [invocation.callee, ...(invocation.arguments ?? call.arguments)])
    .flatMap((node) => listFunctionValues(node, sourceCode));

const listTypeParts = (
  type: TSESTree.Node,
  sourceCode: TraceState['sourceCode'],
): readonly TSESTree.Node[] => {
  switch (type.type) {
    case AST_NODE_TYPES.TSTypeAnnotation:
    case AST_NODE_TYPES.TSTypeAliasDeclaration:
      return [type.typeAnnotation];
    case AST_NODE_TYPES.TSUnionType:
    case AST_NODE_TYPES.TSIntersectionType:
      return type.types;
    case AST_NODE_TYPES.TSTypeLiteral:
      return type.members;
    case AST_NODE_TYPES.TSInterfaceDeclaration:
      return type.body.body;
    case AST_NODE_TYPES.TSPropertySignature:
      return type.typeAnnotation === undefined ? [] : [type.typeAnnotation];
    case AST_NODE_TYPES.TSTypeReference:
      return [
        ...(type.typeArguments?.params ?? []),
        ...(type.typeName.type === AST_NODE_TYPES.Identifier
          ? (ASTUtils.findVariable(sourceCode.getScope(type), type.typeName)?.defs ?? [])
              .filter((definition) => definition.type === TSESLint.Scope.DefinitionType.Type)
              .map((definition) => definition.node)
          : []),
      ];
    default:
      return [];
  }
};

const holdsTxContext = (
  type: TSESTree.Node,
  sourceCode: TraceState['sourceCode'],
  visited: ReadonlySet<TSESTree.Node> = new Set(),
): boolean => {
  if (visited.has(type)) {
    return false;
  }
  if (
    type.type === AST_NODE_TYPES.TSTypeReference &&
    TX_CONTEXT_TYPES.has(readTypeModulePath(type.typeName, sourceCode)?.path.at(-1))
  ) {
    return true;
  }
  const next = new Set([...visited, type]);
  return listTypeParts(type, sourceCode).some((part) => holdsTxContext(part, sourceCode, next));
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

const listDeclaredParameters = (fn: TSESTree.Node): readonly TSESTree.Parameter[] => {
  const { parent } = climbWrappers(fn);
  const type =
    parent?.type === AST_NODE_TYPES.VariableDeclarator
      ? parent.id.typeAnnotation?.typeAnnotation
      : undefined;
  return type?.type === AST_NODE_TYPES.TSFunctionType ? type.params : [];
};

const takesTxContext = (fn: TSESTree.FunctionLike, sourceCode: TraceState['sourceCode']): boolean =>
  [...fn.params, ...listDeclaredParameters(fn)].some((parameter) =>
    isTxParameter(parameter, sourceCode),
  );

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
        'Disallow ResultAsync.combine, ResultAsync.combineWithAllErrors, Promise.all, and Promise.allSettled inside readOnlyTransaction or readWriteTransaction callbacks and functions that take a transaction context',
    },
    schema: [],
    messages: {
      parallelQueriesInTransaction:
        'readOnlyTransaction / readWriteTransaction 内や、RoTxContext / RwTxContext を引数に取る関数の中で ResultAsync.combine / ResultAsync.combineWithAllErrors / Promise.all / Promise.allSettled を使うと単一トランザクション接続上でクエリが並行実行され、異常時のロールバック競合や 25P02 エラーの原因になります。.andThen(...) で直列に連結してください。',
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
          new Set([...txTakers, ...calls.flatMap((call) => listTxCallbacks(call, sourceCode))]),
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
