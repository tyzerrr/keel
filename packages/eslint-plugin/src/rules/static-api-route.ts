import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { readMemberPropertyName, readStaticString } from '../ast.js';
import { createRule } from '../create-rule.js';

const OPENAPI_MODULE = '@hono/zod-openapi';
const CREATE_ROUTE = 'createRoute';
const REQUIRE_ROLE = 'requireRole';
const OPENAPI_METHOD = 'openapi';

const TRACKED_NAMES: ReadonlySet<string> = new Set([CREATE_ROUTE, REQUIRE_ROLE]);

const HTTP_METHODS: ReadonlySet<string> = new Set([
  'get',
  'post',
  'put',
  'patch',
  'delete',
  'options',
  'head',
  'trace',
]);

const ROUTE_EXAMPLE =
  "createRoute({ method: 'get', path: '/api/invoices', middleware: [requireRole(['admin'])], responses: { ... } })";

const unwrapSatisfies = (node: TSESTree.Node | null | undefined): TSESTree.Node | null => {
  if (!node) {
    return null;
  }
  return node.type === AST_NODE_TYPES.TSSatisfiesExpression
    ? unwrapSatisfies(node.expression)
    : node;
};

const readUnwrappedStaticString = (node: TSESTree.Node | null | undefined): string | null =>
  readStaticString(unwrapSatisfies(node));

const isNonEmptyStaticString = (node: TSESTree.Node | null | undefined): boolean =>
  (readUnwrappedStaticString(node)?.trim().length ?? 0) > 0;

const readImportedName = (specifier: TSESTree.ImportSpecifier): string =>
  specifier.imported.type === AST_NODE_TYPES.Identifier
    ? specifier.imported.name
    : specifier.imported.value;

const findDefinitionNode = (
  identifier: TSESTree.Identifier,
  scope: TSESLint.Scope.Scope,
): TSESTree.Node | undefined => ASTUtils.findVariable(scope, identifier)?.defs[0]?.node;

const isOpenApiImport = (node: TSESTree.Node | undefined): boolean =>
  (node?.type === AST_NODE_TYPES.ImportSpecifier ||
    node?.type === AST_NODE_TYPES.ImportNamespaceSpecifier) &&
  node.parent.source?.value === OPENAPI_MODULE;

