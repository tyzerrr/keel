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
const CREATE_ROUTE = 'createRoute';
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

const ROUTE_EXAMPLE =
  "createRoute({ method: 'get', path: '/api/invoices', middleware: [requireRole(['admin'])], responses: { ... } })";

const TRACE_OPTIONS: TraceOptions = { mutable: true };

const unwrapCheckedExpression = (node: TSESTree.Node | null | undefined): TSESTree.Node | null =>
  unwrapExpression(node, { wrappers: 'checked' });

const readUnwrappedStaticString = (node: TSESTree.Node | null | undefined): string | null =>
  readStaticString(unwrapCheckedExpression(node));

const isNonEmptyStaticString = (node: TSESTree.Node | null | undefined): boolean =>
  (readUnwrappedStaticString(node)?.trim().length ?? 0) > 0;

const isOpenApiModule = (source: string): boolean => source === OPENAPI_MODULE;

const findDefinitionNode = (
  identifier: TSESTree.Identifier,
  sourceCode: Readonly<TSESLint.SourceCode>,
): TSESTree.Node | undefined =>
  ASTUtils.findVariable(sourceCode.getScope(identifier), identifier)?.defs[0]?.node;

const isForeignImportBinding = (
  node: TSESTree.Node | null,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  if (node?.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const declaration = findDefinitionNode(node, sourceCode)?.parent;
  return (
    declaration?.type === AST_NODE_TYPES.ImportDeclaration &&
    !isOpenApiModule(declaration.source.value)
  );
};

const isImportedCreateRoute = (
  identifier: TSESTree.Identifier,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  const definitionNode = findDefinitionNode(identifier, sourceCode);
  return definitionNode === undefined
    ? identifier.name === CREATE_ROUTE
    : definitionNode.type === AST_NODE_TYPES.ImportSpecifier &&
        isModuleExportReference(identifier, sourceCode, isOpenApiModule, CREATE_ROUTE);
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
      aliasedRequireRole:
        "requireRole を変数へ代入・分割代入したり、別の値や bind / call / apply を介して呼び出したりすると keel featuremap がロールを追跡できなくなるため禁止です。import した requireRole を直接呼び出してください。例: requireRole(['admin', 'accounting'])",
      requireRoleInOpenapi: `requireRole は app.openapi(...) の引数に渡さず、createRoute の middleware に記述してください。例: ${ROUTE_EXAMPLE}`,
      aliasedReference: `{{name}} を変数へ代入・分割代入したり、別の値や bind / call / apply を介して呼び出したりすると keel featuremap が API ルートとロールを追跡できなくなるため禁止です。import した {{name}} を直接呼び出してください。例: ${ROUTE_EXAMPLE}`,
    },
  },
  create(context) {
    const { sourceCode } = context;

    const checkCreateRoute = (call: TSESTree.CallExpression): void => {
      const routeObject = unwrapCheckedExpression(call.arguments[0]);
      if (routeObject?.type !== AST_NODE_TYPES.ObjectExpression) {
        context.report({ node: call, messageId: 'invalidRouteConfig' });
        return;
      }
      if (hasDynamicRouteMember(routeObject)) {
        context.report({ node: routeObject, messageId: 'dynamicRouteConfig' });
        return;
      }
      const methodProperty = findObjectProperty(routeObject, 'method');
      if (!isStaticMethod(methodProperty)) {
        context.report({ node: methodProperty ?? routeObject, messageId: 'invalidMethod' });
      }
      const pathProperty = findObjectProperty(routeObject, 'path');
      if (!isStaticPath(pathProperty)) {
        context.report({ node: pathProperty ?? routeObject, messageId: 'invalidPath' });
      }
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

    const reportAlias = (node: TSESTree.Node, name: string): void => {
      if (name === REQUIRE_ROLE) {
        context.report({ node, messageId: 'aliasedRequireRole' });
        return;
      }
      context.report({ node, messageId: 'aliasedReference', data: { name } });
    };

    const checkCreateRouteReference = (reference: TSESTree.Node): void => {
      if (isReferenceOnlyPosition(reference)) {
        return;
      }
      const call = findDirectCall(reference, CREATE_ROUTE);
      if (call === null) {
        reportAlias(reference, CREATE_ROUTE);
        return;
      }
      checkCreateRoute(call);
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
          if (isImportedCreateRoute(identifier, sourceCode)) {
            checkCreateRouteReference(identifier);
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
          name === CREATE_ROUTE &&
          isModuleExportReference(node, sourceCode, isOpenApiModule, CREATE_ROUTE)
        ) {
          checkCreateRouteReference(node);
        }
      },
      'ObjectPattern > Property'(property: TSESTree.Property) {
        const keyName = readResolvedPropertyKeyName(property, sourceCode);
        if (keyName !== CREATE_ROUTE && keyName !== REQUIRE_ROLE) {
          return;
        }
        const source = findPatternSource(property);
        if (
          source === null ||
          (keyName === CREATE_ROUTE &&
            isForeignImportBinding(unwrapCheckedExpression(source), sourceCode))
        ) {
          return;
        }
        reportAlias(property, keyName);
      },
    };
  },
});
