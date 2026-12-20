import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { normalizeFilename } from '../ast.js';
import { createRule } from '../create-rule.js';

const FEATURE_API_PATTERN = /(?:^|\/)apps\/web\/src\/features\/[^/]+\/api\.[cm]?[jt]sx?$/;
const EXCLUDED_FILE_PATTERN = /\.(?:test|spec|type)\.[cm]?[jt]sx?$/;
const RESULT_ASYNC_SOURCE = 'neverthrow';
const RESULT_ASYNC_NAME = 'ResultAsync';
const API_ERROR_SOURCE = '@keel/ui';
const API_ERROR_NAME = 'ApiError';
const RESULT_ASYNC_TYPE_ARGUMENT_COUNT = 2;
const DEFAULT_EXPORT_NAME = 'default';
const EXPORT_ALL_NAME = '*';

const isTargetFile = (filename: string): boolean =>
  FEATURE_API_PATTERN.test(filename) && !EXCLUDED_FILE_PATTERN.test(filename);

const unwrapExpression = (node: TSESTree.Node): TSESTree.Node => {
  if (
    node.type === AST_NODE_TYPES.TSAsExpression ||
    node.type === AST_NODE_TYPES.TSSatisfiesExpression ||
    node.type === AST_NODE_TYPES.TSNonNullExpression ||
    node.type === AST_NODE_TYPES.TSTypeAssertion
  ) {
    return unwrapExpression(node.expression);
  }
  return node;
};

const readModuleExportName = (name: TSESTree.Identifier | TSESTree.StringLiteral): string =>
  name.type === AST_NODE_TYPES.Identifier ? name.name : name.value;

const collectImportedNames = (
  program: TSESTree.Program,
  source: string,
  importedName: string,
): { readonly names: ReadonlySet<string>; readonly namespaces: ReadonlySet<string> } => {
  const specifiers = program.body.flatMap((statement) =>
    statement.type === AST_NODE_TYPES.ImportDeclaration && statement.source.value === source
      ? statement.specifiers
      : [],
  );
  return {
    names: new Set(
      specifiers.flatMap((specifier) =>
        specifier.type === AST_NODE_TYPES.ImportSpecifier &&
        readModuleExportName(specifier.imported) === importedName
          ? [specifier.local.name]
          : [],
      ),
    ),
    namespaces: new Set(
      specifiers.flatMap((specifier) =>
        specifier.type === AST_NODE_TYPES.ImportNamespaceSpecifier ? [specifier.local.name] : [],
      ),
    ),
  };
};

const isImportedTypeReference = (
  node: TSESTree.TypeNode,
  imported: { readonly names: ReadonlySet<string>; readonly namespaces: ReadonlySet<string> },
  importedName: string,
): boolean => {
  if (node.type !== AST_NODE_TYPES.TSTypeReference) {
    return false;
  }
  const typeName = node.typeName;
  if (typeName.type === AST_NODE_TYPES.Identifier) {
    return imported.names.has(typeName.name);
  }
  return (
    typeName.type === AST_NODE_TYPES.TSQualifiedName &&
    typeName.left.type === AST_NODE_TYPES.Identifier &&
    imported.namespaces.has(typeName.left.name) &&
    typeName.right.name === importedName
  );
};

const isTypeOnlyDefinition = (definition: TSESLint.Scope.Definition): boolean =>
  definition.node.type === AST_NODE_TYPES.TSTypeAliasDeclaration ||
  definition.node.type === AST_NODE_TYPES.TSInterfaceDeclaration;

