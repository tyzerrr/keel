import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { validateZodSchema } from '@keel/runtime';
import {
  KeelQaResetResponseSchema,
  QA_ROLE_HEADER,
  QA_TENANT_HEADER,
  QA_USER_HEADER,
  type QaTenantKey,
  QaTenantKeySchema,
} from '@keel/runtime/qa-protocol';
import { err, ok, Result } from 'neverthrow';
import { z } from 'zod';
import type { ApiPath, FeatureMap, RoleName, SeedScenario } from './featuremap.type.ts';
import type { QaFailure, QaHttpStatus, QaRunId } from './qa.type.ts';
import { newQaFailure } from './qa-guard.ts';
import { redactLocalPaths } from './qa-redact.ts';
import type { QaLocalPaths } from './qa-redact.type.ts';
import {
  QA_SEED_MAX_BODY_BYTES,
  QA_SEED_REDACTED_MARKER,
  QA_SEED_VOLATILE_MARKER,
  type QaSeedContentType,
  QaSeedContentTypeSchema,
  type QaSeedDigest,
  QaSeedDigestSchema,
  type QaSeedErrorCodeText,
  QaSeedErrorCodeTextSchema,
  type QaSeedHeaderMap,
  type QaSeedJsonKey,
  QaSeedJsonKeySchema,
  type QaSeedJsonPath,
  QaSeedJsonPathSchema,
  type QaSeedJsonValue,
  QaSeedJsonValueSchema,
  type QaSeedManifest,
  QaSeedManifestMapSchema,
  QaSeedManifestSchema,
  type QaSeedObservation,
  type QaSeedObservationBody,
  QaSeedObservationBodySchema,
  QaSeedObservationSchema,
  type QaSeedPassListBody,
  type QaSeedPassObservation,
  type QaSeedPassObservationBody,
  type QaSeedPassResult,
  type QaSeedPlan,
  type QaSeedReconciled,
  type QaSeedStep,
  type QaSeedTarget,
  type QaSeedVolatileMarker,
} from './qa-seed.type.ts';

const PATH_VARIABLE_BRACE_PATTERN = /\{[^/]*\}/;

const IDENTIFIER_KEY_PATTERN = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

const PEM_PRIVATE_KEY_PATTERN =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/g;

const URL_CREDENTIALS_PATTERN = /(:\/\/[^\s/:]*):(?!\d{1,5}(?:[/?#]|$))[^\s/"]+@/g;

const JSON_STRING_PROPERTY_PATTERN = /"([^"\\]{1,64})"(\s*:\s*)"(?:[^"\\]|\\.)*(?:"|$)/g;

const FOLDED_SPACE_SOURCE = String.raw`(?:[^\S\r\n]|[\r\n]+[^\S\r\n])+`;

const ONLY_WORD_IN_LINE_SOURCE = String.raw`\S+[^\S\r\n]*(?:[\r\n]|$)`;

const TOKEN_SHAPED_WORD_SOURCE = String.raw`[^\s"',;]{24}|(?=[^\s"',;]{8})[^\s"',;]*(?-i:[a-z][A-Z])|(?=[^\s"',;]{6})[^\s"',;]*[\d_]`;

const DIGEST_PARAMETER_NAME_SOURCE = String.raw`\w+[^\S\r\n]*=`;

const DIGEST_PARAMETERS_SOURCE = String.raw`${DIGEST_PARAMETER_NAME_SOURCE}[^\S\r\n]*(?:["']|[^\s"',;]*[,;])`;

const DIGEST_SECRET_PARAMETER_SOURCE = String.raw`[^\r\n]*\b(?:response|c?nonce|opaque)[^\S\r\n]*=`;

const LINE_BREAK_PATTERN = /[\r\n]/;

const DIGEST_SCHEME_PATTERN = new RegExp(
  String.raw`digest(?<=\bauthorization["']?\s*[:=]\s*["']?digest)(?:${FOLDED_SPACE_SOURCE}(?=${DIGEST_PARAMETER_NAME_SOURCE})|\s+(?=${DIGEST_PARAMETER_NAME_SOURCE})(?=${DIGEST_PARAMETERS_SOURCE}|${ONLY_WORD_IN_LINE_SOURCE}|${TOKEN_SHAPED_WORD_SOURCE}|${DIGEST_SECRET_PARAMETER_SOURCE}))`,
  'gi',
);

const AUTHORIZATION_HEADER_PATTERN = new RegExp(
  String.raw`\b(authorization["']?\s*[:=]\s*["']?)(?:bearer|basic|token|api[-_]?key|digest)(?:${FOLDED_SPACE_SOURCE}|\s+(?=${ONLY_WORD_IN_LINE_SOURCE}|${TOKEN_SHAPED_WORD_SOURCE}))(?:(?:bearer|basic)[^\S\r\n]+)*[^\s"',;]+`,
  'gi',
);

const AUTH_SCHEME_PATTERN = /\b(bearer|basic)\s+(?!(?:bearer|basic)\s)([A-Za-z0-9\-._~+/]+=*)/gi;

const BEARER_ONLY_PATTERN = /^\s*bearer\s+\S{8,}\s*$/i;

const BASE64_PATTERN = /^[A-Za-z0-9+/]{16,}=*$/;

const BASIC_CREDENTIALS_PATTERN = /^[^\p{Cc}\uFFFD]*:[^\p{Cc}\uFFFD]*$/u;

const JWT_PATTERN = /(?<![\w-])((?:[\w-]{0,32}-)?)eyJ[\w-]{2,}\.eyJ[\w-]{2,}\.[\w-]{2,}/g;

const KNOWN_KEY_PATTERN =
  /(?<![A-Za-z0-9])(?:(?:AKIA|ASIA)[A-Z0-9]{16}(?![A-Za-z0-9])|gh[oprsu]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|xox[a-z]-[A-Za-z0-9-]{10,}|[rs]k_(?:live|test)_[A-Za-z0-9]{10,}|sk-(?=[A-Za-z_-]{0,40}\d)[\w-]{32,}|AIza[\w-]{35,}|glpat-[\w-]{20,}(?:\.\w{2,})*|npm_[A-Za-z0-9]{36,})/g;

const SK_PREFIX = 'sk-';

const RANDOM_KEY_PART_PATTERN = /[A-Z_]|[a-z0-9]{20}|[a-z]\d|\d[a-z]|(?:\d\D*){4}/;

const TOKEN_PATTERNS: readonly RegExp[] = [
  PEM_PRIVATE_KEY_PATTERN,
  URL_CREDENTIALS_PATTERN,
  JWT_PATTERN,
];

const PARAMETER_NAME_PATTERN = /(?<![\w.-])([\w.-]+)(?:=|[ \t]{1,4}=[ \t]{1,4})(?!=)/g;

const PARAMETER_VALUE_PATTERN =
  /^(?:(?:bearer|basic|token|api[-_]?key|digest)\s+)?(?:'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|(?:(?![&;,"')\]}]{1,8}(?:\s|$|[\w.-]+=))\S)+)/i;

