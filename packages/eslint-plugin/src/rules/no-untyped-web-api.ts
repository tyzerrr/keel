import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { readModuleExportName } from '../ast.ts';
import { createRule } from '../create-rule.ts';
import { unwrapExpression } from '../expression.ts';
import { extractRelativeSegment } from '../file-target.ts';
import { isSamePath, readTypeModulePath } from '../origin.ts';

const WEB_SOURCE_DIRECTORY = 'apps/web/src/';
const FEATURE_API_PATTERN = /^features\/[^/]+\/api\.[cm]?[jt]sx?$/;
const RESULT_ASYNC_SOURCE = 'neverthrow';
const RESULT_ASYNC_NAME = 'ResultAsync';
const KEEL_UI_SOURCE = '@keel/ui';
const API_ERROR_NAME = 'ApiError';
const MUTATION_REQUEST_NAME = 'ApiMutationRequest';
const RESULT_ASYNC_TYPE_ARGUMENT_COUNT = 2;
const DEFAULT_EXPORT_NAME = 'default';
const EXPORT_ALL_NAME = '*';

const isTargetFile = (filename: string): boolean =>
  FEATURE_API_PATTERN.test(extractRelativeSegment(filename, WEB_SOURCE_DIRECTORY) ?? '');

const isImportedType = (
  node: TSESTree.TSTypeReference,
  sourceCode: Readonly<TSESLint.SourceCode>,
  source: string,
  exportName: string,
): boolean => {
  const modulePath = readTypeModulePath(node.typeName, sourceCode);
  return modulePath?.source === source && isSamePath(modulePath.path, [exportName]);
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
        'Require every value export of apps/web/src/features/*/api.* to be a function with an explicit ResultAsync<T, ApiError> or ApiMutationRequest<T> return type',
    },
    schema: [],
    messages: {
      noUntypedWebApi:
        "feature API のエクスポート {{name}} には明示的な戻り値型を付けてください。取得は ResultAsync<T, ApiError>、更新は ApiMutationRequest<T>（DELETE は ApiMutationRequest<T, 'DELETE'>）です。ResultAsync は 'neverthrow'、ApiError と ApiMutationRequest は '@keel/ui' から import し、関数の戻り値か変数の関数型注釈で宣言してください。",
    },
  },
  create(context) {
    if (!isTargetFile(context.filename)) {
      return {};
    }

    const { sourceCode } = context;

    const isApiResultType = (node: TSESTree.TypeNode | undefined): boolean => {
      if (node?.type !== AST_NODE_TYPES.TSTypeReference) {
        return false;
      }
      const params = node.typeArguments?.params ?? [];
      if (isImportedType(node, sourceCode, KEEL_UI_SOURCE, MUTATION_REQUEST_NAME)) {
        return params.length > 0;
      }
      if (!isImportedType(node, sourceCode, RESULT_ASYNC_SOURCE, RESULT_ASYNC_NAME)) {
        return false;
      }
      const errorType = params[1];
      return (
        params.length === RESULT_ASYNC_TYPE_ARGUMENT_COUNT &&
        errorType?.type === AST_NODE_TYPES.TSTypeReference &&
        errorType.typeArguments === undefined &&
        isImportedType(errorType, sourceCode, KEEL_UI_SOURCE, API_ERROR_NAME)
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
      const target = unwrapExpression(node, { wrappers: 'checked' });
      if (
        target.type === AST_NODE_TYPES.TSAsExpression ||
        target.type === AST_NODE_TYPES.TSNonNullExpression ||
        target.type === AST_NODE_TYPES.TSTypeAssertion
      ) {
        return isTypedValue(target.expression, scopeNode, visited);
      }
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
      const variable = ASTUtils.findVariable(sourceCode.getScope(scopeNode), name);
      const valueDefinitions = (variable?.defs ?? []).filter(
        (definition) => !isTypeOnlyDefinition(definition),
      );
      return (
        valueDefinitions.length > 0 &&
        valueDefinitions.every((definition) => isTypedDefinition(definition, visited))
      );
    };

    const isTypeOnlyBinding = (name: string, scopeNode: TSESTree.Node): boolean => {
      const variable = ASTUtils.findVariable(sourceCode.getScope(scopeNode), name);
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
                : sourceCode.getText(declarator.id),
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
