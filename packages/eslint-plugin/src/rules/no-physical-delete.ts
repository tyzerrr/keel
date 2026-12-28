import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import { normalizeFilename, readStaticString } from '../ast.ts';
import { createRule } from '../create-rule.ts';
import { isDbHandleOrigin, isDrizzleSource } from '../db-handle.ts';
import { unwrapExpression } from '../expression.ts';
import { isQaFile } from '../file-target.ts';
import { readInvocation } from '../invocation.ts';
import { readModuleExport, traceOrigins } from '../origin.ts';
import type { ValueOrigin } from '../origin.type.ts';

const DB_HANDLES: ReadonlySet<string> = new Set(['db', 'tx', 'database', 'drizzle', 'trx']);

const PHYSICAL_DELETE_SQL_PATTERN = /\b(?:DELETE\s+FROM|TRUNCATE)\b/i;

const SQL_STRING_LITERAL_PATTERN = /'(?:[^']|'')*'/g;

const SEED_FILE_PATTERN = /(?:^|\/)seeds?(?:\/|\.[cm]?[jt]sx?$)/;

const PRODUCTION_CODE_PATTERN = /(?:^|\/)(?:features|routes)\//;

const isExemptFile = (filename: string): boolean => {
  if (isQaFile(filename)) {
    return true;
  }
  const normalizedFilename = normalizeFilename(filename);
  return (
    !PRODUCTION_CODE_PATTERN.test(normalizedFilename) && SEED_FILE_PATTERN.test(normalizedFilename)
  );
};

const isSqlTagOrigin = (origin: ValueOrigin): boolean => {
  if (origin.path.length === 0 && origin.node.type === AST_NODE_TYPES.Identifier) {
    return origin.node.name === 'sql';
  }
  const moduleExport = readModuleExport(origin);
  return (
    moduleExport !== null &&
    moduleExport.path.length === 0 &&
    moduleExport.name === 'sql' &&
    isDrizzleSource(moduleExport.source)
  );
};

const dropMethodName = (origin: ValueOrigin): ValueOrigin => ({
  ...origin,
  path: origin.path.slice(0, -1),
});

const stripSqlStringLiterals = (text: string): string =>
  text.replace(SQL_STRING_LITERAL_PATTERN, "''");

const extractSqlText = (expression: TSESTree.Node): string => {
  const node = unwrapExpression(expression);
  const staticText = readStaticString(node);
  if (staticText !== null) {
    return staticText;
  }
  if (node.type === AST_NODE_TYPES.TemplateLiteral) {
    return node.quasis.map((quasi) => quasi.value.cooked ?? quasi.value.raw).join(' ');
  }
  if (node.type === AST_NODE_TYPES.BinaryExpression && node.operator === '+') {
    return `${extractSqlText(node.left)} ${extractSqlText(node.right)}`;
  }
  return '';
};

const containsPhysicalDeleteSql = (node: TSESTree.Node): boolean =>
  PHYSICAL_DELETE_SQL_PATTERN.test(stripSqlStringLiterals(extractSqlText(node)));

export const noPhysicalDeleteRule = createRule({
  name: 'no-physical-delete',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow physical deletion via db.delete() or SQL DELETE FROM / TRUNCATE; use scopedRepo.softDelete() instead',
    },
    schema: [],
    messages: {
      noPhysicalDelete:
        '物理削除 (db.delete / tx.delete) は禁止されています。scopedRepo.softDelete() を使用してください。',
      noRawSqlDelete:
        'SQL による物理削除 (DELETE FROM / TRUNCATE) は禁止されています。scopedRepo.softDelete() を使用してください。',
    },
  },
  create(context) {
    if (isExemptFile(context.filename)) {
      return {};
    }
    const { sourceCode } = context;

    const readOrigins = (node: TSESTree.Node): readonly ValueOrigin[] =>
      traceOrigins(node, sourceCode, { mutable: true });

    const isHandleOrigin = (origin: ValueOrigin): boolean =>
      isDbHandleOrigin(origin, DB_HANDLES, sourceCode) || isCteBuilderOrigin(origin);

    const isCteBuilderOrigin = ({ node, path }: ValueOrigin): boolean =>
      path.length === 0 &&
      node.type === AST_NODE_TYPES.CallExpression &&
      readOrigins(readInvocation(node).callee).some(
        (origin) => origin.path.at(-1) === 'with' && isHandleOrigin(dropMethodName(origin)),
      );

    const isRawSqlOrigin = (origin: ValueOrigin): boolean => {
      const method = origin.path.at(-1);
      const receiver = dropMethodName(origin);
      return (
        (method === 'raw' && isSqlTagOrigin(receiver)) ||
        (method === 'execute' && isHandleOrigin(receiver))
      );
    };

    const isPhysicalDeleteText = (node: TSESTree.Node): boolean =>
      readOrigins(node).some(
        (origin) => origin.path.length === 0 && containsPhysicalDeleteSql(origin.node),
      );

    return {
      CallExpression(node) {
        const invocation = readInvocation(node);
        if (invocation.kind === 'bind') {
          return;
        }
        const origins = readOrigins(invocation.callee);
        if (
          origins.some(
            (origin) => origin.path.at(-1) === 'delete' && isHandleOrigin(dropMethodName(origin)),
          )
        ) {
          context.report({ node, messageId: 'noPhysicalDelete' });
          return;
        }
        const sqlText = invocation.arguments?.[0];
        if (
          sqlText !== undefined &&
          origins.some(isRawSqlOrigin) &&
          isPhysicalDeleteText(sqlText)
        ) {
          context.report({ node, messageId: 'noRawSqlDelete' });
        }
      },
      TaggedTemplateExpression(node) {
        if (containsPhysicalDeleteSql(node.quasi) && readOrigins(node.tag).some(isSqlTagOrigin)) {
          context.report({ node, messageId: 'noRawSqlDelete' });
        }
      },
    };
  },
});