const NON_SECRET_PARAMETER_VALUES: readonly string[] = ['true', 'false', 'null', 'undefined'];

const KEY_WORD_PATTERN = /[A-Z]+(?![a-z])|[A-Z]?[a-z]+/g;

const SECRET_KEY_ENDINGS: readonly string[] = [
  'dbpass',
  'dbpwd',
  'dsn',
  'jwt',
  'pass',
  'passcode',
  'pwd',
  'sessionid',
  'userpass',
  'userpwd',
];

const SECRET_PARAMETER_ENDINGS: readonly string[] = ['sig', 'signature'];

const SECRET_KEY_PATTERNS: readonly RegExp[] = [
  /password/,
  /passwd/,
  /passphrase/,
  /secret/,
  /token/,
  /apikey/,
  /privatekey/,
  /accesskey/,
  /signingkey/,
  /encryptionkey/,
  /authorization/,
  /cookie/,
  /credential/,
];

const PAGINATION_TOP_LEVEL_KEYS: readonly string[] = [
  'hasMore',
  'limit',
  'nextCursor',
  'page',
  'total',
  'totalPages',
];

const QA_TENANTS: readonly QaTenantKey[] = [...QaTenantKeySchema.options].toSorted((left, right) =>
  left < right ? -1 : Number(left > right),
);

const JsonObjectSchema = z.record(z.string(), QaSeedJsonValueSchema);

const JsonArraySchema = z.array(QaSeedJsonValueSchema);

const UnknownObjectSchema = z.record(z.string(), z.unknown());

const JsonReviverContextSchema = z.object({ source: z.string() });

const compareStrings = (left: string, right: string): number =>
  left < right ? -1 : Number(left > right);

const newDigest = (hex: string): QaSeedDigest => QaSeedDigestSchema.parse(hex);

const newJsonPath = (path: string): QaSeedJsonPath => QaSeedJsonPathSchema.parse(path);

const newJsonKey = (key: string): QaSeedJsonKey => QaSeedJsonKeySchema.parse(key);

const parseErrorCodeText = (code: string): QaSeedErrorCodeText | null => {
  const parsed = QaSeedErrorCodeTextSchema.safeParse(code);
  return parsed.success ? parsed.data : null;
};

const parseContentTypeText = (mediaType: string): QaSeedContentType | null => {
  const parsed = QaSeedContentTypeSchema.safeParse(mediaType);
  return parsed.success ? parsed.data : null;
};

const hasPathVariable = (path: string): boolean => {
  if (PATH_VARIABLE_BRACE_PATTERN.test(path)) {
    return true;
  }
  return path.split('/').some((segment) => segment.startsWith(':'));
};

const hasKeyEnding = (key: string, endings: readonly string[]): boolean => {
  const words = (key.match(KEY_WORD_PATTERN) ?? []).map((word) => word.toLowerCase());
  return [1, 2].some((count) => endings.includes(words.slice(-count).join('')));
};

