import { AST_NODE_TYPES, ASTUtils, TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { readStaticString } from '../ast.ts';
import { createRule } from '../create-rule.ts';
import {
  findEnclosingTestCall,
  isE2eSpecFile,
  isNamedOrigin,
  listMethodReceiverOrigins,
  listStaticStrings,
  QA_ASSUMPTION_ID_SOURCE,
} from '../e2e-spec.ts';
import { unwrapExpression } from '../expression.ts';
import { hasSpreadBefore } from '../invocation.ts';
import { isMethodReference, listPossibleInvocations, traceOrigins } from '../origin.ts';
import type { TraceOptions, ValueOrigin } from '../origin.type.ts';

const TRACE_OPTIONS: TraceOptions = { mutable: true };

const ASSUMPTION_ORACLE_PATTERN = new RegExp(`\\[${QA_ASSUMPTION_ID_SOURCE}\\]`);

const SEARCH_INPUT_SUFFIX = '.search-input';
const SEARCH_CLEAR_SUFFIX = '.search-clear-btn';
const TABLE_SUFFIX = '.table';
const TABLE_ROW_SUFFIX = '.table.row';

const NAVIGATION_METHODS: ReadonlySet<string> = new Set(['goto', 'reload', 'goBack', 'goForward']);
const ACTION_METHODS: ReadonlySet<string> = new Set(['fill', 'clear', 'click']);
const TEXT_MATCHERS: ReadonlySet<string> = new Set(['toContainText']);
const LOCATOR_CHAIN_METHODS: ReadonlySet<string> = new Set(['filter', 'first', 'last', 'nth']);

const isExpectCall = (
  call: TSESTree.CallExpression,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean =>
  listPossibleInvocations(call, sourceCode, TRACE_OPTIONS).some(
    (invocation) =>
      invocation.kind !== 'bind' &&
      traceOrigins(invocation.callee, sourceCode, TRACE_OPTIONS).some(
        (origin) => origin.path.length === 0 && isNamedOrigin(origin, 'expect'),
      ),
  );

const formatPageKey = (
  origin: ValueOrigin,
  sourceCode: Readonly<TSESLint.SourceCode>,
): string | null => {
  const { node, path } = origin;
  if (node.type === AST_NODE_TYPES.ObjectExpression && path.length > 0) {
    return null;
  }
  const suffix = path.map((segment) => segment ?? '?').join('.');
  if (node.type === AST_NODE_TYPES.Identifier) {
    const variable = ASTUtils.findVariable(sourceCode.getScope(node), node);
    if (variable === null || variable.defs.length === 0) {
      return `global:${node.name}|${suffix}`;
    }
    const isParamDef = variable.defs.some(
      (def) => def.type === TSESLint.Scope.DefinitionType.Parameter && def.name === node,
    );
    return isParamDef ? `node:${node.range[0]}:${node.range[1]}|${suffix}` : null;
  }
  return `node:${node.range[0]}:${node.range[1]}|${suffix}`;
};

const listPageKeysFromOrigins = (
  origins: readonly ValueOrigin[],
  sourceCode: Readonly<TSESLint.SourceCode>,
): readonly string[] => [
  ...new Set(
    origins.flatMap((origin) => {
      const key = formatPageKey(origin, sourceCode);
      return key === null ? [] : [key];
    }),
  ),
];

const listExpectedTextStrings = (
  node: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): readonly string[] => [
  ...new Set(
    traceOrigins(node, sourceCode, TRACE_OPTIONS).flatMap((origin) => {
      if (origin.path.length > 0) {
        return [];
      }
      const value = unwrapExpression(origin.node);
      if (value.type === AST_NODE_TYPES.ArrayExpression) {
        return value.elements.flatMap((element) =>
          element === null || element.type === AST_NODE_TYPES.SpreadElement
            ? []
            : listStaticStrings(element, sourceCode),
        );
      }
      const text = readStaticString(value);
      return text === null ? [] : [text];
    }),
  ),
];

const isAssumptionTest = (
  testCall: TSESTree.CallExpression,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  const titleArg = testCall.arguments[0];
  return (
    titleArg !== undefined &&
    listStaticStrings(titleArg, sourceCode).some((title) => ASSUMPTION_ORACLE_PATTERN.test(title))
  );
};

const listGetByTestIdLocatorsFromOrigins = (
  origins: readonly ValueOrigin[],
  sourceCode: Readonly<TSESLint.SourceCode>,
  visited: ReadonlySet<TSESTree.Node> = new Set(),
): readonly { readonly pageKey: string; readonly testId: string }[] =>
  origins.flatMap((origin) => {
    if (
      origin.path.length > 0 ||
      origin.node.type !== AST_NODE_TYPES.CallExpression ||
      visited.has(origin.node)
    ) {
      return [];
    }
    const nextVisited = new Set([...visited, origin.node]);
    const directHits = listMethodReceiverOrigins(
      origin.node,
      new Set(['getByTestId']),
      sourceCode,
    ).flatMap(({ receivers, args }) => {
      if (args === null || hasSpreadBefore(args, 0) || args[0] === undefined) {
        return [];
      }
      const testIds = listStaticStrings(args[0], sourceCode);
      const pageKeys = listPageKeysFromOrigins(receivers, sourceCode);
      return pageKeys.flatMap((pageKey) => testIds.map((testId) => ({ pageKey, testId })));
    });
    if (directHits.length > 0) {
      return directHits;
    }
    return listPossibleInvocations(origin.node, sourceCode, TRACE_OPTIONS).flatMap((invocation) => {
      if (invocation.kind === 'bind') {
        return [];
      }
      const isChainCall = [...LOCATOR_CHAIN_METHODS].some((name) =>
        isMethodReference(invocation.callee, sourceCode, name),
      );
      if (!isChainCall) {
        return [];
      }
      const unwrappedCallee = unwrapExpression(invocation.callee);
      const receiverNode =
        invocation.kind !== 'direct' && invocation.thisArgument !== null
          ? invocation.thisArgument
          : unwrappedCallee.type === AST_NODE_TYPES.MemberExpression
            ? unwrappedCallee.object
            : null;
      return receiverNode === null
        ? []
        : listGetByTestIdLocatorsFromOrigins(
            traceOrigins(receiverNode, sourceCode, TRACE_OPTIONS),
            sourceCode,
            nextVisited,
          );
    });
  });

const readExpectTextAssertions = (
  call: TSESTree.CallExpression,
  sourceCode: Readonly<TSESLint.SourceCode>,
): readonly {
  readonly negated: boolean;
  readonly targetArg: TSESTree.CallExpressionArgument;
  readonly matcherArgs: readonly TSESTree.CallExpressionArgument[] | null;
}[] =>
  listMethodReceiverOrigins(call, TEXT_MATCHERS, sourceCode).flatMap(({ receivers, args }) =>
    receivers.flatMap(({ node: recvNode, path: recvPath }) => {
      if (
        recvNode.type !== AST_NODE_TYPES.CallExpression ||
        !recvPath.every((segment) => segment === 'not') ||
        !isExpectCall(recvNode, sourceCode)
      ) {
        return [];
      }
      const targetArg = recvNode.arguments[0];
      if (targetArg === undefined) {
        return [];
      }
      return [
        {
          negated: recvPath.length % 2 === 1,
          targetArg,
          matcherArgs: args,
        },
      ];
    }),
  );

const readTablePrefix = (testId: string): string | null => {
  if (testId.endsWith(TABLE_ROW_SUFFIX)) {
    return testId.slice(0, -TABLE_ROW_SUFFIX.length);
  }
  if (testId.endsWith(TABLE_SUFFIX)) {
    return testId.slice(0, -TABLE_SUFFIX.length);
  }
  return null;
};

export const noImplicitPartialSearchInE2eRule = createRule<[], 'noImplicitPartialSearch'>({
  name: 'no-implicit-partial-search-in-e2e',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow asserting a string different from the active search query on the same table in E2E specs unless the test oracle is an Assumption [A<n>] or [<prefix>-A<n>]',
    },
    schema: [],
    messages: {
      noImplicitPartialSearch:
        '検索語と異なる文字列がヒットすることを期待しており、部分一致または前方一致を前提にしています。期待する文字列の全文で検索し直してください。一致方法そのものを検証する場合は、Assumption（[A<n>] または [<接頭辞>-A<n>]、例: [A4]、[P2A1-A1]）を oracle とするテストに分けてください。',
    },
  },
  defaultOptions: [],
  create(context) {
    if (!isE2eSpecFile(context.filename)) {
      return {};
    }
    const { sourceCode } = context;
    const activeSearchByTest = new Map<TSESTree.CallExpression, Map<string, string>>();

    const readActiveSearches = (testCall: TSESTree.CallExpression): Map<string, string> => {
      const existing = activeSearchByTest.get(testCall);
      if (existing !== undefined) {
        return existing;
      }
      const created = new Map<string, string>();
      activeSearchByTest.set(testCall, created);
      return created;
    };

    return {
      CallExpression(node) {
        const testCall = findEnclosingTestCall(node, sourceCode);
        if (testCall === null || isAssumptionTest(testCall, sourceCode)) {
          return;
        }
        const activeSearches = readActiveSearches(testCall);

        const navCalls = listMethodReceiverOrigins(node, NAVIGATION_METHODS, sourceCode);
        if (navCalls.length > 0) {
          const navigatedPages = new Set(
            navCalls.flatMap(({ receivers }) => listPageKeysFromOrigins(receivers, sourceCode)),
          );
          for (const key of activeSearches.keys()) {
            const pageKey = key.slice(0, key.lastIndexOf('|'));
            if (navigatedPages.has(pageKey)) {
              activeSearches.delete(key);
            }
          }
          return;
        }

        const actionCalls = listMethodReceiverOrigins(node, ACTION_METHODS, sourceCode);
        if (actionCalls.length > 0) {
          for (const { methodName, receivers, args } of actionCalls) {
            const locators = listGetByTestIdLocatorsFromOrigins(receivers, sourceCode);
            for (const { pageKey, testId } of locators) {
              if (methodName === 'fill' && testId.endsWith(SEARCH_INPUT_SUFFIX)) {
                const prefix = testId.slice(0, -SEARCH_INPUT_SUFFIX.length);
                const stateKey = `${pageKey}|${prefix}`;
                const values =
                  args !== null && !hasSpreadBefore(args, 0) && args[0] !== undefined
                    ? listStaticStrings(args[0], sourceCode)
                    : [];
                const [firstValue] = values;
                if (values.length === 1 && firstValue !== undefined && firstValue !== '') {
                  activeSearches.set(stateKey, firstValue);
                } else {
                  activeSearches.delete(stateKey);
                }
              } else if (methodName === 'clear' && testId.endsWith(SEARCH_INPUT_SUFFIX)) {
                const prefix = testId.slice(0, -SEARCH_INPUT_SUFFIX.length);
                activeSearches.delete(`${pageKey}|${prefix}`);
              } else if (methodName === 'click' && testId.endsWith(SEARCH_CLEAR_SUFFIX)) {
                const prefix = testId.slice(0, -SEARCH_CLEAR_SUFFIX.length);
                activeSearches.delete(`${pageKey}|${prefix}`);
              }
            }
          }
          return;
        }

        const assertions = readExpectTextAssertions(node, sourceCode);
        if (assertions.length === 0) {
          if (!isExpectCall(node, sourceCode)) {
            const handedPages = new Set(
              node.arguments.flatMap((argument) =>
                listPageKeysFromOrigins(
                  traceOrigins(argument, sourceCode, TRACE_OPTIONS),
                  sourceCode,
                ),
              ),
            );
            for (const key of activeSearches.keys()) {
              if (handedPages.has(key.slice(0, key.lastIndexOf('|')))) {
                activeSearches.delete(key);
              }
            }
          }
          return;
        }

        let reported = false;
        for (const { negated, targetArg, matcherArgs } of assertions) {
          if (
            negated ||
            matcherArgs === null ||
            hasSpreadBefore(matcherArgs, 0) ||
            matcherArgs[0] === undefined
          ) {
            continue;
          }
          const expectedTexts = listExpectedTextStrings(matcherArgs[0], sourceCode);
          if (expectedTexts.length === 0) {
            continue;
          }
          const locators = listGetByTestIdLocatorsFromOrigins(
            traceOrigins(targetArg, sourceCode, TRACE_OPTIONS),
            sourceCode,
          );
          for (const { pageKey, testId } of locators) {
            const prefix = readTablePrefix(testId);
            if (prefix === null) {
              continue;
            }
            const query = activeSearches.get(`${pageKey}|${prefix}`);
            if (
              query !== undefined &&
              query !== '' &&
              expectedTexts.some((expected) => expected !== query && expected.includes(query)) &&
              !reported
            ) {
              reported = true;
              context.report({ node, messageId: 'noImplicitPartialSearch' });
            }
          }
        }
      },
    };
  },
});
