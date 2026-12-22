import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { normalizeFilename } from '../ast.ts';
import { createRule } from '../create-rule.ts';

const REPOSITORY_TARGET_PATTERN =
  /(?:^|\/)apps\/api\/src\/adapter\/infrastructure\/db\/repositories\/.+\.[cm]?[jt]sx?$/;
const TEST_OR_DECL_FILE_PATTERN = /\.(?:test|spec)\.[cm]?[jt]sx?$|\.d\.[cm]?ts$/;

const FORBIDDEN_TYPES: ReadonlySet<string> = new Set([
  'ScopedRepoDb',
  'ScopedRepoTransaction',
  'AppDatabase',
  'PgDatabase',
  'PgTransaction',
  'NodePgDatabase',
  'NodePgTransaction',
  'PgliteDatabase',
  'PgliteTransaction',
]);

const isTargetRepositoryFile = (filename: string): boolean => {
  const normalized = normalizeFilename(filename);
  return REPOSITORY_TARGET_PATTERN.test(normalized) && !TEST_OR_DECL_FILE_PATTERN.test(normalized);
};

const readModuleExportName = (name: TSESTree.Identifier | TSESTree.StringLiteral): string =>
  name.type === AST_NODE_TYPES.Identifier ? name.name : name.value;

const isForbiddenImportedVar = (variable: TSESLint.Scope.Variable): boolean =>
  variable.defs.some(
    (def) =>
      def.node.type === AST_NODE_TYPES.ImportSpecifier &&
      FORBIDDEN_TYPES.has(readModuleExportName(def.node.imported)),
  );

const readQualifierRightName = (qualifier: TSESTree.EntityName | null): string | null => {
  if (qualifier === null) {
    return null;
  }
  if (qualifier.type === AST_NODE_TYPES.Identifier) {
    return qualifier.name;
  }
  if (qualifier.type === AST_NODE_TYPES.TSQualifiedName) {
    return qualifier.right.name;
  }
  return null;
};

export const requireKeelDatabaseClientInRepositoryRule = createRule<[], 'rawDbTypeInRepository'>({
  name: 'require-keel-database-client-in-repository',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow raw DB handle types in DB repository implementations; require KeelDatabaseClient or KeelDatabaseResolver instead',
    },
    schema: [],
    messages: {
      rawDbTypeInRepository:
        'DB リポジトリ実装では生の DB 型 ({{name}}) ではなく KeelDatabaseClient を受け取り、createScopedRepo(db(ctx), ctx, table)（または createScopedRepo(db, ctx, table)）でトランザクションコンテキストを透過解決してください。',
    },
  },
  defaultOptions: [],
  create(context) {
    if (!isTargetRepositoryFile(context.filename)) {
      return {};
    }
    const { sourceCode } = context;

    const reportForbidden = (node: TSESTree.Node, name: string): void => {
      context.report({ node, messageId: 'rawDbTypeInRepository', data: { name } });
    };

    return {
      ImportDeclaration(node) {
        for (const specifier of node.specifiers) {
          if (specifier.type !== AST_NODE_TYPES.ImportSpecifier) {
            continue;
          }
          const importedName = readModuleExportName(specifier.imported);
          if (!FORBIDDEN_TYPES.has(importedName)) {
            continue;
          }
          reportForbidden(specifier, importedName);
        }
      },
      ExportNamedDeclaration(node) {
        if (node.source === null) {
          return;
        }
        for (const specifier of node.specifiers) {
          const localName = readModuleExportName(specifier.local);
          if (FORBIDDEN_TYPES.has(localName)) {
            reportForbidden(specifier, localName);
          }
        }
      },
      TSTypeReference(node) {
        if (node.typeName.type === AST_NODE_TYPES.Identifier) {
          if (!FORBIDDEN_TYPES.has(node.typeName.name)) {
            return;
          }
          const variable = ASTUtils.findVariable(sourceCode.getScope(node), node.typeName);
          if (variable !== null && isForbiddenImportedVar(variable)) {
            return;
          }
          reportForbidden(node, node.typeName.name);
          return;
        }
        if (node.typeName.type !== AST_NODE_TYPES.TSQualifiedName) {
          return;
        }
        const rightName = node.typeName.right.name;
        if (FORBIDDEN_TYPES.has(rightName)) {
          reportForbidden(node, rightName);
        }
      },
      TSImportType(node) {
        const rightName = readQualifierRightName(node.qualifier);
        if (rightName !== null && FORBIDDEN_TYPES.has(rightName)) {
          reportForbidden(node, rightName);
        }
      },
    };
  },
});
