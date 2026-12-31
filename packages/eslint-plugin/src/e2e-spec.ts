import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { normalizeFilename, readImportedName, readStaticString } from './ast.ts';
import type { MethodReceiverInvocation } from './e2e-spec.type.ts';
import { climbWrappers, unwrapExpression } from './expression.ts';
import { isSamePath, listPossibleInvocations, readModuleExport, traceOrigins } from './origin.ts';
import type { TraceOptions, ValueOrigin } from './origin.type.ts';

const TRACE_OPTIONS: TraceOptions = { mutable: true };

const E2E_SPEC_FILE_PATTERN = /(?:^|\/)e2e\/.+\.spec\.[cm]?[jt]sx?$/;
const E2E_QA_SPEC_FILE_PATTERN = /(?:^|\/)e2e\/qa\/.+\.qa\.spec\.[cm]?[jt]sx?$/;
const PACKAGES_E2E_PATTERN = /(?:^|\/)packages\/e2e\//;

export const QA_ASSUMPTION_ID_SOURCE = '(?:[A-Z][A-Z0-9]*-)?A\\d+';
export const QA_ASSUMPTION_ID_PATTERN = new RegExp(`^${QA_ASSUMPTION_ID_SOURCE}$`);

const TEST_MODIFIERS: ReadonlySet<string> = new Set(['only', 'skip', 'fixme', 'fail']);
const DESCRIBE_MODIFIERS: ReadonlySet<string> = new Set([
  'only',
  'skip',
  'fixme',
  'serial',
  'parallel',
]);
const EXTEND_METHODS: ReadonlySet<string> = new Set(['extend']);

export const isE2eSpecFile = (filename: string): boolean => {
  const normalized = normalizeFilename(filename);
  return !PACKAGES_E2E_PATTERN.test(normalized) && E2E_SPEC_FILE_PATTERN.test(normalized);
};

export const isQaSpecFile = (filename: string): boolean => {
  const normalized = normalizeFilename(filename);
  return !PACKAGES_E2E_PATTERN.test(normalized) && E2E_QA_SPEC_FILE_PATTERN.test(normalized);
};

export const isNamedOrigin = (origin: ValueOrigin, expectedName: string): boolean =>
  (origin.node.type === AST_NODE_TYPES.Identifier && origin.node.name === expectedName) ||
  (origin.node.type === AST_NODE_TYPES.ImportSpecifier &&
    readImportedName(origin.node) === expectedName);

export const listMethodReceiverOrigins = (
  call: TSESTree.CallExpression,
  methodNames: ReadonlySet<string>,
  sourceCode: Readonly<TSESLint.SourceCode>,
): readonly MethodReceiverInvocation[] =>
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

const readTestPath = (
  origin: ValueOrigin,
  sourceCode: Readonly<TSESLint.SourceCode>,
  visited: Set<TSESTree.Node> = new Set(),
): ValueOrigin['path'] | null => {
  if (isNamedOrigin(origin, 'test')) {
    return origin.path;
  }
  const moduleExport = readModuleExport(origin);
  if (moduleExport?.name === 'test') {
    return moduleExport.path;
  }
  if (origin.node.type !== AST_NODE_TYPES.CallExpression || visited.has(origin.node)) {
    return null;
  }
  visited.add(origin.node);
  return listMethodReceiverOrigins(origin.node, EXTEND_METHODS, sourceCode).some(({ receivers }) =>
    receivers.some((receiver) => readTestPath(receiver, sourceCode, visited)?.length === 0),
  )
    ? origin.path
    : null;
};

export const isPlaywrightTestCallee = (
  callee: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean =>
  traceOrigins(callee, sourceCode, TRACE_OPTIONS).some((origin) => {
    const path = readTestPath(origin, sourceCode);
    return (
      path !== null &&
      (path.length === 0 ||
        isSamePath(path, ['fail', 'only']) ||
        (path.length === 1 && [...TEST_MODIFIERS].some((name) => isSamePath(path, [name]))))
    );
  });

export const isPlaywrightDescribeCallee = (
  callee: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean =>
  traceOrigins(callee, sourceCode, TRACE_OPTIONS).some((origin) => {
    const path = readTestPath(origin, sourceCode);
    return (
      path !== null &&
      path[0] === 'describe' &&
      path.slice(1).every((segment) => segment !== null && DESCRIBE_MODIFIERS.has(segment))
    );
  });

export const findEnclosingTestCall = (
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

export const listStaticStrings = (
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
