import { AST_NODE_TYPES, ASTUtils, TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { normalizeFilename, readImportedName, readStaticString } from '../ast.ts';
import { createRule } from '../create-rule.ts';
import { climbWrappers, unwrapExpression } from '../expression.ts';
import { hasSpreadBefore } from '../invocation.ts';
import { isMethodReference, listPossibleInvocations, traceOrigins } from '../origin.ts';
import type { TraceOptions, ValueOrigin } from '../origin.type.ts';

const TRACE_OPTIONS: TraceOptions = { mutable: true };

const E2E_SPEC_FILE_PATTERN = /(?:^|\/)e2e\/.+\.spec\.[cm]?[jt]sx?$/;
const PACKAGES_E2E_PATTERN = /(?:^|\/)packages\/e2e\//;
const TABLE_SUFFIX_PATTERN = /\.(?:row|summary)$/;
const ROW_TEST_ID_PATTERN = /\.row$/;
const EMPTY_STATE_TEXT_PATTERN = /(?<![\d,])0\s*件|ありません/;

const TEST_MODIFIERS: ReadonlySet<string> = new Set(['only', 'skip', 'fixme', 'fail']);
const NAVIGATION_METHODS: ReadonlySet<string> = new Set(['goto', 'reload', 'goBack', 'goForward']);
const TRACKED_MATCHERS: ReadonlySet<string> = new Set([
  'toHaveCount',
  'toHaveText',
  'toContainText',
  'toBeVisible',
]);
const LOCATOR_CHAIN_METHODS: ReadonlySet<string> = new Set(['filter', 'first', 'last', 'nth']);

const isE2eSpecFile = (filename: string): boolean => {
  const normalized = normalizeFilename(filename);
  return !PACKAGES_E2E_PATTERN.test(normalized) && E2E_SPEC_FILE_PATTERN.test(normalized);
};

const isNamedOrigin = (origin: ValueOrigin, expectedName: string): boolean =>
  (origin.node.type === AST_NODE_TYPES.Identifier && origin.node.name === expectedName) ||
  (origin.node.type === AST_NODE_TYPES.ImportSpecifier &&
    readImportedName(origin.node) === expectedName);

const isPlaywrightTestCallee = (
  callee: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean =>
  traceOrigins(callee, sourceCode, TRACE_OPTIONS).some((origin) => {
    if (origin.path.length === 0) {
      return isNamedOrigin(origin, 'test');
    }
    const [modifier] = origin.path;
    return (
      origin.path.length === 1 &&
      modifier !== undefined &&
      modifier !== null &&
      TEST_MODIFIERS.has(modifier) &&
      isNamedOrigin(origin, 'test')
    );
  });

const findEnclosingTestCall = (
  node: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): TSESTree.CallExpression | null => {
  const { parent } = node;
  if (!parent) {
    return null;
  }
  if (ASTUtils.isFunction(parent)) {
    const outer = climbWrappers(parent);
    if (
      outer.parent?.type === AST_NODE_TYPES.CallExpression &&
      outer.parent.arguments.some((argument) => argument === outer) &&
      isPlaywrightTestCallee(outer.parent.callee, sourceCode)
    ) {
      return outer.parent;
    }
  }
  return findEnclosingTestCall(parent, sourceCode);
};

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

const listStaticStrings = (
  node: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): readonly string[] => [
  ...new Set(
    traceOrigins(node, sourceCode, TRACE_OPTIONS).flatMap((origin) => {
      if (origin.path.length > 0) {
        return [];
      }
      const value = readStaticString(unwrapExpression(origin.node));
      return value === null ? [] : [value];
    }),
  ),
];

const isZeroNumericArgument = (
  node: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean =>
  traceOrigins(node, sourceCode, TRACE_OPTIONS).some((origin) => {
    if (origin.path.length > 0) {
      return false;
    }
    const value = unwrapExpression(origin.node, { wrappers: 'checked' });
    return value.type === AST_NODE_TYPES.Literal && value.value === 0;
  });

const listMethodReceiverOrigins = (
  call: TSESTree.CallExpression,
  methodNames: ReadonlySet<string>,
  sourceCode: Readonly<TSESLint.SourceCode>,
): readonly {
  readonly methodName: string;
  readonly receivers: readonly ValueOrigin[];
  readonly args: readonly TSESTree.CallExpressionArgument[] | null;
}[] =>
  listPossibleInvocations(call, sourceCode, TRACE_OPTIONS).flatMap((invocation) => {
    if (invocation.kind === 'bind') {
      return [];
    }
    if (invocation.kind !== 'direct' && invocation.thisArgument !== null) {
      const matched = [
        ...new Set(
          traceOrigins(invocation.callee, sourceCode, TRACE_OPTIONS).flatMap((origin) => {
            const name = origin.path.at(-1);
            return name !== undefined && name !== null && methodNames.has(name) ? [name] : [];
          }),
        ),
      ];
      if (matched.length === 0) {
        return [];
      }
      const receivers = traceOrigins(invocation.thisArgument, sourceCode, TRACE_OPTIONS);
      return matched.map((methodName) => ({
        methodName,
        receivers,
        args: invocation.arguments,
      }));
    }
    return traceOrigins(invocation.callee, sourceCode, TRACE_OPTIONS).flatMap((origin) => {
      const methodName = origin.path.at(-1);
      if (methodName === undefined || methodName === null || !methodNames.has(methodName)) {
        return [];
      }
      return [
        {
          methodName,
          receivers: [{ node: origin.node, path: origin.path.slice(0, -1) }],
          args: invocation.arguments,
        },
      ];
    });
  });

const listGetByTestIdLocators = (
  node: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
  filtered = false,
  visited: ReadonlySet<TSESTree.Node> = new Set(),
): readonly { readonly pageKey: string; readonly testId: string; readonly filtered: boolean }[] =>
  traceOrigins(node, sourceCode, TRACE_OPTIONS).flatMap((origin) => {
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
      return pageKeys.flatMap((pageKey) =>
        testIds.map((testId) => ({ pageKey, testId, filtered })),
      );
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
        : listGetByTestIdLocators(receiverNode, sourceCode, true, nextVisited);
    });
  });

const readExpectAssertions = (
  call: TSESTree.CallExpression,
  sourceCode: Readonly<TSESLint.SourceCode>,
): readonly {
  readonly matcherName: string;
  readonly negated: boolean;
  readonly targetArg: TSESTree.CallExpressionArgument;
  readonly matcherArgs: readonly TSESTree.CallExpressionArgument[] | null;
}[] =>
  listMethodReceiverOrigins(call, TRACKED_MATCHERS, sourceCode).flatMap(
    ({ methodName, receivers, args }) =>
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
            matcherName: methodName,
            negated: recvPath.length % 2 === 1,
            targetArg,
            matcherArgs: args,
          },
        ];
      }),
  );

