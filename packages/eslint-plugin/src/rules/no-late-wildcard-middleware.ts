import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { isTypeFile, normalizeFilename, readMemberPropertyName, readStaticString } from '../ast.ts';
import { createRule } from '../create-rule.ts';

const API_SRC_FILE_PATTERN = /(?:^|\/)apps\/api\/src\/.+\.[cm]?ts$/;
const TEST_OR_DECL_FILE_PATTERN = /\.(?:test|spec)\.[cm]?ts$|\.d\.[cm]?ts$/;
const REGISTER_ROUTES_PATTERN = /^(?:register.*Routes?|mount.*Routes?)$/;
const ROUTE_REGISTRATION_METHODS: ReadonlySet<string> = new Set(['openapi', 'route']);
const WILDCARD_PATHS: ReadonlySet<string> = new Set(['*', '/*']);
const USE_METHOD = 'use';
const OPENAPI_METHOD = 'openapi';
const MAX_ALIAS_DEPTH = 5;
const UNKNOWN_RECEIVER = '<unknown>';
const EMPTY_STATE: ReadonlySet<string> = new Set();

const isTargetApiFile = (filename: string): boolean => {
  const normalized = normalizeFilename(filename);
  if (isTypeFile(normalized) || TEST_OR_DECL_FILE_PATTERN.test(normalized)) {
    return false;
  }
  return API_SRC_FILE_PATTERN.test(normalized);
};

const unwrapExpression = (node: TSESTree.Node | null | undefined): TSESTree.Node | null => {
  if (!node) {
    return null;
  }
  if (
    node.type === AST_NODE_TYPES.TSSatisfiesExpression ||
    node.type === AST_NODE_TYPES.ChainExpression ||
    node.type === AST_NODE_TYPES.TSAsExpression ||
    node.type === AST_NODE_TYPES.TSNonNullExpression ||
    node.type === AST_NODE_TYPES.TSTypeAssertion ||
    node.type === AST_NODE_TYPES.TSInstantiationExpression
  ) {
    return unwrapExpression(node.expression);
  }
  return node;
};

const readImportedName = (specifier: TSESTree.ImportSpecifier): string =>
  specifier.imported.type === AST_NODE_TYPES.Identifier
    ? specifier.imported.name
    : specifier.imported.value;

const readPropertyKeyName = (property: TSESTree.Property): string | null => {
  if (!property.computed && property.key.type === AST_NODE_TYPES.Identifier) {
    return property.key.name;
  }
  return readStaticString(property.key);
};

const readDestructuredKeyForIdentifier = (identifier: TSESTree.Node): string | null => {
  const parent = identifier.parent;
  if (!parent) {
    return null;
  }
  const propertyNode =
    parent.type === AST_NODE_TYPES.AssignmentPattern && parent.left === identifier
      ? parent.parent
      : parent;
  if (
    propertyNode?.type !== AST_NODE_TYPES.Property ||
    propertyNode.parent?.type !== AST_NODE_TYPES.ObjectPattern
  ) {
    return null;
  }
  const targetValue =
    propertyNode.value.type === AST_NODE_TYPES.AssignmentPattern
      ? propertyNode.value.left
      : propertyNode.value;
  return targetValue === identifier ? readPropertyKeyName(propertyNode) : null;
};

const resolveStaticStringValue = (
  node: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
  depth = 0,
): string | null => {
  if (depth > MAX_ALIAS_DEPTH) {
    return null;
  }
  const target = unwrapExpression(node);
  if (!target) {
    return null;
  }
  const direct = readStaticString(target);
  if (direct !== null) {
    return direct;
  }
  if (target.type !== AST_NODE_TYPES.Identifier) {
    return null;
  }
  const variable = ASTUtils.findVariable(scope, target);
  const [definition] = variable?.defs ?? [];
  if (
    !variable ||
    variable.defs.length !== 1 ||
    definition?.node.type !== AST_NODE_TYPES.VariableDeclarator ||
    definition.node.id.type !== AST_NODE_TYPES.Identifier ||
    definition.parent?.type !== AST_NODE_TYPES.VariableDeclaration ||
    definition.parent.kind !== 'const'
  ) {
    return null;
  }
  return resolveStaticStringValue(definition.node.init, variable.scope, depth + 1);
};

const readResolvedMemberName = (
  member: TSESTree.MemberExpression,
  scope: TSESLint.Scope.Scope,
): string | null => {
  const direct = readMemberPropertyName(member);
  if (direct !== null) {
    return direct;
  }
  if (member.computed) {
    return resolveStaticStringValue(member.property, scope);
  }
  return null;
};

