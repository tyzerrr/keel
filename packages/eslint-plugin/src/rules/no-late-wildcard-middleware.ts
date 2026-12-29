import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { createRule } from '../create-rule.ts';
import { climbWrappers, listPossibleValues, unwrapExpression } from '../expression.ts';
import { isApiProductionFile } from '../file-target.ts';
import type { Invocation } from '../invocation.type.ts';
import {
  isMethodReference,
  listPossibleInvocations,
  readModuleExport,
  readResolvedMemberName,
  readStaticStringValue,
  traceOrigins,
} from '../origin.ts';

const REGISTER_ROUTES_PATTERN = /^(?:register.*Routes?|mount.*Routes?)$/;
const ROUTE_METHOD = 'route';
const WILDCARD_PATHS: ReadonlySet<string> = new Set(['*', '/*']);
const USE_METHOD = 'use';
const USE_METHODS: ReadonlySet<string> = new Set([USE_METHOD]);
const OPENAPI_METHOD = 'openapi';
const ROUTE_REGISTRATION_METHODS: ReadonlySet<string> = new Set([OPENAPI_METHOD, ROUTE_METHOD]);
const CHAINING_METHODS: ReadonlySet<string> = new Set([
  USE_METHOD,
  OPENAPI_METHOD,
  ROUTE_METHOD,
  'basePath',
  'doc',
  'doc31',
  'mount',
  'notFound',
  'onError',
]);
const HANDLER_METHODS: ReadonlySet<string> = new Set([
  'all',
  'delete',
  'get',
  'on',
  'options',
  'patch',
  'post',
  'put',
]);
const UNKNOWN_RECEIVER = '<unknown>';
const EMPTY_STATE: ReadonlySet<string> = new Set();

const isRegisterRoutesReference = (
  callee: TSESTree.Node,
  sourceCode: TSESLint.SourceCode,
): boolean =>
  traceOrigins(callee, sourceCode, { mutable: true }).some((origin) => {
    const localName = origin.node.type === AST_NODE_TYPES.Identifier ? origin.node.name : undefined;
    const name = origin.path.at(-1) ?? readModuleExport(origin)?.name ?? localName;
    return name !== undefined && REGISTER_ROUTES_PATTERN.test(name);
  });

const isRouteRegistrationCall = (
  { kind, callee, arguments: args }: Invocation,
  sourceCode: TSESLint.SourceCode,
): boolean => {
  if (kind === 'bind') {
    return false;
  }
  if (isRegisterRoutesReference(callee, sourceCode)) {
    return true;
  }
  const hasUnknownArguments =
    args === null || args.some((arg) => arg.type === AST_NODE_TYPES.SpreadElement);
  if (isMethodReference(callee, sourceCode, ROUTE_METHOD)) {
    return hasUnknownArguments || args.length >= 1;
  }
  const [routeArgument, handlerArgument] = args ?? [];
  return (
    isMethodReference(callee, sourceCode, OPENAPI_METHOD) &&
    (hasUnknownArguments ||
      (routeArgument !== undefined &&
        handlerArgument !== undefined &&
        readStaticStringValue(routeArgument, sourceCode) === null))
  );
};

const isWildcardUseCall = (
  { kind, callee, arguments: args }: Invocation,
  sourceCode: TSESLint.SourceCode,
): boolean => {
  if (kind === 'bind' || !isMethodReference(callee, sourceCode, USE_METHOD)) {
    return false;
  }
  if (args === null) {
    return true;
  }
  const [firstArg] = args;
  if (firstArg === undefined) {
    return false;
  }
  if (firstArg.type === AST_NODE_TYPES.SpreadElement) {
    return true;
  }
  const pathValue = readStaticStringValue(firstArg, sourceCode);
  if (pathValue !== null) {
    return WILDCARD_PATHS.has(pathValue);
  }
  return unwrapExpression(firstArg).type !== AST_NODE_TYPES.TemplateLiteral;
};

const isChainingCall = (
  call: TSESTree.CallExpression,
  callee: TSESTree.MemberExpression,
  sourceCode: TSESLint.SourceCode,
): boolean => {
  const method = readResolvedMemberName(callee, sourceCode);
  return (
    method !== null &&
    (CHAINING_METHODS.has(method) || (HANDLER_METHODS.has(method) && call.arguments.length >= 2))
  );
};

