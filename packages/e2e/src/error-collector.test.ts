import {
  type ErrorCode,
  newInvalidArgumentError,
  parseCanaryToken,
  parseTenantId,
  qaId,
} from '@keel/runtime';
import { err, ok } from 'neverthrow';
import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  collectIdValuesWithoutRecursion,
  createErrorCollector,
  newConsoleErrorMessage,
  newRuleViolationMessage,
  parseExpectedResponseRule,
  parseObservedResponse,
  parseOpenApiPathTemplate,
  parseRequestUrl,
} from './error-collector.ts';
import type {
  ApiErrorCode,
  ErrorCollector,
  ExpectableStatus,
  ExpectedResponseRuleInput,
  OpenApiPathTemplate,
  ServerErrorCode,
} from './error-collector.type.ts';
import { GENERIC_INTERNAL_ERROR_MESSAGE } from './leak-detector.ts';
import { parseQaRole } from './qa-session.ts';

const tenantA = parseTenantId('tenant-a')._unsafeUnwrap();
const tenantB = parseTenantId('tenant-b')._unsafeUnwrap();
const roleAdmin = parseQaRole('admin')._unsafeUnwrap();
const canaryA = parseCanaryToken('canaryaaaa1111')._unsafeUnwrap();
const canaryB = parseCanaryToken('canarybbbb2222')._unsafeUnwrap();
const invoiceB1 = qaId('tenant-b', 'invoice', 1);

const apiErrorJson = (code: string, message = 'エラーが発生しました', retryable = false): string =>
  JSON.stringify({
    error: {
      code,
      message,
      fieldErrors: [],
      retryable,
    },
  });

const observed = (params: {
  readonly status: number;
  readonly method?: string;
  readonly url?: string;
  readonly bodyText?: string;
  readonly via?: 'page' | 'apiRequest';
  readonly actor?: { readonly tenant: typeof tenantA; readonly role: typeof roleAdmin } | null;
}) =>
  parseObservedResponse({
    status: params.status,
    method: params.method ?? 'GET',
    url: params.url ?? 'http://127.0.0.1:3101/api/invoices',
    bodyText: params.bodyText ?? '',
    via: params.via ?? 'page',
    actor: params.actor ?? null,
  })._unsafeUnwrap();

const requestUrl = (raw: string) => parseRequestUrl(raw)._unsafeUnwrap();