const resolveBoundOrAliasedMethodName = (
  node: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
  depth = 0,
): string | null => {
  if (depth > MAX_ALIAS_DEPTH) {
    return null;
  }
  const target = unwrapExpression(node);
  if (!target) {
    return null;
  }
  if (target.type === AST_NODE_TYPES.MemberExpression) {
    return readResolvedMemberName(target, scope);
  }
  if (
    target.type === AST_NODE_TYPES.CallExpression &&
    target.callee.type === AST_NODE_TYPES.MemberExpression &&
    readResolvedMemberName(target.callee, scope) === 'bind'
  ) {
    return resolveBoundOrAliasedMethodName(target.callee.object, scope, depth + 1);
  }
  if (target.type !== AST_NODE_TYPES.Identifier) {
    return null;
  }
  const variable = ASTUtils.findVariable(scope, target);
  const [definition] = variable?.defs ?? [];
  if (!variable || !definition) {
    return null;
  }
  if (
    definition.node.type !== AST_NODE_TYPES.VariableDeclarator ||
    definition.parent?.type !== AST_NODE_TYPES.VariableDeclaration ||
    definition.parent.kind !== 'const'
  ) {
    return null;
  }
  if (definition.node.id.type === AST_NODE_TYPES.ObjectPattern) {
    return readDestructuredKeyForIdentifier(definition.name);
  }
  if (definition.node.id.type === AST_NODE_TYPES.Identifier) {
    return resolveBoundOrAliasedMethodName(definition.node.init, variable.scope, depth + 1);
  }
  return null;
};

const isRegisterRoutesIdentifier = (
  identifier: TSESTree.Identifier,
  scope: TSESLint.Scope.Scope,
  depth = 0,
): boolean => {
  if (REGISTER_ROUTES_PATTERN.test(identifier.name)) {
    return true;
  }
  if (depth > MAX_ALIAS_DEPTH) {
    return false;
  }
  const variable = ASTUtils.findVariable(scope, identifier);
  const [definition] = variable?.defs ?? [];
  if (!variable || !definition) {
    return false;
  }
  if (definition.node.type === AST_NODE_TYPES.ImportSpecifier) {
    return REGISTER_ROUTES_PATTERN.test(readImportedName(definition.node));
  }
  if (
    definition.node.type !== AST_NODE_TYPES.VariableDeclarator ||
    definition.parent?.type !== AST_NODE_TYPES.VariableDeclaration ||
    definition.parent.kind !== 'const'
  ) {
    return false;
  }
  if (definition.node.id.type === AST_NODE_TYPES.ObjectPattern) {
    const key = readDestructuredKeyForIdentifier(definition.name);
    return key !== null && REGISTER_ROUTES_PATTERN.test(key);
  }
  if (definition.node.id.type === AST_NODE_TYPES.Identifier) {
    const init = unwrapExpression(definition.node.init);
    if (init?.type === AST_NODE_TYPES.Identifier) {
      return isRegisterRoutesIdentifier(init, variable.scope, depth + 1);
    }
    if (init?.type === AST_NODE_TYPES.MemberExpression) {
      const prop = readResolvedMemberName(init, variable.scope);
      return prop !== null && REGISTER_ROUTES_PATTERN.test(prop);
    }
  }
  return false;
};

const isOpenApiRouteRegistrationArguments = (
  call: TSESTree.CallExpression,
  scope: TSESLint.Scope.Scope,
): boolean => {
  if (call.arguments.some((arg) => arg.type === AST_NODE_TYPES.SpreadElement)) {
    return true;
  }
  if (call.arguments.length < 2) {
    return false;
  }
  return resolveStaticStringValue(call.arguments[0], scope) === null;
};

const isRouteRegistrationCall = (
  call: TSESTree.CallExpression,
  scope: TSESLint.Scope.Scope,
): boolean => {
  const callee = unwrapExpression(call.callee);
  if (!callee) {
    return false;
  }
  if (callee.type === AST_NODE_TYPES.Identifier) {
    if (isRegisterRoutesIdentifier(callee, scope)) {
      return true;
    }
    const aliasedMethod = resolveBoundOrAliasedMethodName(callee, scope);
    if (aliasedMethod === null || !ROUTE_REGISTRATION_METHODS.has(aliasedMethod)) {
      return false;
    }
    return aliasedMethod === OPENAPI_METHOD
      ? isOpenApiRouteRegistrationArguments(call, scope)
      : call.arguments.length >= 1;
  }
  if (callee.type === AST_NODE_TYPES.MemberExpression) {
    const memberName = readResolvedMemberName(callee, scope);
    if (memberName === null) {
      return false;
    }
    if (REGISTER_ROUTES_PATTERN.test(memberName)) {
      return true;
    }
    if (!ROUTE_REGISTRATION_METHODS.has(memberName)) {
      return false;
    }
    return memberName === OPENAPI_METHOD
      ? isOpenApiRouteRegistrationArguments(call, scope)
      : call.arguments.length >= 1;
  }
  return false;
};

