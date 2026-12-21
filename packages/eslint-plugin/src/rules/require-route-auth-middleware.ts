import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import {
  findObjectProperty,
  isTypeFile,
  normalizeFilename,
  readMemberPropertyName,
  readStaticString,
} from '../ast.ts';
import { createRule } from '../create-rule.ts';

const OPENAPI_MODULE = '@hono/zod-openapi';
const CREATE_ROUTE = 'createRoute';
const REQUIRE_ROLE = 'requireRole';
const PUBLIC_ROUTE = 'publicRoute';
const OPENAPI_METHOD = 'openapi';
const MAX_ALIAS_DEPTH = 5;

const API_SOURCE_PATTERN = /(?:^|\/)apps\/api\/src\/.+\.[cm]?ts$/;
const ADAPTER_ROUTES_PATTERN =
  /(?:^|\/)apps\/api\/src\/adapter\/presentation\/routes\/.+\.[cm]?ts$/;
const FEATURE_ROUTES_PATTERN = /(?:^|\/)apps\/api\/src\/features\/(?:.+\/)?routes\.[cm]?ts$/;
const TEST_OR_DECL_FILE_PATTERN = /\.(?:test|spec)\.[cm]?ts$|\.d\.[cm]?ts$/;
const QA_SEGMENT_PATTERN = /(?:^|\/)__qa\//;
const INDIRECT_CALL_METHODS: ReadonlySet<string> = new Set(['call', 'apply', 'bind']);

const isExcludedFile = (normalized: string): boolean =>
  isTypeFile(normalized) ||
  TEST_OR_DECL_FILE_PATTERN.test(normalized) ||
  QA_SEGMENT_PATTERN.test(normalized);

const isApiSourceFile = (filename: string): boolean => {
  const normalized = normalizeFilename(filename);
  return !isExcludedFile(normalized) && API_SOURCE_PATTERN.test(normalized);
};

const isTargetRouteFile = (filename: string): boolean => {
  const normalized = normalizeFilename(filename);
  return (
    !isExcludedFile(normalized) &&
    (ADAPTER_ROUTES_PATTERN.test(normalized) || FEATURE_ROUTES_PATTERN.test(normalized))
  );
};

const unwrapSatisfies = (node: TSESTree.Node | null | undefined): TSESTree.Node | null => {
  if (!node) {
    return null;
  }
  return node.type === AST_NODE_TYPES.TSSatisfiesExpression
    ? unwrapSatisfies(node.expression)
    : node;
};

const unwrapCalleeWrapper = (node: TSESTree.Node | null | undefined): TSESTree.Node | null => {
  if (!node) {
    return null;
  }
  if (
    node.type === AST_NODE_TYPES.TSSatisfiesExpression ||
    node.type === AST_NODE_TYPES.ChainExpression ||
    node.type === AST_NODE_TYPES.TSAsExpression ||
    node.type === AST_NODE_TYPES.TSNonNullExpression
  ) {
    return unwrapCalleeWrapper(node.expression);
  }
  return node;
};

const readImportedName = (specifier: TSESTree.ImportSpecifier): string =>
  specifier.imported.type === AST_NODE_TYPES.Identifier
    ? specifier.imported.name
    : specifier.imported.value;

const readPropertyKeyName = (property: TSESTree.Property): string | null => {
  if (!property.computed && property.key.type === AST_NODE_TYPES.Identifier) {
    return property.key.name;
  }
  return readStaticString(property.key);
};

const isPlainProperty = (property: TSESTree.Property): boolean =>
  property.kind === 'init' && !property.shorthand && !property.method && !property.computed;

const isValueImportDeclaration = (node: TSESTree.Node | null | undefined): boolean =>
  node?.type === AST_NODE_TYPES.ImportDeclaration && node.importKind !== 'type';

const isOpenApiCreateRouteSpecifier = (definition: TSESLint.Scope.Definition): boolean =>
  definition.node.type === AST_NODE_TYPES.ImportSpecifier &&
  definition.node.importKind !== 'type' &&
  isValueImportDeclaration(definition.parent) &&
  definition.parent?.type === AST_NODE_TYPES.ImportDeclaration &&
  definition.parent.source.value === OPENAPI_MODULE &&
  readImportedName(definition.node) === CREATE_ROUTE;

