import { type ErrorCode, HTTP_ERROR_MAPPING } from '@keel/runtime';
import type { AnyTableRecordId } from '@keel/runtime/record-id';
import { Result } from 'neverthrow';
import {
  type LeakDetectorContext,
  type LeakFinding,
  type LeakFindingKind,
  type LeakInspectionInput,
  type LeakTenantProfile,
  LooseApiErrorBodySchema,
  SeedManifestLeakSourceSchema,
  StrictApiErrorBodySchema,
} from './leak-detector.type.ts';

export const GENERIC_INTERNAL_ERROR_MESSAGE = 'サーバーエラーが発生しました';

export const EMPTY_LEAK_DETECTOR_CONTEXT: LeakDetectorContext = {
  tenants: [],
};

const HTTP_ERROR_ENTRIES = Object.values(HTTP_ERROR_MAPPING);

export const SERVER_ERROR_CODES: ReadonlySet<ErrorCode> = new Set(
  HTTP_ERROR_ENTRIES.filter((entry) => entry.status >= 500).map((entry) => entry.code),
);

export const CLIENT_ERROR_CODES: ReadonlySet<ErrorCode> = new Set(
  HTTP_ERROR_ENTRIES.filter((entry) => entry.status >= 400 && entry.status < 500).map(
    (entry) => entry.code,
  ),
);

