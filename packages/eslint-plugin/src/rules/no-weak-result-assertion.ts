import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { normalizeFilename, readMemberPropertyName } from '../ast.js';
import { createRule } from '../create-rule.js';

const TEST_FILE_PATTERN = /\.(?:test|spec)\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/;

const TRUTHY_MATCHERS: ReadonlySet<string> = new Set(['toBeTruthy', 'toBeFalsy']);

const EQUALITY_MATCHERS: ReadonlySet<string> = new Set(['toBe', 'toEqual', 'toStrictEqual']);

const RESULT_STATUS_METHODS: ReadonlySet<string> = new Set(['isOk', 'isErr']);

const PAYLOAD_PROPERTIES: ReadonlySet<string> = new Set(['value', 'error']);

const PAYLOAD_METHODS: ReadonlySet<string> = new Set([
  '_unsafeUnwrap',
  '_unsafeUnwrapErr',
  'match',
]);

const RESULT_CONSTRUCTORS: ReadonlySet<string> = new Set(['ok', 'err']);

const TEST_FUNCTIONS: ReadonlySet<string> = new Set(['it', 'test']);

const EXPECT = 'expect';

const EXPECT_VARIANTS: ReadonlySet<string> = new Set(['soft', 'poll']);

const isFunctionNode = (node: TSESTree.Node): boolean =>
  node.type === AST_NODE_TYPES.ArrowFunctionExpression ||
  node.type === AST_NODE_TYPES.FunctionExpression ||
  node.type === AST_NODE_TYPES.FunctionDeclaration;

const readRootName = (node: TSESTree.Node): string | null => {
  if (node.type === AST_NODE_TYPES.Identifier) {
    return node.name;
  }
  if (node.type === AST_NODE_TYPES.MemberExpression) {
    return readRootName(node.object);
  }
  if (node.type === AST_NODE_TYPES.CallExpression) {
    return readRootName(node.callee);
  }
  return null;
};

const isTestCallback = (node: TSESTree.Node): boolean =>
  isFunctionNode(node) &&
  node.parent?.type === AST_NODE_TYPES.CallExpression &&
  node.parent.arguments.some((argument) => argument === node) &&
  TEST_FUNCTIONS.has(readRootName(node.parent.callee) ?? '');

const findTestCallback = (node: TSESTree.Node | undefined): TSESTree.Node | undefined => {
  if (!node) {
    return undefined;
  }
  return isTestCallback(node) ? node : findTestCallback(node.parent);
};

const findNearestFunction = (node: TSESTree.Node | undefined): TSESTree.Node | undefined => {
  if (!node) {
    return undefined;
  }
  return isFunctionNode(node) ? node : findNearestFunction(node.parent);
};

const findProgram = (node: TSESTree.Node): TSESTree.Node =>
  node.parent ? findProgram(node.parent) : node;

const findInspectionRegion = (node: TSESTree.Node): TSESTree.Node =>
  findTestCallback(node) ?? findNearestFunction(node) ?? findProgram(node);

const isWithin = (node: TSESTree.Node, region: TSESTree.Node): boolean =>
  node.range[0] >= region.range[0] && node.range[1] <= region.range[1];

const isExpectCallee = (callee: TSESTree.Node): boolean => {
  if (callee.type === AST_NODE_TYPES.Identifier) {
    return callee.name === EXPECT;
  }
  return (
    callee.type === AST_NODE_TYPES.MemberExpression &&
    callee.object.type === AST_NODE_TYPES.Identifier &&
    callee.object.name === EXPECT &&
    EXPECT_VARIANTS.has(readMemberPropertyName(callee) ?? '')
  );
};

const findExpectCall = (node: TSESTree.Node): TSESTree.CallExpression | undefined => {
  if (node.type === AST_NODE_TYPES.CallExpression) {
    return isExpectCallee(node.callee) ? node : undefined;
  }
  if (node.type === AST_NODE_TYPES.MemberExpression && readMemberPropertyName(node) === 'not') {
    return findExpectCall(node.object);
  }
  return undefined;
};

const isBooleanLiteral = (node: TSESTree.Node | undefined): boolean =>
  node?.type === AST_NODE_TYPES.Literal && typeof node.value === 'boolean';

const readResultStatusReceiver = (
  node: TSESTree.Node | undefined,
): TSESTree.Expression | undefined => {
  if (
    node?.type !== AST_NODE_TYPES.CallExpression ||
    node.arguments.length > 0 ||
    node.callee.type !== AST_NODE_TYPES.MemberExpression ||
    !RESULT_STATUS_METHODS.has(readMemberPropertyName(node.callee) ?? '')
  ) {
    return undefined;
  }
  return node.callee.object;
};

