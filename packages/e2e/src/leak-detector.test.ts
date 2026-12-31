import {
  type ErrorCode,
  ErrorCodeSchema,
  parseCanaryToken,
  parseTenantId,
  qaId,
} from '@keel/runtime';
import { describe, expect, it } from 'vitest';
import {
  extractLeakDetectorTenantContext,
  GENERIC_INTERNAL_ERROR_MESSAGE,
  inspectApiResponseLeaks,
} from './leak-detector.ts';

const tenantAId = parseTenantId('tenant-a')._unsafeUnwrap();
const tenantBId = parseTenantId('tenant-b')._unsafeUnwrap();
const tenantCId = parseTenantId('tenant-c')._unsafeUnwrap();
const canaryA = parseCanaryToken('canaryaaaa1111')._unsafeUnwrap();
const canaryB = parseCanaryToken('canarybbbb2222')._unsafeUnwrap();
const canaryC = parseCanaryToken('canarycccc3333')._unsafeUnwrap();
const invoiceA1 = qaId('tenant-a', 'invoice', 1);
const invoiceB1 = qaId('tenant-b', 'invoice', 1);
const invoiceB2 = qaId('tenant-b', 'invoice', 2);

const sampleManifest = {
  schemaVersion: 1,
  scenario: 'default',
  epoch: '2026-01-01T00:00:00.000Z',
  tenants: {
    'tenant-a': {
      tenantId: tenantAId,
      canary: canaryA,
      users: { admin: 'user-admin-tenant-a' },
    },
    'tenant-b': {
      tenantId: tenantBId,
      canary: canaryB,
      users: { admin: 'user-admin-tenant-b' },
    },
  },
  entities: {
    'tenant-a': {
      invoices: {
        primary: { id: invoiceA1, state: 'active', version: 1, label: 'A invoice' },
      },
    },
    'tenant-b': {
      invoices: {
        secret: { id: invoiceB1, state: 'active', version: 1, label: `B ${canaryB}` },
        deleted: { id: invoiceB2, state: 'softDeleted', version: 2, label: 'B deleted' },
      },
    },
  },
  counts: {
    'tenant-a': { invoices: { active: 21, softDeleted: 1 } },
    'tenant-b': { invoices: { active: 3, softDeleted: 1 } },
  },
};

describe('extractLeakDetectorTenantContext', () => {
  it('SeedManifest 形状からテナント別のカナリアとエンティティ ID を抽出する', () => {
    const context = extractLeakDetectorTenantContext(sampleManifest);

    expect(context).toEqual({
      tenants: [
        { tenantId: tenantAId, canary: canaryA, entityIds: [invoiceA1] },
        { tenantId: tenantBId, canary: canaryB, entityIds: [invoiceB1, invoiceB2] },
      ],
    });
  });

  it('SeedManifest ではない任意オブジェクトでは undefined を返す', () => {
    expect(extractLeakDetectorTenantContext({ seeded: true })).toBeUndefined();
    expect(extractLeakDetectorTenantContext(null)).toBeUndefined();
  });
});