const isOpenApiNamespaceSpecifier = (definition: TSESLint.Scope.Definition): boolean =>
  definition.node.type === AST_NODE_TYPES.ImportNamespaceSpecifier &&
  isValueImportDeclaration(definition.parent) &&
  definition.parent?.type === AST_NODE_TYPES.ImportDeclaration &&
  definition.parent.source.value === OPENAPI_MODULE;

const readDestructuredKeyForIdentifier = (identifier: TSESTree.Node): string | null => {
  const parent = identifier.parent;
  if (!parent) {
    return null;
  }
  const propertyNode =
    parent.type === AST_NODE_TYPES.AssignmentPattern && parent.left === identifier
      ? parent.parent
      : parent;
  if (
    propertyNode?.type !== AST_NODE_TYPES.Property ||
    propertyNode.parent?.type !== AST_NODE_TYPES.ObjectPattern
  ) {
    return null;
  }
  const targetValue =
    propertyNode.value.type === AST_NODE_TYPES.AssignmentPattern
      ? propertyNode.value.left
      : propertyNode.value;
  return targetValue === identifier ? readPropertyKeyName(propertyNode) : null;
};

const isOpenApiNamespaceNode = (
  node: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
  depth = 0,
): boolean => {
  if (depth > MAX_ALIAS_DEPTH) {
    return false;
  }
  const target = unwrapCalleeWrapper(node);
  if (target?.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const variable = ASTUtils.findVariable(scope, target);
  if (!variable || variable.defs.length === 0) {
    return false;
  }
  if (variable.defs.some(isOpenApiNamespaceSpecifier)) {
    return true;
  }
  const [definition] = variable.defs;
  if (
    definition?.node.type === AST_NODE_TYPES.VariableDeclarator &&
    definition.node.id.type === AST_NODE_TYPES.Identifier &&
    definition.parent?.type === AST_NODE_TYPES.VariableDeclaration &&
    definition.parent.kind === 'const'
  ) {
    return isOpenApiNamespaceNode(definition.node.init, variable.scope, depth + 1);
  }
  return false;
};

const isOpenApiCreateRouteReference = (
  node: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
  depth = 0,
): boolean => {
  if (depth > MAX_ALIAS_DEPTH) {
    return false;
  }
  const target = unwrapCalleeWrapper(node);
  if (!target) {
    return false;
  }
  if (target.type === AST_NODE_TYPES.Identifier) {
    const variable = ASTUtils.findVariable(scope, target);
    if (!variable || variable.defs.length === 0) {
      return false;
    }
    if (variable.defs.some(isOpenApiCreateRouteSpecifier)) {
      return true;
    }
    const [definition] = variable.defs;
    if (
      definition?.node.type !== AST_NODE_TYPES.VariableDeclarator ||
      definition.parent?.type !== AST_NODE_TYPES.VariableDeclaration ||
      definition.parent.kind !== 'const' ||
      definition.node.init === null
    ) {
      return false;
    }
    if (definition.node.id.type === AST_NODE_TYPES.Identifier) {
      return isOpenApiCreateRouteReference(definition.node.init, variable.scope, depth + 1);
    }
    if (definition.node.id.type === AST_NODE_TYPES.ObjectPattern) {
      return (
        readDestructuredKeyForIdentifier(definition.name) === CREATE_ROUTE &&
        isOpenApiNamespaceNode(definition.node.init, variable.scope, depth + 1)
      );
    }
    return false;
  }
  if (
    target.type === AST_NODE_TYPES.MemberExpression &&
    readMemberPropertyName(target) === CREATE_ROUTE
  ) {
    return isOpenApiNamespaceNode(target.object, scope, depth + 1);
  }
  return false;
};

const isAllowedAuthGuardObject = (
  objectNode: TSESTree.Node,
  scope: TSESLint.Scope.Scope,
): boolean => {
  const target = unwrapCalleeWrapper(objectNode);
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
  const target = unwrapSatisfies(callee);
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
  (readStaticString(unwrapSatisfies(node))?.trim().length ?? 0) > 0;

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

const isValidFirstMiddlewareCall = (
  element: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
): boolean => {
  const target = unwrapSatisfies(element);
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

const isPublicRouteReference = (
  node: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
): boolean => {
  const target = unwrapCalleeWrapper(node);
  if (!target) {
    return false;
  }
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

const isInlineRouteObject = (
  node: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
  depth = 0,
): boolean => {
  if (depth > MAX_ALIAS_DEPTH) {
    return false;
  }
  const target = unwrapCalleeWrapper(node);
  if (!target) {
    return false;
  }
  if (target.type === AST_NODE_TYPES.ObjectExpression) {
    return true;
  }
  if (target.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const variable = ASTUtils.findVariable(scope, target);
  const [definition] = variable?.defs ?? [];
  if (
    !variable ||
    definition?.node.type !== AST_NODE_TYPES.VariableDeclarator ||
    definition.node.id.type !== AST_NODE_TYPES.Identifier ||
    definition.parent?.type !== AST_NODE_TYPES.VariableDeclaration ||
    definition.parent.kind !== 'const'
  ) {
    return false;
  }
  return isInlineRouteObject(definition.node.init, variable.scope, depth + 1);
};

const isOpenApiRegistration = (call: TSESTree.CallExpression): boolean => {
  const callee = unwrapCalleeWrapper(call.callee);
  return (
    callee?.type === AST_NODE_TYPES.MemberExpression &&
    readMemberPropertyName(callee) === OPENAPI_METHOD &&
    call.arguments.length >= 2
  );
};

const isIndirectCreateRouteInvocation = (
  callee: TSESTree.Node,
  scope: TSESLint.Scope.Scope,
): boolean => {
  const target = unwrapCalleeWrapper(callee);
  if (target?.type !== AST_NODE_TYPES.MemberExpression) {
    return false;
  }
  const methodName = readMemberPropertyName(target);
  return (
    methodName !== null &&
    INDIRECT_CALL_METHODS.has(methodName) &&
    isOpenApiCreateRouteReference(target.object, scope)
  );
};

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
        'createRoute には認可漏れ（fail-open）を防ぐため、middleware 配列リテラルの先頭要素として middleware: [requireRole([...])] または middleware: [publicRoute()] を明示的に指定してください。',
      aliasedPublicRoute:
        'publicRoute を変数へ代入・分割代入すると API ルートの公開設定を静的に追跡できなくなるため禁止です。import した publicRoute を middleware: [publicRoute()] として直接呼び出してください。',
      inlineOpenapiRoute:
        'app.openapi にルート設定オブジェクトを直接渡すと認可指定（requireRole / publicRoute）の検査を迂回できるため禁止です。createRoute({ ..., middleware: [requireRole([...])] }) で定義したルートを渡してください。',
    },
  },
  defaultOptions: [],
  create(context) {
    if (!isApiSourceFile(context.filename)) {
      return {};
    }
    const inRouteFile = isTargetRouteFile(context.filename);

    const checkCreateRoute = (call: TSESTree.CallExpression, scope: TSESLint.Scope.Scope): void => {
      const routeObject = unwrapSatisfies(call.arguments[0]);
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
      const middlewareArray = unwrapSatisfies(middlewareProperty.value);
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
        const scope = context.sourceCode.getScope(node);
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
        const scope = context.sourceCode.getScope(node);
        if (isOpenApiCreateRouteReference(node.callee, scope)) {
          checkCreateRoute(node, scope);
          return;
        }
        if (isIndirectCreateRouteInvocation(node.callee, scope)) {
          context.report({ node, messageId: 'missingAuthMiddleware' });
          return;
        }
        const [routeArgument] = node.arguments;
        if (
          inRouteFile &&
          isOpenApiRegistration(node) &&
          isInlineRouteObject(routeArgument, scope)
        ) {
          context.report({ node: routeArgument ?? node, messageId: 'inlineOpenapiRoute' });
        }
      },
    };
  },
});
