import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import {
  findObjectProperty,
  normalizeFilename,
  readMemberPropertyName,
  readStaticString,
} from '../ast.ts';
import { createRule } from '../create-rule.ts';

const API_TEST_FILE_PATTERN = /(?:^|\/)apps\/api\/src\/.+\.(?:test|spec)\.(?:[cm]?ts|tsx)$/;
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

const isAmbiguousStatus = (value: number | null): boolean =>
  value !== null && AMBIGUOUS_HTTP_STATUSES.has(value);

const isTargetApiTestFile = (filename: string): boolean =>
  API_TEST_FILE_PATTERN.test(normalizeFilename(filename));

const isFunctionNode = (node: TSESTree.Node): boolean =>
  node.type === AST_NODE_TYPES.ArrowFunctionExpression ||
  node.type === AST_NODE_TYPES.FunctionExpression ||
  node.type === AST_NODE_TYPES.FunctionDeclaration;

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

const resolveStaticStringValue = (
  node: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
  depth = 0,
): string | null => {
  if (depth > MAX_TRACK_DEPTH) {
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
  const found = findConstVariable(target, scope);
  if (!found || found.declarator.id.type !== AST_NODE_TYPES.Identifier) {
    return null;
  }
  return resolveStaticStringValue(found.declarator.init, found.scope, depth + 1);
};

const readResolvedMemberName = (
  member: TSESTree.MemberExpression,
  scope: TSESLint.Scope.Scope,
): string | null => {
  const direct = readMemberPropertyName(member);
  if (direct !== null) {
    return direct;
  }
  return member.computed ? resolveStaticStringValue(member.property, scope) : null;
};

const isNamedImportOrGlobal = (
  identifier: TSESTree.Identifier,
  allowedNames: ReadonlySet<string>,
  scope: TSESLint.Scope.Scope,
  depth = 0,
): boolean => {
  if (depth > MAX_TRACK_DEPTH) {
    return false;
  }
  const variable = ASTUtils.findVariable(scope, identifier);
  if (!variable || variable.defs.length === 0) {
    return allowedNames.has(identifier.name);
  }
  const [definition] = variable.defs;
  if (!definition) {
    return false;
  }
  if (definition.node.type === AST_NODE_TYPES.ImportSpecifier) {
    return allowedNames.has(readImportedName(definition.node));
  }
  const found = findConstVariable(identifier, scope);
  if (!found) {
    return false;
  }
  if (found.declarator.id.type === AST_NODE_TYPES.ObjectPattern) {
    const key = readDestructuredKeyForIdentifier(found.definition.name);
    return key !== null && allowedNames.has(key);
  }
  if (found.declarator.id.type === AST_NODE_TYPES.Identifier) {
    const init = unwrapExpression(found.declarator.init);
    if (init?.type === AST_NODE_TYPES.Identifier) {
      return isNamedImportOrGlobal(init, allowedNames, found.scope, depth + 1);
    }
    if (init?.type === AST_NODE_TYPES.MemberExpression) {
      const prop = readResolvedMemberName(init, found.scope);
      return prop !== null && allowedNames.has(prop);
    }
  }
  return false;
};

const isTestRunnerCallee = (
  node: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
  depth = 0,
): boolean => {
  if (depth > MAX_TRACK_DEPTH) {
    return false;
  }
  const target = unwrapExpression(node);
  if (!target) {
    return false;
  }
  if (target.type === AST_NODE_TYPES.CallExpression) {
    return isTestRunnerCallee(target.callee, scope, depth + 1);
  }
  if (target.type === AST_NODE_TYPES.TaggedTemplateExpression) {
    return isTestRunnerCallee(target.tag, scope, depth + 1);
  }
  if (target.type === AST_NODE_TYPES.Identifier) {
    return isNamedImportOrGlobal(target, TEST_RUNNER_NAMES, scope, depth + 1);
  }
  if (target.type === AST_NODE_TYPES.MemberExpression) {
    if (isTestRunnerCallee(target.object, scope, depth + 1)) {
      return true;
    }
    const propName = readResolvedMemberName(target, scope);
    return propName !== null && TEST_RUNNER_NAMES.has(propName);
  }
  return false;
};

const isTestCallbackNode = (
  node: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  if (!isFunctionNode(node)) {
    return false;
  }
  const parent = node.parent;
  if (parent?.type !== AST_NODE_TYPES.CallExpression) {
    return false;
  }
  if (!parent.arguments.some((argument) => argument === node)) {
    return false;
  }
  return isTestRunnerCallee(parent.callee, sourceCode.getScope(parent));
};

const findEnclosingTestCallback = (
  node: TSESTree.Node | undefined,
  sourceCode: Readonly<TSESLint.SourceCode>,
): TSESTree.Node | undefined => {
  let current = node?.parent;
  while (current) {
    if (isTestCallbackNode(current, sourceCode)) {
      return current;
    }
    current = current.parent;
  }
  return undefined;
};

const findEnclosingFunction = (node: TSESTree.Node): TSESTree.Node | undefined => {
  let current = node.parent;
  while (current) {
    if (isFunctionNode(current)) {
      return current;
    }
    current = current.parent;
  }
  return undefined;
};

const EXPECT_NAMES: ReadonlySet<string> = new Set([EXPECT_NAME]);

const isExpectBase = (
  node: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
): boolean => {
  const target = unwrapExpression(node);
  if (!target) {
    return false;
  }
  if (target.type === AST_NODE_TYPES.Identifier) {
    return isNamedImportOrGlobal(target, EXPECT_NAMES, scope);
  }
  if (target.type === AST_NODE_TYPES.MemberExpression) {
    return readResolvedMemberName(target, scope) === EXPECT_NAME;
  }
  return false;
};

const isExpectCallee = (
  callee: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
): boolean => {
  const target = unwrapExpression(callee);
  if (!target) {
    return false;
  }
  if (isExpectBase(target, scope)) {
    return true;
  }
  if (target.type === AST_NODE_TYPES.MemberExpression) {
    const propName = readResolvedMemberName(target, scope);
    return propName !== null && EXPECT_VARIANTS.has(propName) && isExpectBase(target.object, scope);
  }
  return false;
};

const resolveExpectCallFromReceiver = (
  node: TSESTree.Node | null | undefined,
  allowedModifiers: ReadonlySet<string>,
  scope: TSESLint.Scope.Scope,
  depth = 0,
): TSESTree.CallExpression | null => {
  if (depth > MAX_TRACK_DEPTH) {
    return null;
  }
  const target = unwrapExpression(node);
  if (!target) {
    return null;
  }
  if (target.type === AST_NODE_TYPES.CallExpression) {
    return isExpectCallee(target.callee, scope) ? target : null;
  }
  if (target.type === AST_NODE_TYPES.MemberExpression) {
    const modifier = readResolvedMemberName(target, scope);
    if (modifier !== null && allowedModifiers.has(modifier)) {
      return resolveExpectCallFromReceiver(target.object, allowedModifiers, scope, depth + 1);
    }
    return null;
  }
  if (target.type === AST_NODE_TYPES.Identifier) {
    const found = findConstVariable(target, scope);
    if (found && found.declarator.id.type === AST_NODE_TYPES.Identifier) {
      return resolveExpectCallFromReceiver(
        found.declarator.init,
        allowedModifiers,
        found.scope,
        depth + 1,
      );
    }
  }
  return null;
};

const resolveConstObject = (
  node: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
  depth: number,
): { readonly object: TSESTree.ObjectExpression; readonly scope: TSESLint.Scope.Scope } | null => {
  if (depth > MAX_TRACK_DEPTH) {
    return null;
  }
  const target = unwrapExpression(node);
  if (!target) {
    return null;
  }
  if (target.type === AST_NODE_TYPES.ObjectExpression) {
    return { object: target, scope };
  }
  if (target.type !== AST_NODE_TYPES.Identifier) {
    return null;
  }
  const found = findConstVariable(target, scope);
  if (!found || found.declarator.id.type !== AST_NODE_TYPES.Identifier) {
    return null;
  }
  return resolveConstObject(found.declarator.init, found.scope, depth + 1);
};

const readStaticNumber = (
  node: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
  depth = 0,
): number | null => {
  if (depth > MAX_TRACK_DEPTH) {
    return null;
  }
  const target = unwrapExpression(node);
  if (!target) {
    return null;
  }
  if (target.type === AST_NODE_TYPES.Literal && typeof target.value === 'number') {
    return target.value;
  }
  if (target.type === AST_NODE_TYPES.MemberExpression) {
    const key = readResolvedMemberName(target, scope);
    if (key === null) {
      return null;
    }
    const resolvedObj = resolveConstObject(target.object, scope, depth + 1);
    const prop = resolvedObj ? findObjectProperty(resolvedObj.object, key) : undefined;
    return prop && resolvedObj ? readStaticNumber(prop.value, resolvedObj.scope, depth + 1) : null;
  }
  if (target.type === AST_NODE_TYPES.Identifier) {
    const found = findConstVariable(target, scope);
    if (!found) {
      return null;
    }
    if (found.declarator.id.type === AST_NODE_TYPES.Identifier) {
      return readStaticNumber(found.declarator.init, found.scope, depth + 1);
    }
    if (found.declarator.id.type === AST_NODE_TYPES.ObjectPattern) {
      const key = readDestructuredKeyForIdentifier(found.definition.name);
      const resolvedObj =
        key !== null ? resolveConstObject(found.declarator.init, found.scope, depth + 1) : null;
      const prop =
        key !== null && resolvedObj ? findObjectProperty(resolvedObj.object, key) : undefined;
      return prop && resolvedObj
        ? readStaticNumber(prop.value, resolvedObj.scope, depth + 1)
        : null;
    }
  }
  return null;
};

const isStatusExpression = (
  node: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
  depth = 0,
): boolean => {
  if (depth > MAX_TRACK_DEPTH) {
    return false;
  }
  const target = unwrapExpression(node);
  if (!target) {
    return false;
  }
  if (target.type === AST_NODE_TYPES.AwaitExpression) {
    return isStatusExpression(target.argument, scope, depth + 1);
  }
  if (target.type === AST_NODE_TYPES.MemberExpression) {
    return readResolvedMemberName(target, scope) === STATUS_PROPERTY;
  }
  if (target.type === AST_NODE_TYPES.ArrowFunctionExpression) {
    if (target.body.type !== AST_NODE_TYPES.BlockStatement) {
      return isStatusExpression(target.body, scope, depth + 1);
    }
    return target.body.body.some(
      (stmt) =>
        stmt.type === AST_NODE_TYPES.ReturnStatement &&
        isStatusExpression(stmt.argument, scope, depth + 1),
    );
  }
  if (
    target.type === AST_NODE_TYPES.CallExpression &&
    target.callee.type === AST_NODE_TYPES.MemberExpression &&
    readResolvedMemberName(target.callee, scope) === 'then'
  ) {
    return isStatusExpression(target.arguments[0], scope, depth + 1);
  }
  if (target.type === AST_NODE_TYPES.Identifier) {
    const found = findConstVariable(target, scope);
    if (!found) {
      return false;
    }
    if (readDestructuredKeyForIdentifier(found.definition.name) === STATUS_PROPERTY) {
      return true;
    }
    if (found.declarator.id.type === AST_NODE_TYPES.Identifier) {
      return isStatusExpression(found.declarator.init, found.scope, depth + 1);
    }
  }
  return false;
};

const unwrapObjectContaining = (
  node: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
): TSESTree.ObjectExpression | null => {
  const target = unwrapExpression(node);
  if (!target) {
    return null;
  }
  if (target.type === AST_NODE_TYPES.ObjectExpression) {
    return target;
  }
  if (
    target.type === AST_NODE_TYPES.CallExpression &&
    target.callee.type === AST_NODE_TYPES.MemberExpression &&
    readResolvedMemberName(target.callee, scope) === 'objectContaining' &&
    isExpectBase(target.callee.object, scope)
  ) {
    const first = unwrapExpression(target.arguments[0]);
    return first?.type === AST_NODE_TYPES.ObjectExpression ? first : null;
  }
  return null;
};

const hasAmbiguousStatusProperty = (
  node: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
): boolean => {
  const objectExpr = unwrapObjectContaining(node, scope);
  if (!objectExpr) {
    return false;
  }
  const statusProp = findObjectProperty(objectExpr, STATUS_PROPERTY);
  return statusProp !== undefined && isAmbiguousStatus(readStaticNumber(statusProp.value, scope));
};

const isAmbiguousStatusAssertion = (
  call: TSESTree.CallExpression,
  scope: TSESLint.Scope.Scope,
): boolean => {
  const callee = unwrapExpression(call.callee);
  if (callee?.type !== AST_NODE_TYPES.MemberExpression) {
    return false;
  }
  const matcherName = readResolvedMemberName(callee, scope);
  if (matcherName === null) {
    return false;
  }
  const expectCall = resolveExpectCallFromReceiver(callee.object, POSITIVE_EXPECT_MODIFIERS, scope);
  if (!expectCall) {
    return false;
  }
  if (
    STATUS_EQUALITY_MATCHERS.has(matcherName) &&
    isAmbiguousStatus(readStaticNumber(call.arguments[0], scope)) &&
    isStatusExpression(expectCall.arguments[0], scope)
  ) {
    return true;
  }
  if (OBJECT_MATCHERS.has(matcherName) && hasAmbiguousStatusProperty(call.arguments[0], scope)) {
    return true;
  }
  return false;
};

const resolveAliasedBodyReadMethod = (
  identifier: TSESTree.Identifier,
  scope: TSESLint.Scope.Scope,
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
    return readDestructuredKeyForIdentifier(found.definition.name);
  }
  if (found.declarator.id.type === AST_NODE_TYPES.Identifier) {
    const init = unwrapExpression(found.declarator.init);
    if (init?.type === AST_NODE_TYPES.MemberExpression) {
      return readResolvedMemberName(init, found.scope);
    }
    if (
      init?.type === AST_NODE_TYPES.CallExpression &&
      init.callee.type === AST_NODE_TYPES.MemberExpression &&
      readResolvedMemberName(init.callee, found.scope) === 'bind' &&
      init.callee.object.type === AST_NODE_TYPES.MemberExpression
    ) {
      return readResolvedMemberName(init.callee.object, found.scope);
    }
    if (init?.type === AST_NODE_TYPES.Identifier) {
      return resolveAliasedBodyReadMethod(init, found.scope, depth + 1);
    }
  }
  return null;
};

