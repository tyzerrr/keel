import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import {
  findObjectProperty,
  readImportedName,
  readMemberPropertyName,
  readPropertyKeyName,
  readStaticString,
} from '../ast.ts';
import { createRule } from '../create-rule.ts';
import { listPossibleValues, unwrapExpression } from '../expression.ts';
import { isApiProductionFile, isApiRouteFile, isQaFile } from '../file-target.ts';
import {
  isMethodReference,
  isModuleExportReference,
  listPossibleInvocations,
  traceOrigins,
} from '../origin.ts';

const OPENAPI_MODULE = '@hono/zod-openapi';
const CREATE_ROUTE = 'createRoute';
const REQUIRE_ROLE = 'requireRole';
const PUBLIC_ROUTE = 'publicRoute';
const OPENAPI_METHOD = 'openapi';

const unwrapCheckedExpression = (node: TSESTree.Node | null | undefined): TSESTree.Node | null =>
  unwrapExpression(node, { wrappers: 'checked' });

const isPlainProperty = (property: TSESTree.Property): boolean =>
  property.kind === 'init' && !property.shorthand && !property.method && !property.computed;

const isValueImportDeclaration = (node: TSESTree.Node | null | undefined): boolean =>
  node?.type === AST_NODE_TYPES.ImportDeclaration && node.importKind !== 'type';

const isOpenApiModule = (source: string): boolean => source === OPENAPI_MODULE;