describe('parseExpectedResponseRule / 型制約', () => {
  it('4xx 期待ステータスと runtime 定義の 4xx エラーコードおよび OpenAPI パステンプレートのみ受け入れる', () => {
    expectTypeOf<ExpectableStatus>().toEqualTypeOf<400 | 401 | 403 | 404 | 409>();
    expectTypeOf<ApiErrorCode>().toEqualTypeOf<Exclude<ErrorCode, ServerErrorCode>>();
    expectTypeOf<ApiErrorCode | ServerErrorCode>().toEqualTypeOf<ErrorCode>();
    expectTypeOf<ApiErrorCode & ServerErrorCode>().toBeNever();
    expectTypeOf<{
      readonly method: 'GET';
      readonly route: '/api/invoices/{id}';
      readonly status: 500;
      readonly code: 'INTERNAL';
    }>().not.toExtend<ExpectedResponseRuleInput>();
    expectTypeOf<{
      readonly method: 'PATCH';
      readonly route: '/api/invoices/{id}';
      readonly status: 400;
      readonly code: 'STATE_CONFLICT';
    }>().not.toExtend<ExpectedResponseRuleInput>();
    expectTypeOf<{
      readonly method: 'PATCH';
      readonly route: OpenApiPathTemplate;
      readonly status: 400;
      readonly code: 'STATE_CONFLICT';
      readonly count: { readonly exactly: 1 };
    }>().not.toExtend<Parameters<ErrorCollector['expectResponse']>[0]>();
    expectTypeOf<{
      readonly method: 'PATCH';
      readonly route: '/api/invoices/{id}';
      readonly status: 400;
      readonly code: 'ABORTED';
    }>().not.toExtend<ExpectedResponseRuleInput>();
    expectTypeOf<{
      readonly method: 'POST';
      readonly route: '/api/invoices';
      readonly status: 409;
      readonly code: 'INVALID_ARGUMENT';
    }>().not.toExtend<ExpectedResponseRuleInput>();
    expectTypeOf<{
      readonly method: 'PATCH';
      readonly route: '/api/invoices/{id}';
      readonly status: 409;
      readonly code: 'STATE_CONFLICT';
    }>().toExtend<ExpectedResponseRuleInput>();

    expect(
      parseExpectedResponseRule({
        method: 'GET',
        route: '/api/invoices/{id}',
        status: 404,
        code: 'NOT_FOUND',
      }),
    ).toEqual(
      ok({
        method: 'GET',
        route: '/api/invoices/{id}',
        status: 404,
        code: 'NOT_FOUND',
        count: { exactly: 1 },
      }),
    );

    expect(
      parseExpectedResponseRule({
        method: 'POST',
        route: '/api/clients/{clientId}/contacts/{contactId}',
        status: 409,
        code: 'ABORTED',
        count: { atLeast: 1 },
      }),
    ).toEqual(
      ok({
        method: 'POST',
        route: '/api/clients/{clientId}/contacts/{contactId}',
        status: 409,
        code: 'ABORTED',
        count: { atLeast: 1 },
      }),
    );

    expect(
      parseExpectedResponseRule({
        method: 'PATCH',
        route: '/api/invoices/{id}',
        status: 409,
        code: 'STATE_CONFLICT',
      }),
    ).toEqual(
      ok({
        method: 'PATCH',
        route: '/api/invoices/{id}',
        status: 409,
        code: 'STATE_CONFLICT',
        count: { exactly: 1 },
      }),
    );
  });

  it('status と code のありえない組を実行時にも拒否する', () => {
    expect(
      parseExpectedResponseRule({
        method: 'PATCH',
        route: '/api/invoices/{id}',
        status: 400,
        code: 'STATE_CONFLICT',
      })._unsafeUnwrapErr().kind,
    ).toBe('InvalidArgument');

    expect(
      parseExpectedResponseRule({
        method: 'PATCH',
        route: '/api/invoices/{id}',
        status: 400,
        code: 'ABORTED',
      })._unsafeUnwrapErr().kind,
    ).toBe('InvalidArgument');

    expect(
      parseExpectedResponseRule({
        method: 'POST',
        route: '/api/invoices',
        status: 409,
        code: 'INVALID_ARGUMENT',
      })._unsafeUnwrapErr().kind,
    ).toBe('InvalidArgument');
  });

  it('期待できないステータスを拒否する文言は、ステータスを列挙せず 4xx 系とだけ伝える', () => {
    expect(
      parseExpectedResponseRule({
        method: 'GET',
        route: '/api/invoices/{id}',
        status: 500,
        code: 'NOT_FOUND',
      }),
    ).toEqual(
      err(
        newInvalidArgumentError(
          '期待レスポンスのステータスは 4xx 系ステータスのいずれかで指定してください',
        ),
      ),
    );
  });

  it('2xx/3xx/5xx や INTERNAL/UNAVAILABLE や不正なルートテンプレートを拒否する', () => {
    expect(
      parseExpectedResponseRule({
        method: 'GET',
        route: '/api/invoices',
        status: 500,
        code: 'NOT_FOUND',
      })._unsafeUnwrapErr().kind,
    ).toBe('InvalidArgument');

    expect(
      parseExpectedResponseRule({
        method: 'GET',
        route: '/api/invoices',
        status: 200,
        code: 'NOT_FOUND',
      })._unsafeUnwrapErr().kind,
    ).toBe('InvalidArgument');

    expect(
      parseExpectedResponseRule({
        method: 'GET',
        route: '/api/invoices',
        status: 400,
        code: 'INTERNAL',
      })._unsafeUnwrapErr().kind,
    ).toBe('InvalidArgument');

    expect(
      parseExpectedResponseRule({
        method: 'GET',
        route: '/api/invoices',
        status: 400,
        code: 'UNAVAILABLE',
      })._unsafeUnwrapErr().kind,
    ).toBe('InvalidArgument');

    expect(parseOpenApiPathTemplate('/api/invoices/')._unsafeUnwrapErr().kind).toBe(
      'InvalidArgument',
    );
    expect(parseOpenApiPathTemplate('/api/invoices?page=1')._unsafeUnwrapErr().kind).toBe(
      'InvalidArgument',
    );
    expect(parseOpenApiPathTemplate('/api//invoices')._unsafeUnwrapErr().kind).toBe(
      'InvalidArgument',
    );
    expect(parseOpenApiPathTemplate('/invoices')._unsafeUnwrapErr().kind).toBe('InvalidArgument');
    expect(
      parseExpectedResponseRule({
        method: 'GET',
        route: '/api/invoices',
        status: 404,
        code: 'NOT_FOUND',
        count: { exactly: 0 },
      })._unsafeUnwrapErr().kind,
    ).toBe('InvalidArgument');
  });
});

