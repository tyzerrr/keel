import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { readMemberPropertyName, readPropertyKeyName, readStaticString } from '../ast.ts';
import { createRule } from '../create-rule.ts';
import { isDrizzleSource } from '../db-handle.ts';
import { unwrapExpression } from '../expression.ts';
import { isImmediatelyInvoked } from '../invocation.ts';
import type { Invocation } from '../invocation.type.ts';
import {
  isModuleReference,
  listPossibleInvocations,
  readCall,
  readModuleExport,
  traceOrigins,
} from '../origin.ts';

const LIKE_OPERATORS: ReadonlySet<string> = new Set(['like', 'ilike', 'notLike', 'notIlike']);

const ESCAPE_MODULES: ReadonlySet<string> = new Set(['@keel/runtime', '@keel/runtime/table']);

const ESCAPE_FUNCTION_NAME = 'escapeLikePattern';

const SQL_TAG_NAME = 'sql';

const SQL_COMMENT_PATTERN =
  /((?<![\w$])(\$(?:[A-Za-z_]\w*)?\$)[\s\S]*?\2|(?<![\w$])[Ee]'(?:\\[\s\S]|''|[^'\\])*'|'(?:[^']|'')*'|"(?:[^"]|"")*")|--[^\n]*|\/\*[\s\S]*?\*\//g;

const SQL_TOKEN_PATTERN =
  /(\$(?:[A-Za-z_]\w*)?\$)[\s\S]*?\1|(?<![\w$])[Ee]'(?:\\[\s\S]|''|[^'\\])*'|'(?:[^']|'')*'|"(?:[^"]|"")*"|[\w$]+|[~!@#%^&|`?+\-*/<>=]+|\S/g;

const SQL_PARAMETER = ' $0 ';

const SQL_LIKE_SYMBOLS: ReadonlySet<string> = new Set(['~~', '~~*', '!~~', '!~~*']);

const SQL_LIKE_KEYWORDS: ReadonlySet<string> = new Set(['LIKE', 'ILIKE', 'SIMILAR TO']);

const SQL_OPERAND_END_PATTERN = /^[\w$'")\]]/;

const SQL_OPERAND_START_PATTERN = /^[\w$'"(]/;

const SQL_WORDS_BEFORE_OPERAND: ReadonlySet<string> = new Set([
  'ALL',
  'AND',
  'AS',
  'BETWEEN',
  'BY',
  'CASE',
  'COLUMN',
  'DISTINCT',
  'ELSE',
  'FROM',
  'HAVING',
  'IN',
  'INTO',
  'IS',
  'JOIN',
  'NOT',
  'ON',
  'OR',
  'RETURNING',
  'SELECT',
  'SET',
  'TABLE',
  'THEN',
  'UPDATE',
  'USING',
  'WHEN',
  'WHERE',
]);

const isLikeOperatorPosition = (previous: string | undefined, next: string | undefined): boolean =>
  (previous === undefined ||
    (SQL_OPERAND_END_PATTERN.test(previous) &&
      !SQL_WORDS_BEFORE_OPERAND.has(previous.toUpperCase()))) &&
  (next === undefined || SQL_OPERAND_START_PATTERN.test(next));

const readSqlLikeOperator = (template: TSESTree.TemplateLiteral): string | null => {
  const text = template.quasis
    .map(({ value }) => value.cooked ?? value.raw)
    .join(SQL_PARAMETER)
    .replaceAll(SQL_COMMENT_PATTERN, (_match, quoted?: string) => quoted ?? ' ');
  const tokens = text.match(SQL_TOKEN_PATTERN) ?? [];
  for (const [index, token] of tokens.entries()) {
    if (SQL_LIKE_SYMBOLS.has(token)) {
      return token;
    }
    const isSimilarTo =
      token.toUpperCase() === 'SIMILAR' && tokens[index + 1]?.toUpperCase() === 'TO';
    const keyword = isSimilarTo ? 'SIMILAR TO' : token.toUpperCase();
    const isNegated = tokens[index - 1]?.toUpperCase() === 'NOT';
    const previous = tokens[isNegated ? index - 2 : index - 1];
    const next = tokens[isSimilarTo ? index + 2 : index + 1];
    if (SQL_LIKE_KEYWORDS.has(keyword) && isLikeOperatorPosition(previous, next)) {
      return isNegated ? `NOT ${keyword}` : keyword;
    }
  }
  return null;
};

const isDrizzleSqlTag = (tag: TSESTree.Node, sourceCode: Readonly<TSESLint.SourceCode>): boolean =>
  isModuleReference(tag, sourceCode, isDrizzleSource, [SQL_TAG_NAME], { mutable: true });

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

export const noUnescapedLikePatternRule = createRule<[], 'noUnescapedLikePattern' | 'noRawSqlLike'>(
  {
    name: 'no-unescaped-like-pattern',
    meta: {
      type: 'problem',
      docs: {
        description:
          'Require LIKE / ILIKE pattern arguments to Drizzle operators to be static strings or template literals escaped with escapeLikePattern from @keel/runtime, and disallow LIKE operators inside sql`...`',
      },
      schema: [],
      messages: {
        noUnescapedLikePattern:
          'Drizzle の {{operator}}() に未エスケープの LIKE パターンを渡すことは禁止です。@keel/runtime から escapeLikePattern を import し、`%${escapeLikePattern(q)}%` のようにテンプレートリテラル内で直接エスケープしてください（静的な文字列リテラルはそのまま使用できます）。',
        noRawSqlLike:
          'sql`...` の中で {{operator}} を使うことは禁止です。値をバインドしても % と _ はワイルドカードのまま残ります。@keel/runtime の escapeLikePattern と Drizzle の演算子を使い、ilike(col, `%${escapeLikePattern(q)}%`) のように書いてください（like / notLike / notIlike も同様です）。',
      },
    },
    defaultOptions: [],
    create(context) {
      const { sourceCode } = context;
      return {
        TaggedTemplateExpression(node) {
          const operator = readSqlLikeOperator(node.quasi);
          if (operator !== null && isDrizzleSqlTag(node.tag, sourceCode)) {
            context.report({ node, messageId: 'noRawSqlLike', data: { operator } });
          }
        },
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
  },
);
