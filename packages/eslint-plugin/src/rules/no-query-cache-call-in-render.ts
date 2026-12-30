import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import { findEnclosingFunction, isTypeFile, readCalleeName } from '../ast.ts';
import { createRule } from '../create-rule.ts';
import { climbWrappers, listPossibleValues, unwrapExpression } from '../expression.ts';
import { isTestFile, isWebSourceFile } from '../file-target.ts';
import { readInvocation } from '../invocation.ts';
import { traceOrigins } from '../origin.ts';
import type { ValueOrigin } from '../origin.type.ts';
import {
  isComponentName,
  isComponentWrapperName,
  isElementFactoryName,
  isHookName,
} from '../react-name.ts';

const QUERY_CACHE_METHODS: ReadonlySet<string> = new Set([
  'invalidateQueries',
  'refetchQueries',
  'resetQueries',
  'removeQueries',
  'cancelQueries',
  'setQueryData',
  'setQueriesData',
  'refetch',
]);
const SYNC_ITERATION_METHODS: ReadonlySet<string> = new Set([
  'map',
  'forEach',
  'flatMap',
  'filter',
  'reduce',
  'reduceRight',
  'some',
  'every',
  'find',
  'findIndex',
  'findLast',
  'findLastIndex',
  'sort',
  'toSorted',
]);
const SYNC_RENDER_HOOKS: ReadonlySet<string> = new Set(['useMemo', 'useState', 'useReducer']);

const isTargetFile = (filename: string): boolean =>
  isWebSourceFile(filename) && !isTestFile(filename) && !isTypeFile(filename);

const readReferencedName = ({ node, path }: ValueOrigin): string | null => {
  const member = path.findLast((name) => name !== 'call' && name !== 'apply');
  return member === undefined ? readCalleeName(node) : member;
};

const isInvokedInPlace = (outer: TSESTree.Node): boolean => {
  const { parent } = outer;
  if (parent?.type === AST_NODE_TYPES.CallExpression) {
    return parent.callee === outer || readInvocation(parent).callee === outer;
  }
  if (parent?.type !== AST_NODE_TYPES.MemberExpression || parent.object !== outer) {
    return false;
  }
  const callee = climbWrappers(parent);
  const call = callee.parent;
  if (call?.type !== AST_NODE_TYPES.CallExpression || call.callee !== callee) {
    return false;
  }
  const { kind } = readInvocation(call);
  return (
    kind === 'call' ||
    kind === 'apply' ||
    (kind === 'bind' && isInvokedInPlace(climbWrappers(call, { branches: true })))
  );
};

const runsDuringOwnerRender = (fn: TSESTree.Node): boolean => {
  const outer = climbWrappers(fn, { branches: true });
  if (isInvokedInPlace(outer)) {
    return true;
  }
  const call = outer.parent;
  if (call?.type !== AST_NODE_TYPES.CallExpression) {
    return false;
  }
  const calleeName = readCalleeName(call.callee) ?? '';
  return (
    SYNC_RENDER_HOOKS.has(calleeName) ||
    (call.arguments[0] === outer &&
      unwrapExpression(call.callee).type === AST_NODE_TYPES.MemberExpression &&
      SYNC_ITERATION_METHODS.has(calleeName))
  );
};

const findRenderOwner = (node: TSESTree.Node): TSESTree.Node | null => {
  const owner = findEnclosingFunction(node);
  return owner !== null && runsDuringOwnerRender(owner) ? findRenderOwner(owner) : owner;
};

const readBindingName = (node: TSESTree.Node): string | null => {
  const outer = climbWrappers(node);
  const parent = outer.parent;
  if (
    parent?.type === AST_NODE_TYPES.VariableDeclarator &&
    parent.init === outer &&
    parent.id.type === AST_NODE_TYPES.Identifier
  ) {
    return parent.id.name;
  }
  if (
    parent?.type === AST_NODE_TYPES.CallExpression &&
    parent.arguments[0] === outer &&
    isComponentWrapperName(readCalleeName(parent.callee))
  ) {
    return readBindingName(parent);
  }
  return null;
};

const readFunctionName = (fn: TSESTree.Node): string | null => {
  if (
    (fn.type === AST_NODE_TYPES.FunctionDeclaration ||
      fn.type === AST_NODE_TYPES.FunctionExpression) &&
    fn.id !== null
  ) {
    return fn.id.name;
  }
  return readBindingName(fn);
};

const isElementValue = (node: TSESTree.Node | null): boolean =>
  node !== null &&
  listPossibleValues(node).some(
    (value) =>
      value.type === AST_NODE_TYPES.JSXElement ||
      value.type === AST_NODE_TYPES.JSXFragment ||
      (value.type === AST_NODE_TYPES.CallExpression &&
        isElementFactoryName(readCalleeName(value.callee))),
  );

const isComponentOrHookName = (name: string | null): boolean =>
  isComponentName(name) || isHookName(name);

export const noQueryCacheCallInRenderRule = createRule({
  name: 'no-query-cache-call-in-render',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow QueryClient cache operations and refetch during the synchronous render of apps/web components and hooks',
    },
    schema: [],
    messages: {
      noQueryCacheCallInRender:
        '{{method}} をコンポーネント / カスタムフックのレンダー中に呼ばないでください。毎レンダー実行されて再取得やキャッシュ更新が連鎖します。useAppMutation の onSuccess / onError、イベントハンドラ、または useEffect の中で呼んでください。',
    },
  },
  create(context) {
    if (!isTargetFile(context.filename)) {
      return {};
    }

    const renderCallOwners = new Map<
      TSESTree.CallExpression,
      { readonly owner: TSESTree.Node; readonly method: string }
    >();
    const elementReturningFunctions = new Set<TSESTree.Node>();

    const recordElementReturn = (fn: TSESTree.Node | null, value: TSESTree.Node | null): void => {
      if (fn !== null && isElementValue(value)) {
        elementReturningFunctions.add(fn);
      }
    };

    const readQueryCacheMethod = (call: TSESTree.CallExpression): string | undefined => {
      const { kind, callee } = readInvocation(call);
      return kind === 'bind'
        ? undefined
        : traceOrigins(callee, context.sourceCode, { mutable: true })
            .map(readReferencedName)
            .filter((name) => name !== null)
            .find((name) => QUERY_CACHE_METHODS.has(name));
    };

    return {
      CallExpression(node) {
        const method = readQueryCacheMethod(node);
        const owner = method === undefined ? null : findRenderOwner(node);
        if (method !== undefined && owner !== null) {
          renderCallOwners.set(node, { owner, method });
        }
      },
      ArrowFunctionExpression(node) {
        if (node.expression) {
          recordElementReturn(node, node.body);
        }
      },
      ReturnStatement(node) {
        recordElementReturn(findEnclosingFunction(node), node.argument);
      },
      'Program:exit'() {
        for (const [node, { owner, method }] of renderCallOwners) {
          if (
            isComponentOrHookName(readFunctionName(owner)) ||
            elementReturningFunctions.has(owner)
          ) {
            context.report({
              node,
              messageId: 'noQueryCacheCallInRender',
              data: { method },
            });
          }
        }
      },
    };
  },
});
