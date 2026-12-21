import { AST_NODE_TYPES, ASTUtils, TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { normalizeFilename, readMemberPropertyName, readStaticString } from '../ast.ts';
import { createRule } from '../create-rule.ts';

const TEST_FILE_PATTERN = /(?:^|\/)[^/]+\.(?:test|spec)\.[^/]+$/;

const DOMAIN_OR_USECASE_PATTERN = /(?:^|\/)apps\/api\/src\/(?:domain|usecase)\//;

const PROMISE_TYPE_NAMES: ReadonlySet<string> = new Set(['Promise', 'PromiseLike']);

const GLOBAL_OBJECTS: ReadonlySet<string> = new Set(['globalThis', 'global']);

const MAX_ALIAS_DEPTH = 5;

const TYPE_SPACE_DEFINITIONS: ReadonlySet<TSESLint.Scope.Definition['type']> = new Set([
  TSESLint.Scope.DefinitionType.Type,
  TSESLint.Scope.DefinitionType.ClassName,
  TSESLint.Scope.DefinitionType.TSEnumName,
  TSESLint.Scope.DefinitionType.TSModuleName,
  TSESLint.Scope.DefinitionType.ImportBinding,
]);

const isTargetFilename = (filename: string): boolean => {
  const normalized = normalizeFilename(filename);
  if (TEST_FILE_PATTERN.test(normalized)) {
    return false;
  }
  return DOMAIN_OR_USECASE_PATTERN.test(normalized);
};

const hasValueSpaceDefinition = (
  scope: TSESLint.Scope.Scope,
  identifier: TSESTree.Identifier,
): boolean =>
  (ASTUtils.findVariable(scope, identifier)?.defs ?? []).some(
    (definition) => definition.type !== TSESLint.Scope.DefinitionType.Type,
  );

const isUnshadowedValueGlobal = (
  scope: TSESLint.Scope.Scope,
  identifier: TSESTree.Identifier,
): boolean => !hasValueSpaceDefinition(scope, identifier);

const isUnshadowedTypeGlobal = (
  scope: TSESLint.Scope.Scope,
  identifier: TSESTree.Identifier,
): boolean =>
  !(ASTUtils.findVariable(scope, identifier)?.defs ?? []).some((definition) =>
    TYPE_SPACE_DEFINITIONS.has(definition.type),
  );

const isGlobalThisEntityPrefix = (
  entityName: TSESTree.EntityName,
  scope: TSESLint.Scope.Scope,
): boolean => {
  if (entityName.type === AST_NODE_TYPES.Identifier) {
    return entityName.name === 'globalThis' && isUnshadowedValueGlobal(scope, entityName);
  }
  if (entityName.type === AST_NODE_TYPES.TSQualifiedName) {
    return (
      entityName.right.name === 'globalThis' && isGlobalThisEntityPrefix(entityName.left, scope)
    );
  }
  return false;
};

const readGlobalTypeReferenceName = (
  typeNode: TSESTree.TSTypeReference,
  scope: TSESLint.Scope.Scope,
): string | null => {
  const { typeName } = typeNode;
  if (typeName.type === AST_NODE_TYPES.Identifier) {
    return isUnshadowedTypeGlobal(scope, typeName) ? typeName.name : null;
  }
  if (
    typeName.type === AST_NODE_TYPES.TSQualifiedName &&
    isGlobalThisEntityPrefix(typeName.left, scope)
  ) {
    return typeName.right.name;
  }
  return null;
};

const isUnwrappedByAwaited = (current: TSESTree.Node, scope: TSESLint.Scope.Scope): boolean => {
  const { parent } = current;
  if (parent === undefined) {
    return false;
  }
  if (
    parent.type === AST_NODE_TYPES.TSUnionType ||
    parent.type === AST_NODE_TYPES.TSIntersectionType
  ) {
    return isUnwrappedByAwaited(parent, scope);
  }
  if (
    parent.type === AST_NODE_TYPES.TSConditionalType &&
    (parent.trueType === current || parent.falseType === current)
  ) {
    return isUnwrappedByAwaited(parent, scope);
  }
  if (
    parent.type === AST_NODE_TYPES.TSTypeParameterInstantiation &&
    parent.parent.type === AST_NODE_TYPES.TSTypeReference &&
    parent.params[0] === current
  ) {
    const wrapperName = readGlobalTypeReferenceName(parent.parent, scope);
    if (wrapperName === 'Awaited') {
      return true;
    }
    if (wrapperName !== null && PROMISE_TYPE_NAMES.has(wrapperName)) {
      return isUnwrappedByAwaited(parent.parent, scope);
    }
  }
  return false;
};

const isGlobalThisHeritagePrefix = (
  expression: TSESTree.Expression,
  scope: TSESLint.Scope.Scope,
): boolean => {
  if (expression.type === AST_NODE_TYPES.Identifier) {
    return expression.name === 'globalThis' && isUnshadowedValueGlobal(scope, expression);
  }
  return (
    expression.type === AST_NODE_TYPES.MemberExpression &&
    readMemberPropertyName(expression) === 'globalThis' &&
    isGlobalThisHeritagePrefix(expression.object, scope)
  );
};

const readHeritagePromiseName = (
  expression: TSESTree.Expression,
  scope: TSESLint.Scope.Scope,
): string | null => {
  if (expression.type === AST_NODE_TYPES.Identifier) {
    return PROMISE_TYPE_NAMES.has(expression.name) && isUnshadowedTypeGlobal(scope, expression)
      ? expression.name
      : null;
  }
  if (
    expression.type === AST_NODE_TYPES.MemberExpression &&
    isGlobalThisHeritagePrefix(expression.object, scope)
  ) {
    const propertyName = readMemberPropertyName(expression);
    return propertyName !== null && PROMISE_TYPE_NAMES.has(propertyName) ? propertyName : null;
  }
  return null;
};

const isHeritageNode = (node: TSESTree.Node | undefined): boolean =>
  node?.type === AST_NODE_TYPES.TSInterfaceHeritage ||
  node?.type === AST_NODE_TYPES.TSClassImplements;

const unwrapExpression = (node: TSESTree.Node): TSESTree.Node =>
  node.type === AST_NODE_TYPES.ChainExpression ||
  node.type === AST_NODE_TYPES.TSSatisfiesExpression ||
  node.type === AST_NODE_TYPES.TSAsExpression ||
  node.type === AST_NODE_TYPES.TSNonNullExpression
    ? unwrapExpression(node.expression)
    : node;

const readPatternKeyName = (property: TSESTree.Property): string | null =>
  !property.computed && property.key.type === AST_NODE_TYPES.Identifier
    ? property.key.name
    : readStaticString(property.key);

export const noPromiseInUsecaseRule = createRule<
  [],
  'noAsyncFunction' | 'noPromiseReturnType' | 'noPromiseValue'
>({
  name: 'no-promise-in-usecase',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow async functions, Promise / PromiseLike type references, and raw Promise values in apps/api/src/domain and apps/api/src/usecase; use ResultAsync<T, E> instead',
    },
    schema: [],
    messages: {
      noAsyncFunction:
        'domain / usecase 層では async 関数を使用できません。Promise ベースの API は adapter/infrastructure で ResultAsync.fromPromise(...) にラップし、ResultAsync<T, E> を返してください。',
      noPromiseReturnType:
        'domain / usecase 層の型定義・型注釈に {{name}} は使用できません。Promise ベースの API は adapter/infrastructure でラップし、ResultAsync<T, E> を返してください。',
      noPromiseValue:
        'domain / usecase 層では生の Promise を使用できません。即時値は okAsync(...) / errAsync(...)、並列合成は ResultAsync.combine(...) を使い、外部の Promise ベース API は adapter/infrastructure で ResultAsync.fromPromise(...) にラップして ResultAsync<T, E> を返してください。',
    },
  },
  defaultOptions: [],
  create(context) {
    if (!isTargetFilename(context.filename)) {
      return {};
    }

    const isGlobalObjectExpr = (
      rawNode: TSESTree.Node,
      scope: TSESLint.Scope.Scope,
      depth: number,
    ): boolean => {
      if (depth > MAX_ALIAS_DEPTH) {
        return false;
      }
      const node = unwrapExpression(rawNode);
      if (node.type === AST_NODE_TYPES.Identifier) {
        const valueDefinitions = (ASTUtils.findVariable(scope, node)?.defs ?? []).filter(
          (definition) => definition.type !== TSESLint.Scope.DefinitionType.Type,
        );
        if (valueDefinitions.length === 0) {
          return GLOBAL_OBJECTS.has(node.name);
        }
        return valueDefinitions.some(
          (definition) =>
            definition.node.type === AST_NODE_TYPES.VariableDeclarator &&
            definition.node.id.type === AST_NODE_TYPES.Identifier &&
            definition.node.init !== null &&
            isGlobalObjectExpr(
              definition.node.init,
              context.sourceCode.getScope(definition.node),
              depth + 1,
            ),
        );
      }
      return (
        node.type === AST_NODE_TYPES.MemberExpression &&
        GLOBAL_OBJECTS.has(readMemberPropertyName(node) ?? '') &&
        isGlobalObjectExpr(node.object, scope, depth + 1)
      );
    };

    const checkGlobalObjectPattern = (pattern: TSESTree.ObjectPattern, depth: number): void => {
      if (depth > MAX_ALIAS_DEPTH) {
        return;
      }
      for (const property of pattern.properties) {
        if (property.type !== AST_NODE_TYPES.Property) {
          continue;
        }
        const keyName = readPatternKeyName(property);
        if (keyName === 'Promise') {
          context.report({ node: property, messageId: 'noPromiseValue' });
          continue;
        }
        if (keyName !== null && GLOBAL_OBJECTS.has(keyName)) {
          const target =
            property.value.type === AST_NODE_TYPES.AssignmentPattern
              ? property.value.left
              : property.value;
          if (target.type === AST_NODE_TYPES.ObjectPattern) {
            checkGlobalObjectPattern(target, depth + 1);
          }
        }
      }
    };

    const checkExecutableFunction = (
      node:
        | TSESTree.FunctionDeclaration
        | TSESTree.FunctionExpression
        | TSESTree.ArrowFunctionExpression,
    ): void => {
      if (node.async) {
        context.report({ node, messageId: 'noAsyncFunction' });
      }
    };

    const checkHeritage = (
      node: TSESTree.TSInterfaceHeritage | TSESTree.TSClassImplements,
    ): void => {
      const scope = context.sourceCode.getScope(node);
      const name = readHeritagePromiseName(node.expression, scope);
      if (name !== null) {
        context.report({
          node,
          messageId: 'noPromiseReturnType',
          data: { name },
        });
      }
    };

    return {
      FunctionDeclaration: checkExecutableFunction,
      FunctionExpression: checkExecutableFunction,
      ArrowFunctionExpression: checkExecutableFunction,
      TSTypeReference(node) {
        const scope = context.sourceCode.getScope(node);
        const name = readGlobalTypeReferenceName(node, scope);
        if (name === null || !PROMISE_TYPE_NAMES.has(name)) {
          return;
        }
        if (isUnwrappedByAwaited(node, scope)) {
          return;
        }
        context.report({
          node,
          messageId: 'noPromiseReturnType',
          data: { name },
        });
      },
      TSInterfaceHeritage: checkHeritage,
      TSClassImplements: checkHeritage,
      MemberExpression(node) {
        if (isHeritageNode(node.parent)) {
          return;
        }
        if (
          readMemberPropertyName(node) === 'Promise' &&
          isGlobalObjectExpr(node.object, context.sourceCode.getScope(node), 0)
        ) {
          context.report({ node, messageId: 'noPromiseValue' });
        }
      },
      VariableDeclarator(node) {
        if (
          node.id.type === AST_NODE_TYPES.ObjectPattern &&
          node.init !== null &&
          isGlobalObjectExpr(node.init, context.sourceCode.getScope(node), 0)
        ) {
          checkGlobalObjectPattern(node.id, 0);
        }
      },
      'Program:exit'() {
        const globalScope = context.sourceCode.scopeManager?.globalScope;
        if (globalScope === undefined || globalScope === null) {
          return;
        }
        const globalPromise = globalScope.set.get('Promise');
        const hasValueShadow =
          globalPromise?.defs.some(
            (definition) => definition.type !== TSESLint.Scope.DefinitionType.Type,
          ) ?? false;
        const references =
          globalPromise === undefined
            ? globalScope.through.filter((reference) => reference.identifier.name === 'Promise')
            : hasValueShadow
              ? []
              : globalPromise.references;
        for (const reference of references) {
          if (reference.isValueReference && !isHeritageNode(reference.identifier.parent)) {
            context.report({ node: reference.identifier, messageId: 'noPromiseValue' });
          }
        }
      },
    };
  },
});
