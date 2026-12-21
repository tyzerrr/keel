import {
  ASTUtils,
  AST_NODE_TYPES,
  ESLintUtils,
  type ParserServices,
  type TSESLint,
  type TSESTree,
} from '@typescript-eslint/utils';
import { normalizeFilename, readMemberPropertyName, readStaticString } from '../ast.ts';
import { createRule } from '../create-rule.ts';

const FORBIDDEN_DATE_METHODS: ReadonlySet<string> = new Set([
  'toDateString',
  'toLocaleDateString',
  'toLocaleString',
  'toLocaleTimeString',
  'toTimeString',
]);

const GLOBAL_RECEIVERS: ReadonlySet<string> = new Set(['globalThis', 'window', 'self']);

const EXEMPT_FILE_SUFFIXES: readonly string[] = ['packages/ui/src/date-time.tsx'];

const isExemptDateTimeModule = (normalizedFilename: string): boolean =>
  EXEMPT_FILE_SUFFIXES.some(
    (suffix) => normalizedFilename === suffix || normalizedFilename.endsWith(`/${suffix}`),
  );

const isNonDateLiteral = (expression: TSESTree.Expression): boolean =>
  (expression.type === AST_NODE_TYPES.Literal &&
    (typeof expression.value === 'number' || typeof expression.value === 'bigint')) ||
  (expression.type === AST_NODE_TYPES.UnaryExpression &&
    (expression.operator === '-' || expression.operator === '+') &&
    isNonDateLiteral(expression.argument));

const NUMERIC_TYPE_NAMES: ReadonlySet<string> = new Set(['number', 'bigint']);

const isTypedNumericReceiver = (
  services: ParserServices,
  expression: TSESTree.Expression,
): boolean => {
  if (!services.program) {
    return false;
  }
  const checker = services.program.getTypeChecker();
  const type = services.getTypeAtLocation(expression);
  const isNumericType = (part: typeof type): boolean =>
    part.isUnion()
      ? part.types.every(isNumericType)
      : part.isIntersection()
        ? part.types.some(isNumericType)
        : part.isNumberLiteral() ||
          NUMERIC_TYPE_NAMES.has(checker.typeToString(checker.getBaseTypeOfLiteralType(part)));
  return isNumericType(type);
};

const readPropertyKeyName = (property: TSESTree.Property): string | null =>
  !property.computed && property.key.type === AST_NODE_TYPES.Identifier
    ? property.key.name
    : readStaticString(property.key);

const isGlobalObjectPattern = (pattern: TSESTree.Node | undefined): boolean =>
  pattern?.type === AST_NODE_TYPES.ObjectPattern &&
  pattern.parent.type === AST_NODE_TYPES.VariableDeclarator &&
  pattern.parent.init?.type === AST_NODE_TYPES.Identifier &&
  GLOBAL_RECEIVERS.has(pattern.parent.init.name);

const isIntlFromGlobalPattern = (value: TSESTree.Node): boolean =>
  value.parent?.type === AST_NODE_TYPES.Property &&
  value.parent.value === value &&
  readPropertyKeyName(value.parent) === 'Intl' &&
  isGlobalObjectPattern(value.parent.parent);

const isIntlObject = (
  expression: TSESTree.Node | null | undefined,
  scope: TSESLint.Scope.Scope,
  visited: ReadonlySet<string>,
): boolean => {
  if (!expression) {
    return false;
  }
  if (expression.type === AST_NODE_TYPES.MemberExpression) {
    return (
      expression.object.type === AST_NODE_TYPES.Identifier &&
      GLOBAL_RECEIVERS.has(expression.object.name) &&
      readMemberPropertyName(expression) === 'Intl'
    );
  }
  if (expression.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  if (expression.name === 'Intl') {
    return true;
  }
  if (visited.has(expression.name)) {
    return false;
  }
  const variable = ASTUtils.findVariable(scope, expression.name);
  const nextVisited = new Set([...visited, expression.name]);
  return (variable?.defs ?? []).some(
    (definition) =>
      definition.node.type === AST_NODE_TYPES.VariableDeclarator &&
      ((definition.node.id.type === AST_NODE_TYPES.Identifier &&
        isIntlObject(definition.node.init, scope, nextVisited)) ||
        isIntlFromGlobalPattern(definition.name)),
  );
};

const isIntlObjectPattern = (
  pattern: TSESTree.ObjectPattern,
  scope: TSESLint.Scope.Scope,
): boolean =>
  (pattern.parent.type === AST_NODE_TYPES.VariableDeclarator &&
    pattern.parent.id === pattern &&
    isIntlObject(pattern.parent.init, scope, new Set())) ||
  isIntlFromGlobalPattern(pattern);

export const noRawDateFormatRule = createRule({
  name: 'no-raw-date-format',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow timezone-dependent Date formatting and direct Intl.DateTimeFormat; use <DateTime> from @keel/ui or toISOString()',
    },
    schema: [],
    messages: {
      noRawDateFormat:
        '日時の直接フォーマット (.{{method}}) は実行環境のタイムゾーンに依存するため禁止されています。画面では @keel/ui の <DateTime>、API 等では toISOString() (UTC) を使用してください。',
      noIntlDateTimeFormat:
        'Intl.DateTimeFormat の直接使用は禁止されています。画面では @keel/ui の <DateTime>、API 等では toISOString() (UTC) を使用してください。',
    },
  },
  create(context) {
    if (isExemptDateTimeModule(normalizeFilename(context.filename))) {
      return {};
    }
    const services = ESLintUtils.getParserServices(context, true);

    return {
      MemberExpression(node) {
        const property = readMemberPropertyName(node);
        if (property === null) {
          return;
        }
        if (FORBIDDEN_DATE_METHODS.has(property)) {
          if (
            property === 'toLocaleString' &&
            (isNonDateLiteral(node.object) || isTypedNumericReceiver(services, node.object))
          ) {
            return;
          }
          context.report({
            node,
            messageId: 'noRawDateFormat',
            data: { method: property },
          });
          return;
        }
        if (
          property === 'DateTimeFormat' &&
          isIntlObject(node.object, context.sourceCode.getScope(node), new Set())
        ) {
          context.report({
            node,
            messageId: 'noIntlDateTimeFormat',
          });
        }
      },
      Property(node) {
        if (node.parent.type !== AST_NODE_TYPES.ObjectPattern) {
          return;
        }
        const key = readPropertyKeyName(node);
        if (key === null) {
          return;
        }
        if (FORBIDDEN_DATE_METHODS.has(key)) {
          context.report({
            node,
            messageId: 'noRawDateFormat',
            data: { method: key },
          });
          return;
        }
        if (
          key === 'DateTimeFormat' &&
          isIntlObjectPattern(node.parent, context.sourceCode.getScope(node))
        ) {
          context.report({
            node,
            messageId: 'noIntlDateTimeFormat',
          });
        }
      },
    };
  },
});
