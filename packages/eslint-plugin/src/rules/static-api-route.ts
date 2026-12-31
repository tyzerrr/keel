import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import {
  findObjectProperty,
  readImportedName,
  readMemberPropertyName,
  readPropertyKeyName,
  readStaticString,
} from '../ast.ts';
import { createRule } from '../create-rule.ts';
import { unwrapExpression } from '../expression.ts';
import {
  isMethodReference,
  isModuleExportReference,
  listPossibleInvocations,
  readResolvedMemberName,
  readResolvedPropertyKeyName,
} from '../origin.ts';
import type { TraceOptions } from '../origin.type.ts';

const OPENAPI_MODULE = '@hono/zod-openapi';
const KEEL_HTTP_MODULE = '@keel/runtime/http';
const CREATE_ROUTE = 'createRoute';
const KEEL_PUBLIC_ROUTE = 'keelPublicRoute';
const REQUIRE_ROLE = 'requireRole';
const OPENAPI_METHOD = 'openapi';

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

const ROUTE_EXAMPLE = "keelRoute({ method: 'get', path: '/api/invoices', access: ['admin'], ... })";

const TRACE_OPTIONS: TraceOptions = { mutable: true };

const unwrapCheckedExpression = (node: TSESTree.Node | null | undefined): TSESTree.Node | null =>
  unwrapExpression(node, { wrappers: 'checked' });

const readUnwrappedStaticString = (node: TSESTree.Node | null | undefined): string | null =>
  readStaticString(unwrapCheckedExpression(node));

const isNonEmptyStaticString = (node: TSESTree.Node | null | undefined): boolean =>
  (readUnwrappedStaticString(node)?.trim().length ?? 0) > 0;

const ROUTE_FACTORY_MODULES: ReadonlyMap<string, string> = new Map([
  [CREATE_ROUTE, OPENAPI_MODULE],
  [KEEL_PUBLIC_ROUTE, KEEL_HTTP_MODULE],
  ['keelRoute', KEEL_HTTP_MODULE],
  ['keelMutationRoute', KEEL_HTTP_MODULE],
]);

