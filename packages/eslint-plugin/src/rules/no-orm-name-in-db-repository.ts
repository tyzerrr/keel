import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import { normalizeFilename } from '../ast.ts';
import { createRule } from '../create-rule.ts';

const INFRA_MARKER = 'apps/api/src/adapter/infrastructure/';

const ORM_NAME_PATTERN = /(drizzle|prisma|typeorm|knex|sequelize|kysely)/i;

const REPOSITORY_WORD_PATTERN = /^repo(s|sitor(y|ies))?$/;

const splitWords = (name: string): readonly string[] =>
  name
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 0);

const hasRepositoryWord = (name: string): boolean =>
  splitWords(name).some((word) => REPOSITORY_WORD_PATTERN.test(word));

const extractRelativeSegment = (filePath: string, marker: string): string | null => {
  const normalized = normalizeFilename(filePath);
  const bounded = `/${marker}`;
  const idx = normalized.lastIndexOf(bounded);
  if (idx !== -1) {
    return normalized.slice(idx + bounded.length);
  }
  return normalized.startsWith(marker) ? normalized.slice(marker.length) : null;
};

const extractRepositoryPath = (infraRelPath: string): string | null => {
  const segments = infraRelPath.split('/');
  const start = segments.findIndex(hasRepositoryWord);
  return start === -1 ? null : segments.slice(start).join('/');
};

const collectPatternIdentifiers = (
  pattern: TSESTree.BindingName | TSESTree.DestructuringPattern | null | undefined,
): readonly TSESTree.Identifier[] => {
  if (!pattern) {
    return [];
  }
  switch (pattern.type) {
    case AST_NODE_TYPES.Identifier:
      return [pattern];
    case AST_NODE_TYPES.ObjectPattern:
      return pattern.properties.flatMap((prop) =>
        prop.type === AST_NODE_TYPES.RestElement
          ? collectPatternIdentifiers(prop.argument)
          : collectPatternIdentifiers(prop.value),
      );
    case AST_NODE_TYPES.ArrayPattern:
      return pattern.elements.flatMap((element) => collectPatternIdentifiers(element));
    case AST_NODE_TYPES.AssignmentPattern:
      return collectPatternIdentifiers(pattern.left);
    case AST_NODE_TYPES.RestElement:
      return collectPatternIdentifiers(pattern.argument);
    default:
      return [];
  }
};

const newExportToken = (
  node: TSESTree.Node,
): readonly { readonly node: TSESTree.Node; readonly name: string }[] => {
  if (node.type === AST_NODE_TYPES.Identifier) {
    return [{ node, name: node.name }];
  }
  if (node.type === AST_NODE_TYPES.Literal && typeof node.value === 'string') {
    return [{ node, name: node.value }];
  }
  return [];
};

const findSpecifierTokens = (
  specifier: TSESTree.ExportSpecifier,
): readonly { readonly node: TSESTree.Node; readonly name: string }[] => {
  const exported = newExportToken(specifier.exported);
  const local = newExportToken(specifier.local);
  const localOnly = local.filter((token) => !exported.some((item) => item.name === token.name));
  return [...exported, ...localOnly];
};

const findExportedTokens = (
  node:
    | TSESTree.ExportNamedDeclaration
    | TSESTree.ExportDefaultDeclaration
    | TSESTree.ExportAllDeclaration,
): readonly { readonly node: TSESTree.Node; readonly name: string }[] => {
  if (node.type === AST_NODE_TYPES.ExportAllDeclaration) {
    return node.exported !== null ? newExportToken(node.exported) : [];
  }
  if (node.type === AST_NODE_TYPES.ExportNamedDeclaration) {
    const declaration = node.declaration;
    if (declaration === null) {
      return node.specifiers.flatMap(findSpecifierTokens);
    }
    if (
      'id' in declaration &&
      declaration.id !== null &&
      declaration.id !== undefined &&
      declaration.id.type === AST_NODE_TYPES.Identifier
    ) {
      return newExportToken(declaration.id);
    }
    if (declaration.type === AST_NODE_TYPES.VariableDeclaration) {
      return declaration.declarations
        .flatMap((declarator) => collectPatternIdentifiers(declarator.id))
        .flatMap(newExportToken);
    }
    return [];
  }
  const declaration = node.declaration;
  if (declaration.type === AST_NODE_TYPES.Identifier) {
    return newExportToken(declaration);
  }
  if (
    'id' in declaration &&
    declaration.id !== null &&
    declaration.id !== undefined &&
    declaration.id.type === AST_NODE_TYPES.Identifier
  ) {
    return newExportToken(declaration.id);
  }
  return [];
};

export const noOrmNameInDbRepositoryRule = createRule({
  name: 'no-orm-name-in-db-repository',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow ORM names (e.g. drizzle, prisma) in DB repository filenames and exported symbols',
    },
    schema: [],
    messages: {
      ormInFilename:
        'DB repository filename "{{relPath}}" must not include ORM name "{{orm}}". Name the file after the domain entity (e.g. "<entity>-repository.ts").',
      ormInExport:
        'DB repository export "{{name}}" must not include ORM name "{{orm}}". Export a domain-named factory or value (e.g. "new<Entity>Repository").',
    },
  },
  create(context) {
    const infraRelPath = extractRelativeSegment(context.filename, INFRA_MARKER);
    if (infraRelPath === null || infraRelPath === '') {
      return {};
    }
    const repositoryPath = extractRepositoryPath(infraRelPath);
    const relPath = `adapter/infrastructure/${infraRelPath}`;
    const fileMatch = repositoryPath === null ? null : repositoryPath.match(ORM_NAME_PATTERN);
    const fileOrm = fileMatch?.[1];
    const isRepositoryExport = (name: string): boolean =>
      repositoryPath !== null || hasRepositoryWord(name);

    const checkExportDeclaration = (
      node:
        | TSESTree.ExportNamedDeclaration
        | TSESTree.ExportDefaultDeclaration
        | TSESTree.ExportAllDeclaration,
    ): void => {
      for (const token of findExportedTokens(node)) {
        const match = token.name.match(ORM_NAME_PATTERN);
        const orm = match?.[1];
        if (orm !== undefined && isRepositoryExport(token.name)) {
          context.report({
            node: token.node,
            messageId: 'ormInExport',
            data: { name: token.name, orm },
          });
        }
      }
    };

    return {
      Program(node) {
        if (fileOrm !== undefined) {
          context.report({
            node,
            messageId: 'ormInFilename',
            data: { relPath, orm: fileOrm },
          });
        }
      },
      ExportNamedDeclaration: checkExportDeclaration,
      ExportDefaultDeclaration: checkExportDeclaration,
      ExportAllDeclaration: checkExportDeclaration,
    };
  },
});
