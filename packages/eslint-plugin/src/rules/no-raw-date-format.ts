import {
  AST_NODE_TYPES,
  ESLintUtils,
  type ParserServices,
  type TSESTree,
} from '@typescript-eslint/utils';
import { normalizeFilename } from '../ast.ts';
import { createRule } from '../create-rule.ts';
import {
  readResolvedMemberName,
  readResolvedPropertyKeyName,
  traceBindingTarget,
  traceOrigins,
} from '../origin.ts';
import type { ValueOrigin } from '../origin.type.ts';

const FORBIDDEN_DATE_METHODS: ReadonlySet<string> = new Set([
  'toDateString',
  'toLocaleDateString',
  'toLocaleString',
  'toLocaleTimeString',
  'toTimeString',
]);

const GLOBAL_RECEIVERS: ReadonlySet<string | null> = new Set([
  'globalThis',
  'global',
  'window',
  'self',
]);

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

const isIntlOrigin = ({ node, path }: ValueOrigin): boolean => {
  if (node.type !== AST_NODE_TYPES.Identifier) {
    return false;
  }
  const names = [node.name, ...path];
  return names.at(-1) === 'Intl' && names.slice(0, -1).every((name) => GLOBAL_RECEIVERS.has(name));
};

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
    const { sourceCode } = context;
    const services = ESLintUtils.getParserServices(context, true);

    return {
      MemberExpression(node) {
        const property = readResolvedMemberName(node, sourceCode);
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
          traceOrigins(node.object, sourceCode, { mutable: true }).some(isIntlOrigin)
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
        const key = readResolvedPropertyKeyName(node, sourceCode);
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
          traceBindingTarget(node.parent, sourceCode, { mutable: true }).some(isIntlOrigin)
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
