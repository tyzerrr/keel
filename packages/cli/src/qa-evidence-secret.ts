import { isUtf8 } from 'node:buffer';
import { isDeepStrictEqual } from 'node:util';
import {
  QA_NOW_COOKIE,
  QA_ROLE_COOKIE,
  QA_TENANT_COOKIE,
  QA_USER_COOKIE,
} from '@keel/runtime/qa-protocol';
import { err, ok, Result } from 'neverthrow';
import { z } from 'zod';
import type {
  QaEvidenceRedaction,
  QaSecretValue,
  QaTraceInspection,
  QaTraceIssue,
} from './qa-evidence-secret.type.ts';
import { QaSecretValueSchema } from './qa-evidence-secret.type.ts';
import { redactLocalPaths } from './qa-redact.ts';
import { QA_SEED_REDACTED_MARKER } from './qa-seed.type.ts';
import { hasQaSecretToken, isSecretKey, redactQaSeedSecrets } from './qa-seed-plan.ts';
import { readQaZip } from './qa-zip.ts';
import type { QaZipEntry } from './qa-zip.type.ts';

const BINARY_MARKER = '<binary>';

const NON_SECRET_VALUES: ReadonlySet<string> = new Set(['undefined']);

const JSON_TEXT = String.raw`(?:[^"\\]|\\.)*`;

const NAMED_VALUE_PATTERN = new RegExp(
  String.raw`("name":\s*"(${JSON_TEXT})",\s*"value":\s*")(${JSON_TEXT})"`,
  'g',
);

