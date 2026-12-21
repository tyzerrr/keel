import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { readMemberPropertyName, readStaticString } from '../ast.ts';
import { createRule } from '../create-rule.ts';

const OPENAPI_MODULE = '@hono/zod-openapi';

const CREATE_ROUTE = 'createRoute';

const OPENAPI_METHOD = 'openapi';

const MAX_ALIAS_DEPTH = 8;

const BODY_EXAMPLE =
  "request: { body: { required: true, content: { 'application/json': { schema: CreateInvoiceSchema } } } }";

const isConstAssertion = (node: TSESTree.TSAsExpression): boolean =>
  node.typeAnnotation.type === AST_NODE_TYPES.TSTypeReference &&
  node.typeAnnotation.typeName.type === AST_NODE_TYPES.Identifier &&
  node.typeAnnotation.typeName.name === 'const';

const unwrapTypeOnly = (node: TSESTree.Node): TSESTree.Node =>
  node.type === AST_NODE_TYPES.TSSatisfiesExpression ||
  (node.type === AST_NODE_TYPES.TSAsExpression && isConstAssertion(node))
    ? unwrapTypeOnly(node.expression)
    : node;

const unwrapCallee = (node: TSESTree.Node): TSESTree.Node => {
  if (
    node.type === AST_NODE_TYPES.TSSatisfiesExpression ||
    node.type === AST_NODE_TYPES.TSAsExpression ||
    node.type === AST_NODE_TYPES.TSNonNullExpression ||
    node.type === AST_NODE_TYPES.ChainExpression
  ) {
    return unwrapCallee(node.expression);
  }
  if (node.type !== AST_NODE_TYPES.SequenceExpression) {
    return node;
  }
  const last = node.expressions.at(-1);
  return last ? unwrapCallee(last) : node;
};

const readImportedName = (specifier: TSESTree.ImportSpecifier): string =>
  specifier.imported.type === AST_NODE_TYPES.Identifier
    ? specifier.imported.name
    : specifier.imported.value;

const readPropertyKeyName = (property: TSESTree.Property): string | null =>
  !property.computed && property.key.type === AST_NODE_TYPES.Identifier
    ? property.key.name
    : readStaticString(property.key);

