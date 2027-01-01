import { AST_NODE_TYPES, ASTUtils, type TSESTree } from '@typescript-eslint/utils';
import { normalizeFilename, readCalleeName } from '../ast.ts';
import { createRule } from '../create-rule.ts';
import {
  findEnclosingTestCall,
  isPlaywrightDescribeCallee,
  isPlaywrightTestCallee,
  isQaSpecFile,
  QA_ASSUMPTION_ID_PATTERN,
  QA_ASSUMPTION_ID_SOURCE,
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

const PENDING_IN_TITLE_CANDIDATE_PATTERN = /@(pending)(?::([^\s\]]*))?/gi;

const PENDING_CHUNK_BODY_PATTERN = new RegExp(`^(${QA_ASSUMPTION_ID_SOURCE})[)）]?$`);

const ZERO_WIDTH_PATTERN = /\p{Cf}/gu;

const PENDING_LOOKALIKE_PATTERN = /(?:@\s*pending|(?<![A-Za-z0-9_])pending\s*:)/gi;

const PENDING_PREFIX_PATTERN = /@pending:/i;

const PENDING_CHUNK_OR_BARE_ID_PATTERN = new RegExp(
  `@pending:[^\\s\\]]*|(?<![A-Za-z0-9])(${QA_ASSUMPTION_ID_SOURCE})(?![A-Za-z0-9])`,
  'gi',
);

const PENDING_MARKER_IN_QUOTE_PATTERN = new RegExp(
  `@pending:${QA_ASSUMPTION_ID_SOURCE}(?![A-Za-z0-9_-])`,
);

const ASSUMPTION_ID_HINT = 'A<n> または <接頭辞>-A<n>（例: A4、W3-A12。接頭辞は大文字と数字）';

const PENDING_FORMAT_HINT =
  '@pending: の直後に空白を入れず、半角で A4 や W3-A12 の形の ID を 1 つだけ続け、ID（または閉じ丸括弧）の後ろは空白で区切ってください（複数あるときは @pending:A4 @pending:A5 のように 1 件ずつ空白で区切って書いてください）';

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

const normalizeAllowedTrailingParen = (chunk: string): string =>
  chunk.endsWith('）') ? `${chunk.slice(0, -1)})` : chunk;

const extractValidPendingChunkId = (match: RegExpExecArray): string | null => {
  const [, keyword, body] = match;
  if (keyword !== 'pending' || body === undefined) {
    return null;
  }
  return PENDING_CHUNK_BODY_PATTERN.exec(body)?.[1] ?? null;
};

const findBareIdAfterPending = (text: string): string | null => {
  const start = text.search(PENDING_PREFIX_PATTERN);
  return start === -1
    ? null
    : ([...text.slice(start).matchAll(PENDING_CHUNK_OR_BARE_ID_PATTERN)].find(
        ([, bareId]) => bareId !== undefined,
      )?.[1] ?? null);
};

const describeInvalidPendingReason = (title: string): string | null => {
  const candidates = [...title.matchAll(PENDING_IN_TITLE_CANDIDATE_PATTERN)];
  const normalized = title.normalize('NFKC').replace(ZERO_WIDTH_PATTERN, '');
  const normalizedCandidates = [...normalized.matchAll(PENDING_IN_TITLE_CANDIDATE_PATTERN)];
  const invalidNormalized = normalizedCandidates.find(
    (match) => extractValidPendingChunkId(match) === null,
  );
  if (invalidNormalized !== undefined) {
    return `@pending 表記 "${invalidNormalized[0]}" が不正です（${PENDING_FORMAT_HINT}）`;
  }
  const hasInvalidOriginal = candidates.some((match) => extractValidPendingChunkId(match) === null);
  const lookalikeCount = [...normalized.matchAll(PENDING_LOOKALIKE_PATTERN)].length;
  if (
    hasInvalidOriginal ||
    lookalikeCount !== candidates.length ||
    normalizedCandidates.length !== candidates.length ||
    normalizedCandidates.some(
      ([match], index) => match !== normalizeAllowedTrailingParen(candidates[index]?.[0] ?? ''),
    )
  ) {
    return `全角・ゼロ幅文字入り・空白入り・@ なしの pending 表記は使えません（${PENDING_FORMAT_HINT}）`;
  }
  const bareId = findBareIdAfterPending(normalized);
  if (bareId !== null) {
    return `@pending より後ろに印のない ID "${bareId}" があります。ID ごとに印を付ける（@pending:A4 @pending:A5）か、印を文末へ移してください（${PENDING_FORMAT_HINT}）`;
  }
  return null;
};

