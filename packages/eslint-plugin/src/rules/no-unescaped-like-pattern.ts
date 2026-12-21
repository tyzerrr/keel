import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { readMemberPropertyName, readStaticString } from '../ast.ts';
import { createRule } from '../create-rule.ts';

const LIKE_OPERATORS: ReadonlySet<string> = new Set(['like', 'ilike', 'notLike', 'notIlike']);

const ESCAPE_MODULES: ReadonlySet<string> = new Set(['@keel/runtime', '@keel/runtime/table']);

const ESCAPE_FUNCTION_NAME = 'escapeLikePattern';

const MAX_ALIAS_DEPTH = 5;

const isDrizzleModule = (source: string): boolean =>
  source === 'drizzle-orm' || source.startsWith('drizzle-orm/');

const isEscapeModule = (source: string): boolean => ESCAPE_MODULES.has(source);

const unwrapExpression = (node: TSESTree.Node): TSESTree.Node =>
  node.type === AST_NODE_TYPES.ChainExpression ||
  node.type === AST_NODE_TYPES.TSSatisfiesExpression ||
  node.type === AST_NODE_TYPES.TSAsExpression ||
  node.type === AST_NODE_TYPES.TSNonNullExpression
    ? unwrapExpression(node.expression)
    : node;

const unwrapTypeExpression = (node: TSESTree.Node): TSESTree.Node =>
  node.type === AST_NODE_TYPES.TSSatisfiesExpression ||
  node.type === AST_NODE_TYPES.TSAsExpression ||
  node.type === AST_NODE_TYPES.TSNonNullExpression
    ? unwrapTypeExpression(node.expression)
    : node;

const readImportedName = (specifier: TSESTree.ImportSpecifier): string =>
  specifier.imported.type === AST_NODE_TYPES.Identifier
    ? specifier.imported.name
    : specifier.imported.value;

const readPatternKeyName = (property: TSESTree.Property): string | null =>
  !property.computed && property.key.type === AST_NODE_TYPES.Identifier
    ? property.key.name
    : readStaticString(property.key);

const readPatternBindingName = (property: TSESTree.Property): string | null => {
  const value =
    property.value.type === AST_NODE_TYPES.AssignmentPattern ? property.value.left : property.value;
  return value.type === AST_NODE_TYPES.Identifier ? value.name : null;
};

const readDestructuredKeyName = (
  pattern: TSESTree.ObjectPattern,
  localName: string,
): string | null => {
  for (const property of pattern.properties) {
    if (property.type !== AST_NODE_TYPES.Property) {
      continue;
    }
    if (readPatternBindingName(property) !== localName) {
      continue;
    }
    const keyName = readPatternKeyName(property);
    if (keyName !== null) {
      return keyName;
    }
  }
  return null;
};

const readRequireSource = (node: TSESTree.Node): string | null =>
  node.type === AST_NODE_TYPES.CallExpression &&
  node.callee.type === AST_NODE_TYPES.Identifier &&
  node.callee.name === 'require' &&
  node.arguments.length === 1
    ? readStaticString(node.arguments[0])
    : null;