const isOpenApiNamespace = (
  scope: TSESLint.Scope.Scope,
  node: TSESTree.Node,
  depth: number,
): boolean => {
  const expression = unwrapCallee(node);
  if (expression.type === AST_NODE_TYPES.AwaitExpression) {
    return (
      expression.argument.type === AST_NODE_TYPES.ImportExpression &&
      readStaticString(expression.argument.source) === OPENAPI_MODULE
    );
  }
  if (expression.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const variable = ASTUtils.findVariable(scope, expression);
  const declaration = variable?.defs[0]?.node;
  if (declaration?.type === AST_NODE_TYPES.ImportNamespaceSpecifier) {
    return declaration.parent.source.value === OPENAPI_MODULE;
  }
  return (
    variable !== null &&
    declaration?.type === AST_NODE_TYPES.VariableDeclarator &&
    declaration.id.type === AST_NODE_TYPES.Identifier &&
    declaration.init !== null &&
    depth < MAX_ALIAS_DEPTH &&
    isOpenApiNamespace(variable.scope, declaration.init, depth + 1)
  );
};

const isDestructuredCreateRoute = (
  scope: TSESLint.Scope.Scope,
  declaration: TSESTree.VariableDeclarator,
  binding: TSESTree.Node,
): boolean => {
  const property = binding.parent;
  return (
    declaration.init !== null &&
    property?.type === AST_NODE_TYPES.Property &&
    property.value === binding &&
    property.parent === declaration.id &&
    readPropertyKeyName(property) === CREATE_ROUTE &&
    isOpenApiNamespace(scope, declaration.init, 0)
  );
};

const isCreateRouteReference = (
  scope: TSESLint.Scope.Scope,
  node: TSESTree.Node,
  depth: number,
): boolean => {
  const expression = unwrapCallee(node);
  if (expression.type === AST_NODE_TYPES.MemberExpression) {
    return (
      readMemberPropertyName(expression) === CREATE_ROUTE &&
      isOpenApiNamespace(scope, expression.object, 0)
    );
  }
  if (expression.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const variable = ASTUtils.findVariable(scope, expression);
  const definition = variable?.defs[0];
  if (!variable || !definition) {
    return expression.name === CREATE_ROUTE;
  }
  const declaration = definition.node;
  if (declaration.type === AST_NODE_TYPES.ImportSpecifier) {
    return (
      declaration.parent.source?.value === OPENAPI_MODULE &&
      readImportedName(declaration) === CREATE_ROUTE
    );
  }
  if (
    declaration.type !== AST_NODE_TYPES.VariableDeclarator ||
    declaration.init === null ||
    depth >= MAX_ALIAS_DEPTH
  ) {
    return false;
  }
  return declaration.id.type === AST_NODE_TYPES.Identifier
    ? isCreateRouteReference(variable.scope, declaration.init, depth + 1)
    : isDestructuredCreateRoute(variable.scope, declaration, definition.name);
};

const findLastProperty = (
  objectExpression: TSESTree.ObjectExpression,
  keyName: string,
): TSESTree.Property | undefined =>
  objectExpression.properties
    .flatMap((property) =>
      property.type === AST_NODE_TYPES.Property && readPropertyKeyName(property) === keyName
        ? [property]
        : [],
    )
    .at(-1);

const isPlainProperty = (property: TSESTree.Property): boolean =>
  property.kind === 'init' && !property.shorthand && !property.method;

const readStaticObject = (property: TSESTree.Property): TSESTree.ObjectExpression | null => {
  const value = unwrapTypeOnly(property.value);
  if (!isPlainProperty(property) || value.type !== AST_NODE_TYPES.ObjectExpression) {
    return null;
  }
  const isDynamic = value.properties.some(
    (member) => member.type === AST_NODE_TYPES.SpreadElement || member.computed,
  );
  return isDynamic ? null : value;
};

const isTrueLiteral = (property: TSESTree.Property): boolean => {
  const value = unwrapTypeOnly(property.value);
  return isPlainProperty(property) && value.type === AST_NODE_TYPES.Literal && value.value === true;
};

const readRouteObject = (
  node: TSESTree.CallExpressionArgument | undefined,
): TSESTree.ObjectExpression | null => {
  const route = node ? unwrapTypeOnly(node) : null;
  return route?.type === AST_NODE_TYPES.ObjectExpression ? route : null;
};

const isOpenApiRegistration = (node: TSESTree.CallExpression): boolean => {
  const callee = unwrapCallee(node.callee);
  return (
    callee.type === AST_NODE_TYPES.MemberExpression &&
    readMemberPropertyName(callee) === OPENAPI_METHOD &&
    node.arguments.length >= 2
  );
};

export const noOptionalOpenapiBodyRule = createRule({
  name: 'no-optional-openapi-body',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require request.body of @hono/zod-openapi createRoute to set required: true statically',
    },
    schema: [],
    messages: {
      missingRequired: `createRoute の request.body には required: true を通常のプロパティとして直接指定してください (省略・required: false・変数参照・省略記法は不可)。required: true が無いと、Content-Type が application/json 以外 (未指定を含む) のリクエストで @hono/zod-openapi が Zod バリデーションを実行せず、c.req.valid('json') が {} を返したままハンドラーへ到達します。例: ${BODY_EXAMPLE}`,
      dynamicRequest: `createRoute の request と request.body は、required: true の指定を静的に検証できるよう、変数参照・関数呼び出し・スプレッド構文 (...base)・計算プロパティ名 ([key] / ['body'])・省略記法を使わずオブジェクトリテラルで直接書いてください。required: true を確認できない request.body は、Content-Type が application/json 以外のリクエストで Zod バリデーションが実行されず {} を返すおそれがあります。例: ${BODY_EXAMPLE}`,
    },
  },
  create(context) {
    const checkRequest = (requestProperty: TSESTree.Property): void => {
      const request = readStaticObject(requestProperty);
      if (!request) {
        context.report({ node: requestProperty, messageId: 'dynamicRequest' });
        return;
      }
      const bodyProperty = findLastProperty(request, 'body');
      if (!bodyProperty) {
        return;
      }
      const body = readStaticObject(bodyProperty);
      if (!body) {
        context.report({ node: bodyProperty, messageId: 'dynamicRequest' });
        return;
      }
      const requiredProperty = findLastProperty(body, 'required');
      if (!requiredProperty || !isTrueLiteral(requiredProperty)) {
        context.report({ node: requiredProperty ?? bodyProperty, messageId: 'missingRequired' });
      }
    };

    return {
      CallExpression(node) {
        const isRouteDefinition =
          isCreateRouteReference(context.sourceCode.getScope(node), node.callee, 0) ||
          isOpenApiRegistration(node);
        if (!isRouteDefinition) {
          return;
        }
        const routeObject = readRouteObject(node.arguments[0]);
        if (!routeObject) {
          return;
        }
        const requestProperty = findLastProperty(routeObject, 'request');
        if (requestProperty) {
          checkRequest(requestProperty);
        }
      },
    };
  },
});