const isRouteFactoryExport = (
  node: TSESTree.Node,
  factoryName: string,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean =>
  isModuleExportReference(
    node,
    sourceCode,
    (source) => source === ROUTE_FACTORY_MODULES.get(factoryName),
    factoryName,
  );

const findDefinitionNode = (
  identifier: TSESTree.Identifier,
  sourceCode: Readonly<TSESLint.SourceCode>,
): TSESTree.Node | undefined =>
  ASTUtils.findVariable(sourceCode.getScope(identifier), identifier)?.defs[0]?.node;

const isForeignImportBinding = (
  node: TSESTree.Node | null,
  factoryName: string,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  if (node?.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const declaration = findDefinitionNode(node, sourceCode)?.parent;
  return (
    declaration?.type === AST_NODE_TYPES.ImportDeclaration &&
    declaration.source.value !== ROUTE_FACTORY_MODULES.get(factoryName)
  );
};

const readRouteFactoryName = (
  identifier: TSESTree.Identifier,
  sourceCode: Readonly<TSESLint.SourceCode>,
): string | null => {
  const definitionNode = findDefinitionNode(identifier, sourceCode);
  if (definitionNode === undefined) {
    return ROUTE_FACTORY_MODULES.has(identifier.name) ? identifier.name : null;
  }
  if (definitionNode.type !== AST_NODE_TYPES.ImportSpecifier) {
    return null;
  }
  const importedName = readImportedName(definitionNode);
  return ROUTE_FACTORY_MODULES.has(importedName) &&
    isRouteFactoryExport(identifier, importedName, sourceCode)
    ? importedName
    : null;
};

const isRequireRoleIdentifier = (
  identifier: TSESTree.Identifier,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  const definitionNode = findDefinitionNode(identifier, sourceCode);
  return definitionNode?.type === AST_NODE_TYPES.ImportSpecifier
    ? readImportedName(definitionNode) === REQUIRE_ROLE
    : identifier.name === REQUIRE_ROLE;
};

const isAssignmentTarget = (node: TSESTree.Node): boolean =>
  node.parent?.type === AST_NODE_TYPES.AssignmentExpression && node.parent.left === node;

const isSameNameProperty = (node: TSESTree.Node, name: string): boolean =>
  node.parent?.type === AST_NODE_TYPES.Property &&
  node.parent.parent.type === AST_NODE_TYPES.ObjectExpression &&
  node.parent.value === node &&
  readPropertyKeyName(node.parent) === name;

const findPatternSource = (pattern: TSESTree.Node): TSESTree.Node | null => {
  const { parent } = pattern;
  switch (parent?.type) {
    case AST_NODE_TYPES.VariableDeclarator:
      return parent.init;
    case AST_NODE_TYPES.AssignmentExpression:
      return parent.left === pattern ? parent.right : null;
    case AST_NODE_TYPES.Property:
    case AST_NODE_TYPES.ObjectPattern:
    case AST_NODE_TYPES.ArrayPattern:
      return findPatternSource(parent);
    case AST_NODE_TYPES.AssignmentPattern:
      return parent.left === pattern ? findPatternSource(parent) : null;
    default:
      return null;
  }
};

const isReferenceOnlyPosition = (node: TSESTree.Node): boolean =>
  node.parent?.type === AST_NODE_TYPES.ExportSpecifier ||
  node.parent?.type === AST_NODE_TYPES.TSTypeQuery ||
  node.parent?.type === AST_NODE_TYPES.TSQualifiedName;

const findDirectCall = (reference: TSESTree.Node, name: string): TSESTree.CallExpression | null => {
  const { parent } = reference;
  const isStaticReference =
    reference.type !== AST_NODE_TYPES.MemberExpression ||
    readMemberPropertyName(reference) === name;
  return isStaticReference &&
    parent?.type === AST_NODE_TYPES.CallExpression &&
    parent.callee === reference
    ? parent
    : null;
};

const isPlainProperty = (property: TSESTree.Property): boolean =>
  property.kind === 'init' && !property.shorthand && !property.method;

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

const isPlainRolesProperty = (property: TSESTree.Property | undefined): boolean =>
  property !== undefined && isPlainProperty(property) && isStaticRolesArray(property.value);

const isInsideOpenApiHandlerArguments = (
  call: TSESTree.CallExpression,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  const ancestors = sourceCode.getAncestors(call);
  const enclosing: ReadonlySet<TSESTree.Node> = new Set([call, ...ancestors]);
  return ancestors
    .filter((ancestor) => ancestor.type === AST_NODE_TYPES.CallExpression)
    .flatMap((ancestor) => listPossibleInvocations(ancestor, sourceCode, TRACE_OPTIONS))
    .some(
      ({ callee, arguments: args }) =>
        args !== null &&
        args.slice(1).some((argument) => enclosing.has(argument)) &&
        readUnwrappedStaticString(args[0]) === null &&
        isMethodReference(callee, sourceCode, OPENAPI_METHOD),
    );
};

export const staticApiRouteRule = createRule({
  name: 'static-api-route',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require createRoute / keelRoute definitions and requireRole calls to be statically analyzable by keel featuremap',
    },
    schema: [],
    messages: {
      invalidRouteConfig:
        "{{name}} の第 1 引数は keel featuremap が静的に解析できるよう、変数や関数呼び出しを介さずオブジェクトリテラルを直接渡してください。例: {{name}}({ method: 'get', path: '/api/invoices', ... })",
      dynamicRouteConfig:
        "{{name}} の設定オブジェクトではスプレッド構文 (...base) や計算プロパティ名 ([key] / ['method']) を使わず、通常のキーで書いてください。例: {{name}}({ method: 'get', path: '/api/invoices', ... })",
      invalidMethod:
        "{{name}} の method は HTTP メソッド ('get' / 'post' / 'put' / 'patch' / 'delete' / 'options' / 'head' / 'trace') の文字列リテラルを通常のプロパティとして直接指定してください。例: {{name}}({ method: 'get', path: '/api/invoices', ... })",
      invalidPath:
        "{{name}} の path は空でない文字列リテラルを通常のプロパティとして直接指定してください。例: {{name}}({ method: 'get', path: '/api/invoices', ... })",
      invalidAccess:
        "{{name}} の access は空でない文字列リテラルの配列リテラルを通常のプロパティとして直接指定してください (定数参照・スプレッド・空配列・省略記法は不可)。例: {{name}}({ method: 'get', path: '/api/invoices', access: ['admin'], ... })",
      invalidMiddleware: `createRoute と middleware の配列で組むルートは使えません。@keel/runtime/http の keelPublicRoute / keelRoute / keelMutationRoute で定義し直し、createKeelApp の routes に渡してください。keel featuremap が静的に読めるよう、method / path / access をオブジェクトリテラルで直接指定します。例: ${ROUTE_EXAMPLE}`,
      invalidMiddlewareItem: `createRoute の middleware 配列で組むルートは使えません。@keel/runtime/http の keelPublicRoute / keelRoute / keelMutationRoute で定義し直し、createKeelApp の routes に渡してください。認可は middleware ではなく access に静的な文字列リテラル配列で指定します。例: ${ROUTE_EXAMPLE}`,
      invalidRoles: `旧形式のロール認可ミドルウェアは使えません。@keel/runtime/http の keelRoute / keelMutationRoute で定義し直し、createKeelApp の routes に渡してください。許可ロールは access に空でない文字列リテラル配列で直接指定します。例: ${ROUTE_EXAMPLE}`,
      aliasedRequireRole: `旧形式のロール認可ミドルウェアは使えません。@keel/runtime/http の keelRoute / keelMutationRoute で定義し直し、createKeelApp の routes に渡してください。許可ロールは access に静的な文字列リテラル配列で直接指定します。例: ${ROUTE_EXAMPLE}`,
      requireRoleInOpenapi: `app.openapi の引数に旧形式のロール認可ミドルウェアを渡す書き方は使えません。@keel/runtime/http の keelRoute / keelMutationRoute で定義し直し、createKeelApp の routes に渡してください。許可ロールは access に静的な文字列リテラル配列で直接指定します。例: ${ROUTE_EXAMPLE}`,
      aliasedReference:
        "{{name}} を変数へ代入・分割代入したり、別の値や bind / call / apply を介して呼び出したりすると keel featuremap が API ルートとロールを追跡できなくなるため禁止です。import した {{name}} を直接呼び出してください。例: {{name}}({ method: 'get', path: '/api/invoices', ... })",
    },
  },
  create(context) {
    const { sourceCode } = context;

    const checkMiddleware = (routeObject: TSESTree.ObjectExpression): void => {
      const middlewareProperty = findObjectProperty(routeObject, 'middleware');
      if (!middlewareProperty) {
        return;
      }
      const middleware = unwrapCheckedExpression(middlewareProperty.value);
      if (
        !isPlainProperty(middlewareProperty) ||
        middleware?.type !== AST_NODE_TYPES.ArrayExpression
      ) {
        context.report({ node: middlewareProperty, messageId: 'invalidMiddleware' });
        return;
      }
      middleware.elements.forEach((element) => {
        if (unwrapCheckedExpression(element)?.type !== AST_NODE_TYPES.CallExpression) {
          context.report({ node: element ?? middleware, messageId: 'invalidMiddlewareItem' });
        }
      });
    };

    const checkRoute = (call: TSESTree.CallExpression, name: string): void => {
      const data = { name };
      const routeObject = unwrapCheckedExpression(call.arguments[0]);
      if (routeObject?.type !== AST_NODE_TYPES.ObjectExpression) {
        context.report({ node: call, messageId: 'invalidRouteConfig', data });
        return;
      }
      if (hasDynamicRouteMember(routeObject)) {
        context.report({ node: routeObject, messageId: 'dynamicRouteConfig', data });
        return;
      }
      const methodProperty = findObjectProperty(routeObject, 'method');
      if (!isStaticMethod(methodProperty)) {
        context.report({ node: methodProperty ?? routeObject, messageId: 'invalidMethod', data });
      }
      const pathProperty = findObjectProperty(routeObject, 'path');
      if (!isStaticPath(pathProperty)) {
        context.report({ node: pathProperty ?? routeObject, messageId: 'invalidPath', data });
      }
      if (name === CREATE_ROUTE) {
        checkMiddleware(routeObject);
        return;
      }
      const accessProperty = findObjectProperty(routeObject, 'access');
      if (name !== KEEL_PUBLIC_ROUTE && !isPlainRolesProperty(accessProperty)) {
        context.report({ node: accessProperty ?? routeObject, messageId: 'invalidAccess', data });
      }
    };

    const reportAlias = (node: TSESTree.Node, name: string): void => {
      if (name === REQUIRE_ROLE) {
        context.report({ node, messageId: 'aliasedRequireRole' });
        return;
      }
      context.report({ node, messageId: 'aliasedReference', data: { name } });
    };

    const checkRouteReference = (reference: TSESTree.Node, name: string): void => {
      if (isReferenceOnlyPosition(reference)) {
        return;
      }
      const call = findDirectCall(reference, name);
      if (call === null) {
        reportAlias(reference, name);
        return;
      }
      checkRoute(call, name);
    };

    const checkRequireRoleReference = (reference: TSESTree.Node): void => {
      if (
        isReferenceOnlyPosition(reference) ||
        isAssignmentTarget(reference) ||
        isSameNameProperty(reference, REQUIRE_ROLE)
      ) {
        return;
      }
      const call = findDirectCall(reference, REQUIRE_ROLE);
      if (call === null) {
        reportAlias(reference, REQUIRE_ROLE);
        return;
      }
      if (!isStaticRolesArray(call.arguments[0])) {
        context.report({ node: call, messageId: 'invalidRoles' });
      }
      if (isInsideOpenApiHandlerArguments(call, sourceCode)) {
        context.report({ node: call, messageId: 'requireRoleInOpenapi' });
      }
    };

    return {
      Program() {
        const references =
          sourceCode.scopeManager?.scopes.flatMap((scope) => scope.references) ?? [];
        for (const reference of references) {
          const { identifier } = reference;
          if (identifier.type !== AST_NODE_TYPES.Identifier) {
            continue;
          }
          const name = readRouteFactoryName(identifier, sourceCode);
          if (name !== null) {
            checkRouteReference(identifier, name);
          } else if (reference.isRead() && isRequireRoleIdentifier(identifier, sourceCode)) {
            checkRequireRoleReference(identifier);
          }
        }
      },
      MemberExpression(node) {
        const name = readResolvedMemberName(node, sourceCode);
        if (name === REQUIRE_ROLE) {
          checkRequireRoleReference(node);
        } else if (
          name !== null &&
          ROUTE_FACTORY_MODULES.has(name) &&
          isRouteFactoryExport(node, name, sourceCode)
        ) {
          checkRouteReference(node, name);
        }
      },
      'ObjectPattern > Property'(property: TSESTree.Property) {
        const keyName = readResolvedPropertyKeyName(property, sourceCode);
        if (keyName === null || (keyName !== REQUIRE_ROLE && !ROUTE_FACTORY_MODULES.has(keyName))) {
          return;
        }
        const source = findPatternSource(property);
        if (
          source === null ||
          (keyName !== REQUIRE_ROLE &&
            isForeignImportBinding(unwrapCheckedExpression(source), keyName, sourceCode))
        ) {
          return;
        }
        reportAlias(property, keyName);
      },
    };
  },
});
