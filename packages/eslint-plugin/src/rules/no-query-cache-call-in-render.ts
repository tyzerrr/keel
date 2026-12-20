import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import { normalizeFilename, readMemberPropertyName } from '../ast.js';
import { createRule } from '../create-rule.js';

const WEB_SOURCE_PATTERN = /(?:^|\/)apps\/web\/src\/.+\.[cm]?[jt]sx?$/;
const EXCLUDED_FILE_PATTERN = /\.(?:test|spec|type)\.[cm]?[jt]sx?$/;
const COMPONENT_NAME_PATTERN = /^[A-Z]/;
const HOOK_NAME_PATTERN = /^use[A-Z0-9]/;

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
const INDIRECT_CALL_METHODS: ReadonlySet<string> = new Set(['call', 'apply']);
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
const COMPONENT_WRAPPERS: ReadonlySet<string> = new Set(['memo', 'forwardRef']);
const ELEMENT_FACTORIES: ReadonlySet<string> = new Set(['createElement', 'jsx', 'jsxs', 'jsxDEV']);

const isTargetFile = (filename: string): boolean =>
  WEB_SOURCE_PATTERN.test(filename) && !EXCLUDED_FILE_PATTERN.test(filename);

const isFunctionNode = (node: TSESTree.Node): boolean =>
  node.type === AST_NODE_TYPES.ArrowFunctionExpression ||
  node.type === AST_NODE_TYPES.FunctionDeclaration ||
  node.type === AST_NODE_TYPES.FunctionExpression;

const unwrapExpression = (node: TSESTree.Node): TSESTree.Node => {
  if (
    node.type === AST_NODE_TYPES.TSAsExpression ||
    node.type === AST_NODE_TYPES.TSSatisfiesExpression ||
    node.type === AST_NODE_TYPES.TSNonNullExpression ||
    node.type === AST_NODE_TYPES.TSTypeAssertion ||
    node.type === AST_NODE_TYPES.ChainExpression
  ) {
    return unwrapExpression(node.expression);
  }
  return node;
};

const climbWrappers = (node: TSESTree.Node): TSESTree.Node => {
  const parent = node.parent;
  if (
    parent &&
    (parent.type === AST_NODE_TYPES.TSAsExpression ||
      parent.type === AST_NODE_TYPES.TSSatisfiesExpression ||
      parent.type === AST_NODE_TYPES.TSNonNullExpression ||
      parent.type === AST_NODE_TYPES.TSTypeAssertion) &&
    parent.expression === node
  ) {
    return climbWrappers(parent);
  }
  return node;
};

const readCalleeName = (callee: TSESTree.Node): string | null => {
  const target = unwrapExpression(callee);
  if (target.type === AST_NODE_TYPES.Identifier) {
    return target.name;
  }
  if (target.type === AST_NODE_TYPES.MemberExpression) {
    return readMemberPropertyName(target);
  }
  return null;
};

const readQueryCacheMethod = (callee: TSESTree.Node): string | null => {
  const target = unwrapExpression(callee);
  const name = readCalleeName(target);
  if (name !== null && QUERY_CACHE_METHODS.has(name)) {
    return name;
  }
  if (
    name !== null &&
    INDIRECT_CALL_METHODS.has(name) &&
    target.type === AST_NODE_TYPES.MemberExpression
  ) {
    return readQueryCacheMethod(target.object);
  }
  return null;
};

const readEnclosingCall = (fn: TSESTree.Node): TSESTree.CallExpression | null => {
  const outer = climbWrappers(fn);
  const parent = outer.parent;
  return parent?.type === AST_NODE_TYPES.CallExpression ? parent : null;
};

const isImmediatelyInvoked = (fn: TSESTree.Node): boolean => {
  const outer = climbWrappers(fn);
  const call = readEnclosingCall(fn);
  return call !== null && call.callee === outer;
};

const isSyncIterationCallback = (fn: TSESTree.Node): boolean => {
  const call = readEnclosingCall(fn);
  if (call === null || call.arguments[0] !== climbWrappers(fn)) {
    return false;
  }
  const callee = unwrapExpression(call.callee);
  return (
    callee.type === AST_NODE_TYPES.MemberExpression &&
    SYNC_ITERATION_METHODS.has(readMemberPropertyName(callee) ?? '')
  );
};

const isSyncRenderHookCallback = (fn: TSESTree.Node): boolean => {
  const call = readEnclosingCall(fn);
  return (
    call !== null &&
    call.callee !== climbWrappers(fn) &&
    SYNC_RENDER_HOOKS.has(readCalleeName(call.callee) ?? '')
  );
};

const runsDuringOwnerRender = (fn: TSESTree.Node): boolean =>
  isImmediatelyInvoked(fn) || isSyncIterationCallback(fn) || isSyncRenderHookCallback(fn);

const findRenderOwner = (node: TSESTree.Node): TSESTree.Node | null => {
  const parent = node.parent;
  if (!parent) {
    return null;
  }
  if (isFunctionNode(parent) && !runsDuringOwnerRender(parent)) {
    return parent;
  }
  return findRenderOwner(parent);
};

const findEnclosingFunction = (node: TSESTree.Node): TSESTree.Node | null => {
  const parent = node.parent;
  if (!parent) {
    return null;
  }
  return isFunctionNode(parent) ? parent : findEnclosingFunction(parent);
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
    COMPONENT_WRAPPERS.has(readCalleeName(parent.callee) ?? '')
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

const isElementValue = (node: TSESTree.Node | null): boolean => {
  if (node === null) {
    return false;
  }
  const target = unwrapExpression(node);
  if (target.type === AST_NODE_TYPES.JSXElement || target.type === AST_NODE_TYPES.JSXFragment) {
    return true;
  }
  if (target.type === AST_NODE_TYPES.ConditionalExpression) {
    return isElementValue(target.consequent) || isElementValue(target.alternate);
  }
  if (target.type === AST_NODE_TYPES.LogicalExpression) {
    return isElementValue(target.left) || isElementValue(target.right);
  }
  return (
    target.type === AST_NODE_TYPES.CallExpression &&
    ELEMENT_FACTORIES.has(readCalleeName(target.callee) ?? '')
  );
};

const isComponentOrHookName = (name: string | null): boolean =>
  name !== null && (COMPONENT_NAME_PATTERN.test(name) || HOOK_NAME_PATTERN.test(name));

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
    if (!isTargetFile(normalizeFilename(context.filename))) {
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

    return {
      CallExpression(node) {
        const method = readQueryCacheMethod(node.callee);
        const owner = method === null ? null : findRenderOwner(node);
        if (method !== null && owner !== null) {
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
