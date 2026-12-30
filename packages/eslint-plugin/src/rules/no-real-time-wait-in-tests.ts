import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import { isAllowedFile, SAFE_ALLOW_PATTERN } from '../allow-pattern.ts';
import { createRule } from '../create-rule.ts';
import { unwrapExpression } from '../expression.ts';
import { newFakeTimerTracker } from '../fake-timers.ts';
import { isTestFile } from '../file-target.ts';
import { isGlobalReference } from '../global-object.ts';
import { hasSpreadBefore } from '../invocation.ts';
import type { Invocation } from '../invocation.type.ts';
import { isModuleReference, listPossibleInvocations, readCall, traceOrigins } from '../origin.ts';
import type { TraceOptions } from '../origin.type.ts';

const TRACE_OPTIONS: TraceOptions = { mutable: true };

const isTimersSource = (source: string): boolean => /^(?:node:)?timers$/.test(source);

const isTimersPromisesSource = (source: string): boolean =>
  /^(?:node:)?timers\/promises$/.test(source);

const PROMISE_TIMER_PATHS: readonly (readonly string[])[] = [
  [],
  ['setTimeout'],
  ['setInterval'],
  ['scheduler', 'wait'],
];

const isZeroDelay = (args: Invocation['arguments']): boolean => {
  if (args === null || hasSpreadBefore(args, 1)) {
    return false;
  }
  const delay = unwrapExpression(args[1], { wrappers: 'checked' });
  return delay?.type === AST_NODE_TYPES.Literal && delay.value === 0;
};

export const noRealTimeWaitInTestsRule = createRule<
  [{ readonly allow?: readonly string[] }],
  'noRealTimeWaitInTests'
>({
  name: 'no-real-time-wait-in-tests',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow real-time waits (positive/dynamic setTimeout, setInterval, timers/promises) in test files without vi.useFakeTimers()',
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
      noRealTimeWaitInTests:
        'テスト内で実時間待機（setTimeout / setInterval / timers/promises）を使うと実行環境依存の Flaky テストになります。Promise.withResolvers() で同期ゲートを作るか、マイクロタスク消化待ちには setImmediate / setTimeout(resolve, 0) を、タイマー挙動の検証には vi.useFakeTimers() を使ってください。',
    },
  },
  create(context, [options]) {
    if (!isTestFile(context.filename) || isAllowedFile(context.filename, options.allow)) {
      return {};
    }
    const { sourceCode } = context;
    const fakeTimers = newFakeTimerTracker(sourceCode);
    const candidates: TSESTree.CallExpression[] = [];
    const boundCandidates: TSESTree.CallExpression[] = [];

    const isCallbackTimer = (node: TSESTree.Node, name: string): boolean =>
      isGlobalReference(node, sourceCode, [name], TRACE_OPTIONS) ||
      isModuleReference(node, sourceCode, isTimersSource, [name], TRACE_OPTIONS);

    const isPromiseTimer = (node: TSESTree.Node): boolean =>
      PROMISE_TIMER_PATHS.some(
        (path) =>
          isModuleReference(node, sourceCode, isTimersPromisesSource, path, TRACE_OPTIONS) ||
          (path.length > 0 &&
            isModuleReference(
              node,
              sourceCode,
              isTimersSource,
              ['promises', ...path],
              TRACE_OPTIONS,
            )),
      );

    const waitsRealTime = ({ callee, arguments: args }: Invocation): boolean =>
      isPromiseTimer(callee) ||
      isCallbackTimer(callee, 'setInterval') ||
      (!isZeroDelay(args) && isCallbackTimer(callee, 'setTimeout'));

    return {
      CallExpression(node) {
        if (fakeTimers.recordSwitch(node)) {
          return;
        }
        const waits = listPossibleInvocations(node, sourceCode, TRACE_OPTIONS).filter(
          waitsRealTime,
        );
        if (waits.some(({ kind }) => kind !== 'bound')) {
          candidates.push(node);
        } else if (waits.length > 0) {
          boundCandidates.push(node);
        }
      },
      'Program:exit'() {
        const exempted = new Set<TSESTree.Node>(candidates.filter(fakeTimers.isFakeAt));
        const isBoundWhileFake = (call: TSESTree.CallExpression): boolean =>
          traceOrigins(readCall(call, sourceCode).callee, sourceCode, TRACE_OPTIONS).some(
            ({ node }) => exempted.has(node),
          );
        [...candidates, ...boundCandidates.filter(isBoundWhileFake)]
          .filter((call) => !fakeTimers.isFakeAt(call))
          .forEach((node) => {
            context.report({ node, messageId: 'noRealTimeWaitInTests' });
          });
      },
    };
  },
});