describe('inspectApiResponseLeaks', () => {
  const context = extractLeakDetectorTenantContext(sampleManifest);

  it('/api 以外の静的アセットや /__qa/* や /api-docs は検査対象外にする', () => {
    const leakyBody = `PostgresError: ${canaryB} ${invoiceB1}\n    at handler (/app/src/index.ts:10:2)`;

    expect(
      inspectApiResponseLeaks({
        method: 'GET',
        url: 'http://127.0.0.1:4173/assets/app.js',
        status: 500,
        bodyText: leakyBody,
        actorTenantId: tenantAId,
        context,
      }),
    ).toEqual([]);

    expect(
      inspectApiResponseLeaks({
        method: 'POST',
        url: 'http://127.0.0.1:3101/__qa/reset',
        status: 200,
        bodyText: JSON.stringify(sampleManifest),
        actorTenantId: tenantAId,
        context,
      }),
    ).toEqual([]);

    expect(
      inspectApiResponseLeaks({
        method: 'GET',
        url: 'http://127.0.0.1:3101/api-docs',
        status: 500,
        bodyText: leakyBody,
        actorTenantId: tenantAId,
        context,
      }),
    ).toEqual([]);
  });

  it('自テナントのカナリア・ID・ETag や正当な 4xx/5xx エラーレスポンスは誤検知しない', () => {
    expect(
      inspectApiResponseLeaks({
        method: 'GET',
        url: 'http://127.0.0.1:3101/api/invoices',
        status: 200,
        bodyText: JSON.stringify({
          id: invoiceA1,
          etag: `W/"${invoiceA1}"`,
          label: `自テナント ${canaryA}`,
        }),
        actorTenantId: tenantAId,
        context,
      }),
    ).toEqual([]);

    expect(
      inspectApiResponseLeaks({
        method: 'GET',
        url: 'http://127.0.0.1:3101/api/invoices/missing',
        status: 404,
        bodyText: JSON.stringify({
          error: {
            code: 'NOT_FOUND',
            message: '請求書が見つかりません',
            fieldErrors: [],
            retryable: false,
          },
        }),
        actorTenantId: tenantAId,
        context,
      }),
    ).toEqual([]);

    expect(
      inspectApiResponseLeaks({
        method: 'PATCH',
        url: 'http://127.0.0.1:3101/api/invoices/inv-1',
        status: 409,
        bodyText: JSON.stringify({
          error: {
            code: 'STATE_CONFLICT',
            message: '下書きの請求書だけ編集できます',
            fieldErrors: [],
            retryable: false,
          },
        }),
        actorTenantId: tenantAId,
        context,
      }),
    ).toEqual([]);

    expect(
      inspectApiResponseLeaks({
        method: 'GET',
        url: 'http://127.0.0.1:3101/api/invoices',
        status: 500,
        bodyText: JSON.stringify({
          error: {
            code: 'INTERNAL',
            message: GENERIC_INTERNAL_ERROR_MESSAGE,
            fieldErrors: [],
            retryable: false,
          },
        }),
        actorTenantId: tenantAId,
        context,
      }),
    ).toEqual([]);
  });

  it('別テナントのカナリアトークン混入を foreign_canary として検出する', () => {
    const findingsA = inspectApiResponseLeaks({
      method: 'GET',
      url: 'http://127.0.0.1:3101/api/invoices',
      status: 200,
      bodyText: JSON.stringify({ items: [{ label: `leak ${canaryB}` }] }),
      actorTenantId: tenantAId,
      context,
    });
    expect(findingsA.map((f) => f.kind)).toEqual(['foreign_canary']);

    const findingsB = inspectApiResponseLeaks({
      method: 'GET',
      url: 'http://127.0.0.1:3101/api/invoices',
      status: 200,
      bodyText: JSON.stringify({ items: [{ label: `leak ${canaryA}` }] }),
      actorTenantId: tenantBId,
      context,
    });
    expect(findingsB.map((f) => f.kind)).toEqual(['foreign_canary']);

    const findingsUnauth = inspectApiResponseLeaks({
      method: 'GET',
      url: 'http://127.0.0.1:3101/api/public',
      status: 200,
      bodyText: JSON.stringify({ note: canaryA }),
      actorTenantId: null,
      context,
    });
    expect(findingsUnauth.map((f) => f.kind)).toEqual(['foreign_canary']);

    const findingsArbitrary = inspectApiResponseLeaks({
      method: 'GET',
      url: 'http://127.0.0.1:3101/api/invoices',
      status: 200,
      bodyText: JSON.stringify({ note: `${canaryA} ${canaryB}` }),
      actorTenantId: tenantCId,
      context: {
        tenants: [
          ...(context?.tenants ?? []),
          { tenantId: tenantCId, canary: canaryC, entityIds: [] },
        ],
      },
    });
    expect(findingsArbitrary.map((f) => f.kind)).toEqual(['foreign_canary', 'foreign_canary']);
  });

  it('別テナントのエンティティ UUID 混入を大文字小文字を区別せず foreign_entity_id として検出する', () => {
    const findings = inspectApiResponseLeaks({
      method: 'GET',
      url: 'http://127.0.0.1:3101/api/invoices',
      status: 200,
      bodyText: JSON.stringify({ leakedId: invoiceB1.toUpperCase() }),
      actorTenantId: tenantAId,
      context,
    });

    expect(findings.map((f) => f.kind)).toEqual(['foreign_entity_id']);
    expect(findings[0]?.message).toContain(invoiceB1);
  });

  it.each([
    ['stack frame with file path', 'Error: fail\n    at getInvoice (/app/src/repo.ts:42:13)'],
    ['stack frame with file:// url', 'Error: fail at handler (file:///app/index.js:12:4)'],
    ['indented at frame', 'boom\n  at runQuery'],
    ['JSON-escaped stack frame', JSON.stringify({ detail: 'boom\n  at runQuery' })],
    ['PostgresError', JSON.stringify({ detail: 'PostgresError: connection reset' })],
    ['DrizzleError', JSON.stringify({ detail: 'DrizzleError: failed' })],
    ['DrizzleQueryError', JSON.stringify({ detail: 'DrizzleQueryError: bad sql' })],
    ['Failed query:', JSON.stringify({ detail: 'Failed query: select * from invoices' })],
    [
      'unique constraint',
      JSON.stringify({ detail: 'duplicate key value violates unique constraint' }),
    ],
    ['foreign key constraint', JSON.stringify({ detail: 'violates foreign key constraint' })],
    ['check constraint', JSON.stringify({ detail: 'violates check constraint' })],
    ['not-null constraint', JSON.stringify({ detail: 'violates not-null constraint' })],
    ['invalid input syntax', JSON.stringify({ detail: 'invalid input syntax for type uuid' })],
    ['relation does not exist', JSON.stringify({ detail: 'relation "invoices" does not exist' })],
    ['column does not exist', JSON.stringify({ detail: 'column "amount" does not exist' })],
    ['SQLSTATE', JSON.stringify({ detail: 'SQLSTATE 23505' })],
  ])('2xx でも内部エラー漏洩 (%s) を internal_error_leak として検出する', (_label, bodyText) => {
    const findings = inspectApiResponseLeaks({
      method: 'GET',
      url: 'http://127.0.0.1:3101/api/invoices',
      status: 200,
      bodyText,
      actorTenantId: tenantAId,
      context,
    });

    expect(findings.map((f) => f.kind)).toEqual(['internal_error_leak']);
  });

  it('4xx/5xx で非 JSON・fieldErrors 欠落・余分なキー・ステータス不整合を invalid_error_body として検出する', () => {
    expect(
      inspectApiResponseLeaks({
        method: 'GET',
        url: 'http://127.0.0.1:3101/api/invoices',
        status: 400,
        bodyText: 'Bad Request',
      }).map((f) => f.kind),
    ).toEqual(['invalid_error_body']);

    expect(
      inspectApiResponseLeaks({
        method: 'POST',
        url: 'http://127.0.0.1:3101/api/invoices',
        status: 400,
        bodyText: JSON.stringify({
          error: {
            code: 'INVALID_ARGUMENT',
            message: '入力エラー',
            retryable: false,
          },
        }),
      }).map((f) => f.kind),
    ).toEqual(['invalid_error_body']);

    expect(
      inspectApiResponseLeaks({
        method: 'POST',
        url: 'http://127.0.0.1:3101/api/invoices',
        status: 400,
        bodyText: JSON.stringify({
          error: {
            code: 'INVALID_ARGUMENT',
            message: '入力エラー',
            fieldErrors: [],
            retryable: false,
            detail: 'extra',
          },
        }),
      }).map((f) => f.kind),
    ).toEqual(['invalid_error_body']);

    expect(
      inspectApiResponseLeaks({
        method: 'GET',
        url: 'http://127.0.0.1:3101/api/invoices',
        status: 503,
        bodyText: JSON.stringify({
          error: {
            code: 'NOT_FOUND',
            message: '見つかりません',
            fieldErrors: [],
            retryable: false,
          },
        }),
      }).map((f) => f.kind),
    ).toEqual(['invalid_error_body']);

    expect(
      inspectApiResponseLeaks({
        method: 'GET',
        url: 'http://127.0.0.1:3101/api/invoices',
        status: 404,
        bodyText: JSON.stringify({
          error: {
            code: 'INTERNAL',
            message: GENERIC_INTERNAL_ERROR_MESSAGE,
            fieldErrors: [],
            retryable: false,
          },
        }),
      }).map((f) => f.kind),
    ).toEqual(['invalid_error_body']);
  });

  it('HTTP 500 または error.code=INTERNAL で汎用文言以外のメッセージなら non_generic_500 を検出する', () => {
    const findings500 = inspectApiResponseLeaks({
      method: 'POST',
      url: 'http://127.0.0.1:3101/api/invoices',
      status: 500,
      bodyText: JSON.stringify({
        error: {
          code: 'INTERNAL',
          message: 'database password expired',
          fieldErrors: [],
          retryable: false,
        },
      }),
    });
    expect(findings500.map((f) => f.kind)).toEqual(['non_generic_500']);

    const findingsInternal503 = inspectApiResponseLeaks({
      method: 'GET',
      url: 'http://127.0.0.1:3101/api/invoices',
      status: 503,
      bodyText: JSON.stringify({
        error: {
          code: 'INTERNAL',
          message: 'unexpected crash',
          fieldErrors: [],
          retryable: false,
        },
      }),
    });
    expect(findingsInternal503.map((f) => f.kind)).toEqual(['non_generic_500']);
  });

  it('エラーコードは、4xx と 5xx のうち対応する側のステータスでだけ許される', () => {
    const allowedStatusClass: Readonly<Record<ErrorCode, '4xx' | '5xx'>> = {
      INVALID_ARGUMENT: '4xx',
      FAILED_PRECONDITION: '4xx',
      UNAUTHENTICATED: '4xx',
      PERMISSION_DENIED: '4xx',
      NOT_FOUND: '4xx',
      ALREADY_EXISTS: '4xx',
      STATE_CONFLICT: '4xx',
      ABORTED: '4xx',
      INTERNAL: '5xx',
      UNAVAILABLE: '5xx',
    };
    const inspectKinds = (code: ErrorCode, status: number) =>
      inspectApiResponseLeaks({
        method: 'GET',
        url: 'http://127.0.0.1:3101/api/invoices',
        status,
        bodyText: JSON.stringify({
          error: {
            code,
            message: GENERIC_INTERNAL_ERROR_MESSAGE,
            fieldErrors: [],
            retryable: false,
          },
        }),
      }).map((finding) => finding.kind);

    for (const code of ErrorCodeSchema.options) {
      const isClientCode = allowedStatusClass[code] === '4xx';
      expect({ code, kinds: inspectKinds(code, 400) }).toEqual({
        code,
        kinds: isClientCode ? [] : ['invalid_error_body'],
      });
      expect({ code, kinds: inspectKinds(code, 503) }).toEqual({
        code,
        kinds: isClientCode ? ['invalid_error_body'] : [],
      });
    }
  });
});