const isDrizzleNamespaceExpr = (
  node: TSESTree.Node | null,
  scope: TSESLint.Scope.Scope,
  depth: number,
): boolean => {
  if (node === null || depth > MAX_ALIAS_DEPTH) {
    return false;
  }
  const target = unwrapExpression(node);
  const requireSource = readRequireSource(target);
  if (requireSource !== null) {
    return isDrizzleModule(requireSource);
  }
  if (target.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const variable = ASTUtils.findVariable(scope, target);
  if (variable === null) {
    return false;
  }
  return variable.defs.some((definition) => {
    const defNode = definition.node;
    if (
      defNode.type === AST_NODE_TYPES.ImportNamespaceSpecifier &&
      definition.parent?.type === AST_NODE_TYPES.ImportDeclaration &&
      definition.parent.importKind !== 'type' &&
      isDrizzleModule(definition.parent.source.value)
    ) {
      return true;
    }
    return (
      defNode.type === AST_NODE_TYPES.VariableDeclarator &&
      defNode.id.type === AST_NODE_TYPES.Identifier &&
      isDrizzleNamespaceExpr(defNode.init, variable.scope, depth + 1)
    );
  });
};

const readDrizzleLikeOperator = (
  node: TSESTree.Node,
  scope: TSESLint.Scope.Scope,
  depth = 0,
): string | null => {
  if (depth > MAX_ALIAS_DEPTH) {
    return null;
  }
  const target = unwrapExpression(node);
  if (target.type === AST_NODE_TYPES.Identifier) {
    const variable = ASTUtils.findVariable(scope, target);
    if (variable === null) {
      return null;
    }
    for (const def of variable.defs) {
      const defNode = def.node;
      if (
        defNode.type === AST_NODE_TYPES.ImportSpecifier &&
        defNode.importKind !== 'type' &&
        def.parent?.type === AST_NODE_TYPES.ImportDeclaration &&
        def.parent.importKind !== 'type' &&
        isDrizzleModule(def.parent.source.value)
      ) {
        const imported = readImportedName(defNode);
        if (LIKE_OPERATORS.has(imported)) {
          return imported;
        }
      }
      if (defNode.type === AST_NODE_TYPES.VariableDeclarator && defNode.init !== null) {
        if (defNode.id.type === AST_NODE_TYPES.Identifier) {
          const aliased = readDrizzleLikeOperator(defNode.init, variable.scope, depth + 1);
          if (aliased !== null) {
            return aliased;
          }
        }
        if (
          defNode.id.type === AST_NODE_TYPES.ObjectPattern &&
          isDrizzleNamespaceExpr(defNode.init, variable.scope, depth + 1)
        ) {
          const keyName = readDestructuredKeyName(defNode.id, target.name);
          if (keyName !== null && LIKE_OPERATORS.has(keyName)) {
            return keyName;
          }
        }
      }
    }
    return null;
  }
  if (target.type === AST_NODE_TYPES.MemberExpression) {
    const prop = readMemberPropertyName(target);
    if (prop === null || !LIKE_OPERATORS.has(prop)) {
      return null;
    }
    return isDrizzleNamespaceExpr(target.object, scope, depth + 1) ? prop : null;
  }
  return null;
};

const isConstEscapeNamespaceExpr = (
  node: TSESTree.Node | null,
  scope: TSESLint.Scope.Scope,
  depth: number,
): boolean => {
  if (node === null || depth > MAX_ALIAS_DEPTH) {
    return false;
  }
  const target = unwrapTypeExpression(node);
  if (target.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const variable = ASTUtils.findVariable(scope, target);
  if (variable === null || variable.defs.length !== 1) {
    return false;
  }
  const definition = variable.defs[0];
  if (definition === undefined) {
    return false;
  }
  const defNode = definition.node;
  if (
    defNode.type === AST_NODE_TYPES.ImportNamespaceSpecifier &&
    definition.parent?.type === AST_NODE_TYPES.ImportDeclaration &&
    definition.parent.importKind !== 'type' &&
    isEscapeModule(definition.parent.source.value)
  ) {
    return true;
  }
  return (
    defNode.type === AST_NODE_TYPES.VariableDeclarator &&
    defNode.parent.kind === 'const' &&
    defNode.id.type === AST_NODE_TYPES.Identifier &&
    isConstEscapeNamespaceExpr(defNode.init, variable.scope, depth + 1)
  );
};

const isEscapeLikePatternCallee = (
  node: TSESTree.Node,
  scope: TSESLint.Scope.Scope,
  depth = 0,
): boolean => {
  if (depth > MAX_ALIAS_DEPTH) {
    return false;
  }
  const target = unwrapTypeExpression(node);
  if (target.type === AST_NODE_TYPES.Identifier) {
    const variable = ASTUtils.findVariable(scope, target);
    if (variable === null || variable.defs.length !== 1) {
      return false;
    }
    const definition = variable.defs[0];
    if (definition === undefined) {
      return false;
    }
    const defNode = definition.node;
    if (
      defNode.type === AST_NODE_TYPES.ImportSpecifier &&
      defNode.importKind !== 'type' &&
      definition.parent?.type === AST_NODE_TYPES.ImportDeclaration &&
      definition.parent.importKind !== 'type' &&
      isEscapeModule(definition.parent.source.value)
    ) {
      return readImportedName(defNode) === ESCAPE_FUNCTION_NAME;
    }
    if (
      defNode.type === AST_NODE_TYPES.VariableDeclarator &&
      defNode.parent.kind === 'const' &&
      defNode.init !== null
    ) {
      if (defNode.id.type === AST_NODE_TYPES.Identifier) {
        return isEscapeLikePatternCallee(defNode.init, variable.scope, depth + 1);
      }
      if (
        defNode.id.type === AST_NODE_TYPES.ObjectPattern &&
        isConstEscapeNamespaceExpr(defNode.init, variable.scope, depth + 1)
      ) {
        return readDestructuredKeyName(defNode.id, target.name) === ESCAPE_FUNCTION_NAME;
      }
    }
    return false;
  }
  if (target.type === AST_NODE_TYPES.MemberExpression && !target.optional) {
    return (
      readMemberPropertyName(target) === ESCAPE_FUNCTION_NAME &&
      isConstEscapeNamespaceExpr(target.object, scope, depth + 1)
    );
  }
  return false;
};

const isEscapeLikePatternCall = (
  node: TSESTree.Expression,
  scope: TSESLint.Scope.Scope,
): boolean => {
  const target = unwrapTypeExpression(node);
  return (
    target.type === AST_NODE_TYPES.CallExpression &&
    !target.optional &&
    target.arguments.length >= 1 &&
    target.arguments.every((argument) => argument.type !== AST_NODE_TYPES.SpreadElement) &&
    isEscapeLikePatternCallee(target.callee, scope)
  );
};

const resolveSingleHopConstPattern = (
  node: TSESTree.Expression,
  scope: TSESLint.Scope.Scope,
): { readonly expression: TSESTree.Node; readonly scope: TSESLint.Scope.Scope } => {
  const target = unwrapTypeExpression(node);
  if (target.type !== AST_NODE_TYPES.Identifier) {
    return { expression: target, scope };
  }
  const variable = ASTUtils.findVariable(scope, target);
  if (variable === null || variable.defs.length !== 1) {
    return { expression: target, scope };
  }
  const defNode = variable.defs[0]?.node;
  if (
    defNode?.type === AST_NODE_TYPES.VariableDeclarator &&
    defNode.parent.kind === 'const' &&
    defNode.id.type === AST_NODE_TYPES.Identifier &&
    defNode.init !== null
  ) {
    return { expression: unwrapTypeExpression(defNode.init), scope: variable.scope };
  }
  return { expression: target, scope };
};

const isSafeLikePattern = (
  argument: TSESTree.CallExpressionArgument,
  scope: TSESLint.Scope.Scope,
): boolean => {
  if (argument.type === AST_NODE_TYPES.SpreadElement) {
    return false;
  }
  const resolved = resolveSingleHopConstPattern(argument, scope);
  if (readStaticString(resolved.expression) !== null) {
    return true;
  }
  if (resolved.expression.type === AST_NODE_TYPES.TemplateLiteral) {
    return resolved.expression.expressions.every((expression) =>
      isEscapeLikePatternCall(expression, resolved.scope),
    );
  }
  if (
    resolved.expression.type === AST_NODE_TYPES.CallExpression &&
    isEscapeLikePatternCall(resolved.expression, resolved.scope)
  ) {
    return true;
  }
  return false;
};

export const noUnescapedLikePatternRule = createRule<[], 'noUnescapedLikePattern'>({
  name: 'no-unescaped-like-pattern',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require LIKE / ILIKE pattern arguments to Drizzle operators to be static strings or template literals escaped with escapeLikePattern from @keel/runtime',
    },
    schema: [],
    messages: {
      noUnescapedLikePattern:
        'Drizzle の {{operator}}() に未エスケープの LIKE パターンを渡すことは禁止です。@keel/runtime から escapeLikePattern を import し、`%${escapeLikePattern(q)}%` のようにテンプレートリテラル内で直接エスケープしてください（静的な文字列リテラルはそのまま使用できます）。',
    },
  },
  defaultOptions: [],
  create(context) {
    return {
      CallExpression(node) {
        const scope = context.sourceCode.getScope(node);
        const operator = readDrizzleLikeOperator(node.callee, scope);
        if (operator === null) {
          return;
        }
        const firstArg = node.arguments[0];
        const secondArg = node.arguments[1];
        if (secondArg === undefined) {
          if (firstArg?.type === AST_NODE_TYPES.SpreadElement) {
            context.report({
              node: firstArg,
              messageId: 'noUnescapedLikePattern',
              data: { operator },
            });
          }
          return;
        }
        if (!isSafeLikePattern(secondArg, scope)) {
          context.report({
            node: secondArg,
            messageId: 'noUnescapedLikePattern',
            data: { operator },
          });
        }
      },
    };
  },
});
