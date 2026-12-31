import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { findEnclosingFunction, readImportedName, readPropertyKeyName } from '../ast.ts';
import { createRule } from '../create-rule.ts';
import { climbWrappers, unwrapExpression } from '../expression.ts';
import { isApiSourceFile, isTestFile } from '../file-target.ts';
import { readInvocation } from '../invocation.ts';
import {
  isMethodReference,
  listPossibleInvocations,
  reachesOrigin,
  readResolvedMemberName,
  readResolvedPropertyKeyName,
  traceOrigins,
} from '../origin.ts';
import type { TraceOptions, ValueOrigin } from '../origin.type.ts';

const TEST_RUNNER_NAMES: ReadonlySet<string> = new Set(['it', 'test']);
const EXPECT_NAME = 'expect';
const EXPECT_VARIANTS: ReadonlySet<string> = new Set(['soft', 'poll']);
const EXPECT_CHAIN_MODIFIERS: ReadonlySet<string> = new Set(['not', 'resolves', 'rejects']);
const POSITIVE_EXPECT_MODIFIERS: ReadonlySet<string> = new Set(['resolves']);
const STATUS_EQUALITY_MATCHERS: ReadonlySet<string> = new Set(['toBe', 'toEqual', 'toStrictEqual']);
const OBJECT_MATCHERS: ReadonlySet<string> = new Set(['toEqual', 'toStrictEqual', 'toMatchObject']);
const BODY_READ_METHODS: ReadonlySet<string> = new Set(['json', 'text']);
const STATUS_PROPERTY = 'status';
const CODE_PROPERTY = 'code';
const AMBIGUOUS_HTTP_STATUSES: ReadonlySet<number> = new Set([400, 409]);
const MAX_TRACK_DEPTH = 5;
const TRACE_OPTIONS: TraceOptions = { mutable: true };

const unwrapCheckedOrChain = (node: TSESTree.Node | null | undefined): TSESTree.Node | null => {
  const checked = unwrapExpression(node, { wrappers: 'checked' });
  return checked?.type === AST_NODE_TYPES.ChainExpression
    ? unwrapCheckedOrChain(checked.expression)
    : checked;
};