export const isSecretKey = (key: string): boolean => {
  const normalized = key.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  return (
    SECRET_KEY_PATTERNS.some((pattern) => pattern.test(normalized)) ||
    hasKeyEnding(key, SECRET_KEY_ENDINGS)
  );
};

const isSecretParameter = (name: string): boolean =>
  isSecretKey(name) || hasKeyEnding(name, SECRET_PARAMETER_ENDINGS);

const isTokenShaped = (text: string): boolean =>
  text.length >= 24 ||
  (text.length >= 8 && /[a-z][A-Z]/.test(text)) ||
  (text.length >= 6 && /[\d_]/.test(text));

const isBasicCredentials = (text: string): boolean =>
  BASIC_CREDENTIALS_PATTERN.test(Buffer.from(text, 'base64').toString('utf8')) ||
  (BASE64_PATTERN.test(text) && isTokenShaped(text));

const redactAuthScheme = (matched: string, scheme: string, credentials: string): string => {
  const isSecret =
    scheme.toLowerCase() === 'basic' ? isBasicCredentials(credentials) : isTokenShaped(credentials);
  return isSecret ? QA_SEED_REDACTED_MARKER : matched;
};

const redactJsonStringProperty = (matched: string, name: string, separator: string): string =>
  isSecretKey(name) ? `"${name}"${separator}"${QA_SEED_REDACTED_MARKER}"` : matched;

const redactKnownKey = (matched: string): string =>
  matched.startsWith(SK_PREFIX) && !RANDOM_KEY_PART_PATTERN.test(matched)
    ? matched
    : QA_SEED_REDACTED_MARKER;

const redactParameters = (text: string): string => {
  let redacted = '';
  let end = 0;
  for (const match of text.matchAll(PARAMETER_NAME_PATTERN)) {
    const valueStart = match.index + match[0].length;
    const value =
      match.index < end || !isSecretParameter(match[1] ?? '')
        ? ''
        : (PARAMETER_VALUE_PATTERN.exec(text.slice(valueStart))?.[0] ?? '');
    if (value.length > 0 && !NON_SECRET_PARAMETER_VALUES.includes(value.toLowerCase())) {
      redacted += `${text.slice(end, valueStart)}${QA_SEED_REDACTED_MARKER}`;
      end = valueStart + value.length;
    }
  }
  return `${redacted}${text.slice(end)}`;
};

const redactCredentials = (text: string): string =>
  redactParameters(
    text
      .replace(AUTHORIZATION_HEADER_PATTERN, `$1${QA_SEED_REDACTED_MARKER}`)
      .replace(BEARER_ONLY_PATTERN, QA_SEED_REDACTED_MARKER)
      .replace(AUTH_SCHEME_PATTERN, redactAuthScheme)
      .replace(JWT_PATTERN, `$1${QA_SEED_REDACTED_MARKER}`)
      .replace(KNOWN_KEY_PATTERN, redactKnownKey),
  );

const redactDigestLine = (digest: string): string => {
  const redacted = redactCredentials(digest);
  const [digestLine = ''] = digest.split(LINE_BREAK_PATTERN, 1);
  const [redactedLine = ''] = redacted.split(LINE_BREAK_PATTERN, 1);
  const afterMarker = redactedLine.split(QA_SEED_REDACTED_MARKER).at(-1) ?? '';
  const nextLineRest = digestLine.endsWith(afterMarker) ? '' : afterMarker;
  return `${nextLineRest}${redacted.slice(redactedLine.length)}`;
};

const redactDigestLines = (text: string): string => {
  const [beforeDigest = '', ...digests] = text.split(DIGEST_SCHEME_PATTERN);
  const nextLines = digests.map(redactDigestLine);
  return [
    redactCredentials(beforeDigest),
    ...nextLines.map((lines, index) =>
      nextLines[index - 1] === '' ? lines : `${QA_SEED_REDACTED_MARKER}${lines}`,
    ),
  ].join('');
};

export const redactQaSeedSecrets = (text: string): string =>
  redactDigestLines(
    text
      .replace(PEM_PRIVATE_KEY_PATTERN, QA_SEED_REDACTED_MARKER)
      .replace(URL_CREDENTIALS_PATTERN, `$1:${QA_SEED_REDACTED_MARKER}@`)
      .replace(JSON_STRING_PROPERTY_PATTERN, redactJsonStringProperty),
  );

export const hasQaSecretToken = (text: string): boolean =>
  TOKEN_PATTERNS.some((pattern) => text.search(pattern) !== -1) ||
  text.replace(KNOWN_KEY_PATTERN, redactKnownKey) !== text;

const redactText = (text: string, localPaths: QaLocalPaths): string =>
  redactLocalPaths(redactQaSeedSecrets(text), localPaths);

