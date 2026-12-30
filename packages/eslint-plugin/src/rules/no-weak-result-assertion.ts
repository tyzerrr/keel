import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { findEnclosingFunction, readImportedName, readMemberPropertyName } from '../ast.ts';
import { createRule } from '../create-rule.ts';
import { unwrapExpression } from '../expression.ts';
import { isTestFile } from '../file-target.ts';
import { readInvocation } from '../invocation.ts';
import type { Invocation } from '../invocation.type.ts';
import { listPossibleInvocations, readResolvedMemberName, traceOrigins } from '../origin.ts';
import type { TraceOptions, ValueOrigin } from '../origin.type.ts';

const TRACE_OPTIONS: TraceOptions = { mutable: true };

const TRUTHY_MATCHERS: ReadonlySet<string | null | undefined> = new Set([
  'toBeTruthy',
  'toBeFalsy',
]);

const EQUALITY_MATCHERS: ReadonlySet<string | null | undefined> = new Set([
  'toBe',
  'toEqual',
  'toStrictEqual',
]);

const RESULT_STATUS_METHODS: ReadonlySet<string | null | undefined> = new Set(['isOk', 'isErr']);

const PAYLOAD_PROPERTIES: ReadonlySet<string> = new Set(['value', 'error']);

const PAYLOAD_METHODS: ReadonlySet<string> = new Set([
  '_unsafeUnwrap',
  '_unsafeUnwrapErr',
  'match',
]);

const RESULT_CONSTRUCTORS: ReadonlySet<string> = new Set(['ok', 'err']);

const TEST_FUNCTIONS: ReadonlySet<string> = new Set(['it', 'test']);

const EXPECT = 'expect';

const EXPECT_VARIANTS: ReadonlySet<string | null | undefined> = new Set(['soft', 'poll']);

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
  ASTUtils.isFunction(node) &&
  node.parent?.type === AST_NODE_TYPES.CallExpression &&
  node.parent.arguments.some((argument) => argument === node) &&
  TEST_FUNCTIONS.has(readRootName(node.parent.callee) ?? '');

const findTestCallback = (node: TSESTree.Node | undefined): TSESTree.Node | undefined => {
  if (!node) {
    return undefined;
  }
  return isTestCallback(node) ? node : findTestCallback(node.parent);
};

const findProgram = (node: TSESTree.Node): TSESTree.Node =>
  node.parent ? findProgram(node.parent) : node;

const findInspectionRegion = (node: TSESTree.Node): TSESTree.Node =>
  findTestCallback(node) ?? findEnclosingFunction(node) ?? findProgram(node);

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

const stripExpectVariant = (path: ValueOrigin['path']): ValueOrigin['path'] =>
  EXPECT_VARIANTS.has(path.at(-1)) ? path.slice(0, -1) : path;

const isExpectOrigin = ({ node, path }: ValueOrigin): boolean => {
  const basePath = stripExpectVariant(path);
  if (basePath.length > 0) {
    return basePath.at(-1) === EXPECT;
  }
  const name =
    node.type === AST_NODE_TYPES.ImportSpecifier
      ? readImportedName(node)
      : node.type === AST_NODE_TYPES.Identifier && node.name;
  return name === EXPECT;
};

const isBooleanOrigin = ({ node, path }: ValueOrigin): boolean =>
  path.length === 0 && node.type === AST_NODE_TYPES.Literal && typeof node.value === 'boolean';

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
    if (!isTestFile(context.filename)) {
      return {};
    }
    const { sourceCode } = context;

    const readOrigins = (node: TSESTree.Node): readonly ValueOrigin[] =>
      traceOrigins(node, sourceCode, TRACE_OPTIONS);

    const listInvocations = (call: TSESTree.CallExpression): readonly Invocation[] =>
      listPossibleInvocations(call, sourceCode, TRACE_OPTIONS).filter(
        ({ kind }) => kind !== 'bind',
      );

    const isStatusCall = ({ callee, arguments: args }: Invocation): boolean =>
      args?.length === 0 &&
      readOrigins(callee).some(({ path }) => RESULT_STATUS_METHODS.has(path.at(-1)));

    const isInspectedStatusCall = (
      call: TSESTree.CallExpression,
      assertion: TSESTree.CallExpression,
    ): boolean => {
      const { kind, callee } = readInvocation(call);
      const member = unwrapExpression(callee);
      return (
        kind === 'direct' &&
        member.type === AST_NODE_TYPES.MemberExpression &&
        RESULT_STATUS_METHODS.has(readResolvedMemberName(member, sourceCode)) &&
        member.object.type === AST_NODE_TYPES.Identifier &&
        isInspected(
          member.object,
          sourceCode.getScope(member.object),
          findInspectionRegion(assertion),
        )
      );
    };

    const isWeakActual = (
      { node, path }: ValueOrigin,
      assertion: TSESTree.CallExpression,
    ): boolean =>
      path.length === 0 &&
      node.type === AST_NODE_TYPES.CallExpression &&
      listInvocations(node).some(isStatusCall) &&
      !isInspectedStatusCall(node, assertion);

    const isWeakExpectCall = (
      { callee, arguments: args }: Invocation,
      assertion: TSESTree.CallExpression,
    ): boolean => {
      const actual = args?.[0];
      return (
        actual !== undefined &&
        readOrigins(callee).some(isExpectOrigin) &&
        readOrigins(actual).some((origin) => isWeakActual(origin, assertion))
      );
    };

    const isWeakAssertionOrigin = (
      { node, path }: ValueOrigin,
      assertion: TSESTree.CallExpression,
    ): boolean =>
      path.every((name) => name === 'not') &&
      node.type === AST_NODE_TYPES.CallExpression &&
      listInvocations(node).some((invocation) => isWeakExpectCall(invocation, assertion));

    const readWeakness = (
      { thisArgument, callee, arguments: args }: Invocation,
      assertion: TSESTree.CallExpression,
    ): 'noTruthyMatcher' | 'weakResultAssertion' | null => {
      const matchers = readOrigins(callee);
      if (matchers.some(({ path }) => TRUTHY_MATCHERS.has(path.at(-1)))) {
        return 'noTruthyMatcher';
      }
      const expected = args?.[0];
      if (expected === undefined || !readOrigins(expected).some(isBooleanOrigin)) {
        return null;
      }
      const equalityMatchers = matchers.filter(({ path }) => EQUALITY_MATCHERS.has(path.at(-1)));
      if (equalityMatchers.length === 0) {
        return null;
      }
      const receivers: readonly ValueOrigin[] = [
        ...equalityMatchers.map(({ node, path }) => ({ node, path: path.slice(0, -1) })),
        ...(thisArgument === null ? [] : readOrigins(thisArgument)),
      ];
      return receivers.some((origin) => isWeakAssertionOrigin(origin, assertion))
        ? 'weakResultAssertion'
        : null;
    };

    return {
      CallExpression(node) {
        const messageId = listInvocations(node)
          .map((invocation) => readWeakness(invocation, node))
          .find((weakness) => weakness !== null);
        if (messageId !== undefined && messageId !== null) {
          context.report({ node, messageId });
        }
      },
    };
  },
});