const readReceiverRoot = (
  node: TSESTree.Node | null | undefined,
  sourceCode: TSESLint.SourceCode,
): string | null => {
  const target = unwrapExpression(node);
  if (target?.type === AST_NODE_TYPES.Identifier) {
    return target.name;
  }
  if (target?.type === AST_NODE_TYPES.MemberExpression) {
    return readReceiverRoot(target.object, sourceCode);
  }
  if (target?.type === AST_NODE_TYPES.CallExpression) {
    const callee = unwrapExpression(target.callee);
    return callee.type === AST_NODE_TYPES.MemberExpression &&
      isChainingCall(target, callee, sourceCode)
      ? readReceiverRoot(callee.object, sourceCode)
      : null;
  }
  return null;
};

const readValueReceivers = (
  value: TSESTree.Node,
  sourceCode: TSESLint.SourceCode,
): readonly string[] =>
  [value, ...traceOrigins(value, sourceCode, { mutable: true }).map(({ node }) => node)]
    .map((node) => readReceiverRoot(node, sourceCode))
    .filter((receiver) => receiver !== null)
    .filter((receiver) => receiver !== 'undefined');

const readArgumentReceivers = (
  node: TSESTree.Node | null | undefined,
  sourceCode: TSESLint.SourceCode,
): readonly string[] => {
  if (node === null || node === undefined) {
    return [];
  }
  const receivers = listPossibleValues(node, { awaited: true }).map((value) =>
    readValueReceivers(value, sourceCode),
  );
  return receivers.some((names) => names.length === 0) ? [] : receivers.flat();
};

const hasUnknownObjectBranch = (object: TSESTree.Node, sourceCode: TSESLint.SourceCode): boolean =>
  listPossibleValues(object, { awaited: true }).some(
    (value) =>
      value.type !== AST_NODE_TYPES.ObjectExpression &&
      readValueReceivers(value, sourceCode).length === 0,
  );

const readBranchReceivers = (
  branch: TSESTree.Node,
  methodNames: ReadonlySet<string>,
  sourceCode: TSESLint.SourceCode,
): readonly string[] | null => {
  const origins = traceOrigins(branch, sourceCode, { mutable: true }).filter(({ path }) =>
    methodNames.has(path.at(-1) ?? ''),
  );
  if (origins.length === 0) {
    return null;
  }
  const isUnknown =
    branch.type === AST_NODE_TYPES.MemberExpression &&
    methodNames.has(readResolvedMemberName(branch, sourceCode) ?? '') &&
    hasUnknownObjectBranch(branch.object, sourceCode);
  return isUnknown
    ? []
    : origins
        .map(({ node }) => readReceiverRoot(node, sourceCode))
        .filter((receiver) => receiver !== null);
};

const readDirectMethodReceivers = (
  callee: TSESTree.Node,
  methodNames: ReadonlySet<string>,
  sourceCode: TSESLint.SourceCode,
): readonly string[] => {
  const receivers = listPossibleValues(callee, { awaited: true })
    .map((branch) => readBranchReceivers(branch, methodNames, sourceCode))
    .filter((names) => names !== null);
  return receivers.some((names) => names.length === 0) ? [] : receivers.flat();
};

const readMethodReceivers = (
  { kind, callee, thisArgument }: Invocation,
  methodNames: ReadonlySet<string>,
  sourceCode: TSESLint.SourceCode,
): readonly string[] =>
  kind === 'direct'
    ? readDirectMethodReceivers(callee, methodNames, sourceCode)
    : readArgumentReceivers(thisArgument, sourceCode);

const readRegisteredReceivers = (
  invocation: Invocation,
  sourceCode: TSESLint.SourceCode,
): readonly string[] => {
  const receivers = isRegisterRoutesReference(invocation.callee, sourceCode)
    ? readArgumentReceivers(invocation.arguments?.[0], sourceCode)
    : readMethodReceivers(invocation, ROUTE_REGISTRATION_METHODS, sourceCode);
  return receivers.length === 0 ? [UNKNOWN_RECEIVER] : receivers;
};

const isLateForReceivers = (state: ReadonlySet<string>, receivers: readonly string[]): boolean =>
  state.size > 0 &&
  (receivers.length === 0 ||
    state.has(UNKNOWN_RECEIVER) ||
    receivers.some((receiver) => state.has(receiver)));

const mergeStates = (left: ReadonlySet<string>, right: ReadonlySet<string>): ReadonlySet<string> =>
  new Set([...left, ...right]);

const readAssignedBinding = (call: TSESTree.CallExpression): string | null => {
  const node = climbWrappers(call, { awaited: true });
  const { parent } = node;
  if (
    parent?.type === AST_NODE_TYPES.VariableDeclarator &&
    parent.init === node &&
    parent.id.type === AST_NODE_TYPES.Identifier
  ) {
    return parent.id.name;
  }
  return parent?.type === AST_NODE_TYPES.AssignmentExpression &&
    parent.right === node &&
    parent.left.type === AST_NODE_TYPES.Identifier
    ? parent.left.name
    : null;
};