const isEmptyStateText = (
  node: TSESTree.Node | undefined,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean =>
  node !== undefined &&
  traceOrigins(node, sourceCode, TRACE_OPTIONS).some((origin) => {
    if (origin.path.length > 0) {
      return false;
    }
    const value = unwrapExpression(origin.node);
    const text =
      value.type === AST_NODE_TYPES.Literal && 'regex' in value
        ? value.regex.pattern
        : readStaticString(value);
    return text !== null && EMPTY_STATE_TEXT_PATTERN.test(text);
  });

const provesRows = (
  matcherName: string,
  negated: boolean,
  isZeroCount: boolean,
  testId: string,
  expected: TSESTree.Node | undefined,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  if (matcherName === 'toHaveCount') {
    return negated === isZeroCount;
  }
  if (negated) {
    return false;
  }
  return matcherName === 'toBeVisible'
    ? ROW_TEST_ID_PATTERN.test(testId)
    : !isEmptyStateText(expected, sourceCode);
};

export const noRepeatedEmptyCountInE2eRule = createRule<[], 'noRepeatedEmptyCount'>({
  name: 'no-repeated-empty-count-in-e2e',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow consecutive toHaveCount(0) assertions on the same table locator in E2E specs without an intervening positive assertion or navigation',
    },
    schema: [],
    messages: {
      noRepeatedEmptyCount:
        '直前の検証で既に 0 件のため、この toHaveCount(0) は新しい結果を待たずに合格します。間に検索のクリアなどを挟み、行がある状態を toHaveCount(<件数>) で確かめてから検証してください。',
    },
  },
  defaultOptions: [],
  create(context) {
    if (!isE2eSpecFile(context.filename)) {
      return {};
    }
    const { sourceCode } = context;
    const emptyTablesByTest = new Map<TSESTree.CallExpression, Set<string>>();

    const readEmptyTables = (testCall: TSESTree.CallExpression): Set<string> => {
      const existing = emptyTablesByTest.get(testCall);
      if (existing !== undefined) {
        return existing;
      }
      const created = new Set<string>();
      emptyTablesByTest.set(testCall, created);
      return created;
    };

    return {
      CallExpression(node) {
        const testCall = findEnclosingTestCall(node, sourceCode);
        if (testCall === null) {
          return;
        }
        const emptyTables = readEmptyTables(testCall);

        const navCalls = listMethodReceiverOrigins(node, NAVIGATION_METHODS, sourceCode);
        if (navCalls.length > 0) {
          const navigatedPages = new Set(
            navCalls.flatMap(({ receivers }) => listPageKeysFromOrigins(receivers, sourceCode)),
          );
          for (const key of emptyTables) {
            const pageKey = key.slice(0, key.lastIndexOf('|'));
            if (navigatedPages.has(pageKey)) {
              emptyTables.delete(key);
            }
          }
          return;
        }

        const assertions = readExpectAssertions(node, sourceCode);
        if (assertions.length === 0) {
          return;
        }

        let reported = false;
        for (const { matcherName, negated, targetArg, matcherArgs } of assertions) {
          const locators = listGetByTestIdLocators(targetArg, sourceCode);
          const isZeroCount =
            matcherName === 'toHaveCount' &&
            matcherArgs !== null &&
            !hasSpreadBefore(matcherArgs, 0) &&
            matcherArgs[0] !== undefined &&
            isZeroNumericArgument(matcherArgs[0], sourceCode);

          for (const { pageKey, testId, filtered } of locators) {
            const emptyKey = `${pageKey}|${testId}`;
            if (
              provesRows(matcherName, negated, isZeroCount, testId, matcherArgs?.[0], sourceCode)
            ) {
              const tableId = testId.replace(TABLE_SUFFIX_PATTERN, '');
              for (const suffix of ['', '.row', '.summary']) {
                emptyTables.delete(`${pageKey}|${tableId}${suffix}`);
              }
              continue;
            }
            if (negated || !isZeroCount || filtered) {
              continue;
            }
            if (emptyTables.has(emptyKey) && !reported) {
              reported = true;
              context.report({ node, messageId: 'noRepeatedEmptyCount' });
            }
            emptyTables.add(emptyKey);
          }
        }
      },
    };
  },
});
