import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import { isAllowedFile, SAFE_ALLOW_PATTERN } from '../allow-pattern.ts';
import { createRule } from '../create-rule.ts';
import { climbWrappers, unwrapExpression } from '../expression.ts';
import { newFakeTimerTracker } from '../fake-timers.ts';
import { isTestFile } from '../file-target.ts';
import { isGlobalReference } from '../global-object.ts';
import { hasSpreadBefore } from '../invocation.ts';
import type { Invocation } from '../invocation.type.ts';
import { listPossibleInvocations, traceOrigins } from '../origin.ts';
import type { TraceOptions, ValueOrigin } from '../origin.type.ts';

const TRACE_OPTIONS: TraceOptions = { mutable: true };

const isZeroDelay = (args: Invocation['arguments']): boolean => {
  if (args === null || hasSpreadBefore(args, 1)) {
    return false;
  }
  const delay = unwrapExpression(args[1], { wrappers: 'checked' });
  return delay?.type === AST_NODE_TYPES.Literal && delay.value === 0;
};

const isDiscardedExpression = (node: TSESTree.Node): boolean => {
  const outermost = climbWrappers(node);
  const { parent } = outermost;
  return (
    parent?.type === AST_NODE_TYPES.ExpressionStatement ||
    parent?.type === AST_NODE_TYPES.SequenceExpression ||
    (parent?.type === AST_NODE_TYPES.UnaryExpression && parent.operator === 'void')
  );
};

const readBodyExpressions = (
  fn: TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression,
): readonly TSESTree.Node[] => {
  if (fn.body.type !== AST_NODE_TYPES.BlockStatement) {
    return [fn.body];
  }
  return fn.body.body.flatMap((statement) => {
    if (statement.type === AST_NODE_TYPES.ExpressionStatement) {
      return [statement.expression];
    }
    if (statement.type === AST_NODE_TYPES.ReturnStatement && statement.argument !== null) {
      return [statement.argument];
    }
    return [];
  });
};

export const noBlindAsyncWaitInTestsRule = createRule<
  [{ readonly allow?: readonly string[] }],
  'noBlindAsyncWaitInTests'
>({
  name: 'no-blind-async-wait-in-tests',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow blind await Promise.resolve() microtask waits and non-zero new Promise(setTimeout) sleeps in test files',
    },
    defaultOptions: [{ allow: [] }],
    schema: [
      {
        type: 'object',
        properties: {
          allow: {
            type: 'array',
            items: { type: 'string', pattern: SAFE_ALLOW_PATTERN },
          },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      noBlindAsyncWaitInTests:
        'テスト内で await Promise.resolve() や setTimeout による任意のタイミング待ちを使うと実行環境差でフレークします。Promise.withResolvers<void>() などの明示的な同期バリアで到達を待ってください。',
    },
  },
  create(context, [options]) {
    if (!isTestFile(context.filename) || isAllowedFile(context.filename, options.allow)) {
      return {};
    }
    const { sourceCode } = context;
    const fakeTimers = newFakeTimerTracker(sourceCode);
    const timerPromiseCandidates: TSESTree.NewExpression[] = [];

    const listGlobalCalls = (
      node: TSESTree.Node,
      path: readonly string[],
    ): readonly Invocation[] =>
      node.type === AST_NODE_TYPES.CallExpression
        ? listPossibleInvocations(node, sourceCode, TRACE_OPTIONS).filter(
            ({ kind, callee }) =>
              kind !== 'bind' && isGlobalReference(callee, sourceCode, path, TRACE_OPTIONS),
          )
        : [];

    const isPromiseResolveCall = (node: TSESTree.Node): boolean =>
      listGlobalCalls(node, ['Promise', 'resolve']).length > 0;

    const isIntermediate = ({ node, path }: ValueOrigin): boolean =>
      node.type === AST_NODE_TYPES.Identifier
        ? traceOrigins(node, sourceCode, TRACE_OPTIONS).length > 1
        : path.length > 0 &&
          (node.type === AST_NODE_TYPES.ObjectExpression ||
            node.type === AST_NODE_TYPES.ArrayExpression);

    const isAlwaysPromiseResolve = (node: TSESTree.Node): boolean => {
      const values = traceOrigins(node, sourceCode, TRACE_OPTIONS).filter(
        (origin) => !isIntermediate(origin),
      );
      return (
        values.length > 0 &&
        values.every((value) => value.path.length === 0 && isPromiseResolveCall(value.node))
      );
    };

    const isNonZeroSetTimeoutCall = (node: TSESTree.Node): boolean =>
      listGlobalCalls(unwrapExpression(node), ['setTimeout']).some(
        ({ arguments: args }) => !isZeroDelay(args),
      );

    return {
      AwaitExpression(node) {
        if (isDiscardedExpression(node) && isAlwaysPromiseResolve(node.argument)) {
          context.report({ node, messageId: 'noBlindAsyncWaitInTests' });
        }
      },
      CallExpression(node) {
        fakeTimers.recordSwitch(node);
      },
      NewExpression(node) {
        if (!isGlobalReference(node.callee, sourceCode, ['Promise'], TRACE_OPTIONS)) {
          return;
        }
        const executor = unwrapExpression(node.arguments[0]);
        if (
          (executor?.type === AST_NODE_TYPES.ArrowFunctionExpression ||
            executor?.type === AST_NODE_TYPES.FunctionExpression) &&
          readBodyExpressions(executor).some(isNonZeroSetTimeoutCall)
        ) {
          timerPromiseCandidates.push(node);
        }
      },
      'Program:exit'() {
        timerPromiseCandidates
          .filter((candidate) => !fakeTimers.isFakeAt(candidate))
          .forEach((node) => {
            context.report({ node, messageId: 'noBlindAsyncWaitInTests' });
          });
      },
    };
  },
});
