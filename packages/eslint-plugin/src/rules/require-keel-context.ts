import { AST_NODE_TYPES, ASTUtils, TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { normalizeFilename, readMemberPropertyName, readStaticString } from '../ast.ts';
import { createRule } from '../create-rule.ts';

const API_SRC_PATTERN = /(?:^|\/)apps\/api\/src\//;

const API_SOURCE_FILE_PATTERN = /\.(?:ts|mts|cts)$/;

const EXCLUDED_FILE_PATTERN = /\.(?:test|spec|type)\.[^/]+$/;

const OPENAPI_METHOD = 'openapi';

const KEEL_HTTP_MODULE = '@keel/runtime/http';

const NEW_KEEL_CONTEXT = 'newKeelContext';

const isTargetFile = (filename: string): boolean => {
  const normalized = normalizeFilename(filename);
  return (
    API_SRC_PATTERN.test(normalized) &&
    API_SOURCE_FILE_PATTERN.test(normalized) &&
    !EXCLUDED_FILE_PATTERN.test(normalized)
  );
};

const INDIRECT_CALL_METHODS: ReadonlySet<string> = new Set(['call', 'apply', 'bind']);

const unwrapExpression = (node: TSESTree.Node | undefined): TSESTree.Node | undefined => {
  if (!node) {
    return undefined;
  }
  if (
    node.type === AST_NODE_TYPES.TSSatisfiesExpression ||
    node.type === AST_NODE_TYPES.TSAsExpression ||
    node.type === AST_NODE_TYPES.TSNonNullExpression ||
    node.type === AST_NODE_TYPES.TSTypeAssertion ||
    node.type === AST_NODE_TYPES.TSInstantiationExpression ||
    node.type === AST_NODE_TYPES.ChainExpression
  ) {
    return unwrapExpression(node.expression);
  }
  return node;
};

const isOpenApiMember = (node: TSESTree.Node | undefined): boolean => {
  const target = unwrapExpression(node);
  return (
    target?.type === AST_NODE_TYPES.MemberExpression &&
    readMemberPropertyName(target) === OPENAPI_METHOD
  );
};

const isOpenApiIndirectCall = (call: TSESTree.CallExpression): boolean => {
  const callee = unwrapExpression(call.callee);
  if (callee?.type !== AST_NODE_TYPES.MemberExpression) {
    return false;
  }
  const method = readMemberPropertyName(callee);
  return method !== null && INDIRECT_CALL_METHODS.has(method) && isOpenApiMember(callee.object);
};

const isOpenApiRouteRegistration = (call: TSESTree.CallExpression): boolean => {
  if (!isOpenApiMember(call.callee)) {
    return false;
  }
  const firstArg = call.arguments[0];
  if (!firstArg) {
    return false;
  }
  if (firstArg.type === AST_NODE_TYPES.SpreadElement) {
    return true;
  }
  if (call.arguments.length < 2 || readStaticString(unwrapExpression(firstArg)) !== null) {
    return false;
  }
  const secondArg = call.arguments[1];
  if (secondArg?.type === AST_NODE_TYPES.SpreadElement) {
    return true;
  }
  return unwrapExpression(secondArg)?.type !== AST_NODE_TYPES.ObjectExpression;
};

const readInlineFunction = (
  node: TSESTree.Node | undefined,
): TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression | null => {
  if (!node || node.type === AST_NODE_TYPES.SpreadElement) {
    return null;
  }
  const unwrapped = unwrapExpression(node);
  return unwrapped?.type === AST_NODE_TYPES.ArrowFunctionExpression ||
    unwrapped?.type === AST_NODE_TYPES.FunctionExpression
    ? unwrapped
    : null;
};

const unwrapDefaultParameter = (parameter: TSESTree.Parameter): TSESTree.Node =>
  parameter.type === AST_NODE_TYPES.AssignmentPattern ? parameter.left : parameter;

const readImportedName = (specifier: TSESTree.ImportSpecifier): string =>
  specifier.imported.type === AST_NODE_TYPES.Identifier
    ? specifier.imported.name
    : specifier.imported.value;

const findDefinitionNode = (
  identifier: TSESTree.Identifier,
  scope: TSESLint.Scope.Scope,
): TSESTree.Node | undefined =>
  ASTUtils.findVariable(scope, identifier)?.defs.find(
    (definition) =>
      definition.type === TSESLint.Scope.DefinitionType.Variable ||
      definition.type === TSESLint.Scope.DefinitionType.ImportBinding,
  )?.node;

const isUndefinedIdentifier = (node: TSESTree.Node, scope: TSESLint.Scope.Scope): boolean => {
  const unwrapped = unwrapExpression(node);
  return (
    unwrapped?.type === AST_NODE_TYPES.Identifier &&
    unwrapped.name === 'undefined' &&
    findDefinitionNode(unwrapped, scope) === undefined
  );
};

const isKeelHttpSpecifier = (
  specifier: TSESTree.ImportSpecifier | TSESTree.ImportNamespaceSpecifier,
): boolean => specifier.parent.source?.value === KEEL_HTTP_MODULE;

const isNewKeelContextReference = (
  callee: TSESTree.Expression,
  scope: TSESLint.Scope.Scope,
): boolean => {
  if (callee.type === AST_NODE_TYPES.Identifier) {
    const definitionNode = findDefinitionNode(callee, scope);
    return (
      definitionNode?.type === AST_NODE_TYPES.ImportSpecifier &&
      isKeelHttpSpecifier(definitionNode) &&
      readImportedName(definitionNode) === NEW_KEEL_CONTEXT
    );
  }
  if (
    callee.type !== AST_NODE_TYPES.MemberExpression ||
    callee.object.type !== AST_NODE_TYPES.Identifier ||
    readMemberPropertyName(callee) !== NEW_KEEL_CONTEXT
  ) {
    return false;
  }
  const definitionNode = findDefinitionNode(callee.object, scope);
  return (
    definitionNode?.type === AST_NODE_TYPES.ImportNamespaceSpecifier &&
    isKeelHttpSpecifier(definitionNode)
  );
};

const isContextDestructuring = (identifier: TSESTree.Identifier): boolean => {
  const parent = identifier.parent;
  if (parent.type === AST_NODE_TYPES.VariableDeclarator) {
    return parent.init === identifier && parent.id.type === AST_NODE_TYPES.ObjectPattern;
  }
  return (
    parent.type === AST_NODE_TYPES.AssignmentExpression &&
    parent.right === identifier &&
    parent.left.type === AST_NODE_TYPES.ObjectPattern
  );
};

export const requireKeelContextRule = createRule({
  name: 'require-keel-context',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require openapi handlers in apps/api to wrap the Hono context with newKeelContext from @keel/runtime/http',
    },
    schema: [],
    messages: {
      noDirectContextAccess:
        "openapi ハンドラの Hono コンテキスト '{{name}}' のメンバー (json / req / get / set / header / text / body など) に直接アクセスすることは禁止です。@keel/runtime/http の newKeelContext({{name}}) で包み、const ctx = newKeelContext({{name}}) の ctx 経由で操作してください。",
      noContextDestructuring:
        'openapi ハンドラの Hono コンテキストを分割代入 ({ req, json } など) で取り出すことは禁止です。引数は c のまま受け取り、@keel/runtime/http の newKeelContext(c) で包んだ値を経由して操作してください。',
      requireNewKeelContext:
        "openapi ハンドラの Hono コンテキスト '{{name}}' は @keel/runtime/http から import した newKeelContext({{name}}) の第 1 引数にだけ渡せます。別変数への代入や他の関数への受け渡しをやめ、newKeelContext({{name}}) で包んでください。",
      requireInlineHandler:
        'openapi のハンドラや hook を変数参照・関数呼び出し・スプレッド構文・間接呼び出し (.call / .apply / .bind) で渡すことや、余分な引数を渡すことは禁止です。newKeelContext の利用を静的に検証できるよう、app.openapi(route, (c) => { const ctx = newKeelContext(c); ... }) のようにインライン関数で直接記述してください。',
    },
  },
  create(context) {
    if (!isTargetFile(context.filename)) {
      return {};
    }

    const checkReference = (reference: TSESLint.Scope.Reference): void => {
      if (!reference.isValueReference) {
        return;
      }
      const identifier = reference.identifier;
      if (identifier.type !== AST_NODE_TYPES.Identifier) {
        return;
      }
      const parent = identifier.parent;
      const data = { name: identifier.name };
      if (parent.type === AST_NODE_TYPES.MemberExpression && parent.object === identifier) {
        context.report({ node: parent, messageId: 'noDirectContextAccess', data });
        return;
      }
      if (isContextDestructuring(identifier)) {
        context.report({ node: parent, messageId: 'noContextDestructuring' });
        return;
      }
      if (
        parent.type === AST_NODE_TYPES.CallExpression &&
        parent.arguments[0] === identifier &&
        isNewKeelContextReference(parent.callee, reference.from)
      ) {
        return;
      }
      context.report({ node: identifier, messageId: 'requireNewKeelContext', data });
    };

    const checkArgumentsReferences = (
      fn: TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression,
    ): void => {
      if (fn.type !== AST_NODE_TYPES.FunctionExpression) {
        return;
      }
      context.sourceCode
        .getScope(fn.body)
        .set.get('arguments')
        ?.references.forEach((reference) => {
          if (reference.identifier.type === AST_NODE_TYPES.Identifier) {
            context.report({
              node: reference.identifier,
              messageId: 'requireNewKeelContext',
              data: { name: 'arguments' },
            });
          }
        });
    };

    const checkContextParameter = (
      fn: TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression,
      rawParameter: TSESTree.Parameter | undefined,
    ): void => {
      if (!rawParameter) {
        return;
      }
      const parameter = unwrapDefaultParameter(rawParameter);
      if (parameter.type !== AST_NODE_TYPES.Identifier) {
        context.report({ node: parameter, messageId: 'noContextDestructuring' });
        return;
      }
      const variable = context.sourceCode
        .getDeclaredVariables(fn)
        .find((declared) => declared.name === parameter.name);
      variable?.references.forEach(checkReference);
    };

    const checkHandler = (
      handler: TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression,
    ): void => {
      checkArgumentsReferences(handler);
      checkContextParameter(handler, handler.params[0]);
    };

    const checkHook = (
      hook: TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression,
    ): void => {
      checkArgumentsReferences(hook);
      const firstParameter = hook.params[0];
      if (firstParameter?.type === AST_NODE_TYPES.RestElement) {
        context.report({ node: firstParameter, messageId: 'noContextDestructuring' });
        return;
      }
      checkContextParameter(hook, hook.params[1]);
    };

    const checkHookArgument = (
      call: TSESTree.CallExpression,
      hookArg: TSESTree.CallExpressionArgument | undefined,
    ): void => {
      if (!hookArg) {
        return;
      }
      if (
        hookArg.type !== AST_NODE_TYPES.SpreadElement &&
        isUndefinedIdentifier(hookArg, context.sourceCode.getScope(call))
      ) {
        return;
      }
      const hook = readInlineFunction(hookArg);
      if (!hook) {
        context.report({ node: hookArg, messageId: 'requireInlineHandler' });
        return;
      }
      checkHook(hook);
    };

    return {
      CallExpression(node) {
        if (isOpenApiIndirectCall(node)) {
          context.report({ node, messageId: 'requireInlineHandler' });
          return;
        }
        if (!isOpenApiRouteRegistration(node)) {
          return;
        }
        const firstArg = node.arguments[0];
        if (firstArg?.type === AST_NODE_TYPES.SpreadElement) {
          context.report({ node: firstArg, messageId: 'requireInlineHandler' });
          return;
        }
        const handlerArg = node.arguments[1];
        const handler = readInlineFunction(handlerArg);
        if (handler) {
          checkHandler(handler);
        } else {
          context.report({ node: handlerArg ?? node, messageId: 'requireInlineHandler' });
        }
        checkHookArgument(node, node.arguments[2]);
        node.arguments.slice(3).forEach((extraArg) => {
          context.report({ node: extraArg, messageId: 'requireInlineHandler' });
        });
      },
    };
  },
});
