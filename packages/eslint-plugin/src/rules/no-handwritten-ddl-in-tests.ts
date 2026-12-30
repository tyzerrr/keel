import { AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { normalizeFilename, readStaticString } from '../ast.ts';
import { createRule } from '../create-rule.ts';
import { climbWrappers } from '../expression.ts';
import { isTestFile } from '../file-target.ts';
import { isModuleReference, traceOrigins } from '../origin.ts';
import type { TraceOptions } from '../origin.type.ts';

const APP_FILE_PATTERN = /(?:^|\/)apps\//;

const PGLITE_MODULE_PATTERN = /^@electric-sql\/pglite(?:\/|$)/;

const DDL_PATTERN =
  /\b(?:CREATE|ALTER|DROP)\s+(?:(?:GLOBAL|LOCAL)\s+)?(?:(?:TEMP|TEMPORARY|UNLOGGED)\s+)?TABLE\b/i;

const TRACE_OPTIONS: TraceOptions = { mutable: true };

const MAX_COMBINATIONS = 64;

const MAX_TEXT_LENGTH = 10_000;

const boundText = (text: string): string => {
  if (text.length <= MAX_TEXT_LENGTH) {
    return text;
  }
  const ddl = DDL_PATTERN.exec(text)?.[0];
  return ddl === undefined ? text.slice(-MAX_TEXT_LENGTH) : ` ${ddl} `;
};

const isPgliteModule = (source: string): boolean => PGLITE_MODULE_PATTERN.test(source);

const isEmbedded = (node: TSESTree.Node): boolean => {
  const parent = climbWrappers(node, { branches: true }).parent;
  return (
    (parent?.type === AST_NODE_TYPES.BinaryExpression && parent.operator === '+') ||
    parent?.type === AST_NODE_TYPES.TemplateLiteral
  );
};

const combineCandidates = (
  left: readonly string[],
  right: readonly string[],
): readonly string[] => {
  const combined = new Set<string>();
  for (const prefix of left) {
    for (const suffix of right) {
      combined.add(boundText(`${prefix}${suffix}`));
      if (combined.size >= MAX_COMBINATIONS) {
        return [...combined];
      }
    }
  }
  return [...combined];
};

const listNodeTexts = (
  node: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
  memo: Map<TSESTree.Node, readonly string[]>,
): readonly string[] => {
  const known = memo.get(node);
  if (known !== undefined) {
    return known;
  }
  memo.set(node, ['']);
  const candidates = new Set<string>();
  for (const { node: originNode, path } of traceOrigins(node, sourceCode, TRACE_OPTIONS)) {
    if (path.length > 0) {
      continue;
    }
    const staticText = readStaticString(originNode);
    if (staticText !== null) {
      candidates.add(boundText(staticText));
      continue;
    }
    if (originNode.type === AST_NODE_TYPES.TemplateLiteral) {
      const parts = originNode.quasis.reduce<readonly string[]>(
        (acc, quasi, index) => {
          const withQuasi = combineCandidates(acc, [quasi.value.cooked ?? quasi.value.raw]);
          const expression = originNode.expressions[index];
          return expression === undefined
            ? withQuasi
            : combineCandidates(withQuasi, listNodeTexts(expression, sourceCode, memo));
        },
        [''],
      );
      for (const part of parts) {
        candidates.add(part);
      }
      continue;
    }
    if (originNode.type === AST_NODE_TYPES.BinaryExpression && originNode.operator === '+') {
      const parts = combineCandidates(
        listNodeTexts(originNode.left, sourceCode, memo),
        listNodeTexts(originNode.right, sourceCode, memo),
      );
      for (const part of parts) {
        candidates.add(part);
      }
    }
  }
  const texts = candidates.size > 0 ? [...candidates] : [''];
  memo.set(node, texts);
  return texts;
};

export const noHandwrittenDdlInTestsRule = createRule<[], 'noHandwrittenDdl'>({
  name: 'no-handwritten-ddl-in-tests',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow handwritten CREATE / ALTER / DROP TABLE statements in app tests and PGlite helpers; generate DDL from the Drizzle schema instead',
    },
    schema: [],
    messages: {
      noHandwrittenDdl:
        'テストで CREATE / ALTER / DROP TABLE の DDL を手書きすることは禁止です（スキーマとの乖離を招きます）。drizzle-kit/api の generateDrizzleJson(schema) と generateMigration(...) で schema から DDL を生成して適用してください。',
    },
  },
  defaultOptions: [],
  create(context) {
    const filename = normalizeFilename(context.filename);
    if (!APP_FILE_PATTERN.test(filename)) {
      return {};
    }
    const { sourceCode } = context;
    const targetIsTestFile = isTestFile(filename);
    const pgliteImports = new Set<TSESTree.Node>();
    const ddlNodes = new Set<TSESTree.Node>();

    const check = (node: TSESTree.Node): void => {
      if (isEmbedded(node)) {
        return;
      }
      if (listNodeTexts(node, sourceCode, new Map()).some((text) => DDL_PATTERN.test(text))) {
        ddlNodes.add(node);
      }
    };

    const recordDynamicPglite = (
      node: TSESTree.CallExpression | TSESTree.ImportExpression,
    ): void => {
      if (isModuleReference(node, sourceCode, isPgliteModule, [], TRACE_OPTIONS)) {
        pgliteImports.add(node);
      }
    };

    return {
      ImportDeclaration(node) {
        if (isPgliteModule(node.source.value)) {
          pgliteImports.add(node);
        }
      },
      ImportExpression: recordDynamicPglite,
      CallExpression: recordDynamicPglite,
      Literal(node) {
        if (typeof node.value === 'string') {
          check(node);
        }
      },
      TemplateLiteral: check,
      BinaryExpression(node) {
        if (node.operator === '+') {
          check(node);
        }
      },
      'Program:exit'() {
        if (!targetIsTestFile && pgliteImports.size === 0) {
          return;
        }
        for (const node of ddlNodes) {
          context.report({ node, messageId: 'noHandwrittenDdl' });
        }
      },
    };
  },
});