const parseJsonText = Result.fromThrowable(
  (text: string): unknown =>
    JSON.parse(text, (_key: string, value: unknown, context?: unknown): unknown => {
      if (
        typeof value === 'number' &&
        (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER)
      ) {
        const parsedContext = JsonReviverContextSchema.safeParse(context);
        if (parsedContext.success) {
          return `<number:${parsedContext.data.source}>`;
        }
      }
      return value;
    }),
  (): 'invalid_json' => 'invalid_json',
);

const formatChildPath = (base: string, key: string): string =>
  IDENTIFIER_KEY_PATTERN.test(key) ? `${base}.${key}` : `${base}[${JSON.stringify(key)}]`;

const listDuplicates = (keys: readonly string[]): ReadonlySet<string> => {
  const seen = new Set<string>();
  return new Set(
    keys.filter((key) => {
      const duplicated = seen.has(key);
      seen.add(key);
      return duplicated;
    }),
  );
};

const canonicalizeJsonValue = (
  value: QaSeedJsonValue,
  localPaths: QaLocalPaths,
  isUnderSecretKey = false,
): QaSeedJsonValue => {
  if (typeof value === 'string') {
    return isUnderSecretKey ? QA_SEED_REDACTED_MARKER : redactText(value, localPaths);
  }
  if (typeof value !== 'object' || value === null) {
    return value;
  }
  const parsedArray = JsonArraySchema.safeParse(value);
  if (parsedArray.success) {
    return parsedArray.data.map((item) =>
      canonicalizeJsonValue(item, localPaths, isUnderSecretKey),
    );
  }
  const parsedObject = JsonObjectSchema.safeParse(value);
  if (!parsedObject.success) {
    return value;
  }
  const entries = Object.keys(parsedObject.data)
    .toSorted(compareStrings)
    .map((key): readonly [string, QaSeedJsonValue] => [
      redactText(key, localPaths),
      canonicalizeJsonValue(
        parsedObject.data[key] ?? null,
        localPaths,
        isUnderSecretKey || isSecretKey(key),
      ),
    ]);
  const duplicatedKeys = listDuplicates(entries.map(([key]) => key));
  return Object.fromEntries(
    entries.map(([key, child]) => [key, duplicatedKeys.has(key) ? QA_SEED_REDACTED_MARKER : child]),
  );
};

const canonicalizeRecord = <TInput, TOutput>(
  record: Readonly<Record<string, TInput>>,
  mapKey: (key: string) => string,
  mapValue: (value: TInput) => TOutput,
): Readonly<Record<string, TOutput>> =>
  Object.fromEntries(
    Object.keys(record)
      .toSorted(compareStrings)
      .flatMap((key) => {
        const entry = record[key];
        return entry === undefined ? [] : ([[mapKey(key), mapValue(entry)]] as const);
      }),
  );

const redactAndSortObject = (
  value: unknown,
  localPaths: QaLocalPaths,
): Result<QaSeedJsonValue, string> =>
  validateZodSchema(QaSeedJsonValueSchema, value)
    .mapErr((error) => error.message)
    .map((valid) => canonicalizeJsonValue(valid, localPaths));

export const newQaSeedPlan = (featureMap: FeatureMap): QaSeedPlan => {
  const scenarios: readonly SeedScenario[] = [
    ...new Set(featureMap.features.map((feature) => feature.seedScenario)),
  ].toSorted(compareStrings);
  const roles: readonly RoleName[] = [...new Set(featureMap.roles)].toSorted(compareStrings);
  const paths: readonly ApiPath[] = [
    ...new Set(
      featureMap.allApis
        .filter((api) => api.method === 'GET' && !hasPathVariable(api.path))
        .map((api) => api.path),
    ),
  ].toSorted(compareStrings);
  const targets: readonly QaSeedTarget[] = paths.map((path) => ({ method: 'GET', path }));
  const sha256 = newDigest(createHash('sha256').update(JSON.stringify(featureMap)).digest('hex'));
  const steps: readonly QaSeedStep[] = scenarios.flatMap((scenario) =>
    QA_TENANTS.flatMap((tenant) =>
      roles.flatMap((role) =>
        targets.map(
          (target): QaSeedStep => ({
            scenario,
            tenant,
            role,
            method: target.method,
            path: target.path,
          }),
        ),
      ),
    ),
  );
  return {
    featureMap: {
      schemaVersion: featureMap.schemaVersion,
      sha256,
      scenarios,
      roles,
      targets,
    },
    steps,
  };
};

export const newQaSeedSessionHeaders = (params: {
  readonly manifest: QaSeedManifest;
  readonly tenant: QaTenantKey;
  readonly role: RoleName;
}): QaSeedHeaderMap => {
  const tenantEntry = params.manifest.tenants[params.tenant];
  const tenantId = tenantEntry.tenantId;
  const manifestUserId = Object.hasOwn(tenantEntry.users, params.role)
    ? tenantEntry.users[params.role]
    : undefined;
  const userId = manifestUserId ?? `user-${params.role}-${tenantId}`;
  return {
    [QA_TENANT_HEADER]: tenantId,
    [QA_ROLE_HEADER]: params.role,
    [QA_USER_HEADER]: userId,
  };
};