const isAllowedAuthGuardObject = (
  objectNode: TSESTree.Node,
  scope: TSESLint.Scope.Scope,
): boolean => {
  const target = unwrapCheckedExpression(objectNode);
  if (target?.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const variable = ASTUtils.findVariable(scope, target);
  if (!variable || variable.defs.length === 0) {
    return true;
  }
  return variable.defs.some(
    (definition) =>
      (definition.node.type === AST_NODE_TYPES.ImportNamespaceSpecifier ||
        definition.node.type === AST_NODE_TYPES.ImportSpecifier ||
        definition.node.type === AST_NODE_TYPES.ImportDefaultSpecifier) &&
      isValueImportDeclaration(definition.parent),
  );
};

const isDirectAuthGuardCallee = (
  callee: TSESTree.Node,
  guardName: string,
  scope: TSESLint.Scope.Scope,
): boolean => {
  const target = unwrapCheckedExpression(callee);
  if (!target) {
    return false;
  }
  if (target.type === AST_NODE_TYPES.Identifier) {
    const variable = ASTUtils.findVariable(scope, target);
    if (!variable || variable.defs.length === 0) {
      return target.name === guardName;
    }
    return variable.defs.some(
      (definition) =>
        definition.node.type === AST_NODE_TYPES.ImportSpecifier &&
        definition.node.importKind !== 'type' &&
        isValueImportDeclaration(definition.parent) &&
        readImportedName(definition.node) === guardName,
    );
  }
  if (
    target.type === AST_NODE_TYPES.MemberExpression &&
    readMemberPropertyName(target) === guardName
  ) {
    return isAllowedAuthGuardObject(target.object, scope);
  }
  return false;
};

const isNonEmptyStaticString = (node: TSESTree.Node | null | undefined): boolean =>
  (readStaticString(unwrapCheckedExpression(node))?.trim().length ?? 0) > 0;

const isStaticRolesArray = (node: TSESTree.Node | null | undefined): boolean => {
  const array = unwrapCheckedExpression(node);
  return (
    array?.type === AST_NODE_TYPES.ArrayExpression &&
    array.elements.length > 0 &&
    array.elements.every(
      (element) =>
        element !== null &&
        element.type !== AST_NODE_TYPES.SpreadElement &&
        isNonEmptyStaticString(element),
    )
  );
};

const isValidFirstMiddlewareCall = (
  element: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
): boolean => {
  const target = unwrapCheckedExpression(element);
  if (target?.type !== AST_NODE_TYPES.CallExpression) {
    return false;
  }
  if (isDirectAuthGuardCallee(target.callee, REQUIRE_ROLE, scope)) {
    return target.arguments.length === 1 && isStaticRolesArray(target.arguments[0]);
  }
  if (isDirectAuthGuardCallee(target.callee, PUBLIC_ROUTE, scope)) {
    return target.arguments.length === 0;
  }
  return false;
};

const isPublicRouteName = (target: TSESTree.Node, scope: TSESLint.Scope.Scope): boolean => {
  if (target.type === AST_NODE_TYPES.Identifier) {
    const definition = ASTUtils.findVariable(scope, target)?.defs[0];
    const resolvedName =
      definition?.node.type === AST_NODE_TYPES.ImportSpecifier
        ? readImportedName(definition.node)
        : target.name;
    return resolvedName === PUBLIC_ROUTE;
  }
  return (
    target.type === AST_NODE_TYPES.MemberExpression &&
    readMemberPropertyName(target) === PUBLIC_ROUTE
  );
};

const isPublicRouteReference = (node: TSESTree.Node | null, scope: TSESLint.Scope.Scope): boolean =>
  node !== null && listPossibleValues(node).some((value) => isPublicRouteName(value, scope));

const collectDestructuredPublicRouteProperties = (
  pattern: TSESTree.ObjectPattern,
): readonly TSESTree.Property[] =>
  pattern.properties.flatMap((property) => {
    if (property.type !== AST_NODE_TYPES.Property) {
      return [];
    }
    const directMatch = readPropertyKeyName(property) === PUBLIC_ROUTE ? [property] : [];
    const innerValue =
      property.value.type === AST_NODE_TYPES.AssignmentPattern
        ? property.value.left
        : property.value;
    const nestedMatches =
      innerValue.type === AST_NODE_TYPES.ObjectPattern
        ? collectDestructuredPublicRouteProperties(innerValue)
        : [];
    return [...directMatch, ...nestedMatches];
  });

export const requireRouteAuthMiddlewareRule = createRule<
  [],
  'missingAuthMiddleware' | 'aliasedPublicRoute' | 'inlineOpenapiRoute'
>({
  name: 'require-route-auth-middleware',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require every @hono/zod-openapi createRoute in apps/api/src to specify requireRole([...]) or publicRoute() as the first middleware element',
    },
    schema: [],
    messages: {
      missingAuthMiddleware:
        'createRoute と middleware の配列で組むルートは使えません。@keel/runtime/http の keelPublicRoute / keelRoute / keelMutationRoute で定義し直し、createKeelApp の routes に渡してください。公開ルートは keelPublicRoute、認可が必要なルートは keelRoute / keelMutationRoute の access に許可ロールを指定します。',
      aliasedPublicRoute:
        'createRoute と middleware の配列で組む公開ルートは使えません。@keel/runtime/http の keelPublicRoute で定義し直し、createKeelApp の routes に渡してください。keelPublicRoute は access を公開固定で登録します。',
      inlineOpenapiRoute:
        'app.openapi にルート設定オブジェクトを渡す書き方は使えません。@keel/runtime/http の keelPublicRoute / keelRoute / keelMutationRoute で定義し直し、createKeelApp の routes に渡してください。認可は keelPublicRoute か access で宣言します。',
    },
  },
  defaultOptions: [],
  create(context) {
    if (!isApiProductionFile(context.filename) || isQaFile(context.filename)) {
      return {};
    }
    const { sourceCode } = context;
    const inRouteFile = isApiRouteFile(context.filename);

    const isInlineRouteObject = (node: TSESTree.Node): boolean =>
      traceOrigins(node, sourceCode, { mutable: true }).some(
        (origin) =>
          origin.path.length === 0 && origin.node.type === AST_NODE_TYPES.ObjectExpression,
      );

    const checkCreateRoute = (call: TSESTree.CallExpression, scope: TSESLint.Scope.Scope): void => {
      const routeObject = unwrapCheckedExpression(call.arguments[0]);
      if (routeObject?.type !== AST_NODE_TYPES.ObjectExpression) {
        context.report({ node: call, messageId: 'missingAuthMiddleware' });
        return;
      }
      const middlewareProperty = findObjectProperty(routeObject, 'middleware');
      if (!middlewareProperty || !isPlainProperty(middlewareProperty)) {
        context.report({
          node: middlewareProperty ?? routeObject,
          messageId: 'missingAuthMiddleware',
        });
        return;
      }
      const middlewareArray = unwrapCheckedExpression(middlewareProperty.value);
      if (middlewareArray?.type !== AST_NODE_TYPES.ArrayExpression) {
        context.report({ node: middlewareProperty, messageId: 'missingAuthMiddleware' });
        return;
      }
      const firstElement = middlewareArray.elements[0];
      if (!firstElement || !isValidFirstMiddlewareCall(firstElement, scope)) {
        context.report({
          node: firstElement ?? middlewareArray,
          messageId: 'missingAuthMiddleware',
        });
      }
    };

    return {
      VariableDeclarator(node) {
        if (!inRouteFile) {
          return;
        }
        const scope = sourceCode.getScope(node);
        if (node.id.type === AST_NODE_TYPES.Identifier) {
          if (isPublicRouteReference(node.init, scope)) {
            context.report({ node, messageId: 'aliasedPublicRoute' });
          }
          return;
        }
        if (node.id.type === AST_NODE_TYPES.ObjectPattern) {
          collectDestructuredPublicRouteProperties(node.id).forEach((property) => {
            context.report({ node: property, messageId: 'aliasedPublicRoute' });
          });
        }
      },
      CallExpression(node) {
        const invocations = listPossibleInvocations(node, sourceCode, { mutable: true });
        const createRouteCall = invocations.find(({ callee }) =>
          isModuleExportReference(callee, sourceCode, isOpenApiModule, CREATE_ROUTE),
        );
        if (createRouteCall !== undefined) {
          if (createRouteCall.kind === 'direct') {
            checkCreateRoute(node, sourceCode.getScope(node));
          } else if (createRouteCall.kind !== 'bound') {
            context.report({ node, messageId: 'missingAuthMiddleware' });
          }
          return;
        }
        if (!inRouteFile) {
          return;
        }
        const inlineRoute = invocations
          .filter(
            ({ kind, callee, arguments: args }) =>
              kind !== 'bind' &&
              args?.[1] !== undefined &&
              isMethodReference(callee, sourceCode, OPENAPI_METHOD),
          )
          .flatMap(({ arguments: args }) => args?.[0] ?? [])
          .find(isInlineRouteObject);
        if (inlineRoute !== undefined) {
          context.report({ node: inlineRoute, messageId: 'inlineOpenapiRoute' });
        }
      },
    };
  },
});
