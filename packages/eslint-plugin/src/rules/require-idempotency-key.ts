import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import {
  findObjectProperty,
  readMemberPropertyName,
  readPropertyKeyName,
  readStaticString,
} from '../ast.ts';
import { createRule } from '../create-rule.ts';
import { unwrapExpression } from '../expression.ts';
import { isApiProductionFile, isQaFile } from '../file-target.ts';
import { readInvocation } from '../invocation.ts';
import { isModuleExportReference, readModuleExport, traceOrigins } from '../origin.ts';
import type { ValueOrigin } from '../origin.type.ts';

const OPENAPI_MODULE = '@hono/zod-openapi';
const CREATE_ROUTE = 'createRoute';
const REQUIRE_IDEMPOTENCY = 'requireIdempotency';
const KEEL_HTTP_MODULES: ReadonlySet<string> = new Set(['@keel/runtime/http', '@keel/runtime']);
const WRITE_METHODS: ReadonlySet<string> = new Set(['post', 'put', 'patch', 'delete']);

const isPlainProperty = (property: TSESTree.Property): boolean =>
  property.kind === 'init' && !property.shorthand && !property.method && !property.computed;

const isOpenApiModule = (source: string): boolean => source === OPENAPI_MODULE;

const isKeelHttpModule = (source: string): boolean => KEEL_HTTP_MODULES.has(source);

const unwrapCheckedExpression = (node: TSESTree.Node | null | undefined): TSESTree.Node | null =>
  unwrapExpression(node, { wrappers: 'checked' });

const isKeelHttpNamespace = (node: TSESTree.Node, sourceCode: TSESLint.SourceCode): boolean =>
  traceOrigins(node, sourceCode, { mutable: true }).some((origin) => {
    const moduleExport = readModuleExport({
      ...origin,
      path: [...origin.path, REQUIRE_IDEMPOTENCY],
    });
    return (
      moduleExport !== null &&
      moduleExport.path.length === 0 &&
      moduleExport.name === REQUIRE_IDEMPOTENCY &&
      isKeelHttpModule(moduleExport.source)
    );
  });

const isImportedIdempotencyGuard = (
  identifier: TSESTree.Identifier,
  path: ValueOrigin['path'],
  sourceCode: TSESLint.SourceCode,
): boolean => {
  const variable = ASTUtils.findVariable(sourceCode.getScope(identifier), identifier);
  return (variable?.defs ?? []).some((definition) => {
    const moduleExport = readModuleExport({ node: definition.node, path });
    return (
      moduleExport !== null &&
      moduleExport.path.length === 0 &&
      moduleExport.name === REQUIRE_IDEMPOTENCY &&
      isKeelHttpModule(moduleExport.source)
    );
  });
};

const isUndeclaredIdempotencyGuard = (
  identifier: TSESTree.Identifier,
  sourceCode: TSESLint.SourceCode,
): boolean => {
  const variable = ASTUtils.findVariable(sourceCode.getScope(identifier), identifier);
  return (variable?.defs ?? []).length === 0 && identifier.name === REQUIRE_IDEMPOTENCY;
};

