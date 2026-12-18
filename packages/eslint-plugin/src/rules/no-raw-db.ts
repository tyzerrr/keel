import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import { normalizeFilename, readMemberPropertyName } from '../ast.js';
import { createRule } from '../create-rule.js';

const RAW_DB_METHODS: ReadonlySet<string> = new Set([
  'select',
  'insert',
  'update',
  'delete',
  'execute',
  'transaction',
]);

const DB_MODULE_PATTERN = /(?:^|\/)db(?:\/|\.(?:[cm]?[jt]s)|$)/;

const matchesAllowPattern = (normalizedFilename: string, rawPattern: string): boolean => {
  const normalizedPattern = normalizeFilename(rawPattern).replace(/^\.\//, '');
  if (normalizedPattern.length === 0) {
    return false;
  }
  if (normalizedFilename === normalizedPattern) {
    return true;
  }
  if (normalizedPattern.endsWith('/')) {
    return (
      normalizedFilename.startsWith(normalizedPattern) ||
      normalizedFilename.includes(`/${normalizedPattern}`)
    );
  }
  return (
    normalizedFilename.endsWith(`/${normalizedPattern}`) ||
    normalizedFilename.includes(`/${normalizedPattern}/`)
  );
};

const isRawDbObject = (
  object: TSESTree.Expression,
  importedDbAliases: ReadonlySet<string>,
): boolean => {
  if (object.type === AST_NODE_TYPES.Identifier) {
    return object.name === 'db' || importedDbAliases.has(object.name);
  }
  if (object.type === AST_NODE_TYPES.MemberExpression) {
    return readMemberPropertyName(object) === 'db';
  }
  return false;
};

export const noRawDbRule = createRule<
  [{ readonly allow?: readonly string[] }],
  'noRawDbImport' | 'noRawDbCall'
>({
  name: 'no-raw-db',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow importing or calling the raw Drizzle db handle in application code; use createScopedRepo instead',
    },
    defaultOptions: [{ allow: [] }],
    schema: [
      {
        type: 'object',
        properties: {
          allow: {
            type: 'array',
            items: { type: 'string' },
          },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      noRawDbImport:
        '生の db を直接 import できません。createScopedRepo(ctx) を経由してアクセスしてください。',
      noRawDbCall:
        '生の db.{{method}}() は直接呼び出せません。createScopedRepo(ctx) を経由してアクセスしてください。',
    },
  },
  create(context, [options]) {
    const normalizedFilename = normalizeFilename(context.filename);
    const allowList = options.allow ?? [];
    if (allowList.some((pattern) => matchesAllowPattern(normalizedFilename, pattern))) {
      return {};
    }

    const importedDbAliases = new Set<string>();

    return {
      ImportDeclaration(node) {
        if (node.importKind === 'type') {
          return;
        }
        const source = node.source.value;
        for (const specifier of node.specifiers) {
          if (specifier.type === AST_NODE_TYPES.ImportSpecifier) {
            if (specifier.importKind === 'type') {
              continue;
            }
            const importedName =
              specifier.imported.type === AST_NODE_TYPES.Identifier
                ? specifier.imported.name
                : specifier.imported.value;
            if (importedName === 'db') {
              importedDbAliases.add(specifier.local.name);
              context.report({
                node: specifier,
                messageId: 'noRawDbImport',
              });
            }
          } else if (
            specifier.type === AST_NODE_TYPES.ImportDefaultSpecifier &&
            specifier.local.name === 'db' &&
            DB_MODULE_PATTERN.test(source)
          ) {
            importedDbAliases.add(specifier.local.name);
            context.report({
              node: specifier,
              messageId: 'noRawDbImport',
            });
          }
        }
      },
      CallExpression(node) {
        if (node.callee.type !== AST_NODE_TYPES.MemberExpression) {
          return;
        }
        const method = readMemberPropertyName(node.callee);
        if (!method || !RAW_DB_METHODS.has(method)) {
          return;
        }
        if (!isRawDbObject(node.callee.object, importedDbAliases)) {
          return;
        }
        context.report({
          node,
          messageId: 'noRawDbCall',
          data: { method },
        });
      },
    };
  },
});