const hasPendingMarkerOrLookalike = (text: string): boolean =>
  [...text.matchAll(PENDING_IN_TITLE_CANDIDATE_PATTERN)].length > 0 ||
  describeInvalidPendingReason(text) !== null;

const hasPendingMarkerInSpecQuote = (oracle: string): boolean =>
  [oracle, oracle.normalize('NFKC').replace(ZERO_WIDTH_PATTERN, '')].some((text) =>
    PENDING_MARKER_IN_QUOTE_PATTERN.test(text),
  );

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

export const staticQaTestTitleRule = createRule<
  [],
  'invalidQaTestTitle' | 'invalidQaDescribeTitle'
>({
  name: 'static-qa-test-title',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require QA E2E spec tests to use static string literal titles matching the QA title contract and filename featureId without duplicates',
    },
    schema: [],
    messages: {
      invalidQaTestTitle: `QA テストのタイトルは [QA-<featureId>-<CAT><nn>][<oracle>] 期待挙動 の形の文字列リテラルで書いてください。oracle は SPEC:"..." / B2B:<既定 ID> / ${ASSUMPTION_ID_HINT} のいずれかです（違反: {{reason}}）。`,
      invalidQaDescribeTitle:
        'test.describe のタイトルの承認待ちの表記が不正です。できるだけ各テストの期待挙動の側に書いてください（違反: {{reason}}）。',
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
        const invocations = listPossibleInvocations(node, sourceCode, TRACE_OPTIONS).filter(
          (invocation) => invocation.kind !== 'bind',
        );
        const describeReason = invocations
          .filter((invocation) => isPlaywrightDescribeCallee(invocation.callee, sourceCode))
          .flatMap((invocation) => {
            const args = invocation.arguments;
            const firstArg = args === null || hasSpreadBefore(args, 0) ? undefined : args[0];
            if (
              firstArg === undefined ||
              firstArg.type !== AST_NODE_TYPES.Literal ||
              typeof firstArg.value !== 'string'
            ) {
              return [];
            }
            const reason = describeInvalidPendingReason(firstArg.value);
            return reason === null ? [] : [reason];
          })[0];
        if (describeReason !== undefined) {
          context.report({
            node,
            messageId: 'invalidQaDescribeTitle',
            data: { reason: describeReason },
          });
        }

        const testInvocations = invocations.filter((invocation) =>
          isPlaywrightTestCallee(invocation.callee, sourceCode),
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
          const expectation = match?.[5];
          if (
            featureId === undefined ||
            category === undefined ||
            serial === undefined ||
            oracle === undefined ||
            expectation === undefined
          ) {
            failureReasons.push(
              'タイトルの形式が [QA-<featureId>-<CAT><nn>][<oracle>] 期待挙動 に一致しません',
            );
            continue;
          }
          if (!isValidOracle(oracle)) {
            failureReasons.push(
              `oracle "${oracle}" が SPEC:"..." / B2B:<ID> / ${ASSUMPTION_ID_HINT} のいずれにも一致しません`,
            );
            continue;
          }
          const oracleHasPending = SPEC_ORACLE_PATTERN.test(oracle)
            ? hasPendingMarkerInSpecQuote(oracle)
            : hasPendingMarkerOrLookalike(oracle);
          if (oracleHasPending) {
            failureReasons.push(
              `@pending は期待挙動（本文）の側にだけ書いてください（${PENDING_FORMAT_HINT}）`,
            );
            continue;
          }
          const invalidPendingReason = describeInvalidPendingReason(expectation);
          if (invalidPendingReason !== null) {
            failureReasons.push(invalidPendingReason);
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
