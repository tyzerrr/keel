import { AST_NODE_TYPES, ASTUtils, TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { createRule } from '../create-rule.ts';
import {
  findEnclosingTestCall,
  isNamedOrigin,
  isPlaywrightTestCallee,
  isQaSpecFile,
  listMethodReceiverOrigins,
} from '../e2e-spec.ts';
import { climbWrappers, unwrapExpression } from '../expression.ts';
import { listPossibleInvocations, traceOrigins } from '../origin.ts';
import type { TraceOptions, ValueOrigin } from '../origin.type.ts';

const TRACE_OPTIONS: TraceOptions = { mutable: true };

const RESET_METHODS: ReadonlySet<string> = new Set(['resetAndSeed']);
const QA_ACTION_METHODS: ReadonlySet<string> = new Set(['loginAs', 'apiRequest', 'newSession']);
const PAGE_ACTION_METHODS: ReadonlySet<string> = new Set(['goto']);
const TRACKED_METHODS: ReadonlySet<string> = new Set([
  ...RESET_METHODS,
  ...QA_ACTION_METHODS,
  ...PAGE_ACTION_METHODS,
]);

const isPlaywrightTestStepCallee = (
  callee: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean =>
  traceOrigins(callee, sourceCode, TRACE_OPTIONS).some(
    (origin) =>
      origin.path.length === 1 && origin.path[0] === 'step' && isNamedOrigin(origin, 'test'),
  );

const isPlaywrightTestDeclaration = (
  call: TSESTree.CallExpression,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean =>
  listPossibleInvocations(call, sourceCode, TRACE_OPTIONS).some(
    (invocation) =>
      invocation.kind !== 'bind' &&
      isPlaywrightTestCallee(invocation.callee, sourceCode) &&
      invocation.arguments !== null &&
      invocation.arguments.some((argument) => ASTUtils.isFunction(unwrapExpression(argument))),
  );

const isTestWithDetachedBody = (
  call: TSESTree.CallExpression,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean =>
  findEnclosingTestCall(call, sourceCode) === null &&
  listPossibleInvocations(call, sourceCode, TRACE_OPTIONS).some(
    (invocation) =>
      invocation.kind !== 'bind' &&
      isPlaywrightTestCallee(invocation.callee, sourceCode) &&
      invocation.arguments !== null &&
      invocation.arguments.length >= 2,
  );

const isInsideLocalHelper = (node: TSESTree.Node, testCall: TSESTree.CallExpression): boolean => {
  const { parent } = node;
  if (!parent || parent === testCall) {
    return false;
  }
  if (
    ASTUtils.isFunction(parent) &&
    climbWrappers(parent).parent?.type !== AST_NODE_TYPES.CallExpression
  ) {
    return true;
  }
  return isInsideLocalHelper(parent, testCall);
};

const findDirectEnclosingTestCall = (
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
      outer.parent.arguments.some((argument) => argument === outer)
    ) {
      if (isPlaywrightTestCallee(outer.parent.callee, sourceCode)) {
        return outer.parent;
      }
      if (isPlaywrightTestStepCallee(outer.parent.callee, sourceCode)) {
        return findDirectEnclosingTestCall(outer.parent, sourceCode);
      }
    }
    return null;
  }
  return findDirectEnclosingTestCall(parent, sourceCode);
};

const isFixtureOrigin = (
  origin: ValueOrigin,
  fixtureName: 'qa' | 'page',
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  if (
    origin.node.type === AST_NODE_TYPES.ObjectPattern &&
    origin.path.length === 1 &&
    origin.path[0] === fixtureName
  ) {
    return true;
  }
  if (origin.path.length === 0 && isNamedOrigin(origin, fixtureName)) {
    if (origin.node.type !== AST_NODE_TYPES.Identifier) {
      return true;
    }
    const variable = ASTUtils.findVariable(sourceCode.getScope(origin.node), origin.node);
    return (
      variable === null ||
      variable.defs.length === 0 ||
      variable.defs.some((def) => def.type === TSESLint.Scope.DefinitionType.Parameter)
    );
  }
  return false;
};

export const requireQaResetInQaSpecRule = createRule<
  [],
  'requireQaReset' | 'requireInlineTestBody'
>({
  name: 'require-qa-reset-in-qa-spec',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require every test in QA E2E specs to call qa.resetAndSeed(...) before page.goto, qa.loginAs, qa.apiRequest, or qa.newSession',
    },
    schema: [],
    messages: {
      requireQaReset:
        'QA テストは他のテストの結果に依存しないよう、ページ操作や API 呼び出しの前に qa.resetAndSeed(...) を呼んでください。',
      requireInlineTestBody:
        'QA テストの本体は test(...) の引数に関数リテラルで直接書き、その中で最初に qa.resetAndSeed(...) を呼んでください。',
    },
  },
  defaultOptions: [],
  create(context) {
    if (!isQaSpecFile(context.filename)) {
      return {};
    }
    const { sourceCode } = context;
    const registeredTests = new Set<TSESTree.CallExpression>();
    const resetTests = new Set<TSESTree.CallExpression>();
    const violationNodeByTest = new Map<TSESTree.CallExpression, TSESTree.CallExpression>();

    return {
      CallExpression(node) {
        if (isPlaywrightTestDeclaration(node, sourceCode)) {
          registeredTests.add(node);
          return;
        }
        if (isTestWithDetachedBody(node, sourceCode)) {
          context.report({ node, messageId: 'requireInlineTestBody' });
          return;
        }

        const hits = listMethodReceiverOrigins(node, TRACKED_METHODS, sourceCode);
        if (hits.length === 0) {
          return;
        }

        const enclosingTest = findEnclosingTestCall(node, sourceCode);
        if (enclosingTest === null) {
          return;
        }
        registeredTests.add(enclosingTest);

        const isResetCall = hits.some(
          ({ methodName, receivers }) =>
            RESET_METHODS.has(methodName) &&
            receivers.some((origin) => isFixtureOrigin(origin, 'qa', sourceCode)),
        );
        if (isResetCall) {
          if (findDirectEnclosingTestCall(node, sourceCode) === enclosingTest) {
            resetTests.add(enclosingTest);
          }
          return;
        }

        const isForbiddenBeforeReset = hits.some(
          ({ methodName, receivers }) =>
            (QA_ACTION_METHODS.has(methodName) &&
              receivers.some((origin) => isFixtureOrigin(origin, 'qa', sourceCode))) ||
            (PAGE_ACTION_METHODS.has(methodName) &&
              receivers.some((origin) => isFixtureOrigin(origin, 'page', sourceCode))),
        );
        if (
          isForbiddenBeforeReset &&
          !isInsideLocalHelper(node, enclosingTest) &&
          !resetTests.has(enclosingTest) &&
          !violationNodeByTest.has(enclosingTest)
        ) {
          violationNodeByTest.set(enclosingTest, node);
        }
      },
      'Program:exit'() {
        for (const testCall of registeredTests) {
          const violationNode = violationNodeByTest.get(testCall);
          if (violationNode !== undefined) {
            context.report({ node: violationNode, messageId: 'requireQaReset' });
          } else if (!resetTests.has(testCall)) {
            context.report({ node: testCall, messageId: 'requireQaReset' });
          }
        }
      },
    };
  },
});