const isResponseBodyReadCall = (
  call: TSESTree.CallExpression,
  scope: TSESLint.Scope.Scope,
): boolean => {
  if (call.arguments.length !== 0) {
    return false;
  }
  const callee = unwrapExpression(call.callee);
  if (!callee) {
    return false;
  }
  if (callee.type === AST_NODE_TYPES.MemberExpression) {
    const methodName = readResolvedMemberName(callee, scope);
    return methodName !== null && BODY_READ_METHODS.has(methodName);
  }
  if (callee.type === AST_NODE_TYPES.Identifier) {
    const methodName = resolveAliasedBodyReadMethod(callee, scope);
    return methodName !== null && BODY_READ_METHODS.has(methodName);
  }
  return false;
};

const containsCodeAccess = (
  node: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
  depth = 0,
): boolean => {
  if (depth > MAX_TRACK_DEPTH) {
    return false;
  }
  const target = unwrapExpression(node);
  if (!target) {
    return false;
  }
  if (target.type === AST_NODE_TYPES.MemberExpression) {
    if (readResolvedMemberName(target, scope) === CODE_PROPERTY) {
      return true;
    }
    return (
      containsCodeAccess(target.object, scope, depth + 1) ||
      (target.computed && containsCodeAccess(target.property, scope, depth + 1))
    );
  }
  if (target.type === AST_NODE_TYPES.CallExpression) {
    return (
      containsCodeAccess(target.callee, scope, depth + 1) ||
      target.arguments.some((arg) => containsCodeAccess(arg, scope, depth + 1))
    );
  }
  if (
    target.type === AST_NODE_TYPES.AwaitExpression ||
    target.type === AST_NODE_TYPES.SpreadElement ||
    target.type === AST_NODE_TYPES.UnaryExpression
  ) {
    return containsCodeAccess(target.argument, scope, depth + 1);
  }
  if (
    target.type === AST_NODE_TYPES.LogicalExpression ||
    target.type === AST_NODE_TYPES.BinaryExpression
  ) {
    return (
      containsCodeAccess(target.left, scope, depth + 1) ||
      containsCodeAccess(target.right, scope, depth + 1)
    );
  }
  if (target.type === AST_NODE_TYPES.ConditionalExpression) {
    return (
      containsCodeAccess(target.consequent, scope, depth + 1) ||
      containsCodeAccess(target.alternate, scope, depth + 1)
    );
  }
  if (target.type === AST_NODE_TYPES.ArrayExpression) {
    return target.elements.some((el) => containsCodeAccess(el, scope, depth + 1));
  }
  if (target.type === AST_NODE_TYPES.ArrowFunctionExpression) {
    if (target.body.type !== AST_NODE_TYPES.BlockStatement) {
      return containsCodeAccess(target.body, scope, depth + 1);
    }
    return target.body.body.some(
      (stmt) =>
        stmt.type === AST_NODE_TYPES.ReturnStatement &&
        containsCodeAccess(stmt.argument, scope, depth + 1),
    );
  }
  if (target.type === AST_NODE_TYPES.Identifier) {
    const found = findConstVariable(target, scope);
    if (!found) {
      return false;
    }
    if (readDestructuredKeyForIdentifier(found.definition.name) === CODE_PROPERTY) {
      return true;
    }
    if (found.declarator.id.type === AST_NODE_TYPES.Identifier) {
      return containsCodeAccess(found.declarator.init, found.scope, depth + 1);
    }
  }
  return false;
};