const ENCODED_TEXT_PATTERN = /("(?:body|buffer)":\s*")([A-Za-z0-9+/]+={0,2})"/g;

const ENCODED_KEYS: ReadonlySet<string> = new Set(['body', 'buffer']);

const QA_COOKIES: ReadonlySet<string> = new Set([
  QA_NOW_COOKIE,
  QA_ROLE_COOKIE,
  QA_TENANT_COOKIE,
  QA_USER_COOKIE,
]);

const IMAGE_SIGNATURES: readonly Buffer[] = [
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from([0xff, 0xd8, 0xff]),
];

const JsonArraySchema = z.array(z.unknown());

const JsonObjectSchema = z.record(z.string(), z.unknown());

const NamedValueSchema = z.object({ name: z.string(), value: z.string() });

const decodeUrlText = Result.fromThrowable(
  (text: string): string => decodeURIComponent(text),
  () => 'invalid_url_text' as const,
);

const omitUndecodable = (): readonly string[] => [];

const listUrlPasswords = (value: string): readonly string[] => {
  const url = value.includes('://') ? URL.parse(value) : null;
  return url === null || url.password === url.username
    ? []
    : [
        url.password,
        ...decodeUrlText(url.password).match((password) => [password], omitUndecodable),
      ];
};

export const listQaSecretValues = (
  env: Readonly<Record<string, string | undefined>>,
): readonly QaSecretValue[] => {
  const candidates = Object.entries(env).flatMap(([name, value]) =>
    value === undefined ? [] : [...(isSecretKey(name) ? [value] : []), ...listUrlPasswords(value)],
  );
  return [...new Set(candidates)].flatMap((candidate) => {
    const parsed = QaSecretValueSchema.safeParse(candidate);
    return parsed.success && !NON_SECRET_VALUES.has(candidate) ? [parsed.data] : [];
  });
};

const listBase64Forms = (value: string): readonly string[] =>
  [0, 1, 2].flatMap((shift) => {
    const bytes = Buffer.concat([Buffer.alloc(shift), Buffer.from(value)]);
    const firstWholeCharacter = Math.ceil((shift * 8) / 6);
    const wholeCharacters = Math.floor((bytes.length * 8) / 6);
    return (['base64', 'base64url'] as const).map((encoding) =>
      bytes.toString(encoding).slice(firstWholeCharacter, wholeCharacters),
    );
  });

const listSecretForms = (secrets: readonly QaSecretValue[]): readonly string[] =>
  [
    ...new Set(
      secrets.flatMap((secret) => [
        secret,
        JSON.stringify(secret).slice(1, -1),
        encodeURIComponent(secret),
        ...listBase64Forms(secret),
      ]),
    ),
  ].toSorted((left, right) => right.length - left.length);

export const hasQaSecretValue = (params: {
  readonly content: Uint8Array;
  readonly secrets: readonly QaSecretValue[];
}): boolean => {
  const { content, secrets } = params;
  const buffer = Buffer.from(content.buffer, content.byteOffset, content.byteLength);
  return listSecretForms(secrets).some((form) => buffer.includes(form));
};

const isQaCookieText = (text: string): boolean =>
  text.split(';').every((pair) => QA_COOKIES.has(pair.split('=')[0]?.trim() ?? ''));

const isSecretNamedValue = ({ name, value }: z.infer<typeof NamedValueSchema>): boolean =>
  value.length > 0 && isSecretKey(name) && !(/^cookie$/i.test(name) && isQaCookieText(value));

const redactShapes = (text: string): string =>
  redactQaSeedSecrets(
    text.replace(
      NAMED_VALUE_PATTERN,
      (matched: string, head: string, name: string, value: string) =>
        isSecretNamedValue({ name, value }) ? `${head}${QA_SEED_REDACTED_MARKER}"` : matched,
    ),
  );

const findLine = (
  text: string,
  { line, from }: { readonly line: string; readonly from: number },
): number => {
  if (from === 0 && text.startsWith(`${line}\n`)) {
    return 0;
  }
  const found = text.indexOf(`\n${line}\n`, Math.max(from - 1, 0));
  return found === -1 ? -1 : found + 1;
};

const splitJsonBlocks = (text: string): readonly string[] => {
  const lines = `${text}\n`;
  const parts: string[] = [];
  let offset = 0;
  let start = findLine(lines, { line: '{', from: 0 });
  while (start !== -1) {
    const end = findLine(lines, { line: '}', from: start });
    if (end === -1) {
      break;
    }
    parts.push(text.slice(offset, start), text.slice(start, end + 1));
    offset = end + 1;
    start = findLine(lines, { line: '{', from: offset });
  }
  return [...parts, text.slice(offset)];
};

const newTextRedactor = ({ secrets, localPaths }: QaEvidenceRedaction) => {
  const forms = listSecretForms(secrets);
  const redactValues = (text: string): string =>
    forms.reduce((current, form) => current.replaceAll(form, QA_SEED_REDACTED_MARKER), text);
  const redactPlain = (text: string): string => {
    const redacted = redactShapes(redactValues(text));
    return redacted.includes('/') ? redactLocalPaths(redacted, localPaths) : redacted;
  };

  const redactEncoded = (encoded: string): string => {
    const content = Buffer.from(encoded, 'base64');
    if (content.toString('base64') !== encoded) {
      return redactPlain(encoded);
    }
    if (!isUtf8(content)) {
      return BINARY_MARKER;
    }
    const text = content.toString('utf8');
    const redacted = redactJson(text) ?? redactLines(text);
    return redacted === text ? encoded : Buffer.from(redacted).toString('base64');
  };

  const redactValue = (value: unknown, key: string): unknown => {
    if (typeof value === 'string') {
      return isSecretKey(key) && value.length > 0
        ? QA_SEED_REDACTED_MARKER
        : ENCODED_KEYS.has(key)
          ? redactEncoded(value)
          : redactPlain(value);
    }
    const list = JsonArraySchema.safeParse(value);
    if (list.success) {
      return list.data.map((item) => redactValue(item, key));
    }
    const object = JsonObjectSchema.safeParse(value);
    if (!object.success) {
      return value;
    }
    const named = NamedValueSchema.safeParse(value);
    const hidesValue = named.success && isSecretNamedValue(named.data);
    return Object.fromEntries(
      Object.entries(object.data).map(([name, child]) => [
        name,
        hidesValue && name === 'value' ? QA_SEED_REDACTED_MARKER : redactValue(child, name),
      ]),
    );
  };

  const redactParsed = Result.fromThrowable(
    (text: string): string => {
      const parsed: unknown = JSON.parse(text);
      const redacted = redactValue(parsed, '');
      return isDeepStrictEqual(redacted, parsed)
        ? text
        : JSON.stringify(redacted, null, text.includes('\n') ? 2 : undefined);
    },
    () => 'json_unreadable' as const,
  );

  const redactJson = (text: string): string | null =>
    redactParsed(text).match(redactValues, () => null);

  const redactLines = (text: string): string =>
    redactPlain(
      text.replace(
        ENCODED_TEXT_PATTERN,
        (_matched: string, head: string, encoded: string) => `${head}${redactEncoded(encoded)}"`,
      ),
    );

  return (text: string): string =>
    splitJsonBlocks(text)
      .map((part, index) => (index % 2 === 1 ? redactJson(part) : null) ?? redactLines(part))
      .join('');
};

export const redactQaEvidenceText = (text: string, redaction: QaEvidenceRedaction): string =>
  newTextRedactor(redaction)(text);

export const isQaImage = (content: Uint8Array): boolean =>
  IMAGE_SIGNATURES.some((signature) => signature.equals(content.subarray(0, signature.length)));

const hasSecretShape = ({ name, content }: QaZipEntry): boolean => {
  if (isQaImage(content)) {
    return false;
  }
  const text = Buffer.from(content).toString('utf8');
  return name.startsWith('src/') ? hasQaSecretToken(text) : redactShapes(text) !== text;
};

export const inspectQaTrace = ({ trace, secrets }: QaTraceInspection): Result<void, QaTraceIssue> =>
  readQaZip(trace)
    .mapErr((): QaTraceIssue => 'trace_unreadable')
    .andThen((entries): Result<void, QaTraceIssue> => {
      if (!entries.some(({ name }) => name.endsWith('.trace'))) {
        return err('trace_unreadable');
      }
      const hasSecret =
        hasQaSecretValue({ content: trace, secrets }) ||
        entries.some(
          (entry) => hasQaSecretValue({ content: entry.content, secrets }) || hasSecretShape(entry),
        );
      return hasSecret ? err('secret_found') : ok(undefined);
    });