export const parseQaSeedManifest = (params: {
  readonly raw: unknown;
  readonly expectedScenario: SeedScenario;
  readonly localPaths: QaLocalPaths;
}): Result<QaSeedManifest, QaFailure> => {
  const redact = (text: string): string => redactText(text, params.localPaths);
  return validateZodSchema(KeelQaResetResponseSchema, params.raw)
    .mapErr((error) =>
      newQaFailure({
        category: 'app_setup_error',
        code: 'seed_reset_failed',
        phase: 'OBSERVE',
        message: `シナリオ ${params.expectedScenario} の /__qa/reset 応答が SeedManifest 形式と一致しません: ${error.message}`,
      }),
    )
    .andThen((manifest) => {
      if (String(manifest.scenario) !== String(params.expectedScenario)) {
        return err(
          newQaFailure({
            category: 'app_setup_error',
            code: 'seed_reset_failed',
            phase: 'OBSERVE',
            message: `シナリオ ${params.expectedScenario} のリセットで別のシナリオ名 ${manifest.scenario} が返されました`,
          }),
        );
      }
      const newTenant = (key: QaTenantKey) => ({
        tenantId: redact(manifest.tenants[key].tenantId),
        canary: redact(manifest.tenants[key].canary),
        users: canonicalizeRecord(manifest.tenants[key].users, redact, redact),
      });
      const newCounts = (key: QaTenantKey) =>
        canonicalizeRecord(manifest.counts[key], redact, (entry) => entry);
      const newEntities = (key: QaTenantKey) =>
        canonicalizeRecord(manifest.entities[key], redact, (collection) =>
          canonicalizeRecord(collection, redact, (ref) => ({
            ...ref,
            id: redact(ref.id),
            label: redact(ref.label),
          })),
        );
      return validateZodSchema(QaSeedManifestSchema, {
        scenario: manifest.scenario,
        epoch: manifest.epoch,
        tenants: { 'tenant-a': newTenant('tenant-a'), 'tenant-b': newTenant('tenant-b') },
        counts: { 'tenant-a': newCounts('tenant-a'), 'tenant-b': newCounts('tenant-b') },
        entities: { 'tenant-a': newEntities('tenant-a'), 'tenant-b': newEntities('tenant-b') },
      }).mapErr((error) =>
        newQaFailure({
          category: 'app_setup_error',
          code: 'seed_reset_failed',
          phase: 'OBSERVE',
          message: `シナリオ ${params.expectedScenario} のマニフェスト正規化に失敗しました: ${error.message}`,
        }),
      );
    });
};

const extractClientErrorCode = (
  bodyText: string,
  localPaths: QaLocalPaths,
): QaSeedErrorCodeText | null =>
  parseJsonText(bodyText)
    .andThen((raw) => validateZodSchema(UnknownObjectSchema, raw).mapErr((error) => error.message))
    .match(
      (parsed) => {
        const nested = UnknownObjectSchema.safeParse(parsed.error);
        const rawCode =
          nested.success && typeof nested.data.code === 'string'
            ? nested.data.code
            : typeof parsed.code === 'string'
              ? parsed.code
              : null;
        if (rawCode === null) {
          return null;
        }
        return parseErrorCodeText(redactText(rawCode, localPaths));
      },
      () => null,
    );

const extractPaginationMeta = (
  object: Readonly<Record<string, QaSeedJsonValue>>,
): Readonly<Record<string, QaSeedJsonValue>> | null => {
  const nestedPagination = JsonObjectSchema.safeParse(object.pagination);
  if (nestedPagination.success) {
    return nestedPagination.data;
  }
  const entries = PAGINATION_TOP_LEVEL_KEYS.flatMap((key) => {
    const value = object[key];
    return value === undefined ? [] : ([[key, value]] as const);
  });
  return entries.length === 0 ? null : Object.fromEntries(entries);
};

const extractTopLevelKeys = (value: QaSeedJsonValue): readonly QaSeedJsonKey[] => {
  const parsed = JsonObjectSchema.safeParse(value);
  return parsed.success ? Object.keys(parsed.data).toSorted(compareStrings).map(newJsonKey) : [];
};

const normalizeMediaType = (contentType: string | null | undefined): string | null => {
  if (contentType === null || contentType === undefined) {
    return null;
  }
  const mediaType = (contentType.split(';')[0] ?? '').trim().toLowerCase();
  return mediaType.length === 0 ? null : mediaType;
};

const isJsonMediaType = (mediaType: string): boolean =>
  mediaType === 'application/json' || mediaType === 'text/json' || mediaType.endsWith('+json');

