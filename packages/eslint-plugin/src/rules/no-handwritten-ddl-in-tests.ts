import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import { normalizeFilename } from '../ast.ts';
import { createRule } from '../create-rule.ts';

const APP_FILE_PATTERN = /(?:^|\/)apps\//;

const TEST_FILE_PATTERN = /\.(?:test|spec)\.(?:ts|tsx|mts|cts)$/;

const PGLITE_MODULE_PATTERN = /^@electric-sql\/pglite(?:\/|$)/;

const DDL_PATTERN =
  /\b(?:CREATE|ALTER|DROP)\s+(?:(?:GLOBAL|LOCAL)\s+)?(?:(?:TEMP|TEMPORARY|UNLOGGED)\s+)?TABLE\b/i;

const isEmbedded = (node: TSESTree.Node | undefined): boolean =>
  (node?.type === AST_NODE_TYPES.BinaryExpression && node.operator === '+') ||
  node?.type === AST_NODE_TYPES.TemplateLiteral;

const readStringText = (node: TSESTree.Node): string => {
  if (node.type === AST_NODE_TYPES.Literal) {
    return typeof node.value === 'string' ? node.value : '';
  }
  if (node.type === AST_NODE_TYPES.TemplateLiteral) {
    return node.quasis
      .flatMap((quasi, index) => {
        const expression = node.expressions[index];
        return [
          quasi.value.cooked ?? quasi.value.raw,
          expression === undefined ? '' : readStringText(expression),
        ];
      })
      .join('');
  }
  if (node.type === AST_NODE_TYPES.BinaryExpression && node.operator === '+') {
    return `${readStringText(node.left)}${readStringText(node.right)}`;
  }
  return '';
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
    const isTestFile = TEST_FILE_PATTERN.test(filename);
    const pgliteImports = new Set<TSESTree.ImportDeclaration>();
    const ddlNodes = new Set<TSESTree.Node>();

    const check = (node: TSESTree.Node): void => {
      if (isEmbedded(node.parent)) {
        return;
      }
      if (DDL_PATTERN.test(readStringText(node))) {
        ddlNodes.add(node);
      }
    };

    return {
      ImportDeclaration(node) {
        if (PGLITE_MODULE_PATTERN.test(node.source.value)) {
          pgliteImports.add(node);
        }
      },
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
        if (!isTestFile && pgliteImports.size === 0) {
          return;
        }
        for (const node of ddlNodes) {
          context.report({ node, messageId: 'noHandwrittenDdl' });
        }
      },
    };
  },
});
