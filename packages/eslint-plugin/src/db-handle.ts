import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import { climbWrappers } from './expression.ts';
import { readInvocation } from './invocation.ts';
import { readModuleExport, traceOrigins } from './origin.ts';
import type { TraceOptions, TraceState, ValueOrigin } from './origin.type.ts';

const DB_CLIENT_SOURCE_PATTERN = /(?:^|\/)db(?:\/(?:client|index|connection))?(?:\.[cm]?[jt]s)?$/;

const DRIZZLE_SOURCE_PATTERN = /^drizzle-orm(?:\/|$)/;

export const isDbClientSource = (source: string): boolean => DB_CLIENT_SOURCE_PATTERN.test(source);

export const isDrizzleSource = (source: string): boolean => DRIZZLE_SOURCE_PATTERN.test(source);

const isTransactionCallbackParameter = (
  node: TSESTree.Node,
  handleNames: ReadonlySet<string>,
  sourceCode: TraceState['sourceCode'],
): boolean => {
  const callback = node.parent;
  if (
    (callback?.type !== AST_NODE_TYPES.ArrowFunctionExpression &&
      callback?.type !== AST_NODE_TYPES.FunctionExpression) ||
    callback.params[0] !== node
  ) {
    return false;
  }
  const argument = climbWrappers(callback);
  const call = argument.parent;
  if (call?.type !== AST_NODE_TYPES.CallExpression) {
    return false;
  }
  const invocation = readInvocation(call);
  return (
    invocation.arguments?.[0] === argument &&
    isDbMethodReference(invocation.callee, 'transaction', handleNames, sourceCode)
  );
};

export const isDbHandleOrigin = (
  origin: ValueOrigin,
  handleNames: ReadonlySet<string>,
  sourceCode: TraceState['sourceCode'],
): boolean => {
  const { node, path } = origin;
  if (path.length > 0) {
    return handleNames.has(path.at(-1) ?? '');
  }
  if (node.type === AST_NODE_TYPES.Identifier && handleNames.has(node.name)) {
    return true;
  }
  if (node.type === AST_NODE_TYPES.CallExpression) {
    const { kind, callee } = readInvocation(node);
    return kind !== 'bind' && isDbHandle(callee, handleNames, sourceCode);
  }
  const moduleExport = readModuleExport(origin);
  return moduleExport === null
    ? isTransactionCallbackParameter(node, handleNames, sourceCode)
    : handleNames.has(moduleExport.name) ||
        (moduleExport.name === 'default' && isDbClientSource(moduleExport.source));
};

export const isDbHandle = (
  node: TSESTree.Node,
  handleNames: ReadonlySet<string>,
  sourceCode: TraceState['sourceCode'],
  options: TraceOptions = { mutable: true },
): boolean =>
  traceOrigins(node, sourceCode, options).some((origin) =>
    isDbHandleOrigin(origin, handleNames, sourceCode),
  );

export const isDbMethodReference = (
  node: TSESTree.Node,
  methodName: string,
  handleNames: ReadonlySet<string>,
  sourceCode: TraceState['sourceCode'],
  options: TraceOptions = { mutable: true },
): boolean =>
  traceOrigins(node, sourceCode, options).some(
    (origin) =>
      origin.path.at(-1) === methodName &&
      isDbHandleOrigin({ ...origin, path: origin.path.slice(0, -1) }, handleNames, sourceCode),
  );
