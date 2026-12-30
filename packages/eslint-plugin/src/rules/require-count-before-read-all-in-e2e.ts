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

const TEST_MODIFIERS: ReadonlySet<string> = new Set(['only', 'skip', 'fixme', 'fail']);
const PAGE_NAVIGATION_METHODS: ReadonlySet<string> = new Set([
  'goto',
  'reload',
  'goBack',
  'goForward',
]);
const LOCATOR_ACTION_METHODS: ReadonlySet<string> = new Set([
  'click',
  'dblclick',
  'fill',
  'clear',
  'selectOption',
  'press',
  'check',
  'uncheck',
  'type',
  'pressSequentially',
  'setChecked',
  'setInputFiles',
  'tap',
  'dragTo',
  'dispatchEvent',
]);
const READ_ALL_METHODS: ReadonlySet<string> = new Set(['allTextContents', 'allInnerTexts', 'all']);
const COUNT_MATCHERS: ReadonlySet<string> = new Set(['toHaveCount']);
const LOCATOR_CHAIN_METHODS: ReadonlySet<string> = new Set(['filter', 'first', 'last', 'nth']);
const LOCATOR_FACTORY_METHODS: ReadonlySet<string> = new Set([
  'getByTestId',
  'getByRole',
  'getByText',
  'getByLabel',
  'getByPlaceholder',
  'getByAltText',
  'getByTitle',
  'locator',
  'frameLocator',
  'filter',
  'first',
  'last',
  'nth',
  'and',
  'or',
]);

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