const INTERNAL_ERROR_LEAK_PATTERNS: readonly {
  readonly label: string;
  readonly pattern: RegExp;
}[] = [
  {
    label: 'スタックトレース (ファイルパス付きフレーム)',
    pattern: /\bat\s+[^\n]+\((?:file:\/\/|\/|[A-Za-z]:\\)[^)\n]+:\d+:\d+\)/,
  },
  {
    label: 'スタックトレース (at フレーム)',
    pattern: /(?:\n|\\n)\s+at\s+\S+/,
  },
  { label: 'PostgresError', pattern: /\bPostgresError\b/ },
  { label: 'DrizzleError', pattern: /\bDrizzleError\b/ },
  { label: 'DrizzleQueryError', pattern: /\bDrizzleQueryError\b/ },
  { label: 'Failed query:', pattern: /Failed query:/ },
  {
    label: 'PostgreSQL 一意制約エラー',
    pattern: /duplicate key value violates unique constraint/,
  },
  {
    label: 'PostgreSQL 外部キー制約エラー',
    pattern: /violates foreign key constraint/,
  },
  {
    label: 'PostgreSQL CHECK 制約エラー',
    pattern: /violates check constraint/,
  },
  {
    label: 'PostgreSQL NOT NULL 制約エラー',
    pattern: /violates not-null constraint/,
  },
  {
    label: 'PostgreSQL 型変換エラー',
    pattern: /invalid input syntax for type/,
  },
  {
    label: 'PostgreSQL relation 未存在エラー',
    pattern: /relation\s+(?:"|\\")[^"\\]+(?:"|\\")\s+does not exist/,
  },
  {
    label: 'PostgreSQL column 未存在エラー',
    pattern: /column\s+(?:"|\\")[^"\\]+(?:"|\\")\s+does not exist/,
  },
  { label: 'SQLSTATE', pattern: /\bSQLSTATE\b/ },
];

const parseJsonSafely = Result.fromThrowable(
  (text: string): unknown => JSON.parse(text),
  () => 'invalid_json',
);

const extractUrlPathname = (rawUrl: string): string | undefined => {
  if (rawUrl.startsWith('/') && !rawUrl.startsWith('//')) {
    return URL.parse(rawUrl, 'http://localhost')?.pathname;
  }
  return URL.parse(rawUrl)?.pathname;
};

export const isApiPathname = (pathname: string | undefined): boolean =>
  pathname !== undefined && (pathname === '/api' || pathname.startsWith('/api/'));

export const isApiUrl = (rawUrl: string): boolean => isApiPathname(extractUrlPathname(rawUrl));

const collectUniqueEntityIds = (
  collections:
    | Readonly<Record<string, Readonly<Record<string, { readonly id: AnyTableRecordId }>>>>
    | undefined,
): readonly AnyTableRecordId[] => {
  if (collections === undefined) {
    return [];
  }
  const seen = new Set<string>();
  const ids: AnyTableRecordId[] = [];
  for (const group of Object.values(collections)) {
    for (const ref of Object.values(group)) {
      const normalized = ref.id.toLowerCase();
      if (!seen.has(normalized)) {
        seen.add(normalized);
        ids.push(ref.id);
      }
    }
  }
  return ids;
};

export const extractLeakDetectorTenantContext = (
  seedData: unknown,
): LeakDetectorContext | undefined => {
  const parsed = SeedManifestLeakSourceSchema.safeParse(seedData);
  if (!parsed.success) {
    return undefined;
  }
  const tenants: LeakTenantProfile[] = Object.entries(parsed.data.tenants).map(
    ([tenantKey, tenant]) => ({
      tenantId: tenant.tenantId,
      canary: tenant.canary,
      entityIds: collectUniqueEntityIds(parsed.data.entities?.[tenantKey]),
    }),
  );
  return tenants.length > 0 ? { tenants } : undefined;
};

const newLeakFinding = (
  input: LeakInspectionInput,
  kind: LeakFindingKind,
  message: string,
): LeakFinding => ({
  kind,
  method: input.method,
  url: input.url,
  status: input.status,
  message,
});

const selectForeignTenants = (input: LeakInspectionInput): readonly LeakTenantProfile[] => {
  const tenants = input.context?.tenants ?? [];
  if (input.actorTenantId === undefined || input.actorTenantId === null) {
    return tenants;
  }
  return tenants.filter((tenant) => tenant.tenantId !== input.actorTenantId);
};

const detectForeignTenantLeaks = (input: LeakInspectionInput): readonly LeakFinding[] => {
  const lowerBody = input.bodyText.toLowerCase();
  const foreignTenants = selectForeignTenants(input);
  const findings: LeakFinding[] = [];

  for (const tenant of foreignTenants) {
    if (lowerBody.includes(tenant.canary.toLowerCase())) {
      findings.push(
        newLeakFinding(
          input,
          'foreign_canary',
          `別テナント (${tenant.tenantId}) のカナリアトークン (${tenant.canary}) がレスポンスに漏洩しました`,
        ),
      );
    }
    for (const entityId of tenant.entityIds) {
      if (lowerBody.includes(entityId.toLowerCase())) {
        findings.push(
          newLeakFinding(
            input,
            'foreign_entity_id',
            `別テナント (${tenant.tenantId}) のレコード ID (${entityId}) がレスポンスに漏洩しました`,
          ),
        );
      }
    }
  }

  return findings;
};

const detectInternalErrorLeaks = (input: LeakInspectionInput): readonly LeakFinding[] => {
  const matched = INTERNAL_ERROR_LEAK_PATTERNS.find(({ pattern }) => pattern.test(input.bodyText));
  if (matched === undefined) {
    return [];
  }
  return [
    newLeakFinding(
      input,
      'internal_error_leak',
      `内部エラー情報 (${matched.label}) がレスポンスボディに漏洩しました`,
    ),
  ];
};

const classifyErrorCode = (
  code: (typeof HTTP_ERROR_MAPPING)[keyof typeof HTTP_ERROR_MAPPING]['code'],
): 'client' | 'server' => (SERVER_ERROR_CODES.has(code) ? 'server' : 'client');

const matchesStatusClass = (status: number, code: ErrorCode): boolean =>
  (status >= 500 ? 'server' : 'client') === classifyErrorCode(code);

const detectErrorContractViolations = (input: LeakInspectionInput): readonly LeakFinding[] => {
  if (input.status < 400) {
    return [];
  }

  const parsedJson = parseJsonSafely(input.bodyText);
  if (parsedJson.isErr()) {
    return [
      newLeakFinding(
        input,
        'invalid_error_body',
        `HTTP ${String(input.status)} のエラーレスポンスが有効な JSON ではありません`,
      ),
    ];
  }

  const strictParsed = StrictApiErrorBodySchema.safeParse(parsedJson.value);
  if (!strictParsed.success) {
    const findings: LeakFinding[] = [
      newLeakFinding(
        input,
        'invalid_error_body',
        `HTTP ${String(input.status)} のエラーレスポンスが厳密な ApiErrorBody 契約に違反しています`,
      ),
    ];
    const loose = LooseApiErrorBodySchema.safeParse(parsedJson.value);
    if (
      loose.success &&
      (input.status === 500 || loose.data.error.code === 'INTERNAL') &&
      loose.data.error.message !== undefined &&
      loose.data.error.message !== GENERIC_INTERNAL_ERROR_MESSAGE
    ) {
      findings.push(
        newLeakFinding(
          input,
          'non_generic_500',
          `HTTP 500 / INTERNAL エラーのメッセージが汎用文言 (${GENERIC_INTERNAL_ERROR_MESSAGE}) ではありません: ${loose.data.error.message}`,
        ),
      );
    }
    return findings;
  }

  const findings: LeakFinding[] = [];
  const { code, message } = strictParsed.data.error;

  if (!matchesStatusClass(input.status, code)) {
    findings.push(
      newLeakFinding(
        input,
        'invalid_error_body',
        `HTTP ${String(input.status)} に対して不整合なエラーコード (${code}) が返されました`,
      ),
    );
  }

  if ((input.status === 500 || code === 'INTERNAL') && message !== GENERIC_INTERNAL_ERROR_MESSAGE) {
    findings.push(
      newLeakFinding(
        input,
        'non_generic_500',
        `HTTP 500 / INTERNAL エラーのメッセージが汎用文言 (${GENERIC_INTERNAL_ERROR_MESSAGE}) ではありません: ${message}`,
      ),
    );
  }

  return findings;
};

export const inspectApiResponseLeaks = (input: LeakInspectionInput): readonly LeakFinding[] => {
  if (!isApiUrl(input.url)) {
    return [];
  }
  return [
    ...detectForeignTenantLeaks(input),
    ...detectInternalErrorLeaks(input),
    ...detectErrorContractViolations(input),
  ];
};