const isDirectRequireIdempotencyCall = (
  element: TSESTree.Node | null | undefined,
  sourceCode: TSESLint.SourceCode,
): boolean => {
  const target = unwrapCheckedExpression(element);
  if (target?.type !== AST_NODE_TYPES.CallExpression || target.arguments.length !== 0) {
    return false;
  }
  const callee = unwrapCheckedExpression(target.callee);
  if (callee?.type === AST_NODE_TYPES.Identifier) {
    return (
      isImportedIdempotencyGuard(callee, [], sourceCode) ||
      isUndeclaredIdempotencyGuard(callee, sourceCode)
    );
  }
  if (callee?.type !== AST_NODE_TYPES.MemberExpression) {
    return false;
  }
  const namespace = unwrapCheckedExpression(callee.object);
  return (
    namespace?.type === AST_NODE_TYPES.Identifier &&
    isImportedIdempotencyGuard(namespace, [readMemberPropertyName(callee)], sourceCode)
  );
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
        '書き込み系ルートを createRoute と middleware の配列で組む書き方は使えません。@keel/runtime/http の keelMutationRoute で定義し直し、createKeelApp の routes に渡してください。keelMutationRoute は Idempotency-Key の検証と idempotencyStore による冪等実行を自動で組み込みます。',
      idempotencyBeforeAuth:
        'createRoute と middleware の配列で冪等性を組む書き方は使えません。@keel/runtime/http の keelMutationRoute で定義し直し、createKeelApp の routes に渡してください。keelMutationRoute は access の認可を先に実行してから Idempotency-Key を検証します。',
      aliasedRequireIdempotency:
        'createRoute の middleware に冪等性ガードを渡す書き方は使えません。@keel/runtime/http の keelMutationRoute で定義し直し、createKeelApp の routes に渡してください。keelMutationRoute が Idempotency-Key の検証と冪等実行を自動で行います。',
    },
  },
  defaultOptions: [],
  create(context) {
    if (!isApiProductionFile(context.filename) || isQaFile(context.filename)) {
      return {};
    }
    const { sourceCode } = context;

    const isWriteMethod = (node: TSESTree.Node): boolean =>
      traceOrigins(node, sourceCode, { mutable: true }).some(
        ({ node: value, path }) =>
          path.length === 0 && WRITE_METHODS.has(readStaticString(value)?.toLowerCase() ?? ''),
      );

    const checkCreateRoute = (call: TSESTree.CallExpression): void => {
      const routeObject = unwrapExpression(call.arguments[0]);
      if (routeObject?.type !== AST_NODE_TYPES.ObjectExpression) {
        return;
      }
      const methodProperty = findObjectProperty(routeObject, 'method');
      if (!methodProperty || !isWriteMethod(methodProperty.value)) {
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
      const middlewareArray = unwrapCheckedExpression(middlewareProperty.value);
      if (middlewareArray?.type !== AST_NODE_TYPES.ArrayExpression) {
        context.report({ node: middlewareProperty, messageId: 'missingIdempotencyMiddleware' });
        return;
      }
      const [firstElement, ...restElements] = middlewareArray.elements;
      if (firstElement && isDirectRequireIdempotencyCall(firstElement, sourceCode)) {
        context.report({ node: firstElement, messageId: 'idempotencyBeforeAuth' });
        return;
      }
      if (!restElements.some((element) => isDirectRequireIdempotencyCall(element, sourceCode))) {
        context.report({ node: middlewareArray, messageId: 'missingIdempotencyMiddleware' });
      }
    };

    return {
      VariableDeclarator(node) {
        if (node.id.type === AST_NODE_TYPES.Identifier) {
          if (
            isModuleExportReference(node.init, sourceCode, isKeelHttpModule, REQUIRE_IDEMPOTENCY)
          ) {
            context.report({ node, messageId: 'aliasedRequireIdempotency' });
          }
          return;
        }
        if (
          node.id.type === AST_NODE_TYPES.ObjectPattern &&
          node.init !== null &&
          isKeelHttpNamespace(node.init, sourceCode)
        ) {
          collectDestructuredIdempotencyProperties(node.id).forEach((property) => {
            context.report({ node: property, messageId: 'aliasedRequireIdempotency' });
          });
        }
      },
      CallExpression(node) {
        const { kind, callee } = readInvocation(node);
        const isCreateRoute = isModuleExportReference(
          callee,
          sourceCode,
          isOpenApiModule,
          CREATE_ROUTE,
        );
        if (kind === 'direct') {
          if (isCreateRoute) {
            checkCreateRoute(node);
          }
          return;
        }
        if (
          kind !== 'bound' &&
          (isCreateRoute ||
            isModuleExportReference(callee, sourceCode, isKeelHttpModule, REQUIRE_IDEMPOTENCY))
        ) {
          context.report({ node, messageId: 'missingIdempotencyMiddleware' });
        }
      },
    };
  },
});
