import { AST_NODE_TYPES, ASTUtils, TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { readMemberPropertyName } from '../ast.ts';
import { createRule } from '../create-rule.ts';
import { extractRelativeSegment, isTestFile } from '../file-target.ts';
import { isGlobalObject } from '../global-object.ts';
import { readResolvedMemberName, readResolvedPropertyKeyName } from '../origin.ts';

const TARGET_DIRECTORIES: readonly `${string}/`[] = [
  'apps/api/src/domain/',
  'apps/api/src/usecase/',
];

const PROMISE_TYPE_NAMES: ReadonlySet<string> = new Set(['Promise', 'PromiseLike']);

const NESTED_GLOBAL_KEYS: ReadonlySet<string> = new Set(['globalThis', 'global', 'window', 'self']);

const TYPE_SPACE_DEFINITIONS: ReadonlySet<TSESLint.Scope.Definition['type']> = new Set([
  TSESLint.Scope.DefinitionType.Type,
  TSESLint.Scope.DefinitionType.ClassName,
  TSESLint.Scope.DefinitionType.TSEnumName,
  TSESLint.Scope.DefinitionType.TSModuleName,
  TSESLint.Scope.DefinitionType.ImportBinding,
]);

const isTargetFilename = (filename: string): boolean =>
  !isTestFile(filename) &&
  TARGET_DIRECTORIES.some((directory) => extractRelativeSegment(filename, directory) !== null);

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

    const { sourceCode } = context;

    const isGlobalObjectValue = (node: TSESTree.Node): boolean =>
      isGlobalObject(node, sourceCode, { mutable: true });

    const checkGlobalObjectPattern = (pattern: TSESTree.ObjectPattern): void => {
      for (const property of pattern.properties) {
        if (property.type !== AST_NODE_TYPES.Property) {
          continue;
        }
        const keyName = readResolvedPropertyKeyName(property, sourceCode);
        if (keyName === 'Promise') {
          context.report({ node: property, messageId: 'noPromiseValue' });
          continue;
        }
        const target =
          property.value.type === AST_NODE_TYPES.AssignmentPattern
            ? property.value.left
            : property.value;
        if (
          keyName !== null &&
          NESTED_GLOBAL_KEYS.has(keyName) &&
          target.type === AST_NODE_TYPES.ObjectPattern
        ) {
          checkGlobalObjectPattern(target);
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
      const scope = sourceCode.getScope(node);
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
        const scope = sourceCode.getScope(node);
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
          readResolvedMemberName(node, sourceCode) === 'Promise' &&
          isGlobalObjectValue(node.object)
        ) {
          context.report({ node, messageId: 'noPromiseValue' });
        }
      },
      VariableDeclarator(node) {
        if (
          node.id.type === AST_NODE_TYPES.ObjectPattern &&
          node.init !== null &&
          isGlobalObjectValue(node.init)
        ) {
          checkGlobalObjectPattern(node.id);
        }
      },
      'Program:exit'() {
        const globalScope = sourceCode.scopeManager?.globalScope;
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