const isUnresolvedIdentifier = (
  identifier: TSESTree.Identifier,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean =>
  (ASTUtils.findVariable(sourceCode.getScope(identifier), identifier)?.defs ?? []).length === 0;

const findConstVariable = (
  identifier: TSESTree.Identifier,
  scope: TSESLint.Scope.Scope,
): {
  readonly declarator: TSESTree.VariableDeclarator;
  readonly definition: TSESLint.Scope.Definition;
  readonly scope: TSESLint.Scope.Scope;
} | null => {
  const variable = ASTUtils.findVariable(scope, identifier);
  const [definition] = variable?.defs ?? [];
  if (
    !variable ||
    variable.defs.length !== 1 ||
    !definition ||
    definition.type !== 'Variable' ||
    definition.node.type !== AST_NODE_TYPES.VariableDeclarator ||
    definition.parent?.type !== AST_NODE_TYPES.VariableDeclaration ||
    definition.parent.kind !== 'const'
  ) {
    return null;
  }
  return { declarator: definition.node, definition, scope: variable.scope };
};

const readDirectDestructuredKey = (identifier: TSESTree.Node): string | null => {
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

const isTestRunnerOrigin = (
  origin: ValueOrigin,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  if (origin.path.some((segment) => segment !== null && TEST_RUNNER_NAMES.has(segment))) {
    return true;
  }
  if (origin.node.type === AST_NODE_TYPES.ImportSpecifier) {
    return TEST_RUNNER_NAMES.has(readImportedName(origin.node));
  }
  return (
    origin.node.type === AST_NODE_TYPES.Identifier &&
    TEST_RUNNER_NAMES.has(origin.node.name) &&
    isUnresolvedIdentifier(origin.node, sourceCode)
  );
};

const listInnerCallees = (node: TSESTree.Node): readonly TSESTree.Node[] => {
  if (node.type === AST_NODE_TYPES.CallExpression) {
    return [readInvocation(node).callee];
  }
  return node.type === AST_NODE_TYPES.TaggedTemplateExpression ? [node.tag] : [];
};

const isTestRunnerCallee = (
  callees: readonly TSESTree.Node[],
  sourceCode: Readonly<TSESLint.SourceCode>,
  expanded: ReadonlySet<TSESTree.Node> = new Set(),
): boolean => {
  const origins = callees.flatMap((callee) => traceOrigins(callee, sourceCode, TRACE_OPTIONS));
  if (origins.some((origin) => isTestRunnerOrigin(origin, sourceCode))) {
    return true;
  }
  const pending = new Set(origins.map(({ node }) => node).filter((node) => !expanded.has(node)));
  return (
    pending.size > 0 &&
    isTestRunnerCallee(
      [...pending].flatMap(listInnerCallees),
      sourceCode,
      new Set([...expanded, ...pending]),
    )
  );
};

const isTestCallbackNode = (
  node: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  if (!ASTUtils.isFunction(node)) {
    return false;
  }
  const outer = climbWrappers(node);
  const parent = outer.parent;
  if (parent?.type !== AST_NODE_TYPES.CallExpression) {
    return false;
  }
  if (!parent.arguments.some((argument) => argument === outer)) {
    return false;
  }
  return isTestRunnerCallee([parent.callee], sourceCode);
};

const findEnclosingTestCallback = (
  node: TSESTree.Node | undefined,
  sourceCode: Readonly<TSESLint.SourceCode>,
): TSESTree.Node | undefined => {
  const parent = node?.parent;
  if (!parent) {
    return undefined;
  }
  return isTestCallbackNode(parent, sourceCode)
    ? parent
    : findEnclosingTestCallback(parent, sourceCode);
};

const stripExpectVariant = (path: ValueOrigin['path']): ValueOrigin['path'] => {
  const last = path.at(-1);
  return last !== undefined && last !== null && EXPECT_VARIANTS.has(last)
    ? path.slice(0, -1)
    : path;
};

const isExpectOrigin = (
  origin: ValueOrigin,
  sourceCode: Readonly<TSESLint.SourceCode>,
  allowVariant: boolean,
): boolean => {
  const basePath = allowVariant ? stripExpectVariant(origin.path) : origin.path;
  if (basePath.length > 0) {
    return basePath.at(-1) === EXPECT_NAME;
  }
  if (origin.node.type === AST_NODE_TYPES.ImportSpecifier) {
    return readImportedName(origin.node) === EXPECT_NAME;
  }
  return (
    origin.node.type === AST_NODE_TYPES.Identifier &&
    origin.node.name === EXPECT_NAME &&
    isUnresolvedIdentifier(origin.node, sourceCode)
  );
};

const listExpectFirstArguments = (
  origins: readonly ValueOrigin[],
  allowedModifiers: ReadonlySet<string>,
  sourceCode: Readonly<TSESLint.SourceCode>,
): readonly TSESTree.CallExpressionArgument[] =>
  origins.flatMap(({ node, path }) => {
    if (
      node.type !== AST_NODE_TYPES.CallExpression ||
      !path.every((segment) => segment !== null && allowedModifiers.has(segment))
    ) {
      return [];
    }
    return listPossibleInvocations(node, sourceCode, TRACE_OPTIONS).flatMap((invocation) => {
      if (
        invocation.kind === 'bind' ||
        !traceOrigins(invocation.callee, sourceCode, TRACE_OPTIONS).some((origin) =>
          isExpectOrigin(origin, sourceCode, true),
        )
      ) {
        return [];
      }
      const firstArg = invocation.arguments?.[0];
      return firstArg === undefined ? [] : [firstArg];
    });
  });

const isStatusExpression = (
  node: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean =>
  reachesOrigin(
    traceOrigins(node, sourceCode, TRACE_OPTIONS),
    (origin) => origin.path.at(-1) === STATUS_PROPERTY,
    (originNode) => {
      if (originNode.type === AST_NODE_TYPES.ArrowFunctionExpression) {
        if (originNode.body.type !== AST_NODE_TYPES.BlockStatement) {
          return traceOrigins(originNode.body, sourceCode, TRACE_OPTIONS);
        }
        return originNode.body.body.flatMap((statement) =>
          statement.type === AST_NODE_TYPES.ReturnStatement && statement.argument !== null
            ? traceOrigins(statement.argument, sourceCode, TRACE_OPTIONS)
            : [],
        );
      }
      if (originNode.type === AST_NODE_TYPES.CallExpression) {
        return listPossibleInvocations(originNode, sourceCode, TRACE_OPTIONS).flatMap(
          (invocation) => {
            const firstArg = invocation.arguments?.[0];
            return invocation.kind !== 'bind' &&
              firstArg !== undefined &&
              isMethodReference(invocation.callee, sourceCode, 'then')
              ? traceOrigins(firstArg, sourceCode, TRACE_OPTIONS)
              : [];
          },
        );
      }
      return [];
    },
  );

const isAmbiguousStatusValue = (
  node: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean =>
  traceOrigins(node, sourceCode, TRACE_OPTIONS).some(
    ({ node: originNode, path }) =>
      path.length === 0 &&
      originNode.type === AST_NODE_TYPES.Literal &&
      typeof originNode.value === 'number' &&
      AMBIGUOUS_HTTP_STATUSES.has(originNode.value),
  );

const isExpectObjectContainingCallee = (
  callee: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean =>
  traceOrigins(callee, sourceCode, TRACE_OPTIONS).some(
    (origin) =>
      origin.path.at(-1) === 'objectContaining' &&
      isExpectOrigin({ node: origin.node, path: origin.path.slice(0, -1) }, sourceCode, false),
  );

const listEffectiveProperties = (
  object: TSESTree.ObjectExpression,
  sourceCode: Readonly<TSESLint.SourceCode>,
): TSESTree.ObjectExpression['properties'] => {
  const lastStatusIndex = object.properties.findLastIndex(
    (property) =>
      property.type === AST_NODE_TYPES.Property &&
      readResolvedPropertyKeyName(property, sourceCode) === STATUS_PROPERTY,
  );
  return object.properties.slice(Math.max(lastStatusIndex, 0));
};

const hasAmbiguousStatusProperty = (
  node: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean =>
  reachesOrigin(
    traceOrigins(node, sourceCode, TRACE_OPTIONS),
    ({ node: originNode, path }) =>
      path.length === 0 &&
      originNode.type === AST_NODE_TYPES.ObjectExpression &&
      listEffectiveProperties(originNode, sourceCode).some(
        (property) =>
          property.type === AST_NODE_TYPES.Property &&
          readResolvedPropertyKeyName(property, sourceCode) === STATUS_PROPERTY &&
          isAmbiguousStatusValue(property.value, sourceCode),
      ),
    (originNode) => {
      if (originNode.type === AST_NODE_TYPES.ObjectExpression) {
        return listEffectiveProperties(originNode, sourceCode).flatMap((property) =>
          property.type === AST_NODE_TYPES.SpreadElement
            ? traceOrigins(property.argument, sourceCode, TRACE_OPTIONS)
            : [],
        );
      }
      if (originNode.type === AST_NODE_TYPES.CallExpression) {
        return listPossibleInvocations(originNode, sourceCode, TRACE_OPTIONS).flatMap(
          (invocation) => {
            const firstArg = invocation.arguments?.[0];
            return invocation.kind !== 'bind' &&
              firstArg !== undefined &&
              isExpectObjectContainingCallee(invocation.callee, sourceCode)
              ? traceOrigins(firstArg, sourceCode, TRACE_OPTIONS)
              : [];
          },
        );
      }
      return [];
    },
  );

const isAmbiguousStatusAssertion = (
  call: TSESTree.CallExpression,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean =>
  listPossibleInvocations(call, sourceCode, TRACE_OPTIONS).some((invocation) => {
    if (invocation.kind === 'bind') {
      return false;
    }
    const firstArg = invocation.arguments?.[0];
    if (firstArg === undefined) {
      return false;
    }
    const thisOrigins =
      invocation.kind !== 'direct' && invocation.thisArgument !== null
        ? traceOrigins(invocation.thisArgument, sourceCode, TRACE_OPTIONS)
        : [];
    return traceOrigins(invocation.callee, sourceCode, TRACE_OPTIONS).some((origin) => {
      const matcherName = origin.path.at(-1);
      if (
        matcherName === undefined ||
        matcherName === null ||
        (!STATUS_EQUALITY_MATCHERS.has(matcherName) && !OBJECT_MATCHERS.has(matcherName))
      ) {
        return false;
      }
      const receiverOrigins: readonly ValueOrigin[] = [
        { node: origin.node, path: origin.path.slice(0, -1) },
        ...thisOrigins,
      ];
      const expectArgs = listExpectFirstArguments(
        receiverOrigins,
        POSITIVE_EXPECT_MODIFIERS,
        sourceCode,
      );
      if (expectArgs.length === 0) {
        return false;
      }
      if (
        STATUS_EQUALITY_MATCHERS.has(matcherName) &&
        isAmbiguousStatusValue(firstArg, sourceCode) &&
        expectArgs.some((arg) => isStatusExpression(arg, sourceCode))
      ) {
        return true;
      }
      return OBJECT_MATCHERS.has(matcherName) && hasAmbiguousStatusProperty(firstArg, sourceCode);
    });
  });

const isDirectExpectIdentifier = (
  identifier: TSESTree.Identifier,
  scope: TSESLint.Scope.Scope,
  sourceCode: Readonly<TSESLint.SourceCode>,
  depth = 0,
): boolean => {
  if (depth > MAX_TRACK_DEPTH) {
    return false;
  }
  const variable = ASTUtils.findVariable(scope, identifier);
  if (!variable || variable.defs.length === 0) {
    return identifier.name === EXPECT_NAME;
  }
  const [definition] = variable.defs;
  if (!definition) {
    return false;
  }
  if (definition.node.type === AST_NODE_TYPES.ImportSpecifier) {
    return readImportedName(definition.node) === EXPECT_NAME;
  }
  if (definition.type === 'Parameter') {
    return (
      variable.references.every((reference) => !reference.isWrite()) &&
      readDirectDestructuredKey(definition.name) === EXPECT_NAME
    );
  }
  const found = findConstVariable(identifier, scope);
  if (!found) {
    return false;
  }
  if (found.declarator.id.type === AST_NODE_TYPES.ObjectPattern) {
    return readDirectDestructuredKey(found.definition.name) === EXPECT_NAME;
  }
  if (found.declarator.id.type === AST_NODE_TYPES.Identifier) {
    const init = unwrapCheckedOrChain(found.declarator.init);
    if (init?.type === AST_NODE_TYPES.Identifier) {
      return isDirectExpectIdentifier(init, found.scope, sourceCode, depth + 1);
    }
    if (init?.type === AST_NODE_TYPES.MemberExpression) {
      return readResolvedMemberName(init, sourceCode) === EXPECT_NAME;
    }
  }
  return false;
};

const isDirectExpectBase = (
  node: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  const target = unwrapCheckedOrChain(node);
  if (!target) {
    return false;
  }
  if (target.type === AST_NODE_TYPES.Identifier) {
    return isDirectExpectIdentifier(target, scope, sourceCode);
  }
  if (target.type === AST_NODE_TYPES.MemberExpression) {
    return readResolvedMemberName(target, sourceCode) === EXPECT_NAME;
  }
  return false;
};

const isDirectExpectCallee = (
  callee: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  const target = unwrapCheckedOrChain(callee);
  if (!target) {
    return false;
  }
  if (isDirectExpectBase(target, scope, sourceCode)) {
    return true;
  }
  if (target.type === AST_NODE_TYPES.MemberExpression) {
    const propName = readResolvedMemberName(target, sourceCode);
    return (
      propName !== null &&
      EXPECT_VARIANTS.has(propName) &&
      isDirectExpectBase(target.object, scope, sourceCode)
    );
  }
  return false;
};

const resolveDirectExpectCall = (
  node: TSESTree.Node | null | undefined,
  allowedModifiers: ReadonlySet<string>,
  scope: TSESLint.Scope.Scope,
  sourceCode: Readonly<TSESLint.SourceCode>,
  depth = 0,
): TSESTree.CallExpression | null => {
  if (depth > MAX_TRACK_DEPTH) {
    return null;
  }
  const target = unwrapCheckedOrChain(node);
  if (!target) {
    return null;
  }
  if (target.type === AST_NODE_TYPES.CallExpression) {
    return isDirectExpectCallee(target.callee, scope, sourceCode) ? target : null;
  }
  if (target.type === AST_NODE_TYPES.MemberExpression) {
    const modifier = readResolvedMemberName(target, sourceCode);
    if (modifier !== null && allowedModifiers.has(modifier)) {
      return resolveDirectExpectCall(target.object, allowedModifiers, scope, sourceCode, depth + 1);
    }
    return null;
  }
  if (target.type === AST_NODE_TYPES.Identifier) {
    const found = findConstVariable(target, scope);
    if (found && found.declarator.id.type === AST_NODE_TYPES.Identifier) {
      return resolveDirectExpectCall(
        found.declarator.init,
        allowedModifiers,
        found.scope,
        sourceCode,
        depth + 1,
      );
    }
  }
  return null;
};

const resolveAliasedBodyReadMethod = (
  identifier: TSESTree.Identifier,
  scope: TSESLint.Scope.Scope,
  sourceCode: Readonly<TSESLint.SourceCode>,
  depth = 0,
): string | null => {
  if (depth > MAX_TRACK_DEPTH) {
    return null;
  }
  const found = findConstVariable(identifier, scope);
  if (!found) {
    return null;
  }
  if (found.declarator.id.type === AST_NODE_TYPES.ObjectPattern) {
    return readDirectDestructuredKey(found.definition.name);
  }
  if (found.declarator.id.type === AST_NODE_TYPES.Identifier) {
    const init = unwrapCheckedOrChain(found.declarator.init);
    if (init?.type === AST_NODE_TYPES.MemberExpression) {
      return readResolvedMemberName(init, sourceCode);
    }
    if (
      init?.type === AST_NODE_TYPES.CallExpression &&
      init.callee.type === AST_NODE_TYPES.MemberExpression &&
      readResolvedMemberName(init.callee, sourceCode) === 'bind' &&
      init.callee.object.type === AST_NODE_TYPES.MemberExpression
    ) {
      return readResolvedMemberName(init.callee.object, sourceCode);
    }
    if (init?.type === AST_NODE_TYPES.Identifier) {
      return resolveAliasedBodyReadMethod(init, found.scope, sourceCode, depth + 1);
    }
  }
  return null;
};

const isResponseBodyReadCall = (
  call: TSESTree.CallExpression,
  scope: TSESLint.Scope.Scope,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  if (call.arguments.length !== 0) {
    return false;
  }
  const callee = unwrapCheckedOrChain(call.callee);
  if (!callee) {
    return false;
  }
  if (callee.type === AST_NODE_TYPES.MemberExpression) {
    const methodName = readResolvedMemberName(callee, sourceCode);
    return methodName !== null && BODY_READ_METHODS.has(methodName);
  }
  if (callee.type === AST_NODE_TYPES.Identifier) {
    const methodName = resolveAliasedBodyReadMethod(callee, scope, sourceCode);
    return methodName !== null && BODY_READ_METHODS.has(methodName);
  }
  return false;
};

const unwrapDirectObjectContaining = (
  node: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
  sourceCode: Readonly<TSESLint.SourceCode>,
): TSESTree.ObjectExpression | null => {
  const target = unwrapCheckedOrChain(node);
  if (!target) {
    return null;
  }
  if (target.type === AST_NODE_TYPES.ObjectExpression) {
    return target;
  }
  if (
    target.type === AST_NODE_TYPES.CallExpression &&
    target.callee.type === AST_NODE_TYPES.MemberExpression &&
    readResolvedMemberName(target.callee, sourceCode) === 'objectContaining' &&
    isDirectExpectBase(target.callee.object, scope, sourceCode)
  ) {
    const first = unwrapCheckedOrChain(target.arguments[0]);
    return first?.type === AST_NODE_TYPES.ObjectExpression ? first : null;
  }
  return null;
};

const containsCodeAccess = (
  node: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
  sourceCode: Readonly<TSESLint.SourceCode>,
  depth = 0,
): boolean => {
  if (depth > MAX_TRACK_DEPTH) {
    return false;
  }
  const target = unwrapCheckedOrChain(node);
  if (!target) {
    return false;
  }
  if (target.type === AST_NODE_TYPES.MemberExpression) {
    if (readResolvedMemberName(target, sourceCode) === CODE_PROPERTY) {
      return true;
    }
    return (
      containsCodeAccess(target.object, scope, sourceCode, depth + 1) ||
      (target.computed && containsCodeAccess(target.property, scope, sourceCode, depth + 1))
    );
  }
  if (target.type === AST_NODE_TYPES.CallExpression) {
    return (
      containsCodeAccess(target.callee, scope, sourceCode, depth + 1) ||
      target.arguments.some((arg) => containsCodeAccess(arg, scope, sourceCode, depth + 1))
    );
  }
  if (
    target.type === AST_NODE_TYPES.AwaitExpression ||
    target.type === AST_NODE_TYPES.SpreadElement ||
    target.type === AST_NODE_TYPES.UnaryExpression
  ) {
    return containsCodeAccess(target.argument, scope, sourceCode, depth + 1);
  }
  if (
    target.type === AST_NODE_TYPES.LogicalExpression ||
    target.type === AST_NODE_TYPES.BinaryExpression
  ) {
    return (
      containsCodeAccess(target.left, scope, sourceCode, depth + 1) ||
      containsCodeAccess(target.right, scope, sourceCode, depth + 1)
    );
  }
  if (target.type === AST_NODE_TYPES.ConditionalExpression) {
    return (
      containsCodeAccess(target.consequent, scope, sourceCode, depth + 1) ||
      containsCodeAccess(target.alternate, scope, sourceCode, depth + 1)
    );
  }
  if (target.type === AST_NODE_TYPES.ArrayExpression) {
    return target.elements.some((el) => containsCodeAccess(el, scope, sourceCode, depth + 1));
  }
  if (target.type === AST_NODE_TYPES.ArrowFunctionExpression) {
    if (target.body.type !== AST_NODE_TYPES.BlockStatement) {
      return containsCodeAccess(target.body, scope, sourceCode, depth + 1);
    }
    return target.body.body.some(
      (stmt) =>
        stmt.type === AST_NODE_TYPES.ReturnStatement &&
        containsCodeAccess(stmt.argument, scope, sourceCode, depth + 1),
    );
  }
  if (target.type === AST_NODE_TYPES.Identifier) {
    const found = findConstVariable(target, scope);
    if (!found) {
      return false;
    }
    if (readDirectDestructuredKey(found.definition.name) === CODE_PROPERTY) {
      return true;
    }
    if (found.declarator.id.type === AST_NODE_TYPES.Identifier) {
      return containsCodeAccess(found.declarator.init, found.scope, sourceCode, depth + 1);
    }
  }
  return false;
};

const containsCodePropertyInObject = (
  node: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
  sourceCode: Readonly<TSESLint.SourceCode>,
  depth = 0,
): boolean => {
  if (depth > MAX_TRACK_DEPTH) {
    return false;
  }
  const objectExpr = unwrapDirectObjectContaining(node, scope, sourceCode);
  if (!objectExpr) {
    return false;
  }
  for (const prop of objectExpr.properties) {
    if (prop.type !== AST_NODE_TYPES.Property) {
      continue;
    }
    if (readPropertyKeyName(prop) === CODE_PROPERTY) {
      return true;
    }
    if (containsCodePropertyInObject(prop.value, scope, sourceCode, depth + 1)) {
      return true;
    }
  }
  return false;
};

const isCodeAssertionCall = (
  call: TSESTree.CallExpression,
  scope: TSESLint.Scope.Scope,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  const callee = unwrapCheckedOrChain(call.callee);
  if (callee?.type !== AST_NODE_TYPES.MemberExpression) {
    return false;
  }
  const matcherName = readResolvedMemberName(callee, sourceCode);
  if (matcherName === null) {
    return false;
  }
  const expectCall = resolveDirectExpectCall(
    callee.object,
    EXPECT_CHAIN_MODIFIERS,
    scope,
    sourceCode,
  );
  if (!expectCall) {
    return false;
  }
  if (containsCodeAccess(expectCall.arguments[0], scope, sourceCode)) {
    return true;
  }
  if (call.arguments.some((arg) => containsCodeAccess(arg, scope, sourceCode))) {
    return true;
  }
  return (
    OBJECT_MATCHERS.has(matcherName) &&
    containsCodePropertyInObject(call.arguments[0], scope, sourceCode)
  );
};

export const noAmbiguousHttpErrorAssertionRule = createRule<[], 'ambiguousHttpErrorAssertion'>({
  name: 'no-ambiguous-http-error-assertion',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require HTTP 400 / 409 status assertions in apps/api tests to also read response body (.json() or .text()) and assert error.code',
    },
    schema: [],
    messages: {
      ambiguousHttpErrorAssertion:
        "HTTP 400 は 'INVALID_ARGUMENT'（入力値の検証エラー等）と 'FAILED_PRECONDITION'（keel の実行条件・読み取りの上限違反等）、409 は 'ABORTED'（楽観ロック競合等）・'ALREADY_EXISTS'（一意制約違反等）・'STATE_CONFLICT'（状態・件数・参照など業務データの不整合等）にマッピングされるため、ステータスコード 400 / 409 のみの検証は曖昧で禁止です。validateZodSchema(ApiErrorResponseSchema, await res.json()) 等でレスポンスボディを読み取り、error.code（例: expect(body.error.code).toBe('ALREADY_EXISTS')）まで検証してください。",
    },
  },
  defaultOptions: [],
  create(context) {
    if (!isApiSourceFile(context.filename) || !isTestFile(context.filename)) {
      return {};
    }

    const { sourceCode } = context;

    const callbackRecords = new Map<
      TSESTree.Node,
      {
        readonly statusAssertions: TSESTree.CallExpression[];
        hasBodyRead: boolean;
        hasCodeAssertion: boolean;
      }
    >();

    const getOrCreateRecord = (
      callbackNode: TSESTree.Node,
    ): {
      readonly statusAssertions: TSESTree.CallExpression[];
      hasBodyRead: boolean;
      hasCodeAssertion: boolean;
    } => {
      const existing = callbackRecords.get(callbackNode);
      if (existing) {
        return existing;
      }
      const created = {
        statusAssertions: [],
        hasBodyRead: false,
        hasCodeAssertion: false,
      };
      callbackRecords.set(callbackNode, created);
      return created;
    };

    return {
      CallExpression(node) {
        const ownerNode =
          findEnclosingTestCallback(node, sourceCode) ??
          findEnclosingFunction(node) ??
          sourceCode.ast;
        const scope = sourceCode.getScope(node);
        const record = getOrCreateRecord(ownerNode);
        if (isResponseBodyReadCall(node, scope, sourceCode)) {
          record.hasBodyRead = true;
        }
        if (isCodeAssertionCall(node, scope, sourceCode)) {
          record.hasCodeAssertion = true;
        }
        if (isAmbiguousStatusAssertion(node, sourceCode)) {
          record.statusAssertions.push(node);
        }
      },
      'Program:exit'() {
        for (const record of callbackRecords.values()) {
          if (record.hasBodyRead && record.hasCodeAssertion) {
            continue;
          }
          for (const assertionNode of record.statusAssertions) {
            context.report({
              node: assertionNode,
              messageId: 'ambiguousHttpErrorAssertion',
            });
          }
        }
      },
    };
  },
});