const isStaticNumberArgument = (
  node: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean =>
  traceOrigins(node, sourceCode, { mutable: false }).some((origin) => {
    if (origin.path.length > 0) {
      return false;
    }
    const value = unwrapExpression(origin.node, { wrappers: 'checked' });
    return value.type === AST_NODE_TYPES.Literal && typeof value.value === 'number';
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

const listRootPageKeysFromOrigins = (
  origins: readonly ValueOrigin[],
  sourceCode: Readonly<TSESLint.SourceCode>,
): readonly { readonly pageKey: string; readonly prefix: string; readonly isPage: boolean }[] => {
  const memo = new Map<
    TSESTree.Node,
    readonly { readonly pageKey: string; readonly prefix: string; readonly isPage: boolean }[]
  >();
  const budget = { remaining: 256 };
  const visit = (
    currentOrigins: readonly ValueOrigin[],
    active: ReadonlySet<TSESTree.Node>,
  ): {
    readonly scopes: readonly {
      readonly pageKey: string;
      readonly prefix: string;
      readonly isPage: boolean;
    }[];
    readonly hitCycle: boolean;
  } => {
    const parts = currentOrigins.map((origin) => {
      if (budget.remaining <= 0) {
        return { scopes: [{ pageKey: '', prefix: '', isPage: false }], hitCycle: true };
      }
      budget.remaining -= 1;
      if (origin.path.length === 0 && origin.node.type === AST_NODE_TYPES.CallExpression) {
        const cached = memo.get(origin.node);
        if (cached !== undefined) {
          return { scopes: cached, hitCycle: false };
        }
        if (active.has(origin.node)) {
          return { scopes: [], hitCycle: true };
        }
        const locatorCalls = listMethodReceiverOrigins(
          origin.node,
          LOCATOR_FACTORY_METHODS,
          sourceCode,
        );
        if (locatorCalls.length > 0) {
          const nextActive = new Set(active);
          nextActive.add(origin.node);
          const callParts = locatorCalls.map(({ methodName, receivers, args }) => {
            const argsText = (args ?? []).map((arg) => sourceCode.getText(arg)).join(',');
            const scopeText = `${methodName}(${argsText})`.replaceAll('|', '/');
            const sub = visit(receivers, nextActive);
            return {
              scopes: sub.scopes.map((scope) => ({
                pageKey: scope.pageKey,
                prefix: `${scope.prefix}${scopeText}>`,
                isPage: scope.isPage,
              })),
              hitCycle: sub.hitCycle,
            };
          });
          const combined = deduplicateRootScopes(callParts.flatMap((part) => part.scopes));
          const cycle = callParts.some((part) => part.hitCycle);
          if (!cycle && budget.remaining > 0) {
            memo.set(origin.node, combined);
          }
          return { scopes: combined, hitCycle: cycle };
        }
      }
      const pageKey = formatPageKey(origin, sourceCode);
      return {
        scopes:
          pageKey === null
            ? []
            : [{ pageKey, prefix: '', isPage: isPageOrigin(origin, sourceCode) }],
        hitCycle: false,
      };
    });
    return {
      scopes: deduplicateRootScopes(parts.flatMap((part) => part.scopes)),
      hitCycle: parts.some((part) => part.hitCycle),
    };
  };
  const keys: { readonly pageKey: string; readonly prefix: string; readonly isPage: boolean }[] =
    [];
  for (const scope of visit(origins, new Set()).scopes) {
    keys.push(scope);
  }
  return [...keys];
};

const listGetByTestIdLocatorsFromOrigins = (
  origins: readonly ValueOrigin[],
  sourceCode: Readonly<TSESLint.SourceCode>,
): readonly {
  readonly pageKey: string;
  readonly testId: string;
  readonly ancestorTestIds: readonly string[];
}[] => {
  const memo = new Map<
    TSESTree.Node,
    readonly {
      readonly pageKey: string;
      readonly testId: string;
      readonly ancestorTestIds: readonly string[];
    }[]
  >();
  const budget = { remaining: 256 };
  const exhausted = { value: false };
  const visit = (
    currentOrigins: readonly ValueOrigin[],
    active: ReadonlySet<TSESTree.Node>,
  ): {
    readonly locators: readonly {
      readonly pageKey: string;
      readonly testId: string;
      readonly ancestorTestIds: readonly string[];
    }[];
    readonly hitCycle: boolean;
  } => {
    const parts = currentOrigins.map((origin) => {
      if (budget.remaining <= 0) {
        exhausted.value = true;
        return { locators: [], hitCycle: true };
      }
      budget.remaining -= 1;
      if (origin.path.length > 0 || origin.node.type !== AST_NODE_TYPES.CallExpression) {
        return { locators: [], hitCycle: false };
      }
      const cached = memo.get(origin.node);
      if (cached !== undefined) {
        return { locators: cached, hitCycle: false };
      }
      if (active.has(origin.node)) {
        return { locators: [], hitCycle: true };
      }
      const nextActive = new Set(active);
      nextActive.add(origin.node);
      const directCalls = listMethodReceiverOrigins(
        origin.node,
        new Set(['getByTestId']),
        sourceCode,
      );
      if (directCalls.length > 0) {
        const directParts = directCalls.map(({ receivers, args }) => {
          if (args === null || hasSpreadBefore(args, 0) || args[0] === undefined) {
            return { locators: [], hitCycle: false };
          }
          const testIds = listStaticStrings(args[0], sourceCode);
          const parents = visit(receivers, nextActive);
          const scopes =
            parents.locators.length > 0
              ? parents.locators.map((parent) => ({
                  pageKey: parent.pageKey,
                  prefix: `${parent.testId}>`,
                  includeWholePageAncestor: false,
                }))
              : listRootPageKeysFromOrigins(receivers, sourceCode)
                  .filter(({ pageKey }) => pageKey.length > 0)
                  .map((scope) => ({
                    pageKey: scope.pageKey,
                    prefix: scope.prefix,
                    includeWholePageAncestor: scope.prefix.length > 0,
                  }));
          return {
            locators: scopes.flatMap(({ pageKey, prefix, includeWholePageAncestor }) =>
              testIds.map((testId) => ({
                pageKey,
                testId: `${prefix}${testId}`,
                ancestorTestIds: includeWholePageAncestor ? [testId] : [],
              })),
            ),
            hitCycle: parents.hitCycle,
          };
        });
        const locators = directParts.flatMap((part) => part.locators);
        const cycle = directParts.some((part) => part.hitCycle);
        if (!cycle && !exhausted.value) {
          memo.set(origin.node, locators);
        }
        return { locators, hitCycle: cycle };
      }
      const chainParts = listPossibleInvocations(origin.node, sourceCode, TRACE_OPTIONS).map(
        (invocation) => {
          if (invocation.kind === 'bind') {
            return { locators: [], hitCycle: false };
          }
          const chainName = [...LOCATOR_CHAIN_METHODS].find((name) =>
            isMethodReference(invocation.callee, sourceCode, name),
          );
          if (chainName === undefined) {
            return { locators: [], hitCycle: false };
          }
          const unwrappedCallee = unwrapExpression(invocation.callee);
          const receiverNode =
            invocation.kind !== 'direct' && invocation.thisArgument !== null
              ? invocation.thisArgument
              : unwrappedCallee.type === AST_NODE_TYPES.MemberExpression
                ? unwrappedCallee.object
                : null;
          if (receiverNode === null) {
            return { locators: [], hitCycle: false };
          }
          const chainArgs = (invocation.arguments ?? [])
            .map((arg) => sourceCode.getText(arg))
            .join(',');
          const chainText = `${chainName}(${chainArgs})`.replaceAll('|', '/');
          const sub = visit(traceOrigins(receiverNode, sourceCode, TRACE_OPTIONS), nextActive);
          return {
            locators: sub.locators.map((locator) => ({
              pageKey: locator.pageKey,
              testId: `${locator.testId}>${chainText}`,
              ancestorTestIds: [...locator.ancestorTestIds, locator.testId],
            })),
            hitCycle: sub.hitCycle,
          };
        },
      );
      const locators = chainParts.flatMap((part) => part.locators);
      const cycle = chainParts.some((part) => part.hitCycle);
      if (!cycle && !exhausted.value) {
        memo.set(origin.node, locators);
      }
      return { locators, hitCycle: cycle };
    });
    return {
      locators: parts.flatMap((part) => part.locators),
      hitCycle: parts.some((part) => part.hitCycle),
    };
  };
  const locators = visit(origins, new Set()).locators;
  return exhausted.value
    ? [...locators, { pageKey: '', testId: '\0exhausted', ancestorTestIds: [] }]
    : locators;
};

const deduplicateRootScopes = (
  items: readonly {
    readonly pageKey: string;
    readonly prefix: string;
    readonly isPage: boolean;
  }[],
): readonly { readonly pageKey: string; readonly prefix: string; readonly isPage: boolean }[] => {
  const unique: { readonly pageKey: string; readonly prefix: string; readonly isPage: boolean }[] =
    [];
  const seen = new Set<string>();
  for (const item of items) {
    const id = `${item.pageKey}\0${item.prefix}\0${item.isPage ? '1' : '0'}`;
    if (!seen.has(id)) {
      seen.add(id);
      unique.push(item);
    }
  }
  return unique;
};

const GLOBAL_ROOT_NAMES: ReadonlySet<string | null> = new Set([
  'globalThis',
  'global',
  'window',
  'self',
]);

const isUnshadowedGlobalIdent = (
  identifier: TSESTree.Identifier,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  const variable = ASTUtils.findVariable(sourceCode.getScope(identifier), identifier);
  if (variable === null) {
    return true;
  }
  return !variable.defs.some((def) => {
    if (def.type === TSESLint.Scope.DefinitionType.Type) {
      return false;
    }
    const { node, parent } = def;
    if (
      ((node.type === AST_NODE_TYPES.ImportSpecifier ||
        node.type === AST_NODE_TYPES.TSImportEqualsDeclaration) &&
        node.importKind === 'type') ||
      (node.parent?.type === AST_NODE_TYPES.ImportDeclaration && node.parent.importKind === 'type')
    ) {
      return false;
    }
    if (
      (node.type === AST_NODE_TYPES.TSDeclareFunction ||
        node.type === AST_NODE_TYPES.ClassDeclaration ||
        node.type === AST_NODE_TYPES.TSModuleDeclaration ||
        node.type === AST_NODE_TYPES.TSEnumDeclaration) &&
      node.declare
    ) {
      return false;
    }
    if (parent?.type === AST_NODE_TYPES.VariableDeclaration && parent.declare) {
      return false;
    }
    return true;
  });
};

const isUnshadowedArrayCallee = (
  callee: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
  allowedPaths: readonly (readonly string[])[],
): boolean =>
  traceOrigins(callee, sourceCode, TRACE_OPTIONS).some(({ node, path }) => {
    if (node.type !== AST_NODE_TYPES.Identifier || !isUnshadowedGlobalIdent(node, sourceCode)) {
      return false;
    }
    const names = [node.name, ...path];
    const start = names.findIndex((name) => !GLOBAL_ROOT_NAMES.has(name));
    const resolved = start === -1 ? [] : names.slice(start);
    return allowedPaths.some(
      (target) =>
        resolved.length === target.length && target.every((segment, i) => resolved[i] === segment),
    );
  });

const isArrayOrigin = (origin: ValueOrigin, sourceCode: Readonly<TSESLint.SourceCode>): boolean => {
  if (origin.path.length > 0) {
    return false;
  }
  const value = unwrapExpression(origin.node);
  if (value.type === AST_NODE_TYPES.ArrayExpression) {
    return true;
  }
  if (value.type === AST_NODE_TYPES.NewExpression) {
    return isUnshadowedArrayCallee(value.callee, sourceCode, [['Array']]);
  }
  if (value.type === AST_NODE_TYPES.CallExpression) {
    return isUnshadowedArrayCallee(value.callee, sourceCode, [
      ['Array'],
      ['Array', 'from'],
      ['Array', 'of'],
    ]);
  }
  return false;
};

const isPagePropertyKey = (property: TSESTree.Property): boolean =>
  (!property.computed &&
    property.key.type === AST_NODE_TYPES.Identifier &&
    property.key.name === 'page') ||
  (property.key.type === AST_NODE_TYPES.Literal && property.key.value === 'page');

const isPageOrigin = (origin: ValueOrigin, sourceCode: Readonly<TSESLint.SourceCode>): boolean => {
  if (origin.path.length > 0) {
    return origin.node.type !== AST_NODE_TYPES.ObjectExpression && origin.path.at(-1) === 'page';
  }
  if (origin.node.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const variable = ASTUtils.findVariable(sourceCode.getScope(origin.node), origin.node);
  const isParamDef =
    variable?.defs.some(
      (def) => def.type === TSESLint.Scope.DefinitionType.Parameter && def.name === origin.node,
    ) ?? false;
  if (!isParamDef) {
    return false;
  }
  if (origin.node.name === 'page') {
    return true;
  }
  const parent =
    origin.node.parent?.type === AST_NODE_TYPES.AssignmentPattern
      ? origin.node.parent.parent
      : origin.node.parent;
  return (
    parent?.type === AST_NODE_TYPES.Property &&
    (parent.value === origin.node || parent.value === origin.node.parent) &&
    isPagePropertyKey(parent)
  );
};

const readExpectCountAssertions = (
  call: TSESTree.CallExpression,
  sourceCode: Readonly<TSESLint.SourceCode>,
): readonly {
  readonly negated: boolean;
  readonly targetArg: TSESTree.CallExpressionArgument;
  readonly matcherArgs: readonly TSESTree.CallExpressionArgument[] | null;
}[] =>
  listMethodReceiverOrigins(call, COUNT_MATCHERS, sourceCode).flatMap(({ receivers, args }) =>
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

const clearKeysForPages = (keys: Set<string>, pageKeys: ReadonlySet<string>): void => {
  for (const key of keys) {
    const pageKey = key.slice(0, key.lastIndexOf('|'));
    if (pageKeys.has(pageKey)) {
      keys.delete(key);
    }
  }
};

export const requireCountBeforeReadAllInE2eRule = createRule<[], 'requireCountBeforeReadAll'>({
  name: 'require-count-before-read-all-in-e2e',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require awaiting expect(locator).toHaveCount(<number>) after the last UI action before reading allTextContents() / allInnerTexts() / all() in E2E specs',
    },
    schema: [],
    messages: {
      requireCountBeforeReadAll:
        'allTextContents() などは表示を待ちません。直前に同じロケータを await expect(...).toHaveCount(<件数>) で確かめてから読み取ってください。',
    },
  },
  defaultOptions: [],
  create(context) {
    if (!isE2eSpecFile(context.filename)) {
      return {};
    }
    const { sourceCode } = context;
    const verifiedByTest = new Map<TSESTree.CallExpression, Set<string>>();

    const readVerified = (testCall: TSESTree.CallExpression): Set<string> => {
      const existing = verifiedByTest.get(testCall);
      if (existing !== undefined) {
        return existing;
      }
      const created = new Set<string>();
      verifiedByTest.set(testCall, created);
      return created;
    };

    return {
      CallExpression(node) {
        const testCall = findEnclosingTestCall(node, sourceCode);
        if (testCall === null) {
          return;
        }
        const verified = readVerified(testCall);

        const navCalls = listMethodReceiverOrigins(node, PAGE_NAVIGATION_METHODS, sourceCode);
        if (navCalls.length > 0) {
          const isAllPageNav = navCalls.every(
            ({ receivers }) =>
              receivers.length > 0 && receivers.every((origin) => isPageOrigin(origin, sourceCode)),
          );
          const navigatedPages = isAllPageNav
            ? new Set(
                navCalls.flatMap(({ receivers }) => listPageKeysFromOrigins(receivers, sourceCode)),
              )
            : new Set<string>();
          if (navigatedPages.size > 0) {
            clearKeysForPages(verified, navigatedPages);
          } else {
            verified.clear();
          }
          return;
        }

        const actionCalls = listMethodReceiverOrigins(node, LOCATOR_ACTION_METHODS, sourceCode);
        if (actionCalls.length > 0) {
          const actionScopes = actionCalls.flatMap(({ receivers }) =>
            listRootPageKeysFromOrigins(receivers, sourceCode),
          );
          if (actionScopes.length > 0 && actionScopes.every(({ isPage }) => isPage)) {
            clearKeysForPages(verified, new Set(actionScopes.map(({ pageKey }) => pageKey)));
          } else {
            const isAllArrayAction = actionCalls.every(
              ({ receivers }) =>
                receivers.length > 0 &&
                receivers.every((origin) => isArrayOrigin(origin, sourceCode)),
            );
            if (!isAllArrayAction) {
              verified.clear();
            }
          }
          return;
        }

        const countAssertions = readExpectCountAssertions(node, sourceCode);
        if (countAssertions.length > 0) {
          for (const { negated, targetArg, matcherArgs } of countAssertions) {
            if (
              negated ||
              matcherArgs === null ||
              hasSpreadBefore(matcherArgs, 0) ||
              matcherArgs[0] === undefined ||
              !isStaticNumberArgument(matcherArgs[0], sourceCode)
            ) {
              continue;
            }
            const locators = listGetByTestIdLocatorsFromOrigins(
              traceOrigins(targetArg, sourceCode, TRACE_OPTIONS),
              sourceCode,
            );
            for (const { pageKey, testId } of locators) {
              if (pageKey.length > 0) {
                verified.add(`${pageKey}|${testId}`);
              }
            }
          }
          return;
        }

        const readAllCalls = listMethodReceiverOrigins(node, READ_ALL_METHODS, sourceCode);
        if (readAllCalls.length === 0) {
          return;
        }

        const targetLocators = readAllCalls.flatMap(({ receivers }) =>
          listGetByTestIdLocatorsFromOrigins(receivers, sourceCode),
        );
        if (
          targetLocators.some(
            ({ pageKey, testId, ancestorTestIds }) =>
              ![testId, ...ancestorTestIds].some((id) => verified.has(`${pageKey}|${id}`)),
          )
        ) {
          context.report({ node, messageId: 'requireCountBeforeReadAll' });
        }
      },
    };
  },
});