const isUseCall = (call: TSESTree.CallExpression, scope: TSESLint.Scope.Scope): boolean => {
  const callee = unwrapExpression(call.callee);
  if (callee?.type === AST_NODE_TYPES.MemberExpression) {
    return readResolvedMemberName(callee, scope) === USE_METHOD;
  }
  if (callee?.type === AST_NODE_TYPES.Identifier) {
    return resolveBoundOrAliasedMethodName(callee, scope) === USE_METHOD;
  }
  return false;
};

const isWildcardUseCall = (call: TSESTree.CallExpression, scope: TSESLint.Scope.Scope): boolean => {
  const [firstArg] = call.arguments;
  if (!firstArg || !isUseCall(call, scope)) {
    return false;
  }
  if (firstArg.type === AST_NODE_TYPES.SpreadElement) {
    return true;
  }
  const pathValue = resolveStaticStringValue(firstArg, scope);
  if (pathValue !== null) {
    return WILDCARD_PATHS.has(pathValue);
  }
  return unwrapExpression(firstArg)?.type !== AST_NODE_TYPES.TemplateLiteral;
};

const readReceiverRoot = (node: TSESTree.Node | null | undefined): string | null => {
  const target = unwrapExpression(node);
  if (target?.type === AST_NODE_TYPES.Identifier) {
    return target.name;
  }
  if (target?.type === AST_NODE_TYPES.MemberExpression) {
    return readReceiverRoot(target.object);
  }
  if (target?.type === AST_NODE_TYPES.CallExpression) {
    const callee = unwrapExpression(target.callee);
    return callee?.type === AST_NODE_TYPES.MemberExpression
      ? readReceiverRoot(callee.object)
      : null;
  }
  return null;
};

const readRegisteredReceiver = (
  call: TSESTree.CallExpression,
  scope: TSESLint.Scope.Scope,
): string => {
  const callee = unwrapExpression(call.callee);
  if (callee?.type === AST_NODE_TYPES.Identifier) {
    return isRegisterRoutesIdentifier(callee, scope)
      ? (readReceiverRoot(call.arguments[0]) ?? UNKNOWN_RECEIVER)
      : UNKNOWN_RECEIVER;
  }
  if (callee?.type === AST_NODE_TYPES.MemberExpression) {
    const memberName = readResolvedMemberName(callee, scope);
    const receiverNode =
      memberName !== null && REGISTER_ROUTES_PATTERN.test(memberName)
        ? call.arguments[0]
        : callee.object;
    return readReceiverRoot(receiverNode) ?? UNKNOWN_RECEIVER;
  }
  return UNKNOWN_RECEIVER;
};

const readUseReceiver = (call: TSESTree.CallExpression): string | null => {
  const callee = unwrapExpression(call.callee);
  return callee?.type === AST_NODE_TYPES.MemberExpression ? readReceiverRoot(callee.object) : null;
};

const isLateForReceiver = (state: ReadonlySet<string>, receiver: string | null): boolean =>
  state.size > 0 && (receiver === null || state.has(receiver) || state.has(UNKNOWN_RECEIVER));

const mergeStates = (left: ReadonlySet<string>, right: ReadonlySet<string>): ReadonlySet<string> =>
  new Set([...left, ...right]);

const ASSIGNMENT_WRAPPER_TYPES: ReadonlySet<AST_NODE_TYPES> = new Set([
  AST_NODE_TYPES.AwaitExpression,
  AST_NODE_TYPES.ChainExpression,
  AST_NODE_TYPES.TSAsExpression,
  AST_NODE_TYPES.TSNonNullExpression,
  AST_NODE_TYPES.TSSatisfiesExpression,
  AST_NODE_TYPES.TSTypeAssertion,
  AST_NODE_TYPES.TSInstantiationExpression,
]);

const readAssignedBinding = (node: TSESTree.Node): string | null => {
  const parent = node.parent;
  if (!parent) {
    return null;
  }
  if (ASSIGNMENT_WRAPPER_TYPES.has(parent.type)) {
    return readAssignedBinding(parent);
  }
  if (
    parent.type === AST_NODE_TYPES.VariableDeclarator &&
    parent.init === node &&
    parent.id.type === AST_NODE_TYPES.Identifier
  ) {
    return parent.id.name;
  }
  if (
    parent.type === AST_NODE_TYPES.AssignmentExpression &&
    parent.right === node &&
    parent.left.type === AST_NODE_TYPES.Identifier
  ) {
    return parent.left.name;
  }
  return null;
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
    if (!isTargetApiFile(context.filename)) {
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
        const scope = context.sourceCode.getScope(node);
        if (isWildcardUseCall(node, scope) && isLateForReceiver(nextState, readUseReceiver(node))) {
          context.report({ node, messageId: 'lateWildcardMiddleware' });
        }
        if (isRouteRegistrationCall(node, scope)) {
          const assigned = readAssignedBinding(node);
          return new Set([
            ...nextState,
            readRegisteredReceiver(node, scope),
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
          const rightRoot = readReceiverRoot(node.right);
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
          const initRoot = readReceiverRoot(declarator.init);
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