describe('createErrorCollector expectResponse & 失格判定', () => {
  it('初期状態では空レポートで disqualified が false になる', () => {
    const collector = createErrorCollector();

    expect(collector.report()).toEqual({
      consoleErrors: [],
      pageErrors: [],
      serverErrors: [],
      disqualifications: [],
      observations: [],
      disqualified: false,
    });
  });

  it('2xx の /api レスポンスは observations に記録され、失格にはならない', () => {
    const collector = createErrorCollector();

    collector.recordResponse(
      observed({
        status: 200,
        method: 'GET',
        url: 'http://127.0.0.1:3101/api/invoices?page=1',
        bodyText: JSON.stringify({ items: [] }),
        via: 'page',
        actor: { tenant: tenantA, role: roleAdmin },
      }),
    );

    const report = collector.report();
    expect(report.disqualified).toBe(false);
    expect(report.disqualifications).toEqual([]);
    expect(report.observations).toEqual([
      {
        method: 'GET',
        path: '/api/invoices',
        status: 200,
        via: 'page',
        actor: { tenant: tenantA, role: roleAdmin },
        declared: false,
      },
    ]);
  });

  it('未宣言の /api 4xx は undeclared_client_error で失格になる', () => {
    const collector = createErrorCollector();

    collector.recordResponse(
      observed({
        status: 404,
        method: 'GET',
        url: 'http://127.0.0.1:3101/api/invoices/missing',
        bodyText: apiErrorJson('NOT_FOUND', '見つかりません'),
      }),
    );

    const report = collector.report();
    expect(report.disqualified).toBe(true);
    expect(report.disqualifications.map((d) => d.kind)).toEqual(['undeclared_client_error']);
    expect(report.observations[0]?.declared).toBe(false);
  });

  it('expectResponse で宣言した 4xx が method・route・status・code 完全一致なら通過し declared=true になる', () => {
    const collector = createErrorCollector();
    collector.expectResponse({
      method: 'GET',
      route: '/api/invoices/{id}',
      status: 404,
      code: 'NOT_FOUND',
    });

    collector.recordResponse(
      observed({
        status: 404,
        method: 'GET',
        url: 'http://127.0.0.1:3101/api/invoices/inv-123',
        bodyText: apiErrorJson('NOT_FOUND', '見つかりません'),
      }),
    );

    const report = collector.report();
    expect(report.disqualified).toBe(false);
    expect(report.disqualifications).toEqual([]);
    expect(report.observations[0]?.declared).toBe(true);
  });

  it('expectResponse で宣言した 409 STATE_CONFLICT が一致すれば失格にならず declared=true になる', () => {
    const collector = createErrorCollector();
    collector.expectResponse({
      method: 'PATCH',
      route: '/api/invoices/{id}',
      status: 409,
      code: 'STATE_CONFLICT',
    });

    collector.recordResponse(
      observed({
        status: 409,
        method: 'PATCH',
        url: 'http://127.0.0.1:3101/api/invoices/inv-123',
        bodyText: apiErrorJson('STATE_CONFLICT', '下書きの請求書だけ編集できます'),
      }),
    );

    const report = collector.report();
    expect(report.disqualified).toBe(false);
    expect(report.disqualifications).toEqual([]);
    expect(report.observations[0]?.declared).toBe(true);
  });

  it('より具体的なリテラルセグメントを持つルートテンプレートを {param} より優先して消費する', () => {
    const collector = createErrorCollector();
    collector.expectResponse({
      method: 'GET',
      route: '/api/invoices/{id}',
      status: 404,
      code: 'NOT_FOUND',
    });
    collector.expectResponse({
      method: 'GET',
      route: '/api/invoices/summary',
      status: 404,
      code: 'NOT_FOUND',
    });

    collector.recordResponse(
      observed({
        status: 404,
        method: 'GET',
        url: 'http://127.0.0.1:3101/api/invoices/summary',
        bodyText: apiErrorJson('NOT_FOUND'),
      }),
    );
    collector.recordResponse(
      observed({
        status: 404,
        method: 'GET',
        url: 'http://127.0.0.1:3101/api/invoices/abc-1',
        bodyText: apiErrorJson('NOT_FOUND'),
      }),
    );

    const report = collector.report();
    expect(report.disqualified).toBe(false);
    expect(report.observations.every((obs) => obs.declared)).toBe(true);
  });

  it('error.code が一致しない 4xx は expectResponse を消費せず未消費・未宣言の両方で失格になる', () => {
    const collector = createErrorCollector();
    collector.expectResponse({
      method: 'POST',
      route: '/api/invoices',
      status: 400,
      code: 'INVALID_ARGUMENT',
    });

    collector.recordResponse(
      observed({
        status: 400,
        method: 'POST',
        url: 'http://127.0.0.1:3101/api/invoices',
        bodyText: apiErrorJson('FAILED_PRECONDITION'),
      }),
    );

    const report = collector.report();
    expect(report.disqualified).toBe(true);
    expect(report.disqualifications.map((d) => d.kind)).toEqual([
      'undeclared_client_error',
      'unconsumed_expectation',
    ]);
  });

  it('expectResponse が未消費なら unconsumed_expectation、exactly 超過なら expectation_overflow で失格になる', () => {
    const unconsumedCollector = createErrorCollector();
    unconsumedCollector.expectResponse({
      method: 'GET',
      route: '/api/invoices/{id}',
      status: 404,
      code: 'NOT_FOUND',
      count: { atLeast: 1 },
    });
    expect(unconsumedCollector.report().disqualifications.map((d) => d.kind)).toEqual([
      'unconsumed_expectation',
    ]);

    const overflowCollector = createErrorCollector();
    overflowCollector.expectResponse({
      method: 'GET',
      route: '/api/invoices/{id}',
      status: 404,
      code: 'NOT_FOUND',
      count: { exactly: 1 },
    });
    overflowCollector.recordResponse(
      observed({
        status: 404,
        method: 'GET',
        url: 'http://127.0.0.1:3101/api/invoices/1',
        bodyText: apiErrorJson('NOT_FOUND'),
      }),
    );
    overflowCollector.recordResponse(
      observed({
        status: 404,
        method: 'GET',
        url: 'http://127.0.0.1:3101/api/invoices/1',
        bodyText: apiErrorJson('NOT_FOUND'),
      }),
    );
    expect(overflowCollector.report().disqualifications.map((d) => d.kind)).toEqual([
      'expectation_overflow',
    ]);
  });

  it('count: { atLeast: 1 } は 1 回以上何度一致しても通過する', () => {
    const collector = createErrorCollector();
    collector.expectResponse({
      method: 'POST',
      route: '/api/invoices',
      status: 409,
      code: 'ABORTED',
      count: { atLeast: 1 },
    });

    for (let i = 0; i < 4; i += 1) {
      collector.recordResponse(
        observed({
          status: 409,
          method: 'POST',
          url: 'http://127.0.0.1:3101/api/invoices',
          bodyText: apiErrorJson('ABORTED', '競合しました', true),
          via: 'page',
        }),
      );
    }

    const report = collector.report();
    expect(report.disqualified).toBe(false);
    expect(report.disqualifications).toEqual([]);
  });

  it('5xx レスポンスは常に server_error で失格になる（非 /api でも検出）', () => {
    const collector = createErrorCollector();
    collector.recordResponse(
      observed({
        status: 500,
        method: 'GET',
        url: 'http://127.0.0.1:3101/api/invoices',
        bodyText: apiErrorJson('INTERNAL', GENERIC_INTERNAL_ERROR_MESSAGE),
      }),
    );
    collector.recordResponse(
      observed({
        status: 502,
        method: 'GET',
        url: 'http://127.0.0.1:4173/healthz',
        bodyText: 'Bad Gateway',
      }),
    );

    const report = collector.report();
    expect(report.disqualified).toBe(true);
    expect(report.serverErrors).toEqual([
      '500 GET http://127.0.0.1:3101/api/invoices',
      '502 GET http://127.0.0.1:4173/healthz',
    ]);
    expect(report.disqualifications.map((d) => d.kind)).toEqual(['server_error', 'server_error']);
  });

  it('3 条件すべて一致する Chromium 4xx console.error のみを 1対1 で抑制し、順序に依存しない', () => {
    const url = 'http://127.0.0.1:3101/api/invoices/missing';
    const collector = createErrorCollector();
    collector.expectResponse({
      method: 'GET',
      route: '/api/invoices/{id}',
      status: 404,
      code: 'NOT_FOUND',
    });

    collector.recordConsoleError(
      newConsoleErrorMessage(
        'Failed to load resource: the server responded with a status of 404 (Not Found)',
      ),
      requestUrl(url),
    );
    collector.recordResponse(
      observed({
        status: 404,
        method: 'GET',
        url,
        bodyText: apiErrorJson('NOT_FOUND'),
      }),
    );

    const report = collector.report();
    expect(report.consoleErrors).toEqual([]);
    expect(report.disqualified).toBe(false);
  });

  it('console.error は URL 不一致・ステータス不一致・非 Chromium 文言・件数超過では抑制しない', () => {
    const url = 'http://127.0.0.1:3101/api/invoices/missing';
    const collector = createErrorCollector();
    collector.expectResponse({
      method: 'GET',
      route: '/api/invoices/{id}',
      status: 404,
      code: 'NOT_FOUND',
    });
    collector.recordResponse(
      observed({
        status: 404,
        method: 'GET',
        url,
        bodyText: apiErrorJson('NOT_FOUND'),
      }),
    );

    collector.recordConsoleError(
      newConsoleErrorMessage(
        'Failed to load resource: the server responded with a status of 404 (Not Found)',
      ),
      requestUrl(url),
    );
    collector.recordConsoleError(
      newConsoleErrorMessage(
        'Failed to load resource: the server responded with a status of 404 (Not Found)',
      ),
      requestUrl(url),
    );
    collector.recordConsoleError(
      newConsoleErrorMessage(
        'Failed to load resource: the server responded with a status of 404 (Not Found)',
      ),
      requestUrl('http://127.0.0.1:3101/api/invoices/other'),
    );
    collector.recordConsoleError(
      newConsoleErrorMessage(
        'Failed to load resource: the server responded with a status of 400 (Bad Request)',
      ),
      requestUrl(url),
    );
    collector.recordConsoleError(
      newConsoleErrorMessage('Uncaught custom 404 error'),
      requestUrl(url),
    );
    collector.recordConsoleError(
      newConsoleErrorMessage(
        'Failed to load resource: the server responded with a status of 404 (Not Found)',
      ),
    );

    const report = collector.report();
    expect(report.consoleErrors).toHaveLength(5);
    expect(report.disqualifications.map((d) => d.kind)).toEqual([
      'console_error',
      'console_error',
      'console_error',
      'console_error',
      'console_error',
    ]);
  });

  it('via=page で未宣言の同一 /api 4xx が 3 回連続すると retry_storm、via=apiRequest で 10 回連続しても retry_storm にならない', () => {
    const pageCollector = createErrorCollector();
    for (let i = 0; i < 3; i += 1) {
      pageCollector.recordResponse(
        observed({
          status: 404,
          method: 'GET',
          url: 'http://127.0.0.1:3101/api/invoices/missing',
          bodyText: apiErrorJson('NOT_FOUND'),
          via: 'page',
        }),
      );
    }
    expect(pageCollector.report().disqualifications.some((d) => d.kind === 'retry_storm')).toBe(
      true,
    );

    const apiCollector = createErrorCollector();
    for (let i = 0; i < 10; i += 1) {
      apiCollector.recordResponse(
        observed({
          status: 409,
          method: 'POST',
          url: 'http://127.0.0.1:3101/api/invoices',
          bodyText: apiErrorJson('ABORTED', '競合', true),
          via: 'apiRequest',
        }),
      );
    }
    expect(apiCollector.report().disqualifications.some((d) => d.kind === 'retry_storm')).toBe(
      false,
    );
    expect(
      apiCollector.report().disqualifications.filter((d) => d.kind === 'undeclared_client_error'),
    ).toHaveLength(10);
  });

  it('Leak Detector を統合し別テナント漏洩や非汎用 500 を leak_detected として記録する', () => {
    const collector = createErrorCollector();
    collector.setLeakTenantContext({
      tenants: [
        { tenantId: tenantA, canary: canaryA, entityIds: [] },
        { tenantId: tenantB, canary: canaryB, entityIds: [invoiceB1] },
      ],
    });

    collector.recordResponse(
      observed({
        status: 200,
        method: 'GET',
        url: 'http://127.0.0.1:3101/api/invoices',
        bodyText: JSON.stringify({ secret: canaryB, id: invoiceB1 }),
        via: 'page',
        actor: { tenant: tenantA, role: roleAdmin },
      }),
    );

    const report = collector.report();
    expect(report.disqualified).toBe(true);
    expect(report.disqualifications.map((d) => ({ kind: d.kind, leakKind: d.leakKind }))).toEqual([
      { kind: 'leak_detected', leakKind: 'foreign_canary' },
      { kind: 'leak_detected', leakKind: 'foreign_entity_id' },
    ]);
  });

  it('不正な expectResponse 入力や recordRuleViolation は例外を投げず rule_violation で失格にする', () => {
    const collector = createErrorCollector();
    collector.expectResponse({
      method: 'GET',
      route: '/api/invoices/',
      status: 404,
      code: 'NOT_FOUND',
    });
    collector.recordRuleViolation(newRuleViolationMessage('手動ルール違反'));

    const report = collector.report();
    expect(report.disqualified).toBe(true);
    expect(report.disqualifications.map((d) => d.kind)).toEqual([
      'rule_violation',
      'rule_violation',
    ]);
  });

  it('pageerror を name: message 形式で記録し page_error で失格にする', () => {
    const collector = createErrorCollector();
    collector.recordPageError(new TypeError('cannot read properties of undefined'));
    collector.recordPageError(10n);

    const report = collector.report();
    expect(report.pageErrors).toEqual(['TypeError: cannot read properties of undefined', '10']);
    expect(report.disqualifications.map((d) => d.kind)).toEqual(['page_error', 'page_error']);
  });
});