const isDeferredBoundary = (node: TSESTree.Node): boolean =>
  node.type === AST_NODE_TYPES.ArrowFunctionExpression ||
  node.type === AST_NODE_TYPES.FunctionExpression ||
  node.type === AST_NODE_TYPES.FunctionDeclaration ||
  node.type === AST_NODE_TYPES.ClassExpression ||
  node.type === AST_NODE_TYPES.ClassDeclaration ||
  node.type === AST_NODE_TYPES.BlockStatement;

export const noLateWildcardMiddlewareRule = createRule<[], 'lateWildcardMiddleware'>({
  name: 'no-late-wildcard-middleware',
  meta: {
    type: 'problem',
    docs: {
      description:
        "Disallow wildcard middleware registration (*.use('*', ...), *.use('/*', ...) or pathless *.use(mw)) after route registration on the same receiver in apps/api",
    },
    schema: [],
    messages: {
      lateWildcardMiddleware:
        "ルート登録（register*Routes / mount*Route / app.openapi / app.route）の後にワイルドカードミドルウェア app.use('*', ...) / app.use('/*', ...) / パス省略の app.use(mw) を同じインスタンスに登録しないでください。fail-closed な認証・共通ミドルウェアが必ず先に実行されるよう、すべてのルート登録より前に app.use('*', ...) を移動してください。パス限定のミドルウェアはパスを文字列リテラルで書いてください。",
    },
  },
  defaultOptions: [],
  create(context) {
    if (!isApiProductionFile(context.filename)) {
      return {};
    }

    const inheritedBlocks = new WeakSet<TSESTree.BlockStatement>();

    const inspectExpression = (
      node: TSESTree.Node | null | undefined,
      state: ReadonlySet<string>,
    ): ReadonlySet<string> => {
      if (!node || isDeferredBoundary(node)) {
        return state;
      }
      if (node.type === AST_NODE_TYPES.CallExpression) {
        let nextState = inspectExpression(node.callee, state);
        for (const arg of node.arguments) {
          nextState = inspectExpression(arg, nextState);
        }
        const { sourceCode } = context;
        const invocations = listPossibleInvocations(node, sourceCode, { mutable: true });
        if (
          invocations.some(
            (invocation) =>
              isWildcardUseCall(invocation, sourceCode) &&
              isLateForReceivers(
                nextState,
                readMethodReceivers(invocation, USE_METHODS, sourceCode),
              ),
          )
        ) {
          context.report({ node, messageId: 'lateWildcardMiddleware' });
        }
        const registrations = invocations.filter((invocation) =>
          isRouteRegistrationCall(invocation, sourceCode),
        );
        if (registrations.length > 0) {
          const assigned = readAssignedBinding(node);
          return new Set([
            ...nextState,
            ...registrations.flatMap((registration) =>
              readRegisteredReceivers(registration, sourceCode),
            ),
            ...(assigned === null ? [] : [assigned]),
          ]);
        }
        return nextState;
      }
      if (node.type === AST_NODE_TYPES.MemberExpression) {
        const afterObject = inspectExpression(node.object, state);
        return node.computed ? inspectExpression(node.property, afterObject) : afterObject;
      }
      if (
        node.type === AST_NODE_TYPES.ChainExpression ||
        node.type === AST_NODE_TYPES.TSSatisfiesExpression ||
        node.type === AST_NODE_TYPES.TSAsExpression ||
        node.type === AST_NODE_TYPES.TSNonNullExpression ||
        node.type === AST_NODE_TYPES.TSTypeAssertion ||
        node.type === AST_NODE_TYPES.TSInstantiationExpression
      ) {
        return inspectExpression(node.expression, state);
      }
      if (
        node.type === AST_NODE_TYPES.AwaitExpression ||
        node.type === AST_NODE_TYPES.SpreadElement ||
        node.type === AST_NODE_TYPES.UnaryExpression
      ) {
        return inspectExpression(node.argument, state);
      }
      if (node.type === AST_NODE_TYPES.SequenceExpression) {
        let nextState = state;
        for (const expr of node.expressions) {
          nextState = inspectExpression(expr, nextState);
        }
        return nextState;
      }
      if (node.type === AST_NODE_TYPES.AssignmentExpression) {
        const afterLeft = inspectExpression(node.left, state);
        const afterRight = inspectExpression(node.right, afterLeft);
        if (node.left.type === AST_NODE_TYPES.Identifier) {
          const rightRoot = readReceiverRoot(node.right, context.sourceCode);
          if (rightRoot !== null && afterRight.has(rightRoot)) {
            return new Set([...afterRight, node.left.name]);
          }
        }
        return afterRight;
      }
      if (
        node.type === AST_NODE_TYPES.LogicalExpression ||
        node.type === AST_NODE_TYPES.BinaryExpression
      ) {
        const afterLeft = inspectExpression(node.left, state);
        return inspectExpression(node.right, afterLeft);
      }
      if (node.type === AST_NODE_TYPES.ConditionalExpression) {
        const afterTest = inspectExpression(node.test, state);
        const afterConsequent = inspectExpression(node.consequent, afterTest);
        const afterAlternate = inspectExpression(node.alternate, afterTest);
        return mergeStates(afterConsequent, afterAlternate);
      }
      if (node.type === AST_NODE_TYPES.ArrayExpression) {
        let nextState = state;
        for (const element of node.elements) {
          nextState = inspectExpression(element, nextState);
        }
        return nextState;
      }
      if (node.type === AST_NODE_TYPES.ObjectExpression) {
        let nextState = state;
        for (const prop of node.properties) {
          if (prop.type === AST_NODE_TYPES.SpreadElement) {
            nextState = inspectExpression(prop.argument, nextState);
          } else {
            if (prop.computed) {
              nextState = inspectExpression(prop.key, nextState);
            }
            if (!prop.method) {
              nextState = inspectExpression(prop.value, nextState);
            }
          }
        }
        return nextState;
      }
      return state;
    };

    const inspectVariableDeclaration = (
      declaration: TSESTree.VariableDeclaration,
      state: ReadonlySet<string>,
    ): ReadonlySet<string> => {
      let nextState = state;
      for (const declarator of declaration.declarations) {
        nextState = inspectExpression(declarator.init, nextState);
        if (declarator.id.type === AST_NODE_TYPES.Identifier) {
          const initRoot = readReceiverRoot(declarator.init, context.sourceCode);
          if (initRoot !== null && nextState.has(initRoot)) {
            nextState = new Set([...nextState, declarator.id.name]);
          }
        }
      }
      return nextState;
    };

    const inspectStatement = (
      statement: TSESTree.ProgramStatement | TSESTree.Statement,
      state: ReadonlySet<string>,
    ): ReadonlySet<string> => {
      if (statement.type === AST_NODE_TYPES.ExpressionStatement) {
        return inspectExpression(statement.expression, state);
      }
      if (statement.type === AST_NODE_TYPES.VariableDeclaration) {
        return inspectVariableDeclaration(statement, state);
      }
      if (statement.type === AST_NODE_TYPES.ExportNamedDeclaration) {
        return statement.declaration?.type === AST_NODE_TYPES.VariableDeclaration
          ? inspectVariableDeclaration(statement.declaration, state)
          : state;
      }
      if (statement.type === AST_NODE_TYPES.ExportDefaultDeclaration) {
        return inspectExpression(statement.declaration, state);
      }
      if (statement.type === AST_NODE_TYPES.ReturnStatement) {
        return inspectExpression(statement.argument, state);
      }
      if (statement.type === AST_NODE_TYPES.IfStatement) {
        const afterTest = inspectExpression(statement.test, state);
        const afterConsequent = inspectBranch(statement.consequent, afterTest);
        const afterAlternate = statement.alternate
          ? inspectBranch(statement.alternate, afterTest)
          : afterTest;
        return mergeStates(afterConsequent, afterAlternate);
      }
      return state;
    };

    const inspectStatementList = (
      statements: readonly (TSESTree.ProgramStatement | TSESTree.Statement)[],
      initialState: ReadonlySet<string>,
    ): ReadonlySet<string> =>
      statements.reduce<ReadonlySet<string>>(
        (state, statement) => inspectStatement(statement, state),
        initialState,
      );

    const inspectBranch = (
      statement: TSESTree.Statement,
      state: ReadonlySet<string>,
    ): ReadonlySet<string> => {
      if (statement.type === AST_NODE_TYPES.BlockStatement) {
        inheritedBlocks.add(statement);
        return inspectStatementList(statement.body, state);
      }
      return inspectStatement(statement, state);
    };

    return {
      Program(node) {
        inspectStatementList(node.body, EMPTY_STATE);
      },
      BlockStatement(node) {
        if (!inheritedBlocks.has(node)) {
          inspectStatementList(node.body, EMPTY_STATE);
        }
      },
    };
  },
});