const isForeignImportBinding = (
  node: TSESTree.Node | null,
  scope: TSESLint.Scope.Scope,
): boolean => {
  if (node?.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const definitionNode = findDefinitionNode(node, scope);
  return (
    (definitionNode?.type === AST_NODE_TYPES.ImportSpecifier ||
      definitionNode?.type === AST_NODE_TYPES.ImportNamespaceSpecifier ||
      definitionNode?.type === AST_NODE_TYPES.ImportDefaultSpecifier) &&
    definitionNode.parent.source?.value !== OPENAPI_MODULE
  );
};

const isCreateRouteReference = (
  node: TSESTree.Node | null,
  scope: TSESLint.Scope.Scope,
): boolean => {
  if (node?.type === AST_NODE_TYPES.Identifier) {
    const definitionNode = findDefinitionNode(node, scope);
    if (!definitionNode) {
      return node.name === CREATE_ROUTE;
    }
    return (
      definitionNode.type === AST_NODE_TYPES.ImportSpecifier &&
      isOpenApiImport(definitionNode) &&
      readImportedName(definitionNode) === CREATE_ROUTE
    );
  }
  if (
    node?.type === AST_NODE_TYPES.MemberExpression &&
    node.object.type === AST_NODE_TYPES.Identifier &&
    readMemberPropertyName(node) === CREATE_ROUTE
  ) {
    const definitionNode = findDefinitionNode(node.object, scope);
    return (
      definitionNode?.type === AST_NODE_TYPES.ImportNamespaceSpecifier &&
      isOpenApiImport(definitionNode)
    );
  }
  return false;
};

const isRequireRoleReference = (
  node: TSESTree.Node | null,
  scope: TSESLint.Scope.Scope,
): boolean => {
  if (node?.type === AST_NODE_TYPES.Identifier) {
    const definitionNode = findDefinitionNode(node, scope);
    const resolvedName =
      definitionNode?.type === AST_NODE_TYPES.ImportSpecifier
        ? readImportedName(definitionNode)
        : node.name;
    return resolvedName === REQUIRE_ROLE;
  }
  return (
    node?.type === AST_NODE_TYPES.MemberExpression && readMemberPropertyName(node) === REQUIRE_ROLE
  );
};

const readPropertyKeyName = (property: TSESTree.Property): string | null => {
  if (!property.computed && property.key.type === AST_NODE_TYPES.Identifier) {
    return property.key.name;
  }
  return readStaticString(property.key);
};

const isPlainProperty = (property: TSESTree.Property): boolean =>
  property.kind === 'init' && !property.shorthand && !property.method;

const findRouteProperty = (
  routeObject: TSESTree.ObjectExpression,
  keyName: string,
): TSESTree.Property | undefined =>
  routeObject.properties.flatMap((property) =>
    property.type === AST_NODE_TYPES.Property && readPropertyKeyName(property) === keyName
      ? [property]
      : [],
  )[0];

const hasDynamicRouteMember = (routeObject: TSESTree.ObjectExpression): boolean =>
  routeObject.properties.some(
    (property) => property.type === AST_NODE_TYPES.SpreadElement || property.computed,
  );

const isStaticMethod = (property: TSESTree.Property | undefined): boolean => {
  if (!property || !isPlainProperty(property)) {
    return false;
  }
  return HTTP_METHODS.has(readUnwrappedStaticString(property.value)?.toLowerCase() ?? '');
};

const isStaticPath = (property: TSESTree.Property | undefined): boolean =>
  property !== undefined && isPlainProperty(property) && isNonEmptyStaticString(property.value);

const isStaticRolesArray = (node: TSESTree.Node | null | undefined): boolean => {
  const array = unwrapSatisfies(node);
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

const isOpenApiRegistration = (call: TSESTree.CallExpression): boolean =>
  call.callee.type === AST_NODE_TYPES.MemberExpression &&
  readMemberPropertyName(call.callee) === OPENAPI_METHOD &&
  call.arguments.length >= 2 &&
  readUnwrappedStaticString(call.arguments[0]) === null;

const isOpenApiHandlerArgument = (child: TSESTree.Node, parent: TSESTree.Node): boolean =>
  parent.type === AST_NODE_TYPES.CallExpression &&
  isOpenApiRegistration(parent) &&
  parent.arguments.some((argument, index) => index > 0 && argument === child);

const isInsideOpenApiHandlerArguments = (
  child: TSESTree.Node,
  parent: TSESTree.Node | undefined,
): boolean => {
  if (!parent) {
    return false;
  }
  return (
    isOpenApiHandlerArgument(child, parent) ||
    isInsideOpenApiHandlerArguments(parent, parent.parent)
  );
};

export const staticApiRouteRule = createRule({
  name: 'static-api-route',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require @hono/zod-openapi createRoute definitions and requireRole calls to be statically analyzable by keel featuremap',
    },
    schema: [],
    messages: {
      invalidRouteConfig: `createRoute の第 1 引数は keel featuremap が静的に解析できるよう、変数や関数呼び出しを介さずオブジェクトリテラルを直接渡してください。例: ${ROUTE_EXAMPLE}`,
      dynamicRouteConfig: `createRoute の設定オブジェクトではスプレッド構文 (...base) や計算プロパティ名 ([key] / ['method']) を使わず、通常のキーで書いてください。例: ${ROUTE_EXAMPLE}`,
      invalidMethod: `createRoute の method は HTTP メソッド ('get' / 'post' / 'put' / 'patch' / 'delete' / 'options' / 'head' / 'trace') の文字列リテラルを通常のプロパティとして直接指定してください。例: ${ROUTE_EXAMPLE}`,
      invalidPath: `createRoute の path は空でない文字列リテラルを通常のプロパティとして直接指定してください。例: ${ROUTE_EXAMPLE}`,
      invalidMiddleware: `createRoute の middleware は通常のプロパティ (省略記法・メソッド・アクセサ不可) として配列リテラルで指定してください。例: ${ROUTE_EXAMPLE}`,
      invalidMiddlewareItem: `middleware 配列の要素には変数参照・スプレッド・空要素を使わず、ミドルウェアの関数呼び出しを直接記述してください。例: ${ROUTE_EXAMPLE}`,
      invalidRoles:
        "requireRole の引数は空でない文字列リテラルの配列リテラルで直接指定してください (定数参照・スプレッド・空配列・単独の文字列は不可)。例: requireRole(['admin', 'accounting'])",
      requireRoleInOpenapi: `requireRole は app.openapi(...) の引数に渡さず、createRoute の middleware に記述してください。例: ${ROUTE_EXAMPLE}`,
      aliasedReference: `{{name}} を変数へ代入・分割代入すると keel featuremap が API ルートとロールを追跡できなくなるため禁止です。import した {{name}} を直接呼び出してください。例: ${ROUTE_EXAMPLE}`,
    },
  },
  create(context) {
    const checkCreateRoute = (call: TSESTree.CallExpression): void => {
      const routeObject = unwrapSatisfies(call.arguments[0]);
      if (routeObject?.type !== AST_NODE_TYPES.ObjectExpression) {
        context.report({ node: call, messageId: 'invalidRouteConfig' });
        return;
      }
      if (hasDynamicRouteMember(routeObject)) {
        context.report({ node: routeObject, messageId: 'dynamicRouteConfig' });
        return;
      }
      const methodProperty = findRouteProperty(routeObject, 'method');
      if (!isStaticMethod(methodProperty)) {
        context.report({ node: methodProperty ?? routeObject, messageId: 'invalidMethod' });
      }
      const pathProperty = findRouteProperty(routeObject, 'path');
      if (!isStaticPath(pathProperty)) {
        context.report({ node: pathProperty ?? routeObject, messageId: 'invalidPath' });
      }
      const middlewareProperty = findRouteProperty(routeObject, 'middleware');
      if (!middlewareProperty) {
        return;
      }
      const middleware = unwrapSatisfies(middlewareProperty.value);
      if (
        !isPlainProperty(middlewareProperty) ||
        middleware?.type !== AST_NODE_TYPES.ArrayExpression
      ) {
        context.report({ node: middlewareProperty, messageId: 'invalidMiddleware' });
        return;
      }
      middleware.elements.forEach((element) => {
        if (unwrapSatisfies(element)?.type !== AST_NODE_TYPES.CallExpression) {
          context.report({ node: element ?? middleware, messageId: 'invalidMiddlewareItem' });
        }
      });
    };

    const checkRequireRole = (call: TSESTree.CallExpression): void => {
      if (!isStaticRolesArray(call.arguments[0])) {
        context.report({ node: call, messageId: 'invalidRoles' });
      }
      if (isInsideOpenApiHandlerArguments(call, call.parent)) {
        context.report({ node: call, messageId: 'requireRoleInOpenapi' });
      }
    };

    return {
      VariableDeclarator(node) {
        const scope = context.sourceCode.getScope(node);
        if (node.id.type === AST_NODE_TYPES.Identifier) {
          const init = unwrapSatisfies(node.init);
          if (isCreateRouteReference(init, scope)) {
            context.report({ node, messageId: 'aliasedReference', data: { name: CREATE_ROUTE } });
          } else if (isRequireRoleReference(init, scope)) {
            context.report({ node, messageId: 'aliasedReference', data: { name: REQUIRE_ROLE } });
          }
          return;
        }
        if (node.id.type !== AST_NODE_TYPES.ObjectPattern) {
          return;
        }
        const isForeignSource = isForeignImportBinding(unwrapSatisfies(node.init), scope);
        node.id.properties.forEach((property) => {
          const keyName =
            property.type === AST_NODE_TYPES.Property ? readPropertyKeyName(property) : null;
          if (keyName === CREATE_ROUTE && isForeignSource) {
            return;
          }
          if (keyName !== null && TRACKED_NAMES.has(keyName)) {
            context.report({
              node: property,
              messageId: 'aliasedReference',
              data: { name: keyName },
            });
          }
        });
      },
      CallExpression(node) {
        const scope = context.sourceCode.getScope(node);
        if (isCreateRouteReference(node.callee, scope)) {
          checkCreateRoute(node);
          return;
        }
        if (isRequireRoleReference(node.callee, scope)) {
          checkRequireRole(node);
        }
      },
    };
  },
});