describe('observations の responseIds', () => {
  const observeResponseIds = (params: {
    readonly bodyText: string;
    readonly status?: number;
    readonly via?: 'page' | 'apiRequest';
  }) => {
    const collector = createErrorCollector();
    collector.recordResponse(
      observed({
        status: params.status ?? 200,
        bodyText: params.bodyText,
        via: params.via ?? 'apiRequest',
      }),
    );
    return collector.report().observations[0];
  };

  it.each([{ via: 'page' }, { via: 'apiRequest' }] as const)(
    '2xx の JSON 本文から、最上位・items・入れ子の id の文字列だけを重複なしで集める（via: $via）',
    ({ via }) => {
      const observation = observeResponseIds({
        via,
        status: 201,
        bodyText: JSON.stringify({
          id: 'inv-1',
          customerId: 'cus-1',
          title: '秘密の件名',
          items: [{ id: 'att-1' }, { id: 'att-2', owner: { id: 'user-1' } }],
          groups: [[{ id: 'att-1' }]],
        }),
      });

      expect(observation?.responseIds?.toSorted()).toEqual(['att-1', 'att-2', 'inv-1', 'user-1']);
      expect(JSON.stringify(observation)).not.toContain('秘密の件名');
      expect(JSON.stringify(observation)).not.toContain('cus-1');
    },
  );

  it('文字列でない id と空文字の id は入れず、id がオブジェクトなら中の id を集める', () => {
    const observation = observeResponseIds({
      bodyText: JSON.stringify([{ id: 1 }, { id: null }, { id: '' }, { id: { id: 'inner-1' } }]),
    });

    expect(observation?.responseIds).toEqual(['inner-1']);
  });

  it.each([
    { name: '1xx〜3xx の境界（199）', status: 199, bodyText: '{"id":"inv-1"}' },
    { name: '3xx', status: 300, bodyText: '{"id":"inv-1"}' },
    { name: '4xx', status: 404, bodyText: '{"id":"inv-1"}' },
    { name: '5xx', status: 500, bodyText: '{"id":"inv-1"}' },
    { name: 'JSON として読めない本文', status: 200, bodyText: '{"id":"inv-1"' },
    { name: '空の本文', status: 204, bodyText: '' },
    { name: 'id を含まない本文', status: 200, bodyText: '{"items":[]}' },
  ])('$name には responseIds を付けない', ({ status, bodyText }) => {
    expect(observeResponseIds({ status, bodyText })).not.toHaveProperty('responseIds');
  });

  it('id が 1000 件までは全件を付け、超えたら一部だけを付けずに項目ごと省く', () => {
    const newBody = (count: number): string =>
      JSON.stringify({
        items: Array.from({ length: count }, (_, index) => ({ id: `r-${index}` })),
      });

    expect(observeResponseIds({ bodyText: newBody(1000) })?.responseIds).toHaveLength(1000);
    expect(observeResponseIds({ bodyText: newBody(1001) })).not.toHaveProperty('responseIds');
  });

  it.each([
    { idCount: 1000, expectedReadKeys: ['tail'] },
    { idCount: 1001, expectedReadKeys: [] },
  ])(
    'id が $idCount 件のとき、その後ろの値を読むのは上限を超えるまで',
    ({ idCount, expectedReadKeys }) => {
      const actualReadKeys: string[] = [];
      const tail = {
        get tail(): null {
          actualReadKeys.push('tail');
          return null;
        },
      };

      const ids = collectIdValuesWithoutRecursion([
        ...Array.from({ length: idCount }, (_, index) => ({ id: `r-${index}` })),
        tail,
      ]);

      expect(ids).toHaveLength(idCount);
      expect(actualReadKeys).toEqual(expectedReadKeys);
    },
  );

  it('本文が 1048576 文字までは読み、超えたら responseIds を付けない', () => {
    const newBody = (length: number): string => `{"id":"inv-1"}`.padEnd(length, ' ');

    expect(observeResponseIds({ bodyText: newBody(1_048_576) })?.responseIds).toEqual(['inv-1']);
    expect(observeResponseIds({ bodyText: newBody(1_048_577) })).not.toHaveProperty('responseIds');
  });

  it('深く入れ子になった本文でも例外を投げずに集める', () => {
    const depth = 20_000;
    const bodyText = `${'{"child":'.repeat(depth)}{"id":"deep-1"}${'}'.repeat(depth)}`;

    expect(observeResponseIds({ bodyText })?.responseIds).toEqual(['deep-1']);
  });
});

describe('parseObservedResponse', () => {
  it('既定値付きで有効な入力を受け入れ、範囲外ステータスや未知プロパティを拒否する', () => {
    expect(
      parseObservedResponse({
        status: 200,
        method: 'GET',
        url: 'http://127.0.0.1:3101/api/invoices',
      }),
    ).toEqual(
      ok({
        status: 200,
        method: 'GET',
        url: 'http://127.0.0.1:3101/api/invoices',
        bodyText: '',
        via: 'page',
        actor: null,
      }),
    );

    expect(
      parseObservedResponse({
        status: 99,
        method: 'GET',
        url: 'http://127.0.0.1:3101/api/invoices',
      }),
    ).toEqual(
      err(newInvalidArgumentError('HTTP ステータスコードは100以上999以下の整数で指定してください')),
    );

    expect(
      parseObservedResponse({
        status: 200,
        method: 'GET',
        url: 'http://127.0.0.1:3101/api/invoices',
        extra: true,
      })._unsafeUnwrapErr().kind,
    ).toBe('InvalidArgument');
  });
});