export const noUntypedWebApiRule = createRule({
  name: 'no-untyped-web-api',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require every value export of apps/web/src/features/*/api.* to be a function with an explicit ResultAsync<T, ApiError> return type',
    },
    schema: [],
    messages: {
      noUntypedWebApi:
        "feature API のエクスポート {{name}} には明示的な戻り値型 ResultAsync<T, ApiError> を付けてください。ResultAsync は 'neverthrow'、ApiError は '@keel/ui' から import し、関数の戻り値か変数の関数型注釈で宣言してください。",
    },
  },
  create(context) {
    if (!isTargetFile(normalizeFilename(context.filename))) {
      return {};
    }

    const program = context.sourceCode.ast;
    const resultAsyncImports = collectImportedNames(
      program,
      RESULT_ASYNC_SOURCE,
      RESULT_ASYNC_NAME,
    );
    const apiErrorImports = collectImportedNames(program, API_ERROR_SOURCE, API_ERROR_NAME);

    const isApiResultType = (node: TSESTree.TypeNode | undefined): boolean => {
      if (
        node?.type !== AST_NODE_TYPES.TSTypeReference ||
        !isImportedTypeReference(node, resultAsyncImports, RESULT_ASYNC_NAME)
      ) {
        return false;
      }
      const params = node.typeArguments?.params ?? [];
      const errorType = params[1];
      return (
        params.length === RESULT_ASYNC_TYPE_ARGUMENT_COUNT &&
        errorType?.type === AST_NODE_TYPES.TSTypeReference &&
        errorType.typeArguments === undefined &&
        isImportedTypeReference(errorType, apiErrorImports, API_ERROR_NAME)
      );
    };

    const isTypedFunctionAnnotation = (
      annotation: TSESTree.TSTypeAnnotation | undefined,
    ): boolean =>
      annotation?.typeAnnotation.type === AST_NODE_TYPES.TSFunctionType &&
      isApiResultType(annotation.typeAnnotation.returnType?.typeAnnotation);

    const isTypedValue = (
      node: TSESTree.Node,
      scopeNode: TSESTree.Node,
      visited: ReadonlySet<TSESTree.Node>,
    ): boolean => {
      const target = unwrapExpression(node);
      if (
        target.type === AST_NODE_TYPES.ArrowFunctionExpression ||
        target.type === AST_NODE_TYPES.FunctionExpression ||
        target.type === AST_NODE_TYPES.FunctionDeclaration ||
        target.type === AST_NODE_TYPES.TSDeclareFunction
      ) {
        return isApiResultType(target.returnType?.typeAnnotation);
      }
      if (target.type === AST_NODE_TYPES.Identifier) {
        return isTypedBinding(target.name, scopeNode, visited);
      }
      return false;
    };

    const isTypedDeclarator = (
      declarator: TSESTree.VariableDeclarator,
      visited: ReadonlySet<TSESTree.Node>,
    ): boolean => {
      if (declarator.id.type !== AST_NODE_TYPES.Identifier) {
        return false;
      }
      if (declarator.id.typeAnnotation !== undefined) {
        return isTypedFunctionAnnotation(declarator.id.typeAnnotation);
      }
      return declarator.init !== null && isTypedValue(declarator.init, declarator, visited);
    };

    const isTypedDefinition = (
      definition: TSESLint.Scope.Definition,
      visited: ReadonlySet<TSESTree.Node>,
    ): boolean => {
      const node = definition.node;
      if (visited.has(node)) {
        return false;
      }
      const nextVisited = new Set([...visited, node]);
      if (node.type === AST_NODE_TYPES.VariableDeclarator) {
        return isTypedDeclarator(node, nextVisited);
      }
      return isTypedValue(node, node, nextVisited);
    };

    const isTypedBinding = (
      name: string,
      scopeNode: TSESTree.Node,
      visited: ReadonlySet<TSESTree.Node>,
    ): boolean => {
      const variable = ASTUtils.findVariable(context.sourceCode.getScope(scopeNode), name);
      const valueDefinitions = (variable?.defs ?? []).filter(
        (definition) => !isTypeOnlyDefinition(definition),
      );
      return (
        valueDefinitions.length > 0 &&
        valueDefinitions.every((definition) => isTypedDefinition(definition, visited))
      );
    };

    const isTypeOnlyBinding = (name: string, scopeNode: TSESTree.Node): boolean => {
      const variable = ASTUtils.findVariable(context.sourceCode.getScope(scopeNode), name);
      return (
        variable !== null &&
        variable.defs.length > 0 &&
        variable.defs.every((definition) => isTypeOnlyDefinition(definition))
      );
    };

    const report = (node: TSESTree.Node, name: string): void => {
      context.report({ node, messageId: 'noUntypedWebApi', data: { name } });
    };

    const checkDeclaration = (declaration: TSESTree.NamedExportDeclarations): void => {
      if (declaration.type === AST_NODE_TYPES.VariableDeclaration) {
        for (const declarator of declaration.declarations) {
          if (!isTypedDeclarator(declarator, new Set())) {
            report(
              declarator.id,
              declarator.id.type === AST_NODE_TYPES.Identifier
                ? declarator.id.name
                : context.sourceCode.getText(declarator.id),
            );
          }
        }
        return;
      }
      if (
        declaration.type === AST_NODE_TYPES.FunctionDeclaration ||
        declaration.type === AST_NODE_TYPES.TSDeclareFunction
      ) {
        if (!isTypedValue(declaration, declaration, new Set())) {
          report(declaration.id ?? declaration, declaration.id?.name ?? DEFAULT_EXPORT_NAME);
        }
        return;
      }
      if (
        declaration.type === AST_NODE_TYPES.TSTypeAliasDeclaration ||
        declaration.type === AST_NODE_TYPES.TSInterfaceDeclaration
      ) {
        return;
      }
      report(
        declaration.id ?? declaration,
        declaration.id?.type === AST_NODE_TYPES.Identifier
          ? declaration.id.name
          : DEFAULT_EXPORT_NAME,
      );
    };

    const checkSpecifier = (specifier: TSESTree.ExportSpecifier, fromSource: boolean): void => {
      if (specifier.exportKind === 'type') {
        return;
      }
      const exportedName = readModuleExportName(specifier.exported);
      if (fromSource || specifier.local.type !== AST_NODE_TYPES.Identifier) {
        report(specifier.exported, exportedName);
        return;
      }
      if (
        !isTypeOnlyBinding(specifier.local.name, specifier) &&
        !isTypedBinding(specifier.local.name, specifier, new Set())
      ) {
        report(specifier.exported, exportedName);
      }
    };

    return {
      ExportNamedDeclaration(node) {
        if (node.exportKind === 'type') {
          return;
        }
        if (node.declaration !== null) {
          checkDeclaration(node.declaration);
          return;
        }
        for (const specifier of node.specifiers) {
          checkSpecifier(specifier, node.source !== null);
        }
      },
      ExportAllDeclaration(node) {
        if (node.exportKind !== 'type') {
          report(
            node,
            node.exported === null ? EXPORT_ALL_NAME : readModuleExportName(node.exported),
          );
        }
      },
      ExportDefaultDeclaration(node) {
        const declaration = node.declaration;
        if (
          declaration.type === AST_NODE_TYPES.TSInterfaceDeclaration ||
          isTypedValue(declaration, node, new Set())
        ) {
          return;
        }
        report(declaration, DEFAULT_EXPORT_NAME);
      },
    };
  },
});
