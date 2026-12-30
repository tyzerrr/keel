import { AST_NODE_TYPES, ASTUtils, TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { createRule } from '../create-rule.ts';
import {
  isE2eSpecFile,
  isPlaywrightTestCallee,
  listMethodReceiverOrigins,
  listStaticStrings,
} from '../e2e-spec.ts';
import { climbWrappers, unwrapExpression } from '../expression.ts';
import { hasSpreadBefore } from '../invocation.ts';
import { listPossibleInvocations } from '../origin.ts';
import type { TraceOptions } from '../origin.type.ts';

const TRACE_OPTIONS: TraceOptions = { mutable: true };

const IDEMPOTENCY_ORACLE_MARKER = '[B2B:idempotency]';
const API_REQUEST_METHODS: ReadonlySet<string> = new Set(['apiRequest']);
const MUTATING_HTTP_METHODS: ReadonlySet<string> = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const PAGE_LOAD_METHODS: ReadonlySet<string> = new Set(['goto', 'reload']);
const SCREEN_MATCHERS: ReadonlySet<string> = new Set([
  'toHaveCount',
  'toHaveText',
  'toContainText',
]);

const IDENTITY_TRANSITION = [0, 1, 2] as const;
const MUTATING_TRANSITION = [1, 1, 1] as const;
const GET_TRANSITION = [0, 0, 0] as const;
const PAGE_LOAD_TRANSITION = [0, 2, 2] as const;
const SCREEN_CHECK_TRANSITION = [0, 1, 0] as const;

const composeTransition = (
  first: readonly [0 | 1 | 2, 0 | 1 | 2, 0 | 1 | 2],
  second: readonly [0 | 1 | 2, 0 | 1 | 2, 0 | 1 | 2],
): readonly [0 | 1 | 2, 0 | 1 | 2, 0 | 1 | 2] =>
  [second[first[0]], second[first[1]], second[first[2]]] as const;

const isIdempotencyTest = (
  testCall: TSESTree.CallExpression,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean =>
  listPossibleInvocations(testCall, sourceCode, TRACE_OPTIONS).some((invocation) => {
    if (invocation.kind === 'bind' || invocation.arguments === null) {
      return false;
    }
    const titleArg = hasSpreadBefore(invocation.arguments, 0) ? undefined : invocation.arguments[0];
    return (
      titleArg !== undefined &&
      listStaticStrings(titleArg, sourceCode).some((title) =>
        title.includes(IDEMPOTENCY_ORACLE_MARKER),
      )
    );
  });

const readPositionalParamName = (param: TSESTree.Parameter): TSESTree.Identifier | null => {
  if (param.type === AST_NODE_TYPES.Identifier) {
    return param;
  }
  if (
    param.type === AST_NODE_TYPES.AssignmentPattern &&
    param.left.type === AST_NODE_TYPES.Identifier
  ) {
    return param.left;
  }
  return null;
};

const readLocalHelperFunction = (node: TSESTree.Node): TSESTree.FunctionLike | null => {
  if (node.type === AST_NODE_TYPES.FunctionDeclaration) {
    return node;
  }
  if (!ASTUtils.isFunction(node)) {
    return null;
  }
  const outer = climbWrappers(node);
  return outer.parent?.type === AST_NODE_TYPES.VariableDeclarator && outer.parent.init === outer
    ? node
    : null;
};

const resolveLocalHelperOwner = (
  node: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
  visited: Set<TSESLint.Scope.Variable> = new Set(),
): TSESTree.FunctionLike | null => {
  const value = unwrapExpression(node);
  if (value.type !== AST_NODE_TYPES.Identifier) {
    return null;
  }
  const variable = ASTUtils.findVariable(sourceCode.getScope(value), value);
  if (variable === null || visited.has(variable)) {
    return null;
  }
  visited.add(variable);
  for (const def of variable.defs) {
    if (
      def.type === TSESLint.Scope.DefinitionType.FunctionName &&
      def.node.type === AST_NODE_TYPES.FunctionDeclaration
    ) {
      return def.node;
    }
    if (def.node.type === AST_NODE_TYPES.VariableDeclarator && def.node.init !== null) {
      const init = unwrapExpression(def.node.init);
      if (ASTUtils.isFunction(init) && climbWrappers(init) === def.node.init) {
        return init;
      }
      const aliased = resolveLocalHelperOwner(init, sourceCode, visited);
      if (aliased !== null) {
        return aliased;
      }
    }
  }
  return null;
};

const paramKey = (owner: TSESTree.Node, index: number): string =>
  `${owner.range[0]}:${owner.range[1]}:${index}`;

const resolveParamKey = (
  node: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
  visited: Set<TSESLint.Scope.Variable> = new Set(),
): string | null => {
  const value = unwrapExpression(node);
  if (value.type !== AST_NODE_TYPES.Identifier) {
    return null;
  }
  const variable = ASTUtils.findVariable(sourceCode.getScope(value), value);
  if (variable === null || visited.has(variable)) {
    return null;
  }
  visited.add(variable);
  for (const def of variable.defs) {
    if (def.type === TSESLint.Scope.DefinitionType.Parameter && ASTUtils.isFunction(def.node)) {
      const index = def.node.params.findIndex(
        (param) => readPositionalParamName(param) === def.name,
      );
      if (index !== -1) {
        return paramKey(def.node, index);
      }
    }
    if (def.node.type === AST_NODE_TYPES.VariableDeclarator && def.node.init !== null) {
      const aliased = resolveParamKey(def.node.init, sourceCode, visited);
      if (aliased !== null) {
        return aliased;
      }
    }
  }
  return null;
};

const listNestedCallableRefs = (
  node: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
  visitedNodes: Set<TSESTree.Node> = new Set(),
  visitedVars: Set<TSESLint.Scope.Variable> = new Set(),
): readonly (
  | { readonly kind: 'helper'; readonly owner: TSESTree.FunctionLike; readonly pos: number }
  | { readonly kind: 'param'; readonly paramKey: string; readonly pos: number }
)[] => {
  const value = unwrapExpression(node);
  if (visitedNodes.has(value)) {
    return [];
  }
  visitedNodes.add(value);
  const helperOwner = resolveLocalHelperOwner(value, sourceCode);
  if (helperOwner !== null) {
    return [{ kind: 'helper', owner: helperOwner, pos: value.range[1] }];
  }
  const resolvedParamKey = resolveParamKey(value, sourceCode);
  if (resolvedParamKey !== null) {
    return [{ kind: 'param', paramKey: resolvedParamKey, pos: value.range[1] }];
  }
  if (value.type === AST_NODE_TYPES.ObjectExpression) {
    return value.properties.flatMap((property) =>
      property.type === AST_NODE_TYPES.SpreadElement
        ? listNestedCallableRefs(property.argument, sourceCode, visitedNodes, visitedVars)
        : listNestedCallableRefs(property.value, sourceCode, visitedNodes, visitedVars),
    );
  }
  if (value.type === AST_NODE_TYPES.ArrayExpression) {
    return value.elements.flatMap((element) => {
      if (element === null) {
        return [];
      }
      return element.type === AST_NODE_TYPES.SpreadElement
        ? listNestedCallableRefs(element.argument, sourceCode, visitedNodes, visitedVars)
        : listNestedCallableRefs(element, sourceCode, visitedNodes, visitedVars);
    });
  }
  if (value.type === AST_NODE_TYPES.Identifier) {
    const variable = ASTUtils.findVariable(sourceCode.getScope(value), value);
    if (variable === null || visitedVars.has(variable) || variable.defs.length !== 1) {
      return [];
    }
    const [def] = variable.defs;
    if (def?.node.type === AST_NODE_TYPES.VariableDeclarator && def.node.init !== null) {
      visitedVars.add(variable);
      return listNestedCallableRefs(def.node.init, sourceCode, visitedNodes, visitedVars);
    }
  }
  return [];
};

const readLocalInlineArgHelper = (
  node: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): TSESTree.FunctionLike | null => {
  if (!ASTUtils.isFunction(node)) {
    return null;
  }
  const outer = climbWrappers(node);
  if (outer.parent?.type !== AST_NODE_TYPES.CallExpression) {
    return null;
  }
  const argIndex = outer.parent.arguments.findIndex((argument) => argument === outer);
  if (argIndex === -1 || hasSpreadBefore(outer.parent.arguments, argIndex)) {
    return null;
  }
  const calleeOwner = resolveLocalHelperOwner(outer.parent.callee, sourceCode);
  const param = calleeOwner?.params[argIndex];
  return param !== undefined && readPositionalParamName(param) !== null ? node : null;
};

const findStepContainer = (
  node: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
):
  | { readonly kind: 'helper'; readonly owner: TSESTree.FunctionLike }
  | { readonly kind: 'test'; readonly testCall: TSESTree.CallExpression }
  | null => {
  for (const ancestor of sourceCode.getAncestors(node).toReversed()) {
    const helperOwner =
      readLocalHelperFunction(ancestor) ?? readLocalInlineArgHelper(ancestor, sourceCode);
    if (helperOwner !== null) {
      return { kind: 'helper', owner: helperOwner };
    }
    if (ASTUtils.isFunction(ancestor)) {
      const outer = climbWrappers(ancestor);
      if (
        outer.parent?.type === AST_NODE_TYPES.CallExpression &&
        outer.parent.arguments.some((argument) => argument === outer) &&
        isPlaywrightTestCallee(outer.parent.callee, sourceCode)
      ) {
        return { kind: 'test', testCall: outer.parent };
      }
    }
  }
  return null;
};

const comparePositions = (
  first: { readonly primaryPos: number; readonly secondaryPos: number },
  second: { readonly primaryPos: number; readonly secondaryPos: number },
): number => first.primaryPos - second.primaryPos || first.secondaryPos - second.secondaryPos;

export const requireStateCheckAfterIdempotentWriteInE2eRule = createRule<
  [],
  'requireStateCheckAfterIdempotentWrite'
>({
  name: 'require-state-check-after-idempotent-write-in-e2e',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require a GET apiRequest or reloaded screen check after the last mutating apiRequest in [B2B:idempotency] E2E tests',
    },
    schema: [],
    messages: {
      requireStateCheckAfterIdempotentWrite:
        "冪等性のテストが応答だけで終わっています。最後の更新系リクエストの後に qa.apiRequest('GET', ...) で件数や version を取り直すか、page.goto / page.reload で開き直して toHaveCount などで副作用が増えていないことを確かめてください。",
    },
  },
  defaultOptions: [],
  create(context) {
    if (!isE2eSpecFile(context.filename)) {
      return {};
    }
    const { sourceCode } = context;
    const stepsByTest = new Map<
      TSESTree.CallExpression,
      (
        | {
            readonly kind: 'direct';
            readonly execCall: TSESTree.CallExpression;
            readonly primaryPos: number;
            readonly secondaryPos: number;
            readonly transition: readonly [0 | 1 | 2, 0 | 1 | 2, 0 | 1 | 2];
          }
        | {
            readonly kind: 'helper';
            readonly execCall: TSESTree.CallExpression;
            readonly primaryPos: number;
            readonly secondaryPos: number;
            readonly targetOwner: TSESTree.FunctionLike;
            readonly argBindings: readonly (
              | { readonly kind: 'helper'; readonly owner: TSESTree.FunctionLike }
              | { readonly kind: 'param'; readonly paramKey: string }
              | null
            )[];
          }
        | {
            readonly kind: 'param';
            readonly execCall: TSESTree.CallExpression;
            readonly primaryPos: number;
            readonly secondaryPos: number;
            readonly paramKey: string;
          }
      )[]
    >();
    const stepsByHelper = new Map<
      TSESTree.FunctionLike,
      (
        | {
            readonly kind: 'direct';
            readonly execCall: TSESTree.CallExpression;
            readonly primaryPos: number;
            readonly secondaryPos: number;
            readonly transition: readonly [0 | 1 | 2, 0 | 1 | 2, 0 | 1 | 2];
          }
        | {
            readonly kind: 'helper';
            readonly execCall: TSESTree.CallExpression;
            readonly primaryPos: number;
            readonly secondaryPos: number;
            readonly targetOwner: TSESTree.FunctionLike;
            readonly argBindings: readonly (
              | { readonly kind: 'helper'; readonly owner: TSESTree.FunctionLike }
              | { readonly kind: 'param'; readonly paramKey: string }
              | null
            )[];
          }
        | {
            readonly kind: 'param';
            readonly execCall: TSESTree.CallExpression;
            readonly primaryPos: number;
            readonly secondaryPos: number;
            readonly paramKey: string;
          }
      )[]
    >();

    const recordInContainer = (
      container:
        | { readonly kind: 'helper'; readonly owner: TSESTree.FunctionLike }
        | { readonly kind: 'test'; readonly testCall: TSESTree.CallExpression }
        | null,
      step:
        | {
            readonly kind: 'direct';
            readonly execCall: TSESTree.CallExpression;
            readonly primaryPos: number;
            readonly secondaryPos: number;
            readonly transition: readonly [0 | 1 | 2, 0 | 1 | 2, 0 | 1 | 2];
          }
        | {
            readonly kind: 'helper';
            readonly execCall: TSESTree.CallExpression;
            readonly primaryPos: number;
            readonly secondaryPos: number;
            readonly targetOwner: TSESTree.FunctionLike;
            readonly argBindings: readonly (
              | { readonly kind: 'helper'; readonly owner: TSESTree.FunctionLike }
              | { readonly kind: 'param'; readonly paramKey: string }
              | null
            )[];
          }
        | {
            readonly kind: 'param';
            readonly execCall: TSESTree.CallExpression;
            readonly primaryPos: number;
            readonly secondaryPos: number;
            readonly paramKey: string;
          },
    ): void => {
      if (container === null) {
        return;
      }
      if (container.kind === 'helper') {
        const steps = stepsByHelper.get(container.owner) ?? [];
        steps.push(step);
        stepsByHelper.set(container.owner, steps);
        return;
      }
      if (!isIdempotencyTest(container.testCall, sourceCode)) {
        return;
      }
      const steps = stepsByTest.get(container.testCall) ?? [];
      steps.push(step);
      stepsByTest.set(container.testCall, steps);
    };

    const recordDirect = (
      node: TSESTree.CallExpression,
      transition: readonly [0 | 1 | 2, 0 | 1 | 2, 0 | 1 | 2],
    ): void => {
      recordInContainer(findStepContainer(node, sourceCode), {
        kind: 'direct',
        execCall: node,
        primaryPos: node.range[1],
        secondaryPos: 0,
        transition,
      });
    };

    const recordExternalArgSteps = (
      call: TSESTree.CallExpression,
      container:
        | { readonly kind: 'helper'; readonly owner: TSESTree.FunctionLike }
        | { readonly kind: 'test'; readonly testCall: TSESTree.CallExpression }
        | null,
      args: readonly TSESTree.CallExpressionArgument[],
    ): void => {
      for (const arg of args) {
        const target = arg.type === AST_NODE_TYPES.SpreadElement ? arg.argument : arg;
        for (const ref of listNestedCallableRefs(target, sourceCode)) {
          if (ref.kind === 'helper') {
            recordInContainer(container, {
              kind: 'helper',
              execCall: call,
              primaryPos: call.range[1],
              secondaryPos: ref.pos,
              targetOwner: ref.owner,
              argBindings: [],
            });
            continue;
          }
          recordInContainer(container, {
            kind: 'param',
            execCall: call,
            primaryPos: call.range[1],
            secondaryPos: ref.pos,
            paramKey: ref.paramKey,
          });
        }
      }
    };

    return {
      CallExpression(node) {
        if (listMethodReceiverOrigins(node, PAGE_LOAD_METHODS, sourceCode).length > 0) {
          recordDirect(node, PAGE_LOAD_TRANSITION);
          return;
        }
        if (listMethodReceiverOrigins(node, SCREEN_MATCHERS, sourceCode).length > 0) {
          recordDirect(node, SCREEN_CHECK_TRANSITION);
          return;
        }
        const apiCalls = listMethodReceiverOrigins(node, API_REQUEST_METHODS, sourceCode);
        if (apiCalls.length > 0) {
          const methodSet = new Set<string>();
          for (const { args } of apiCalls) {
            if (args === null || hasSpreadBefore(args, 0) || args[0] === undefined) {
              continue;
            }
            for (const method of listStaticStrings(args[0], sourceCode)) {
              methodSet.add(method.toUpperCase());
            }
          }
          if ([...methodSet].some((method) => MUTATING_HTTP_METHODS.has(method))) {
            recordDirect(node, MUTATING_TRANSITION);
            return;
          }
          if (methodSet.has('GET')) {
            recordDirect(node, GET_TRANSITION);
          }
          return;
        }

        const container = findStepContainer(node, sourceCode);
        if (container === null) {
          return;
        }

        const calleeOwner = resolveLocalHelperOwner(node.callee, sourceCode);
        if (calleeOwner !== null) {
          const argBindings: (
            | { readonly kind: 'helper'; readonly owner: TSESTree.FunctionLike }
            | { readonly kind: 'param'; readonly paramKey: string }
            | null
          )[] = [];
          const unboundArgs: TSESTree.CallExpressionArgument[] = [];
          for (const [argIndex, arg] of node.arguments.entries()) {
            const param = hasSpreadBefore(node.arguments, argIndex)
              ? undefined
              : calleeOwner.params[argIndex];
            const isPositionalParam =
              param !== undefined && readPositionalParamName(param) !== null;
            if (!isPositionalParam) {
              argBindings.push(null);
              unboundArgs.push(arg);
              continue;
            }
            if (arg.type === AST_NODE_TYPES.SpreadElement) {
              argBindings.push(null);
              unboundArgs.push(arg);
              continue;
            }
            const unwrappedArg = unwrapExpression(arg);
            if (ASTUtils.isFunction(unwrappedArg)) {
              argBindings.push({ kind: 'helper', owner: unwrappedArg });
              continue;
            }
            const argOwner = resolveLocalHelperOwner(arg, sourceCode);
            if (argOwner !== null) {
              argBindings.push({ kind: 'helper', owner: argOwner });
              continue;
            }
            const resolvedParamKey = resolveParamKey(arg, sourceCode);
            if (resolvedParamKey !== null) {
              argBindings.push({ kind: 'param', paramKey: resolvedParamKey });
              continue;
            }
            argBindings.push(null);
            unboundArgs.push(arg);
          }
          recordInContainer(container, {
            kind: 'helper',
            execCall: node,
            primaryPos: node.range[1],
            secondaryPos: 0,
            targetOwner: calleeOwner,
            argBindings,
          });
          if (unboundArgs.length > 0) {
            recordExternalArgSteps(node, container, unboundArgs);
          }
          return;
        }

        const calleeParamKey = resolveParamKey(node.callee, sourceCode);
        if (calleeParamKey !== null) {
          recordInContainer(container, {
            kind: 'param',
            execCall: node,
            primaryPos: node.range[1],
            secondaryPos: 0,
            paramKey: calleeParamKey,
          });
          if (node.arguments.length > 0) {
            recordExternalArgSteps(node, container, node.arguments);
          }
          return;
        }

        recordExternalArgSteps(node, container, node.arguments);
      },
      'Program:exit'() {
        const helperSummaryMemo = new Map<
          TSESTree.FunctionLike,
          Map<string, readonly [0 | 1 | 2, 0 | 1 | 2, 0 | 1 | 2]>
        >();

        const summarizeHelper = (
          owner: TSESTree.FunctionLike,
          argTransitions: readonly (readonly [0 | 1 | 2, 0 | 1 | 2, 0 | 1 | 2] | null)[],
          outerEnv: ReadonlyMap<string, readonly [0 | 1 | 2, 0 | 1 | 2, 0 | 1 | 2]>,
          active: ReadonlySet<string>,
        ): {
          readonly transition: readonly [0 | 1 | 2, 0 | 1 | 2, 0 | 1 | 2];
          readonly hitCycle: boolean;
        } => {
          const env = new Map(
            [...outerEnv].filter(([key]) => {
              const [start = 0, end = 0] = key.split(':').map(Number);
              return start < owner.range[0] && owner.range[1] <= end;
            }),
          );
          for (const [index, transition] of argTransitions.entries()) {
            if (transition !== null) {
              env.set(paramKey(owner, index), transition);
            }
          }
          const argKey = [...env]
            .map(([key, transition]) => `${key}=${transition.join('')}`)
            .toSorted()
            .join('|');
          const cached = helperSummaryMemo.get(owner)?.get(argKey);
          if (cached !== undefined) {
            return { transition: cached, hitCycle: false };
          }
          const activeKey = `${owner.range[0]}:${owner.range[1]}|${argKey}`;
          if (active.has(activeKey)) {
            return { transition: IDENTITY_TRANSITION, hitCycle: true };
          }
          const nextActive = new Set(active);
          nextActive.add(activeKey);
          const evaluated = (stepsByHelper.get(owner) ?? []).map((step) => {
            if (step.kind === 'direct') {
              return {
                execCall: step.execCall,
                primaryPos: step.primaryPos,
                secondaryPos: step.secondaryPos,
                transition: step.transition,
                hitCycle: false,
              };
            }
            if (step.kind === 'param') {
              const transition = env.get(step.paramKey) ?? IDENTITY_TRANSITION;
              return {
                execCall: step.execCall,
                primaryPos: step.primaryPos,
                secondaryPos: step.secondaryPos > 0 && transition[0] !== 0 ? -1 : step.secondaryPos,
                transition,
                hitCycle: false,
              };
            }
            const childArgs = step.argBindings.map((binding) => {
              if (binding === null) {
                return null;
              }
              if (binding.kind === 'param') {
                return env.get(binding.paramKey) ?? null;
              }
              return summarizeHelper(binding.owner, [], env, nextActive).transition;
            });
            const sub = summarizeHelper(step.targetOwner, childArgs, env, nextActive);
            return {
              execCall: step.execCall,
              primaryPos: step.primaryPos,
              secondaryPos:
                step.secondaryPos > 0 && sub.transition[0] !== 0 ? -1 : step.secondaryPos,
              transition: sub.transition,
              hitCycle: sub.hitCycle,
            };
          });
          const ordered = evaluated.toSorted(comparePositions);
          const result = ordered.reduce<{
            readonly transition: readonly [0 | 1 | 2, 0 | 1 | 2, 0 | 1 | 2];
            readonly hitCycle: boolean;
          }>(
            (acc, item) => ({
              transition: composeTransition(acc.transition, item.transition),
              hitCycle: acc.hitCycle || item.hitCycle,
            }),
            { transition: IDENTITY_TRANSITION, hitCycle: false },
          );
          if (!result.hitCycle) {
            const ownerMemo = helperSummaryMemo.get(owner) ?? new Map();
            ownerMemo.set(argKey, result.transition);
            helperSummaryMemo.set(owner, ownerMemo);
          }
          return result;
        };

        for (const steps of stepsByTest.values()) {
          const evaluated = steps.map((step) => {
            if (step.kind === 'direct') {
              return {
                execCall: step.execCall,
                primaryPos: step.primaryPos,
                secondaryPos: step.secondaryPos,
                transition: step.transition,
              };
            }
            if (step.kind === 'param') {
              return {
                execCall: step.execCall,
                primaryPos: step.primaryPos,
                secondaryPos: step.secondaryPos,
                transition: IDENTITY_TRANSITION,
              };
            }
            const childArgs = step.argBindings.map((binding) =>
              binding?.kind === 'helper'
                ? summarizeHelper(binding.owner, [], new Map(), new Set()).transition
                : null,
            );
            const transition = summarizeHelper(
              step.targetOwner,
              childArgs,
              new Map(),
              new Set(),
            ).transition;
            return {
              execCall: step.execCall,
              primaryPos: step.primaryPos,
              secondaryPos: step.secondaryPos > 0 && transition[0] !== 0 ? -1 : step.secondaryPos,
              transition,
            };
          });
          const ordered = evaluated.toSorted(comparePositions);
          const finalResult = ordered.reduce<{
            readonly state: 0 | 1 | 2;
            readonly lastMutatingCall: TSESTree.CallExpression | null;
          }>(
            (acc, item) => {
              const nextState = item.transition[acc.state];
              if (nextState === 0) {
                return { state: 0, lastMutatingCall: null };
              }
              return {
                state: nextState,
                lastMutatingCall: item.transition[0] !== 0 ? item.execCall : acc.lastMutatingCall,
              };
            },
            { state: 0, lastMutatingCall: null },
          );
          if (finalResult.lastMutatingCall !== null) {
            context.report({
              node: finalResult.lastMutatingCall,
              messageId: 'requireStateCheckAfterIdempotentWrite',
            });
          }
        }
      },
    };
  },
});
