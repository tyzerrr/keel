import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import { normalizeFilename, readMemberPropertyName, readStaticString } from '../ast.js';
import { createRule } from '../create-rule.js';

const DB_HANDLES: ReadonlySet<string> = new Set(['db', 'tx', 'database', 'drizzle', 'trx']);

const PHYSICAL_DELETE_SQL_PATTERN = /\b(?:DELETE\s+FROM|TRUNCATE)\b/i;

const QA_DIRECTORY_PATTERN = /(?:^|\/)__qa\//;

const SEED_FILE_PATTERN = /(?:^|\/)seeds?(?:\/|\.[cm]?[jt]sx?$)/;

const PRODUCTION_CODE_PATTERN = /(?:^|\/)(?:features|routes)\//;

const DRIZZLE_MODULE_PATTERN = /^drizzle-orm(?:\/|$)/;

const isExemptFile = (normalizedFilename: string): boolean => {
  if (QA_DIRECTORY_PATTERN.test(normalizedFilename)) {
    return true;
  }
  if (PRODUCTION_CODE_PATTERN.test(normalizedFilename)) {
    return false;
  }
  return SEED_FILE_PATTERN.test(normalizedFilename);
};

const readImportedName = (specifier: TSESTree.ImportSpecifier): string =>
  specifier.imported.type === AST_NODE_TYPES.Identifier
    ? specifier.imported.name
    : specifier.imported.value;

const isDbHandle = (expression: TSESTree.Node, dbAliases: ReadonlySet<string>): boolean => {
  if (expression.type === AST_NODE_TYPES.Identifier) {
    return dbAliases.has(expression.name);
  }
  if (expression.type === AST_NODE_TYPES.MemberExpression) {
    const property = readMemberPropertyName(expression);
    return property !== null && DB_HANDLES.has(property);
  }
  if (
    expression.type === AST_NODE_TYPES.CallExpression &&
    expression.callee.type === AST_NODE_TYPES.MemberExpression &&
    readMemberPropertyName(expression.callee) === 'with'
  ) {
    return isDbHandle(expression.callee.object, dbAliases);
  }
  return false;
};

const isSqlTag = (
  tag: TSESTree.Expression,
  sqlTags: ReadonlySet<string>,
  ormNamespaces: ReadonlySet<string>,
): boolean => {
  if (tag.type === AST_NODE_TYPES.Identifier) {
    return sqlTags.has(tag.name);
  }
  if (
    tag.type === AST_NODE_TYPES.MemberExpression &&
    tag.object.type === AST_NODE_TYPES.Identifier
  ) {
    return ormNamespaces.has(tag.object.name) && readMemberPropertyName(tag) === 'sql';
  }
  return false;
};

const extractSqlText = (node: TSESTree.Node | null | undefined): string => {
  if (!node) {
    return '';
  }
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

const readFirstParamName = (node: TSESTree.Node | undefined): string | null => {
  if (
    node &&
    (node.type === AST_NODE_TYPES.ArrowFunctionExpression ||
      node.type === AST_NODE_TYPES.FunctionExpression) &&
    node.params[0]?.type === AST_NODE_TYPES.Identifier
  ) {
    return node.params[0].name;
  }
  return null;
};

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
    if (isExemptFile(normalizeFilename(context.filename))) {
      return {};
    }

    const dbAliases = new Set<string>(DB_HANDLES);
    const sqlTags = new Set<string>(['sql']);
    const ormNamespaces = new Set<string>();

    return {
      ImportDeclaration(node) {
        const fromDrizzle = DRIZZLE_MODULE_PATTERN.test(node.source.value);
        for (const specifier of node.specifiers) {
          if (specifier.type === AST_NODE_TYPES.ImportSpecifier) {
            const importedName = readImportedName(specifier);
            if (importedName === 'db') {
              dbAliases.add(specifier.local.name);
            }
            if (fromDrizzle && importedName === 'sql') {
              sqlTags.add(specifier.local.name);
            }
          } else if (fromDrizzle && specifier.type === AST_NODE_TYPES.ImportNamespaceSpecifier) {
            ormNamespaces.add(specifier.local.name);
          }
        }
      },
      VariableDeclarator(node) {
        if (node.id.type === AST_NODE_TYPES.Identifier) {
          if (node.init && isDbHandle(node.init, dbAliases)) {
            dbAliases.add(node.id.name);
          }
          return;
        }
        if (node.id.type !== AST_NODE_TYPES.ObjectPattern) {
          return;
        }
        for (const property of node.id.properties) {
          if (
            property.type === AST_NODE_TYPES.Property &&
            !property.computed &&
            property.key.type === AST_NODE_TYPES.Identifier &&
            DB_HANDLES.has(property.key.name) &&
            property.value.type === AST_NODE_TYPES.Identifier
          ) {
            dbAliases.add(property.value.name);
          }
        }
      },
      CallExpression(node) {
        if (node.callee.type !== AST_NODE_TYPES.MemberExpression) {
          return;
        }
        const method = readMemberPropertyName(node.callee);
        const receiver = node.callee.object;
        if (method === 'transaction' && isDbHandle(receiver, dbAliases)) {
          const paramName = readFirstParamName(node.arguments[0]);
          if (paramName !== null) {
            dbAliases.add(paramName);
          }
          return;
        }
        if (method === 'delete' && isDbHandle(receiver, dbAliases)) {
          context.report({
            node,
            messageId: 'noPhysicalDelete',
          });
          return;
        }
        const isRawSqlCall =
          (method === 'raw' && isSqlTag(receiver, sqlTags, ormNamespaces)) ||
          (method === 'execute' && isDbHandle(receiver, dbAliases));
        if (isRawSqlCall && PHYSICAL_DELETE_SQL_PATTERN.test(extractSqlText(node.arguments[0]))) {
          context.report({
            node,
            messageId: 'noRawSqlDelete',
          });
        }
      },
      TaggedTemplateExpression(node) {
        if (!isSqlTag(node.tag, sqlTags, ormNamespaces)) {
          return;
        }
        if (PHYSICAL_DELETE_SQL_PATTERN.test(extractSqlText(node.quasi))) {
          context.report({
            node,
            messageId: 'noRawSqlDelete',
          });
        }
      },
    };
  },
});