const containsCodePropertyInObject = (
  node: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
  depth = 0,
): boolean => {
  if (depth > MAX_TRACK_DEPTH) {
    return false;
  }
  const objectExpr = unwrapObjectContaining(node, scope);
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
    if (containsCodePropertyInObject(prop.value, scope, depth + 1)) {
      return true;
    }
  }
  return false;
};

const isCodeAssertionCall = (
  call: TSESTree.CallExpression,
  scope: TSESLint.Scope.Scope,
): boolean => {
  const callee = unwrapExpression(call.callee);
  if (callee?.type !== AST_NODE_TYPES.MemberExpression) {
    return false;
  }
  const matcherName = readResolvedMemberName(callee, scope);
  if (matcherName === null) {
    return false;
  }
  const expectCall = resolveExpectCallFromReceiver(callee.object, EXPECT_CHAIN_MODIFIERS, scope);
  if (!expectCall) {
    return false;
  }
  if (containsCodeAccess(expectCall.arguments[0], scope)) {
    return true;
  }
  if (call.arguments.some((arg) => containsCodeAccess(arg, scope))) {
    return true;
  }
  if (OBJECT_MATCHERS.has(matcherName) && containsCodePropertyInObject(call.arguments[0], scope)) {
    return true;
  }
  return false;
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
        "HTTP 400 は 'INVALID_ARGUMENT'（入力値の検証エラー等）と 'FAILED_PRECONDITION'（状態遷移の前提条件違反等）、409 は 'ABORTED'（楽観ロック競合等）と 'ALREADY_EXISTS'（一意制約違反等）の両方にマッピングされるため、ステータスコード 400 / 409 のみの検証は曖昧で禁止です。validateZodSchema(ApiErrorResponseSchema, await res.json()) 等でレスポンスボディを読み取り、error.code（例: expect(body.error.code).toBe('ALREADY_EXISTS')）まで検証してください。",
    },
  },
  defaultOptions: [],
  create(context) {
    if (!isTargetApiTestFile(context.filename)) {
      return {};
    }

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
          findEnclosingTestCallback(node, context.sourceCode) ??
          findEnclosingFunction(node) ??
          context.sourceCode.ast;
        const scope = context.sourceCode.getScope(node);
        const record = getOrCreateRecord(ownerNode);
        if (isResponseBodyReadCall(node, scope)) {
          record.hasBodyRead = true;
        }
        if (isCodeAssertionCall(node, scope)) {
          record.hasCodeAssertion = true;
        }
        if (isAmbiguousStatusAssertion(node, scope)) {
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
