import { AST_NODE_TYPES, ASTUtils, type TSESTree } from '@typescript-eslint/utils';
import { normalizeFilename, readCalleeName } from '../ast.ts';
import { createRule } from '../create-rule.ts';
import {
  findEnclosingTestCall,
  isPlaywrightTestCallee,
  isQaSpecFile,
  QA_ASSUMPTION_ID_PATTERN,
} from '../e2e-spec.ts';
import { climbWrappers } from '../expression.ts';
import { hasSpreadBefore } from '../invocation.ts';
import { listPossibleInvocations } from '../origin.ts';
import type { TraceOptions } from '../origin.type.ts';

const TRACE_OPTIONS: TraceOptions = { mutable: true };

const QA_FEATURE_ID_PATTERN = /(?:^|\/)e2e\/qa\/(?:.+\/)?([^/]+)\.qa\.spec\.[cm]?[jt]sx?$/;

const QA_TITLE_PATTERN =
  /^\[QA-([A-Za-z0-9][A-Za-z0-9._-]*)-([HVBRTSCG])(\d{2})\]\[([^\]]+)\]\s+(\S.*)$/u;

const SPEC_ORACLE_PATTERN = /^SPEC:".+"$/u;

const B2B_ORACLE_PATTERN = /^B2B:(.+)$/;

const PENDING_IN_TITLE_CANDIDATE_PATTERN = /@(pending)(?::([A-Za-z0-9_-]*))?/gi;

const LOOP_NODE_TYPES: ReadonlySet<AST_NODE_TYPES> = new Set([
  AST_NODE_TYPES.ForStatement,
  AST_NODE_TYPES.ForInStatement,
  AST_NODE_TYPES.ForOfStatement,
  AST_NODE_TYPES.WhileStatement,
  AST_NODE_TYPES.DoWhileStatement,
]);

const ARRAY_ITERATION_METHODS: ReadonlySet<string> = new Set([
  'forEach',
  'map',
  'flatMap',
  'reduce',
  'reduceRight',
  'from',
]);

const readExpectedFeatureId = (filename: string): string | null =>
  QA_FEATURE_ID_PATTERN.exec(normalizeFilename(filename))?.[1] ?? null;

const isValidOracle = (oracle: string): boolean => {
  if (SPEC_ORACLE_PATTERN.test(oracle) || QA_ASSUMPTION_ID_PATTERN.test(oracle)) {
    return true;
  }
  const b2bId = B2B_ORACLE_PATTERN.exec(oracle)?.[1];
  return b2bId !== undefined && b2bId.trim().length > 0;
};

const findInvalidPendingMarker = (title: string): string | null =>
  [...title.matchAll(PENDING_IN_TITLE_CANDIDATE_PATTERN)].find(
    (match) =>
      match[1] !== 'pending' || match[2] === undefined || !QA_ASSUMPTION_ID_PATTERN.test(match[2]),
  )?.[0] ?? null;

const isInsideLoop = (node: TSESTree.Node): boolean => {
  const { parent } = node;
  if (!parent) {
    return false;
  }
  if (LOOP_NODE_TYPES.has(parent.type)) {
    return true;
  }
  if (ASTUtils.isFunction(parent)) {
    const outer = climbWrappers(parent);
    if (
      outer.parent?.type === AST_NODE_TYPES.CallExpression &&
      outer.parent.arguments.some((argument) => argument === outer)
    ) {
      const calleeName = readCalleeName(outer.parent.callee);
      if (calleeName !== null && ARRAY_ITERATION_METHODS.has(calleeName)) {
        return true;
      }
    }
  }
  return isInsideLoop(parent);
};

export const staticQaTestTitleRule = createRule<[], 'invalidQaTestTitle'>({
  name: 'static-qa-test-title',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require QA E2E spec tests to use static string literal titles matching the QA title contract and filename featureId without duplicates',
    },
    schema: [],
    messages: {
      invalidQaTestTitle:
        'QA テストのタイトルは [QA-<featureId>-<CAT><nn>][<oracle>] 期待挙動 の形の文字列リテラルで書いてください。oracle は SPEC:"..." / B2B:<既定 ID> / A<n> のいずれかです（違反: {{reason}}）。',
    },
  },
  defaultOptions: [],
  create(context) {
    if (!isQaSpecFile(context.filename)) {
      return {};
    }
    const expectedFeatureId = readExpectedFeatureId(context.filename);
    if (expectedFeatureId === null) {
      return {};
    }
    const { sourceCode } = context;
    const seenTestIds = new Set<string>();

    return {
      CallExpression(node) {
        const testInvocations = listPossibleInvocations(node, sourceCode, TRACE_OPTIONS).filter(
          (invocation) =>
            invocation.kind !== 'bind' && isPlaywrightTestCallee(invocation.callee, sourceCode),
        );
        if (testInvocations.length === 0) {
          return;
        }
        if (
          findEnclosingTestCall(node, sourceCode) !== null &&
          testInvocations.every(
            (invocation) => invocation.arguments !== null && invocation.arguments.length < 2,
          )
        ) {
          return;
        }

        const inLoop = isInsideLoop(node);
        const callTestIds = new Set<string>();
        const failureReasons: string[] = [];

        for (const invocation of testInvocations) {
          const args = invocation.arguments;
          const firstArg = args === null || hasSpreadBefore(args, 0) ? undefined : args[0];
          if (
            firstArg === undefined ||
            firstArg.type !== AST_NODE_TYPES.Literal ||
            typeof firstArg.value !== 'string'
          ) {
            failureReasons.push('タイトルが文字列リテラルではありません');
            continue;
          }
          if (inLoop) {
            failureReasons.push('ループ内で test(...) を生成しています');
            continue;
          }
          const match = QA_TITLE_PATTERN.exec(firstArg.value.trim());
          const featureId = match?.[1];
          const category = match?.[2];
          const serial = match?.[3];
          const oracle = match?.[4];
          if (
            featureId === undefined ||
            category === undefined ||
            serial === undefined ||
            oracle === undefined
          ) {
            failureReasons.push(
              'タイトルの形式が [QA-<featureId>-<CAT><nn>][<oracle>] 期待挙動 に一致しません',
            );
            continue;
          }
          if (!isValidOracle(oracle)) {
            failureReasons.push(
              `oracle "${oracle}" が SPEC:"..." / B2B:<ID> / A<n> のいずれにも一致しません`,
            );
            continue;
          }
          const invalidPending = findInvalidPendingMarker(firstArg.value);
          if (invalidPending !== null) {
            failureReasons.push(
              `@pending 表記 "${invalidPending}" が @pending:<Assumption ID> の形式に一致しません`,
            );
            continue;
          }
          if (featureId !== expectedFeatureId) {
            failureReasons.push(
              `タイトルの featureId "${featureId}" がファイル名 "${expectedFeatureId}" と一致しません`,
            );
            continue;
          }
          const testId = `QA-${featureId}-${category}${serial}`;
          if (seenTestIds.has(testId)) {
            failureReasons.push(`テスト ID "${testId}" が同じファイル内で重複しています`);
            continue;
          }
          callTestIds.add(testId);
        }

        for (const testId of callTestIds) {
          seenTestIds.add(testId);
        }

        const firstReason = failureReasons[0];
        if (firstReason !== undefined) {
          context.report({
            node,
            messageId: 'invalidQaTestTitle',
            data: { reason: firstReason },
          });
        }
      },
    };
  },
});