const build2xxPassBody = (value: QaSeedJsonValue): QaSeedPassObservationBody => {
  const objectResult = JsonObjectSchema.safeParse(value);
  if (objectResult.success) {
    const object = objectResult.data;
    const itemsResult = JsonArraySchema.safeParse(object.items);
    if (itemsResult.success) {
      const firstItem = itemsResult.data[0];
      const firstItemObject = JsonObjectSchema.safeParse(firstItem);
      const firstItemKeys = firstItemObject.success
        ? Object.keys(firstItemObject.data).toSorted(compareStrings).map(newJsonKey)
        : [];
      return {
        kind: 'list',
        itemCount: itemsResult.data.length,
        pagination: extractPaginationMeta(object),
        firstItemKeys,
      };
    }
    return {
      kind: 'json',
      value: object,
    };
  }
  return {
    kind: 'json',
    value,
  };
};

export const parseQaSeedPassObservation = (params: {
  readonly step: QaSeedStep;
  readonly status: QaHttpStatus;
  readonly contentType?: string | null;
  readonly bodyText: string;
  readonly localPaths: QaLocalPaths;
}): Result<QaSeedPassObservation, QaFailure> => {
  const { step, status, contentType, bodyText, localPaths } = params;
  const label = `${step.scenario}/${step.tenant}/${step.role} ${step.method} ${step.path}`;
  if (status >= 400 && status <= 499) {
    return ok({
      ...step,
      status,
      body: {
        kind: 'error',
        code: extractClientErrorCode(bodyText, localPaths),
      },
    });
  }
  if (status >= 200 && status <= 299) {
    if (bodyText.trim().length === 0) {
      return ok({
        ...step,
        status,
        body: { kind: 'empty' },
      });
    }
    const mediaType = normalizeMediaType(contentType);
    if (mediaType !== null && !isJsonMediaType(mediaType)) {
      return ok({
        ...step,
        status,
        body: {
          kind: 'non_json',
          contentType: parseContentTypeText(redactText(mediaType, localPaths)),
        },
      });
    }
    const parsedJson = parseJsonText(bodyText).andThen((raw) =>
      redactAndSortObject(raw, localPaths),
    );
    if (parsedJson.isErr()) {
      if (contentType === null) {
        return ok({
          ...step,
          status,
          body: { kind: 'non_json', contentType: null },
        });
      }
      return err(
        newQaFailure({
          category: 'check_failed',
          code: 'seed_response_invalid',
          phase: 'OBSERVE',
          message: `${label} が HTTP ${status} を返しましたが本文 (${Buffer.byteLength(bodyText, 'utf8')} バイト) を JSON として解釈できません`,
        }),
      );
    }
    return ok({
      ...step,
      status,
      body: build2xxPassBody(parsedJson.value),
    });
  }
  return err(
    newQaFailure({
      category: 'check_failed',
      code: 'seed_http_error',
      phase: 'OBSERVE',
      message: `${label} が異常なステータス HTTP ${status} を返しました`,
    }),
  );
};

const containsRunId = (value: string, runIds: readonly QaRunId[]): boolean =>
  runIds.some((runId) => value.includes(runId));

const newVolatileKey = (stableKeys: readonly string[], attempt = 0): string => {
  const candidate = attempt === 0 ? QA_SEED_VOLATILE_MARKER : `<volatile:${attempt}>`;
  return stableKeys.includes(candidate) ? newVolatileKey(stableKeys, attempt + 1) : candidate;
};

const diffValues = (params: {
  readonly left: QaSeedJsonValue;
  readonly right: QaSeedJsonValue;
  readonly path: string;
  readonly volatiles: QaSeedJsonPath[];
  readonly runIds: readonly QaRunId[];
}): QaSeedJsonValue => {
  const { left, right, path, volatiles, runIds } = params;
  if (typeof left === 'string' && typeof right === 'string') {
    if (!Object.is(left, right) || containsRunId(left, runIds) || containsRunId(right, runIds)) {
      volatiles.push(newJsonPath(path));
      return QA_SEED_VOLATILE_MARKER;
    }
    return left;
  }
  const leftArray = JsonArraySchema.safeParse(left);
  const rightArray = JsonArraySchema.safeParse(right);
  if (leftArray.success && rightArray.success) {
    if (leftArray.data.length !== rightArray.data.length) {
      volatiles.push(newJsonPath(path));
      return QA_SEED_VOLATILE_MARKER;
    }
    return leftArray.data.map((item, index) =>
      diffValues({
        left: item,
        right: rightArray.data[index] ?? null,
        path: `${path}[${index}]`,
        volatiles,
        runIds,
      }),
    );
  }
  const leftObject = JsonObjectSchema.safeParse(left);
  const rightObject = JsonObjectSchema.safeParse(right);
  if (leftObject.success && rightObject.success) {
    const keys = [...new Set([...Object.keys(leftObject.data), ...Object.keys(rightObject.data)])];
    const stableKeys = keys.filter(
      (key) =>
        Object.hasOwn(leftObject.data, key) &&
        Object.hasOwn(rightObject.data, key) &&
        !containsRunId(key, runIds),
    );
    const entries = stableKeys.map((key): readonly [string, QaSeedJsonValue] => [
      key,
      diffValues({
        left: leftObject.data[key] ?? null,
        right: rightObject.data[key] ?? null,
        path: formatChildPath(path, key),
        volatiles,
        runIds,
      }),
    ]);
    if (stableKeys.length < keys.length) {
      const volatileKey = newVolatileKey(stableKeys);
      volatiles.push(newJsonPath(formatChildPath(path, volatileKey)));
      entries.push([volatileKey, QA_SEED_VOLATILE_MARKER]);
    }
    return Object.fromEntries(
      entries.toSorted(([leftKey], [rightKey]) => compareStrings(leftKey, rightKey)),
    );
  }
  if (Object.is(left, right)) {
    return left;
  }
  volatiles.push(newJsonPath(path));
  return QA_SEED_VOLATILE_MARKER;
};

