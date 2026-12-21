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
const REQUIRE_IDEMPOTENCY = 'requireIdempotency';
const KEEL_HTTP_MODULES: ReadonlySet<string> = new Set(['@keel/runtime/http', '@keel/runtime']);
const WRITE_METHODS: ReadonlySet<string> = new Set(['post', 'put', 'patch', 'delete']);
const INDIRECT_CALL_METHODS: ReadonlySet<string> = new Set(['call', 'apply', 'bind']);
const MAX_ALIAS_DEPTH = 5;

const API_SOURCE_PATTERN = /(?:^|\/)apps\/api\/src\/.+\.[cm]?[jt]sx?$/;
const TEST_OR_DECL_FILE_PATTERN = /\.(?:test|spec)\.[cm]?[jt]sx?$|\.d\.[cm]?ts$/;
const QA_SEGMENT_PATTERN = /(?:^|\/)__qa\//;

const isTargetApiFile = (filename: string): boolean => {
  const normalized = normalizeFilename(filename);
  return (
    !isTypeFile(normalized) &&
    !TEST_OR_DECL_FILE_PATTERN.test(normalized) &&
    !QA_SEGMENT_PATTERN.test(normalized) &&
    API_SOURCE_PATTERN.test(normalized)
  );
};

const unwrapExpression = (node: TSESTree.Node | null | undefined): TSESTree.Node | null => {
  if (!node) {
    return null;
  }
  if (
    node.type === AST_NODE_TYPES.TSSatisfiesExpression ||
    node.type === AST_NODE_TYPES.TSAsExpression ||
    node.type === AST_NODE_TYPES.TSNonNullExpression ||
    node.type === AST_NODE_TYPES.ChainExpression
  ) {
    return unwrapExpression(node.expression);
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

const isModuleNamespaceNode = (
  node: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
  matchesModule: (source: string) => boolean,
  depth = 0,
): boolean => {
  if (depth > MAX_ALIAS_DEPTH) {
    return false;
  }
  const target = unwrapExpression(node);
  if (target?.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const variable = ASTUtils.findVariable(scope, target);
  if (!variable || variable.defs.length === 0) {
    return false;
  }
  if (
    variable.defs.some(
      (definition) =>
        definition.node.type === AST_NODE_TYPES.ImportNamespaceSpecifier &&
        isValueImportDeclaration(definition.parent) &&
        definition.parent?.type === AST_NODE_TYPES.ImportDeclaration &&
        matchesModule(definition.parent.source.value),
    )
  ) {
    return true;
  }
  const [definition] = variable.defs;
  return (
    definition?.node.type === AST_NODE_TYPES.VariableDeclarator &&
    definition.node.id.type === AST_NODE_TYPES.Identifier &&
    definition.parent?.type === AST_NODE_TYPES.VariableDeclaration &&
    definition.parent.kind === 'const' &&
    isModuleNamespaceNode(definition.node.init, variable.scope, matchesModule, depth + 1)
  );
};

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

const isModuleExportReference = (
  node: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
  exportName: string,
  matchesModule: (source: string) => boolean,
  allowUnresolved: boolean,
  depth = 0,
): boolean => {
  if (depth > MAX_ALIAS_DEPTH) {
    return false;
  }
  const target = unwrapExpression(node);
  if (!target) {
    return false;
  }
  if (target.type === AST_NODE_TYPES.Identifier) {
    const variable = ASTUtils.findVariable(scope, target);
    if (!variable || variable.defs.length === 0) {
      return allowUnresolved && target.name === exportName;
    }
    if (
      variable.defs.some(
        (definition) =>
          definition.node.type === AST_NODE_TYPES.ImportSpecifier &&
          definition.node.importKind !== 'type' &&
          isValueImportDeclaration(definition.parent) &&
          definition.parent?.type === AST_NODE_TYPES.ImportDeclaration &&
          matchesModule(definition.parent.source.value) &&
          readImportedName(definition.node) === exportName,
      )
    ) {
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
      return isModuleExportReference(
        definition.node.init,
        variable.scope,
        exportName,
        matchesModule,
        allowUnresolved,
        depth + 1,
      );
    }
    if (definition.node.id.type === AST_NODE_TYPES.ObjectPattern) {
      return (
        readDestructuredKeyForIdentifier(definition.name) === exportName &&
        isModuleNamespaceNode(definition.node.init, variable.scope, matchesModule, depth + 1)
      );
    }
    return false;
  }
  if (
    target.type === AST_NODE_TYPES.MemberExpression &&
    readMemberPropertyName(target) === exportName
  ) {
    return isModuleNamespaceNode(target.object, scope, matchesModule, depth + 1);
  }
  return false;
};

const isOpenApiModule = (source: string): boolean => source === OPENAPI_MODULE;

const isKeelHttpModule = (source: string): boolean => KEEL_HTTP_MODULES.has(source);

const isDirectRequireIdempotencyCall = (
  element: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
): boolean => {
  const target = unwrapExpression(element);
  if (target?.type !== AST_NODE_TYPES.CallExpression || target.arguments.length !== 0) {
    return false;
  }
  const callee = unwrapExpression(target.callee);
  if (callee?.type === AST_NODE_TYPES.Identifier) {
    const variable = ASTUtils.findVariable(scope, callee);
    if (!variable || variable.defs.length === 0) {
      return callee.name === REQUIRE_IDEMPOTENCY;
    }
    return variable.defs.some(
      (definition) =>
        definition.node.type === AST_NODE_TYPES.ImportSpecifier &&
        definition.node.importKind !== 'type' &&
        isValueImportDeclaration(definition.parent) &&
        definition.parent?.type === AST_NODE_TYPES.ImportDeclaration &&
        isKeelHttpModule(definition.parent.source.value) &&
        readImportedName(definition.node) === REQUIRE_IDEMPOTENCY,
    );
  }
  if (
    callee?.type === AST_NODE_TYPES.MemberExpression &&
    readMemberPropertyName(callee) === REQUIRE_IDEMPOTENCY
  ) {
    return isModuleNamespaceNode(callee.object, scope, isKeelHttpModule);
  }
  return false;
};

const collectDestructuredIdempotencyProperties = (
  pattern: TSESTree.ObjectPattern,
): readonly TSESTree.Property[] =>
  pattern.properties.flatMap((property) => {
    if (property.type !== AST_NODE_TYPES.Property) {
      return [];
    }
    const directMatch = readPropertyKeyName(property) === REQUIRE_IDEMPOTENCY ? [property] : [];
    const innerValue =
      property.value.type === AST_NODE_TYPES.AssignmentPattern
        ? property.value.left
        : property.value;
    const nestedMatches =
      innerValue.type === AST_NODE_TYPES.ObjectPattern
        ? collectDestructuredIdempotencyProperties(innerValue)
        : [];
    return [...directMatch, ...nestedMatches];
  });

const isIndirectCall = (
  callee: TSESTree.Node,
  scope: TSESLint.Scope.Scope,
  exportName: string,
  matchesModule: (source: string) => boolean,
): boolean => {
  const target = unwrapExpression(callee);
  if (target?.type !== AST_NODE_TYPES.MemberExpression) {
    return false;
  }
  const methodName = readMemberPropertyName(target);
  return (
    methodName !== null &&
    INDIRECT_CALL_METHODS.has(methodName) &&
    isModuleExportReference(target.object, scope, exportName, matchesModule, false)
  );
};

export const requireIdempotencyKeyRule = createRule<
  [],
  'missingIdempotencyMiddleware' | 'idempotencyBeforeAuth' | 'aliasedRequireIdempotency'
>({
  name: 'require-idempotency-key',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require POST/PUT/PATCH/DELETE OpenAPI routes in apps/api/src to include requireIdempotency() after auth middleware',
    },
    schema: [],
    messages: {
      missingIdempotencyMiddleware:
        '書き込み系 createRoute (POST / PUT / PATCH / DELETE) には二重登録・再送の重複処理を防ぐため、middleware 配列リテラルの認証ガード (requireRole / publicRoute) の後ろに requireIdempotency() を明示的に指定してください。',
      idempotencyBeforeAuth:
        'requireIdempotency() を middleware 配列の先頭 (index 0) に置くと未認証・権限不足の呼び出しへ先に 400 を返してしまいます。middleware: [requireRole([...]), requireIdempotency()] の順に配置してください。',
      aliasedRequireIdempotency:
        'requireIdempotency を変数へ代入・分割代入すると冪等性ガードの適用を静的に追跡できなくなるため禁止です。import した requireIdempotency を middleware 配列内で requireIdempotency() として直接呼び出してください。',
    },
  },
  defaultOptions: [],
  create(context) {
    if (!isTargetApiFile(context.filename)) {
      return {};
    }

    const checkCreateRoute = (call: TSESTree.CallExpression, scope: TSESLint.Scope.Scope): void => {
      const routeObject = unwrapExpression(call.arguments[0]);
      if (routeObject?.type !== AST_NODE_TYPES.ObjectExpression) {
        return;
      }
      const methodProperty = findObjectProperty(routeObject, 'method');
      const method = readStaticString(unwrapExpression(methodProperty?.value))?.toLowerCase();
      if (method === undefined || !WRITE_METHODS.has(method)) {
        return;
      }
      const middlewareProperty = findObjectProperty(routeObject, 'middleware');
      if (!middlewareProperty || !isPlainProperty(middlewareProperty)) {
        context.report({
          node: middlewareProperty ?? routeObject,
          messageId: 'missingIdempotencyMiddleware',
        });
        return;
      }
      const middlewareArray = unwrapExpression(middlewareProperty.value);
      if (middlewareArray?.type !== AST_NODE_TYPES.ArrayExpression) {
        context.report({ node: middlewareProperty, messageId: 'missingIdempotencyMiddleware' });
        return;
      }
      const [firstElement, ...restElements] = middlewareArray.elements;
      if (firstElement && isDirectRequireIdempotencyCall(firstElement, scope)) {
        context.report({ node: firstElement, messageId: 'idempotencyBeforeAuth' });
        return;
      }
      if (!restElements.some((element) => isDirectRequireIdempotencyCall(element, scope))) {
        context.report({ node: middlewareArray, messageId: 'missingIdempotencyMiddleware' });
      }
    };

    return {
      VariableDeclarator(node) {
        const scope = context.sourceCode.getScope(node);
        if (node.id.type === AST_NODE_TYPES.Identifier) {
          if (
            isModuleExportReference(node.init, scope, REQUIRE_IDEMPOTENCY, isKeelHttpModule, false)
          ) {
            context.report({ node, messageId: 'aliasedRequireIdempotency' });
          }
          return;
        }
        if (
          node.id.type === AST_NODE_TYPES.ObjectPattern &&
          isModuleNamespaceNode(node.init, scope, isKeelHttpModule)
        ) {
          collectDestructuredIdempotencyProperties(node.id).forEach((property) => {
            context.report({ node: property, messageId: 'aliasedRequireIdempotency' });
          });
        }
      },
      CallExpression(node) {
        const scope = context.sourceCode.getScope(node);
        if (isModuleExportReference(node.callee, scope, CREATE_ROUTE, isOpenApiModule, false)) {
          checkCreateRoute(node, scope);
          return;
        }
        if (
          isIndirectCall(node.callee, scope, CREATE_ROUTE, isOpenApiModule) ||
          isIndirectCall(node.callee, scope, REQUIRE_IDEMPOTENCY, isKeelHttpModule)
        ) {
          context.report({ node, messageId: 'missingIdempotencyMiddleware' });
        }
      },
    };
  },
});
