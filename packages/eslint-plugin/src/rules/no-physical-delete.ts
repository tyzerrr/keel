import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import { normalizeFilename, readMemberPropertyName, readStaticString } from '../ast.js';
import { createRule } from '../create-rule.js';

const DB_HANDLES: ReadonlySet<string> = new Set(['db', 'tx', 'database', 'drizzle', 'trx']);

const DELETE_FROM_PATTERN = /\bDELETE\s+FROM\b/i;

const isDbHandle = (expression: TSESTree.Expression): boolean => {
  if (expression.type === AST_NODE_TYPES.Identifier) {
    return DB_HANDLES.has(expression.name);
  }
  if (expression.type === AST_NODE_TYPES.MemberExpression) {
    const property = readMemberPropertyName(expression);
    return property !== null && DB_HANDLES.has(property);
  }
  return false;
};

const isSqlTag = (tag: TSESTree.Expression): boolean => {
  if (tag.type === AST_NODE_TYPES.Identifier) {
    return tag.name === 'sql';
  }
  return false;
};

export const noPhysicalDeleteRule = createRule({
  name: 'no-physical-delete',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow physical deletion via db.delete() or SQL DELETE FROM; use scopedRepo.softDelete() instead',
    },
    schema: [],
    messages: {
      noPhysicalDelete:
        '物理削除 (db.delete / tx.delete) は禁止されています。scopedRepo.softDelete() を使用してください。',
      noRawSqlDelete:
        'SQL による物理削除 (DELETE FROM) は禁止されています。scopedRepo.softDelete() を使用してください。',
    },
  },
  create(context) {
    const normalizedFilename = normalizeFilename(context.filename);
    if (normalizedFilename.includes('/__qa/') || normalizedFilename.includes('/seed')) {
      return {};
    }

    return {
      CallExpression(node) {
        if (node.callee.type !== AST_NODE_TYPES.MemberExpression) {
          return;
        }
        const method = readMemberPropertyName(node.callee);
        if (method === 'delete' && isDbHandle(node.callee.object)) {
          context.report({
            node,
            messageId: 'noPhysicalDelete',
          });
          return;
        }
        if (
          method === 'raw' &&
          node.callee.object.type === AST_NODE_TYPES.Identifier &&
          node.callee.object.name === 'sql'
        ) {
          const rawSql = readStaticString(node.arguments[0]);
          if (rawSql !== null && DELETE_FROM_PATTERN.test(rawSql)) {
            context.report({
              node,
              messageId: 'noRawSqlDelete',
            });
          }
        }
      },
      TaggedTemplateExpression(node) {
        if (!isSqlTag(node.tag)) {
          return;
        }
        const combinedText = node.quasi.quasis
          .map((quasi) => quasi.value.cooked ?? quasi.value.raw)
          .join(' ');
        if (DELETE_FROM_PATTERN.test(combinedText)) {
          context.report({
            node,
            messageId: 'noRawSqlDelete',
          });
        }
      },
    };
  },
});