const reconcileKeyList = (params: {
  readonly left: readonly QaSeedJsonKey[] | QaSeedVolatileMarker;
  readonly right: readonly QaSeedJsonKey[] | QaSeedVolatileMarker;
  readonly path: string;
  readonly volatiles: QaSeedJsonPath[];
  readonly runIds: readonly QaRunId[];
}): readonly QaSeedJsonKey[] | QaSeedVolatileMarker => {
  const { left, right, path, volatiles, runIds } = params;
  if (
    left !== QA_SEED_VOLATILE_MARKER &&
    right !== QA_SEED_VOLATILE_MARKER &&
    isDeepStrictEqual(left, right) &&
    !left.some((key) => containsRunId(key, runIds))
  ) {
    return left;
  }
  volatiles.push(newJsonPath(path));
  return QA_SEED_VOLATILE_MARKER;
};

const reconcileJsonBody = (params: {
  readonly left: QaSeedJsonValue;
  readonly right: QaSeedJsonValue;
  readonly index: number;
  readonly volatiles: QaSeedJsonPath[];
  readonly runIds: readonly QaRunId[];
}): QaSeedObservationBody => {
  const { left, right, index, volatiles, runIds } = params;
  const bodyVolatiles: QaSeedJsonPath[] = [];
  const merged = diffValues({
    left,
    right,
    path: `$.observations[${index}].body.value`,
    volatiles: bodyVolatiles,
    runIds,
  });
  const serializedBytes = Buffer.byteLength(JSON.stringify(merged), 'utf8');
  if (serializedBytes <= QA_SEED_MAX_BODY_BYTES) {
    volatiles.push(...bodyVolatiles);
    return {
      kind: 'json',
      truncated: false,
      value: merged,
    };
  }
  return {
    kind: 'truncated',
    truncated: true,
    keys: reconcileKeyList({
      left: extractTopLevelKeys(left),
      right: extractTopLevelKeys(right),
      path: `$.observations[${index}].body.keys`,
      volatiles,
      runIds,
    }),
  };
};

const reconcileListBody = (params: {
  readonly left: QaSeedPassListBody;
  readonly right: QaSeedPassListBody;
  readonly path: string;
  readonly volatiles: QaSeedJsonPath[];
  readonly runIds: readonly QaRunId[];
}) => {
  const { left, right, path, volatiles, runIds } = params;
  return {
    kind: left.kind,
    itemCount: diffValues({
      left: left.itemCount,
      right: right.itemCount,
      path: `${path}.itemCount`,
      volatiles,
      runIds,
    }),
    pagination: diffValues({
      left: left.pagination,
      right: right.pagination,
      path: `${path}.pagination`,
      volatiles,
      runIds,
    }),
    firstItemKeys: reconcileKeyList({
      left: left.firstItemKeys,
      right: right.firstItemKeys,
      path: `${path}.firstItemKeys`,
      volatiles,
      runIds,
    }),
  };
};

