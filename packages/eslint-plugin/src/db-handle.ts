import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import { climbWrappers } from './expression.ts';
import { readInvocation } from './invocation.ts';
import type { Invocation } from './invocation.type.ts';
import { reachesOrigin, readModuleExport, traceOrigins } from './origin.ts';
import type { TraceOptions, TraceState, ValueOrigin } from './origin.type.ts';

const DB_CLIENT_SOURCE_PATTERN = /(?:^|\/)db(?:\/(?:client|index|connection))?(?:\.[cm]?[jt]s)?$/;

const DRIZZLE_SOURCE_PATTERN = /^drizzle-orm(?:\/|$)/;

export const isDbClientSource = (source: string): boolean => DB_CLIENT_SOURCE_PATTERN.test(source);

export const isDrizzleSource = (source: string): boolean => DRIZZLE_SOURCE_PATTERN.test(source);

const readTransactionCallee = (node: TSESTree.Node): TSESTree.Node | null => {
  const callback = node.parent;
  if (
    (callback?.type !== AST_NODE_TYPES.ArrowFunctionExpression &&
      callback?.type !== AST_NODE_TYPES.FunctionExpression) ||
    callback.params[0] !== node
  ) {
    return null;
  }
  const argument = climbWrappers(callback);
  const holder =
    argument.parent?.type === AST_NODE_TYPES.ArrayExpression
      ? climbWrappers(argument.parent)
      : argument;
  const call = holder.parent;
  if (call?.type !== AST_NODE_TYPES.CallExpression) {
    return null;
  }
  const { callee, arguments: args } = readInvocation(call);
  return args?.[0] === argument ? callee : null;
};

export const listMethodOwners = (
  callee: TSESTree.Node,
  methodName: string,
  sourceCode: TraceState['sourceCode'],
  options: TraceOptions,
): readonly ValueOrigin[] =>
  traceOrigins(callee, sourceCode, options)
    .filter(({ path }) => path.at(-1) === methodName)
    .map((origin) => ({ ...origin, path: origin.path.slice(0, -1) }));

const listHandleSources = (
  node: TSESTree.Node,
  sourceCode: TraceState['sourceCode'],
  options: TraceOptions,
): readonly ValueOrigin[] => {
  if (node.type === AST_NODE_TYPES.CallExpression) {
    const { kind, callee } = readInvocation(node);
    return kind === 'bind' ? [] : traceOrigins(callee, sourceCode, options);
  }
  const transaction = readTransactionCallee(node);
  return transaction === null
    ? []
    : listMethodOwners(transaction, 'transaction', sourceCode, options);
};

const isNamedHandle = (origin: ValueOrigin, handleNames: ReadonlySet<string>): boolean => {
  const { node, path } = origin;
  const moduleExport = readModuleExport(origin);
  if (moduleExport !== null && moduleExport.path.length === 0) {
    return (
      handleNames.has(moduleExport.name) ||
      (moduleExport.name === 'default' && isDbClientSource(moduleExport.source))
    );
  }
  return path.length > 0
    ? handleNames.has(path.at(-1) ?? '')
    : node.type === AST_NODE_TYPES.Identifier && handleNames.has(node.name);
};

const isAnyDbHandle = (
  origins: readonly ValueOrigin[],
  handleNames: ReadonlySet<string>,
  sourceCode: TraceState['sourceCode'],
  options: TraceOptions,
): boolean =>
  reachesOrigin(
    origins,
    (origin) => isNamedHandle(origin, handleNames),
    (node) => listHandleSources(node, sourceCode, options),
  );

export const isDbHandleOrigin = (
  origin: ValueOrigin,
  handleNames: ReadonlySet<string>,
  sourceCode: TraceState['sourceCode'],
  options: TraceOptions = { mutable: true },
): boolean => isAnyDbHandle([origin], handleNames, sourceCode, options);

export const isDbHandle = (
  node: TSESTree.Node,
  handleNames: ReadonlySet<string>,
  sourceCode: TraceState['sourceCode'],
  options: TraceOptions = { mutable: true },
): boolean =>
  isAnyDbHandle(traceOrigins(node, sourceCode, options), handleNames, sourceCode, options);

export const isDbMethodReference = (
  node: TSESTree.Node,
  methodName: string,
  handleNames: ReadonlySet<string>,
  sourceCode: TraceState['sourceCode'],
  options: TraceOptions = { mutable: true },
): boolean =>
  isAnyDbHandle(
    listMethodOwners(node, methodName, sourceCode, options),
    handleNames,
    sourceCode,
    options,
  );

export const isDbMethodCall = (
  { callee, thisArgument }: Pick<Invocation, 'callee' | 'thisArgument'>,
  methodName: string,
  handleNames: ReadonlySet<string>,
  sourceCode: TraceState['sourceCode'],
  options: TraceOptions = { mutable: true },
): boolean =>
  isDbMethodReference(callee, methodName, handleNames, sourceCode, options) ||
  (thisArgument !== null &&
    listMethodOwners(callee, methodName, sourceCode, options).length > 0 &&
    isDbHandle(thisArgument, handleNames, sourceCode, options));