const isCalledMember = (member: TSESTree.MemberExpression): boolean =>
  member.parent.type === AST_NODE_TYPES.CallExpression && member.parent.callee === member;

const isPayloadAccess = (identifier: TSESTree.Node): boolean => {
  const member = identifier.parent;
  if (member?.type !== AST_NODE_TYPES.MemberExpression || member.object !== identifier) {
    return false;
  }
  const propertyName = readMemberPropertyName(member) ?? '';
  return (
    PAYLOAD_PROPERTIES.has(propertyName) ||
    (PAYLOAD_METHODS.has(propertyName) && isCalledMember(member))
  );
};

const isResultConstructorCall = (node: TSESTree.Node | undefined): boolean =>
  node?.type === AST_NODE_TYPES.CallExpression &&
  node.callee.type === AST_NODE_TYPES.Identifier &&
  RESULT_CONSTRUCTORS.has(node.callee.name);

const isResultEqualityAssertion = (identifier: TSESTree.Node): boolean => {
  const expectCall = identifier.parent;
  if (
    expectCall?.type !== AST_NODE_TYPES.CallExpression ||
    expectCall.arguments[0] !== identifier ||
    !isExpectCallee(expectCall.callee)
  ) {
    return false;
  }
  const matcher = expectCall.parent;
  if (
    matcher.type !== AST_NODE_TYPES.MemberExpression ||
    matcher.object !== expectCall ||
    !['toEqual', 'toStrictEqual'].includes(readMemberPropertyName(matcher) ?? '')
  ) {
    return false;
  }
  const matcherCall = matcher.parent;
  return (
    matcherCall.type === AST_NODE_TYPES.CallExpression &&
    matcherCall.callee === matcher &&
    isResultConstructorCall(matcherCall.arguments[0])
  );
};

const isInspected = (
  identifier: TSESTree.Identifier,
  scope: TSESLint.Scope.Scope,
  region: TSESTree.Node,
): boolean =>
  (ASTUtils.findVariable(scope, identifier)?.references ?? []).some(
    (reference) =>
      isWithin(reference.identifier, region) &&
      (isPayloadAccess(reference.identifier) || isResultEqualityAssertion(reference.identifier)),
  );

export const noWeakResultAssertionRule = createRule({
  name: 'no-weak-result-assertion',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow toBeTruthy / toBeFalsy and Result isOk() / isErr() status-only assertions in tests',
    },
    schema: [],
    messages: {
      noTruthyMatcher:
        "toBeTruthy() / toBeFalsy() は 0・空文字・空配列・別の要素などの取り違えを見逃すため禁止です。toBe(true) / toBe('期待値') / toEqual(...) / not.toBeNull() のように具体的な値を検証するマッチャーを使ってください。",
      weakResultAssertion:
        "Result の isOk() / isErr() だけを検証すると成功値やエラー内容の取り違えを見逃すため禁止です。expect(result._unsafeUnwrap()).toEqual(...) / expect(result._unsafeUnwrapErr().kind).toBe('InvalidArgument') / expect(result).toEqual(ok(...)) / expect(result).toEqual(err(...)) のように同じテスト内で中身を検証してください。",
    },
  },
  create(context) {
    if (!TEST_FILE_PATTERN.test(normalizeFilename(context.filename))) {
      return {};
    }

    const checkResultStatusAssertion = (
      call: TSESTree.CallExpression,
      matcher: TSESTree.MemberExpression,
    ): void => {
      const expectCall = findExpectCall(matcher.object);
      const receiver = readResultStatusReceiver(expectCall?.arguments[0]);
      if (!receiver || !isBooleanLiteral(call.arguments[0])) {
        return;
      }
      if (
        receiver.type === AST_NODE_TYPES.Identifier &&
        isInspected(receiver, context.sourceCode.getScope(receiver), findInspectionRegion(call))
      ) {
        return;
      }
      context.report({ node: call, messageId: 'weakResultAssertion' });
    };

    return {
      CallExpression(node) {
        if (node.callee.type !== AST_NODE_TYPES.MemberExpression) {
          return;
        }
        const matcherName = readMemberPropertyName(node.callee) ?? '';
        if (TRUTHY_MATCHERS.has(matcherName)) {
          context.report({ node, messageId: 'noTruthyMatcher' });
          return;
        }
        if (EQUALITY_MATCHERS.has(matcherName)) {
          checkResultStatusAssertion(node, node.callee);
        }
      },
    };
  },
});