const reconcileObservation = (params: {
  readonly first: QaSeedPassObservation;
  readonly second: QaSeedPassObservation;
  readonly index: number;
  readonly volatiles: QaSeedJsonPath[];
  readonly runIds: readonly QaRunId[];
}): Result<QaSeedObservation, QaFailure> => {
  const { first, second, index, volatiles, runIds } = params;
  if (
    first.scenario !== second.scenario ||
    first.tenant !== second.tenant ||
    first.role !== second.role ||
    first.method !== second.method ||
    first.path !== second.path
  ) {
    return err(
      newQaFailure({
        category: 'check_failed',
        code: 'seed_status_unstable',
        phase: 'OBSERVE',
        message: `1 回目と 2 回目の観測対象が index=${index} で一致しません`,
      }),
    );
  }
  if (first.status !== second.status) {
    return err(
      newQaFailure({
        category: 'check_failed',
        code: 'seed_status_unstable',
        phase: 'OBSERVE',
        message: `${first.scenario}/${first.tenant}/${first.role} ${first.method} ${first.path} のステータスが 1 回目 (${first.status}) と 2 回目 (${second.status}) で一致しません`,
      }),
    );
  }
  if (first.body.kind !== second.body.kind) {
    return err(
      newQaFailure({
        category: 'check_failed',
        code: 'seed_status_unstable',
        phase: 'OBSERVE',
        message: `${first.scenario}/${first.tenant}/${first.role} ${first.method} ${first.path} の応答の形が 1 回目 (${first.body.kind}) と 2 回目 (${second.body.kind}) で一致しません`,
      }),
    );
  }
  if (first.body.kind === 'json' && second.body.kind === 'json') {
    const mergedBody = reconcileJsonBody({
      left: first.body.value,
      right: second.body.value,
      index,
      volatiles,
      runIds,
    });
    return validateZodSchema(QaSeedObservationSchema, {
      scenario: first.scenario,
      tenant: first.tenant,
      role: first.role,
      method: first.method,
      path: first.path,
      status: first.status,
      body: mergedBody,
    }).mapErr((error) =>
      newQaFailure({
        category: 'check_failed',
        code: 'seed_status_unstable',
        phase: 'OBSERVE',
        message: `2 回の観測結果の統合に失敗しました: ${error.message}`,
      }),
    );
  }
  return Result.combine([
    validateZodSchema(QaSeedJsonValueSchema, first.body),
    validateZodSchema(QaSeedJsonValueSchema, second.body),
  ])
    .mapErr((error) =>
      newQaFailure({
        category: 'check_failed',
        code: 'seed_response_invalid',
        phase: 'OBSERVE',
        message: `観測結果の比較に失敗しました: ${error.message}`,
      }),
    )
    .andThen(([leftJson, rightJson]) => {
      const path = `$.observations[${index}].body`;
      const mergedBody =
        first.body.kind === 'list' && second.body.kind === 'list'
          ? reconcileListBody({ left: first.body, right: second.body, path, volatiles, runIds })
          : diffValues({ left: leftJson, right: rightJson, path, volatiles, runIds });
      return validateZodSchema(QaSeedObservationBodySchema, mergedBody)
        .andThen((body) =>
          validateZodSchema(QaSeedObservationSchema, {
            scenario: first.scenario,
            tenant: first.tenant,
            role: first.role,
            method: first.method,
            path: first.path,
            status: first.status,
            body,
          }),
        )
        .mapErr((error) =>
          newQaFailure({
            category: 'check_failed',
            code: 'seed_status_unstable',
            phase: 'OBSERVE',
            message: `2 回の観測結果の統合に失敗しました: ${error.message}`,
          }),
        );
    });
};

export const reconcileQaSeedPasses = (params: {
  readonly first: QaSeedPassResult;
  readonly second: QaSeedPassResult;
  readonly runId: QaRunId;
  readonly secondRunId?: QaRunId;
}): Result<QaSeedReconciled, QaFailure> => {
  const { first, second, runId, secondRunId } = params;
  const runIds: readonly QaRunId[] = secondRunId === undefined ? [runId] : [runId, secondRunId];
  if (first.observations.length !== second.observations.length) {
    return err(
      newQaFailure({
        category: 'check_failed',
        code: 'seed_status_unstable',
        phase: 'OBSERVE',
        message: `1 回目 (${first.observations.length} 件) と 2 回目 (${second.observations.length} 件) の観測件数が一致しません`,
      }),
    );
  }
  const volatiles: QaSeedJsonPath[] = [];
  const mergedManifests = Result.combine([
    validateZodSchema(QaSeedJsonValueSchema, first.manifests),
    validateZodSchema(QaSeedJsonValueSchema, second.manifests),
  ])
    .mapErr((error) =>
      newQaFailure({
        category: 'check_failed',
        code: 'seed_reset_failed',
        phase: 'OBSERVE',
        message: `マニフェストの比較に失敗しました: ${error.message}`,
      }),
    )
    .andThen(([leftManifests, rightManifests]) => {
      const merged = diffValues({
        left: leftManifests,
        right: rightManifests,
        path: '$.manifests',
        volatiles,
        runIds,
      });
      return validateZodSchema(QaSeedManifestMapSchema, merged).mapErr((error) =>
        newQaFailure({
          category: 'check_failed',
          code: 'seed_reset_failed',
          phase: 'OBSERVE',
          message: `2 回のマニフェスト統合に失敗しました: ${error.message}`,
        }),
      );
    });

  return mergedManifests.andThen((manifests) =>
    Result.combine(
      first.observations.map((firstObs, index) => {
        const secondObs = second.observations[index];
        return secondObs === undefined
          ? err(
              newQaFailure({
                category: 'check_failed',
                code: 'seed_status_unstable',
                phase: 'OBSERVE',
                message: `2 回目の観測 index=${index} が欠落しています`,
              }),
            )
          : reconcileObservation({ first: firstObs, second: secondObs, index, volatiles, runIds });
      }),
    ).map((observations) => ({
      manifests,
      observations,
      volatiles: [...new Set(volatiles)].toSorted(compareStrings),
    })),
  );
};
