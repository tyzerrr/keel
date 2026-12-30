import { Result } from 'neverthrow';
import { newInternalError } from './errors.ts';
import type { InternalError } from './errors.type.ts';
import { type OpenApiDocumentJson, OpenApiDocumentJsonSchema } from './http.type.ts';
import { validateZodSchema } from './validate-zod-schema.ts';

const OPENAPI_JSON_INDENT = 2;
const OPENAPI_JSON_LINE_WIDTH = 100;

const compareOpenApiKeys = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

const isZeroWidthCodePoint = (cp: number): boolean =>
  (cp >= 0x0300 && cp <= 0x036f) ||
  (cp >= 0xfe00 && cp <= 0xfe0f) ||
  cp === 0x200b ||
  cp === 0x200c ||
  cp === 0x200d ||
  cp === 0xfeff;

const EMOJI_PRESENTATION_PATTERN = /^\p{Emoji_Presentation}$/u;

const isWideCodePoint = (cp: number): boolean =>
  (cp <= 0xffff && EMOJI_PRESENTATION_PATTERN.test(String.fromCodePoint(cp))) ||
  (cp >= 0x1100 && cp <= 0x115f) ||
  cp === 0x2329 ||
  cp === 0x232a ||
  (cp >= 0x2e80 && cp <= 0x303e) ||
  (cp >= 0x3040 && cp <= 0xa4cf) ||
  (cp >= 0xac00 && cp <= 0xd7a3) ||
  (cp >= 0xf900 && cp <= 0xfaff) ||
  (cp >= 0xfe10 && cp <= 0xfe19) ||
  (cp >= 0xfe30 && cp <= 0xfe6f) ||
  (cp >= 0xff01 && cp <= 0xff60) ||
  (cp >= 0xffe0 && cp <= 0xffe6) ||
  (cp >= 0x1f300 && cp <= 0x1faff) ||
  (cp >= 0x20000 && cp <= 0x3fffd);

const measureDisplayWidth = (text: string): number =>
  Array.from(text).reduce((total, char) => {
    const cp = char.codePointAt(0);
    if (cp === undefined || isZeroWidthCodePoint(cp)) {
      return total;
    }
    return total + (isWideCodePoint(cp) ? 2 : 1);
  }, 0);

const formatJsonPrimitive = (value: string | number | boolean | null): string =>
  typeof value === 'number' ? JSON.stringify(value).replace('e+', 'e') : JSON.stringify(value);

const fillNumberLines = (values: readonly number[], indent: number): readonly string[] => {
  const prefix = ' '.repeat(indent);
  return values
    .map((value, index) => `${formatJsonPrimitive(value)}${index < values.length - 1 ? ',' : ''}`)
    .reduce<readonly string[]>((lines, token) => {
      const last = lines.at(-1);
      return last !== undefined && last.length + 1 + token.length <= OPENAPI_JSON_LINE_WIDTH
        ? [...lines.slice(0, -1), `${last} ${token}`]
        : [...lines, `${prefix}${token}`];
    }, []);
};

const tryFormatInlineJson = (value: unknown): string | null => {
  if (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'number' ||
    typeof value === 'string'
  ) {
    return formatJsonPrimitive(value);
  }
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return '[]';
    }
    const items = value.flatMap((item) => {
      const formatted = tryFormatInlineJson(item);
      return formatted === null ? [] : [formatted];
    });
    return items.length === value.length ? `[${items.join(', ')}]` : null;
  }
  if (typeof value === 'object') {
    return Object.keys(value).length === 0 ? '{}' : null;
  }
  return 'null';
};

const formatDeterministicJson = (
  value: unknown,
  indent: number,
  startColumn: number,
  hasTrailingComma: boolean,
): string => {
  if (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'number' ||
    typeof value === 'string'
  ) {
    return formatJsonPrimitive(value);
  }
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return '[]';
    }
    const inline = tryFormatInlineJson(value);
    if (
      inline !== null &&
      startColumn + measureDisplayWidth(inline) + (hasTrailingComma ? 1 : 0) <=
        OPENAPI_JSON_LINE_WIDTH
    ) {
      return inline;
    }
    const childIndent = indent + OPENAPI_JSON_INDENT;
    const numbers = value.flatMap((item) => (typeof item === 'number' ? [item] : []));
    if (numbers.length === value.length) {
      return `[\n${fillNumberLines(numbers, childIndent).join('\n')}\n${' '.repeat(indent)}]`;
    }
    const childPrefix = ' '.repeat(childIndent);
    const lines = value.map((item, index) => {
      const itemHasComma = index < value.length - 1;
      const formatted = formatDeterministicJson(item, childIndent, childIndent, itemHasComma);
      return `${childPrefix}${formatted}${itemHasComma ? ',' : ''}`;
    });
    return `[\n${lines.join('\n')}\n${' '.repeat(indent)}]`;
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value).toSorted(([leftKey], [rightKey]) =>
      compareOpenApiKeys(leftKey, rightKey),
    );
    if (entries.length === 0) {
      return '{}';
    }
    const childIndent = indent + OPENAPI_JSON_INDENT;
    const childPrefix = ' '.repeat(childIndent);
    const lines = entries.map(([key, entryValue], index) => {
      const entryHasComma = index < entries.length - 1;
      const keyPrefix = `${JSON.stringify(key)}: `;
      const formattedValue = formatDeterministicJson(
        entryValue,
        childIndent,
        childIndent + measureDisplayWidth(keyPrefix),
        entryHasComma,
      );
      return `${childPrefix}${keyPrefix}${formattedValue}${entryHasComma ? ',' : ''}`;
    });
    return `{\n${lines.join('\n')}\n${' '.repeat(indent)}}`;
  }
  return 'null';
};

const normalizeJson = Result.fromThrowable(
  (value: unknown): unknown => JSON.parse(JSON.stringify(value)),
  newInternalError,
);

export const formatOpenApiJson = (doc: unknown): Result<OpenApiDocumentJson, InternalError> =>
  normalizeJson(doc).andThen((normalized) =>
    validateZodSchema(
      OpenApiDocumentJsonSchema,
      `${formatDeterministicJson(normalized, 0, 0, false)}\n`,
    ).mapErr(newInternalError),
  );
