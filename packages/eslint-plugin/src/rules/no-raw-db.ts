import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import { normalizeFilename, readMemberPropertyName } from '../ast.js';
import { createRule } from '../create-rule.js';

const RAW_DB_METHODS: ReadonlySet<string> = new Set([
  'select',
  'selectDistinct',
  'selectDistinctOn',
  'insert',
  'update',
  'delete',
  'execute',
  'transaction',
  'query',
  'with',
  '$with',
  '$count',
  'batch',
]);

const RAW_DB_IDENTIFIERS: ReadonlySet<string> = new Set(['db', 'tx', 'trx']);

const DB_MODULE_PATTERN = /(?:^|\/)db(?:\/|\.(?:[cm]?[jt]s)|$)/;

const DB_CLIENT_SOURCE_PATTERN = /(?:^|\/)db(?:\/(?:client|index|connection))?(?:\.[cm]?[jt]s)?$/;

const DRIZZLE_SOURCE_PATTERN = /^drizzle-orm(?:\/|$)/;

const ALLOW_SEGMENT = '[A-Za-z0-9_-][A-Za-z0-9_.-]*';

const SAFE_ALLOW_PATTERN = `^(?:${ALLOW_SEGMENT}/)+(?:${ALLOW_SEGMENT}\\.[cm]?[jt]sx?|${ALLOW_SEGMENT}/)$`;

const matchesAllowPattern = (normalizedFilename: string, pattern: string): boolean => {
  if (pattern.endsWith('/')) {
    return normalizedFilename.startsWith(pattern) || normalizedFilename.includes(`/${pattern}`);
  }
  return normalizedFilename === pattern || normalizedFilename.endsWith(`/${pattern}`);
};

const unwrapChain = (expression: TSESTree.Expression): TSESTree.Expression =>
  expression.type === AST_NODE_TYPES.ChainExpression ? expression.expression : expression;

const isRawDbObject = (
  rawObject: TSESTree.Expression,
  trackedDbNames: ReadonlySet<string>,
): boolean => {
  const object = unwrapChain(rawObject);
  if (object.type === AST_NODE_TYPES.Identifier) {
    return RAW_DB_IDENTIFIERS.has(object.name) || trackedDbNames.has(object.name);
  }
  if (object.type === AST_NODE_TYPES.MemberExpression) {
    return readMemberPropertyName(object) === 'db';
  }
  return false;
};

const readPropertyKeyName = (property: TSESTree.Property): string | null => {
  if (property.computed) {
    return null;
  }
  if (property.key.type === AST_NODE_TYPES.Identifier) {
    return property.key.name;
  }
  if (property.key.type === AST_NODE_TYPES.Literal && typeof property.key.value === 'string') {
    return property.key.value;
  }
  return null;
};

const readModuleExportName = (name: TSESTree.Identifier | TSESTree.StringLiteral): string =>
  name.type === AST_NODE_TYPES.Identifier ? name.name : name.value;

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
            items: { type: 'string', pattern: SAFE_ALLOW_PATTERN },
          },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      noRawDbImport:
        '生の db を直接 import / export できません。createScopedRepo(db, ctx, table) で生成した ScopedRepo を経由してアクセスしてください。',
      noRawDbCall:
        '生の db.{{method}} は直接使用できません。createScopedRepo(db, ctx, table) で生成した ScopedRepo を経由してアクセスしてください。',
    },
  },
  create(context, [options]) {
    const normalizedFilename = normalizeFilename(context.filename);
    const allowList = options.allow ?? [];
    if (allowList.some((pattern) => matchesAllowPattern(normalizedFilename, pattern))) {
      return {};
    }

    const trackedDbNames = new Set<string>();

    const reportImport = (node: TSESTree.Node): void => {
      context.report({ node, messageId: 'noRawDbImport' });
    };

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
            const importedName = readModuleExportName(specifier.imported);
            if (importedName === 'db') {
              trackedDbNames.add(specifier.local.name);
              reportImport(specifier);
            } else if (importedName === 'drizzle' && DRIZZLE_SOURCE_PATTERN.test(source)) {
              reportImport(specifier);
            }
          } else if (specifier.type === AST_NODE_TYPES.ImportDefaultSpecifier) {
            if (
              DB_CLIENT_SOURCE_PATTERN.test(source) ||
              (specifier.local.name === 'db' && DB_MODULE_PATTERN.test(source))
            ) {
              trackedDbNames.add(specifier.local.name);
              reportImport(specifier);
            }
          } else if (DB_CLIENT_SOURCE_PATTERN.test(source) || DRIZZLE_SOURCE_PATTERN.test(source)) {
            reportImport(specifier);
          }
        }
      },
      ExportNamedDeclaration(node) {
        if (node.exportKind === 'type') {
          return;
        }
        const source = node.source?.value ?? null;
        for (const specifier of node.specifiers) {
          if (specifier.exportKind === 'type') {
            continue;
          }
          const localName = readModuleExportName(specifier.local);
          const exportsRawDb =
            source === null
              ? RAW_DB_IDENTIFIERS.has(localName) || trackedDbNames.has(localName)
              : localName === 'db' || DB_CLIENT_SOURCE_PATTERN.test(source);
          if (exportsRawDb) {
            reportImport(specifier);
          }
        }
      },
      ExportAllDeclaration(node) {
        if (node.exportKind === 'type') {
          return;
        }
        if (DB_CLIENT_SOURCE_PATTERN.test(node.source.value)) {
          reportImport(node);
        }
      },
      VariableDeclarator(node) {
        if (node.init === null) {
          return;
        }
        const initIsRawDb = isRawDbObject(node.init, trackedDbNames);
        if (node.id.type === AST_NODE_TYPES.Identifier) {
          if (initIsRawDb) {
            trackedDbNames.add(node.id.name);
          }
          return;
        }
        if (node.id.type !== AST_NODE_TYPES.ObjectPattern) {
          return;
        }
        for (const property of node.id.properties) {
          if (property.type !== AST_NODE_TYPES.Property) {
            continue;
          }
          const keyName = readPropertyKeyName(property);
          if (keyName === null) {
            continue;
          }
          if (initIsRawDb && RAW_DB_METHODS.has(keyName)) {
            context.report({ node: property, messageId: 'noRawDbCall', data: { method: keyName } });
          } else if (keyName === 'db' && property.value.type === AST_NODE_TYPES.Identifier) {
            trackedDbNames.add(property.value.name);
          }
        }
      },
      MemberExpression(node) {
        const method = readMemberPropertyName(node);
        if (method === null || !RAW_DB_METHODS.has(method)) {
          return;
        }
        if (!isRawDbObject(node.object, trackedDbNames)) {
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
