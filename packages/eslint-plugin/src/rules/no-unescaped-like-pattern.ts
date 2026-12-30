import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { readMemberPropertyName, readPropertyKeyName, readStaticString } from '../ast.ts';
import { createRule } from '../create-rule.ts';
import { isDrizzleSource } from '../db-handle.ts';
import { unwrapExpression } from '../expression.ts';
import { isImmediatelyInvoked } from '../invocation.ts';
import type { Invocation } from '../invocation.type.ts';
import { listPossibleInvocations, readCall, readModuleExport, traceOrigins } from '../origin.ts';

const LIKE_OPERATORS: ReadonlySet<string> = new Set(['like', 'ilike', 'notLike', 'notIlike']);

const ESCAPE_MODULES: ReadonlySet<string> = new Set(['@keel/runtime', '@keel/runtime/table']);

const ESCAPE_FUNCTION_NAME = 'escapeLikePattern';

const unwrapCheckedExpression = (node: TSESTree.Node): TSESTree.Node =>
  unwrapExpression(node, { wrappers: 'checked' });

const readLikeOperator = (
  callee: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): string | null =>
  traceOrigins(callee, sourceCode, { mutable: true })
    .map((origin) => {
      const moduleExport = readModuleExport(origin);
      return moduleExport !== null &&
        moduleExport.path.length === 0 &&
        LIKE_OPERATORS.has(moduleExport.name) &&
        isDrizzleSource(moduleExport.source)
        ? moduleExport.name
        : null;
    })
    .find((operator) => operator !== null) ?? null;

const readSingleDefinition = (
  identifier: TSESTree.Identifier,
  sourceCode: Readonly<TSESLint.SourceCode>,
): TSESLint.Scope.Definition | null => {
  const definitions =
    ASTUtils.findVariable(sourceCode.getScope(identifier), identifier)?.defs ?? [];
  return definitions.length === 1 ? (definitions[0] ?? null) : null;
};

const readConstDeclarator = (
  definition: TSESLint.Scope.Definition,
): TSESTree.VariableDeclarator | null =>
  definition.node.type === AST_NODE_TYPES.VariableDeclarator &&
  definition.node.parent.kind === 'const'
    ? definition.node
    : null;

const readDestructuredKey = (
  name: TSESTree.Node,
  declarator: TSESTree.VariableDeclarator,
): string | null => {
  const property = name.parent;
  return property?.type === AST_NODE_TYPES.Property && property.parent === declarator.id
    ? readPropertyKeyName(property)
    : null;
};

const isEscapeFunction = (
  node: TSESTree.Node,
  path: readonly string[],
  sourceCode: Readonly<TSESLint.SourceCode>,
  visited: ReadonlySet<TSESTree.Node> = new Set(),
): boolean => {
  const target = unwrapCheckedExpression(node);
  if (target.type === AST_NODE_TYPES.MemberExpression) {
    const name = readMemberPropertyName(target);
    return name !== null && isEscapeFunction(target.object, [name, ...path], sourceCode, visited);
  }
  const definition =
    target.type === AST_NODE_TYPES.Identifier ? readSingleDefinition(target, sourceCode) : null;
  if (definition === null || visited.has(definition.node)) {
    return false;
  }
  const moduleExport = readModuleExport({ node: definition.node, path });
  if (moduleExport !== null) {
    return (
      moduleExport.path.length === 0 &&
      moduleExport.name === ESCAPE_FUNCTION_NAME &&
      ESCAPE_MODULES.has(moduleExport.source)
    );
  }
  const declarator = readConstDeclarator(definition);
  if (declarator === null || declarator.init === null) {
    return false;
  }
  const seen = new Set([...visited, definition.node]);
  if (declarator.id === definition.name) {
    return isEscapeFunction(declarator.init, path, sourceCode, seen);
  }
  const key = readDestructuredKey(definition.name, declarator);
  return key !== null && isEscapeFunction(declarator.init, [key, ...path], sourceCode, seen);
};

const isEscapeCall = (node: TSESTree.Node, sourceCode: Readonly<TSESLint.SourceCode>): boolean => {
  const target = unwrapCheckedExpression(node);
  return (
    target.type === AST_NODE_TYPES.CallExpression &&
    target.arguments.length >= 1 &&
    target.arguments.every((argument) => argument.type !== AST_NODE_TYPES.SpreadElement) &&
    isEscapeFunction(target.callee, [], sourceCode)
  );
};

const resolvePattern = (
  node: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): TSESTree.Node => {
  const target = unwrapCheckedExpression(node);
  const definition =
    target.type === AST_NODE_TYPES.Identifier ? readSingleDefinition(target, sourceCode) : null;
  const declarator = definition === null ? null : readConstDeclarator(definition);
  return declarator !== null &&
    declarator.init !== null &&
    declarator.id.type === AST_NODE_TYPES.Identifier
    ? unwrapCheckedExpression(declarator.init)
    : target;
};

const isSafeLikePattern = (
  argument: TSESTree.CallExpressionArgument,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  const pattern = resolvePattern(argument, sourceCode);
  return (
    readStaticString(pattern) !== null ||
    isEscapeCall(pattern, sourceCode) ||
    (pattern.type === AST_NODE_TYPES.TemplateLiteral &&
      pattern.expressions.every((expression) => isEscapeCall(expression, sourceCode)))
  );
};

const findUnsafeArgument = (
  args: Invocation['arguments'],
  call: TSESTree.CallExpression,
  sourceCode: Readonly<TSESLint.SourceCode>,
): TSESTree.Node | null => {
  if (args === null) {
    return call;
  }
  const [column, pattern] = args;
  if (column?.type === AST_NODE_TYPES.SpreadElement) {
    return column;
  }
  return pattern === undefined || isSafeLikePattern(pattern, sourceCode) ? null : pattern;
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
    const { sourceCode } = context;
    return {
      CallExpression(node) {
        const { kind, arguments: supplied } = readCall(node, sourceCode);
        if (kind === 'bind' && isImmediatelyInvoked(node)) {
          return;
        }
        for (const invocation of listPossibleInvocations(node, sourceCode, { mutable: true })) {
          const operator = readLikeOperator(invocation.callee, sourceCode);
          const unsafe =
            operator === null ? null : findUnsafeArgument(invocation.arguments, node, sourceCode);
          const isSuppliedHere =
            unsafe === node ||
            supplied === null ||
            supplied.some((argument) => argument === unsafe);
          if (operator !== null && unsafe !== null && isSuppliedHere) {
            context.report({
              node: unsafe,
              messageId: 'noUnescapedLikePattern',
              data: { operator },
            });
            return;
          }
        }
      },
    };
  },
});
