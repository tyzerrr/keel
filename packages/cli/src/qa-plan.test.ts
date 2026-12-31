import { describe, expect, it } from 'vitest';
import { type FeatureMap, FeatureMapSchema } from './featuremap.type.ts';
import type { QaPlaywrightReport } from './qa.type.ts';
import { parsePlaywrightJsonReport } from './qa-guard.ts';
import {
  evaluateQaCoverage,
  extractQaObservedCalls,
  matchApiRoute,
  newQaObligations,
} from './qa-plan.ts';
import {
  QaCoverageReportSchema,
  QaObligationSchema,
  QaObservationExtractionSchema,
  type QaObservedCall,
  QaObservedCallSchema,
  QaUnreadableObservationSchema,
} from './qa-plan.type.ts';
import { DirectoryPathSchema } from './runner.type.ts';

const newObservedCall = (raw: unknown): QaObservedCall => QaObservedCallSchema.parse(raw);

const newKeelPocFeatureMap = (): FeatureMap => {
  const clientApis = [
    {
      method: 'GET',
      path: '/api/clients',
      roles: ['admin', 'accounting', 'viewer'],
      feature: 'clients',
    },
    {
      method: 'POST',
      path: '/api/clients',
      roles: ['accounting', 'admin'],
      feature: 'clients',
    },
    {
      method: 'GET',
      path: '/api/clients/{id}',
      roles: ['admin', 'accounting', 'viewer'],
      feature: 'clients',
    },
    {
      method: 'PATCH',
      path: '/api/clients/{id}',
      roles: ['accounting', 'admin'],
      feature: 'clients',
    },
    {
      method: 'DELETE',
      path: '/api/clients/{id}',
      roles: ['admin'],
      feature: 'clients',
    },
  ];
  const detailApis = [
    {
      method: 'GET',
      path: '/api/clients/{id}',
      roles: ['admin', 'accounting', 'viewer'],
      feature: 'clients',
    },
    {
      method: 'PATCH',
      path: '/api/clients/{id}',
      roles: ['accounting', 'admin'],
      feature: 'clients',
    },
  ];

  return FeatureMapSchema.parse({
    schemaVersion: 1,
    roles: ['admin', 'accounting', 'viewer'],
    shell: null,
    features: [
      {
        id: 'clients.list',
        title: '取引先一覧',
        route: '/clients',
        allowedRoles: ['admin', 'accounting', 'viewer'],
        deniedRoles: [],
        seedScenario: 'clients.default',
        sourceFile: 'apps/web/src/routes/clients.tsx',
        ui: [],
        apis: clientApis,
      },
      {
        id: 'clients.detail',
        title: '取引先詳細',
        route: '/clients/$id',
        allowedRoles: ['admin', 'accounting', 'viewer'],
        deniedRoles: [],
        seedScenario: 'clients.default',
        sourceFile: 'apps/web/src/routes/clients.$id.tsx',
        ui: [],
        apis: detailApis,
      },
    ],
    allApis: [
      ...clientApis,
      {
        method: 'GET',
        path: '/api/health',
        roles: [],
        feature: 'health',
      },
      {
        method: 'GET',
        path: '/api/me',
        roles: ['admin', 'accounting', 'viewer'],
        feature: 'auth',
      },
    ],
    diagnostics: {
      authMissing: [],
      missingSeedScenarios: [],
      unmapped: [],
    },
  });
};

describe('QaObligationSchema / QaObservedCallSchema', () => {
  it('不整合な kind・category・role・expect の組み合わせと未知キーを拒否する', () => {
    expect(
      QaObligationSchema.safeParse({
        id: 'role_allow:GET /api/clients:admin',
        kind: 'role_allow',
        category: 'R',
        featureIds: ['clients.list'],
        apiFeature: 'clients',
        method: 'GET',
        route: '/api/clients',
        role: null,
        expect: { status: '2xx' },
      }).success,
    ).toBe(false);

    expect(
      QaObligationSchema.safeParse({
        id: 'cross_tenant:GET /api/clients/{id}',
        kind: 'cross_tenant',
        category: 'R',
        featureIds: ['clients.list'],
        apiFeature: 'clients',
        method: 'GET',
        route: '/api/clients/{id}',
        role: null,
        expect: { status: 404, code: 'NOT_FOUND' },
      }).success,
    ).toBe(false);

    expect(
      QaObligationSchema.safeParse({
        id: 'unauthenticated:GET /api/clients',
        kind: 'unauthenticated',
        category: 'R',
        featureIds: [],
        apiFeature: 'clients',
        method: 'GET',
        route: '/api/clients',
        role: null,
        expect: { status: 403, code: 'PERMISSION_DENIED' },
      }).success,
    ).toBe(false);

    expect(
      QaObservedCallSchema.safeParse({
        caseKey: 'e2e/qa/clients.qa.spec.ts:10:test',
        testId: 'QA-clients.list-R01',
        category: 'R',
        method: 'GET',
        path: '/api/clients',
        status: 200,
        role: 'admin',
        tenant: 'tenant-a',
        extra: true,
      }).success,
    ).toBe(false);

    expect(
      QaObservedCallSchema.safeParse({
        testId: 'QA-clients.list-R01',
        category: 'R',
        method: 'GET',
        path: '/api/clients',
        status: 200,
        role: 'admin',
        tenant: 'tenant-a',
      }).success,
    ).toBe(false);
  });
});

describe('newQaObligations', () => {
  it('keel-poc 相当の Feature Map から 27 件の義務を決定的な順序で導出する', () => {
    const obligations = newQaObligations(newKeelPocFeatureMap());

    expect(obligations).toHaveLength(27);
    expect(obligations.every((item) => QaObligationSchema.safeParse(item).success)).toBe(true);

    expect(obligations.map((item) => item.id)).toEqual([
      'unauthenticated:GET /api/clients',
      'role_allow:GET /api/clients:accounting',
      'role_allow:GET /api/clients:admin',
      'role_allow:GET /api/clients:viewer',
      'unauthenticated:POST /api/clients',
      'role_allow:POST /api/clients:accounting',
      'role_allow:POST /api/clients:admin',
      'role_deny:POST /api/clients:viewer',
      'unauthenticated:DELETE /api/clients/{id}',
      'role_allow:DELETE /api/clients/{id}:admin',
      'role_deny:DELETE /api/clients/{id}:accounting',
      'role_deny:DELETE /api/clients/{id}:viewer',
      'cross_tenant:DELETE /api/clients/{id}',
      'unauthenticated:GET /api/clients/{id}',
      'role_allow:GET /api/clients/{id}:accounting',
      'role_allow:GET /api/clients/{id}:admin',
      'role_allow:GET /api/clients/{id}:viewer',
      'cross_tenant:GET /api/clients/{id}',
      'unauthenticated:PATCH /api/clients/{id}',
      'role_allow:PATCH /api/clients/{id}:accounting',
      'role_allow:PATCH /api/clients/{id}:admin',
      'role_deny:PATCH /api/clients/{id}:viewer',
      'cross_tenant:PATCH /api/clients/{id}',
      'unauthenticated:GET /api/me',
      'role_allow:GET /api/me:accounting',
      'role_allow:GET /api/me:admin',
      'role_allow:GET /api/me:viewer',
    ]);

    expect(obligations.find((item) => item.id === 'unauthenticated:GET /api/clients')).toEqual({
      id: 'unauthenticated:GET /api/clients',
      kind: 'unauthenticated',
      category: 'R',
      featureIds: ['clients.list'],
      apiFeature: 'clients',
      method: 'GET',
      route: '/api/clients',
      role: null,
      expect: { status: 401, code: 'UNAUTHENTICATED' },
    });

    expect(obligations.find((item) => item.id === 'role_deny:POST /api/clients:viewer')).toEqual({
      id: 'role_deny:POST /api/clients:viewer',
      kind: 'role_deny',
      category: 'R',
      featureIds: ['clients.list'],
      apiFeature: 'clients',
      method: 'POST',
      route: '/api/clients',
      role: 'viewer',
      expect: { status: 403, code: 'PERMISSION_DENIED' },
    });

    expect(obligations.find((item) => item.id === 'cross_tenant:GET /api/clients/{id}')).toEqual({
      id: 'cross_tenant:GET /api/clients/{id}',
      kind: 'cross_tenant',
      category: 'T',
      featureIds: ['clients.detail', 'clients.list'],
      apiFeature: 'clients',
      method: 'GET',
      route: '/api/clients/{id}',
      role: null,
      expect: { status: 404, code: 'NOT_FOUND' },
    });

    expect(obligations.find((item) => item.id === 'role_allow:GET /api/me:admin')).toEqual({
      id: 'role_allow:GET /api/me:admin',
      kind: 'role_allow',
      category: 'R',
      featureIds: [],
      apiFeature: 'auth',
      method: 'GET',
      route: '/api/me',
      role: 'admin',
      expect: { status: '2xx' },
    });
  });

  it('入力の allApis・roles・features の並び順が変わっても同じ結果を返す', () => {
    const forward = newKeelPocFeatureMap();
    const reversed = FeatureMapSchema.parse({
      ...forward,
      roles: [...forward.roles].toReversed(),
      features: [...forward.features].toReversed(),
      allApis: [...forward.allApis].toReversed(),
    });

    expect(newQaObligations(reversed)).toEqual(newQaObligations(forward));
  });

  it('許可ロールが空の公開 API からは義務を作らない', () => {
    const featureMap = FeatureMapSchema.parse({
      schemaVersion: 1,
      roles: ['admin', 'viewer'],
      shell: null,
      features: [],
      allApis: [
        {
          method: 'GET',
          path: '/api/health',
          roles: [],
          feature: 'health',
        },
        {
          method: 'GET',
          path: '/api/public/{slug}',
          roles: [],
          feature: 'public',
        },
      ],
      diagnostics: {
        authMissing: [],
        missingSeedScenarios: [],
        unmapped: [],
      },
    });

    expect(newQaObligations(featureMap)).toEqual([]);
  });

  it('複数のパラメータセグメントがあっても cross_tenant は 1 件だけ作り、空波括弧は無視する', () => {
    const featureMap = FeatureMapSchema.parse({
      schemaVersion: 1,
      roles: ['viewer', 'admin'],
      shell: null,
      features: [],
      allApis: [
        {
          method: 'GET',
          path: '/api/clients/{clientId}/invoices/{invoiceId}',
          roles: ['admin'],
          feature: 'invoices',
        },
        {
          method: 'GET',
          path: '/api/literal/{}',
          roles: ['admin'],
          feature: 'literal',
        },
      ],
      diagnostics: {
        authMissing: [],
        missingSeedScenarios: [],
        unmapped: [],
      },
    });

    const obligations = newQaObligations(featureMap);
    expect(obligations.map((item) => item.id)).toEqual([
      'unauthenticated:GET /api/clients/{clientId}/invoices/{invoiceId}',
      'role_allow:GET /api/clients/{clientId}/invoices/{invoiceId}:admin',
      'role_deny:GET /api/clients/{clientId}/invoices/{invoiceId}:viewer',
      'cross_tenant:GET /api/clients/{clientId}/invoices/{invoiceId}',
      'unauthenticated:GET /api/literal/{}',
      'role_allow:GET /api/literal/{}:admin',
      'role_deny:GET /api/literal/{}:viewer',
    ]);
  });
});

describe('matchApiRoute', () => {
  it('クエリ文字列と末尾スラッシュを正規化してテンプレートに一致させる', () => {
    const routes = ['/api/clients', '/api/clients/{id}', '/'];

    expect(matchApiRoute({ routes, path: '/api/clients' })).toBe('/api/clients');
    expect(matchApiRoute({ routes, path: '/api/clients/' })).toBe('/api/clients');
    expect(matchApiRoute({ routes, path: '/api/clients?page=2&q=a/b' })).toBe('/api/clients');
    expect(matchApiRoute({ routes, path: '/api/clients/?page=2' })).toBe('/api/clients');
    expect(matchApiRoute({ routes, path: '/api/clients/client-123' })).toBe('/api/clients/{id}');
    expect(matchApiRoute({ routes, path: '/api/clients/client-123/?expand=true' })).toBe(
      '/api/clients/{id}',
    );
    expect(matchApiRoute({ routes, path: '/' })).toBe('/');
    expect(matchApiRoute({ routes, path: '/?ping=1' })).toBe('/');
  });

  it('静的セグメントが多いテンプレートを優先し、同数なら辞書順で先のものを選ぶ', () => {
    expect(
      matchApiRoute({
        routes: ['/api/clients/{id}', '/api/clients/export'],
        path: '/api/clients/export',
      }),
    ).toBe('/api/clients/export');

    expect(
      matchApiRoute({
        routes: ['/api/clients/export', '/api/clients/{id}'],
        path: '/api/clients/export',
      }),
    ).toBe('/api/clients/export');

    expect(
      matchApiRoute({
        routes: ['/api/{resource}/summary', '/api/clients/{action}'],
        path: '/api/clients/summary',
      }),
    ).toBe('/api/clients/{action}');

    expect(
      matchApiRoute({
        routes: ['/api/{z}/items', '/api/{a}/items'],
        path: '/api/clients/items',
      }),
    ).toBe('/api/{a}/items');
  });

  it('空セグメント・セグメント数不一致・空パス・候補なしは null を返す', () => {
    expect(
      matchApiRoute({
        routes: ['/api/clients/{id}/items'],
        path: '/api/clients//items',
      }),
    ).toBeNull();

    expect(
      matchApiRoute({
        routes: ['/api/clients/{id}'],
        path: '/api/clients',
      }),
    ).toBeNull();

    expect(
      matchApiRoute({
        routes: ['/api/clients/{id}'],
        path: '/api/clients/1/extra',
      }),
    ).toBeNull();

    expect(
      matchApiRoute({
        routes: ['/api/clients'],
        path: '',
      }),
    ).toBeNull();

    expect(
      matchApiRoute({
        routes: ['/api/clients'],
        path: '?only=query',
      }),
    ).toBeNull();

    expect(
      matchApiRoute({
        routes: ['/api/clients'],
        path: 'api/clients',
      }),
    ).toBeNull();

    expect(
      matchApiRoute({
        routes: [],
        path: '/api/clients',
      }),
    ).toBeNull();
  });
});

const encodeAttachment = (value: unknown): string =>
  Buffer.from(JSON.stringify(value), 'utf8').toString('base64');

const newPlaywrightReport = (
  specs: readonly Record<string, unknown>[],
  rootDir = '/repo/e2e',
): QaPlaywrightReport =>
  parsePlaywrightJsonReport(
    JSON.stringify({
      config: { rootDir },
      suites: [{ specs, suites: [] }],
      errors: [],
    }),
    'TEST',
  )._unsafeUnwrap();

describe('extractQaObservedCalls', () => {
  const cwd = DirectoryPathSchema.parse('/repo');

  it('全 spec・全 test・全 result（リトライ含む）の keel-api-observations から観測を取り出す', () => {
    const titleValid = '[QA-clients.detail-T01][B2B:tenant-isolation] 他テナント参照不可';
    const titleInvalid = '規約外のテストタイトル';
    const report = newPlaywrightReport([
      {
        title: titleValid,
        file: 'qa/clients.qa.spec.ts',
        line: 25,
        tags: [],
        tests: [
          {
            expectedStatus: 'passed',
            status: 'flaky',
            results: [
              {
                status: 'failed',
                attachments: [
                  {
                    name: 'keel-api-observations',
                    contentType: 'application/json',
                    body: encodeAttachment([
                      {
                        method: 'GET',
                        path: '/api/clients/c-1',
                        status: 200,
                        via: 'apiRequest',
                        actor: { tenant: 'tenant-a', role: 'admin' },
                        declared: false,
                      },
                    ]),
                  },
                  {
                    name: 'trace',
                    contentType: 'application/zip',
                    path: '/repo/.keel/qa-runs/r/trace.zip',
                  },
                ],
              },
              {
                status: 'passed',
                attachments: [
                  {
                    name: 'keel-api-observations',
                    contentType: 'application/json',
                    body: encodeAttachment([
                      {
                        method: 'GET',
                        path: '/api/clients/c-1',
                        status: 404,
                        via: 'page',
                        actor: { tenant: 'tenant-b', role: 'viewer' },
                        declared: true,
                      },
                      {
                        method: 'GET',
                        path: '/api/clients/c-1',
                        status: 401,
                        via: 'apiRequest',
                        actor: null,
                        declared: true,
                      },
                    ]),
                  },
                ],
              },
            ],
          },
        ],
      },
      {
        title: titleInvalid,
        file: 'qa/other.qa.spec.ts',
        line: 8,
        tags: [],
        tests: [
          {
            expectedStatus: 'passed',
            status: 'expected',
            results: [
              {
                status: 'passed',
                attachments: [
                  {
                    name: 'keel-api-observations',
                    contentType: 'application/json',
                    body: encodeAttachment([
                      {
                        method: 'POST',
                        path: '/api/clients',
                        status: 201,
                        via: 'apiRequest',
                        actor: { tenant: 'tenant-a', role: 'admin' },
                        declared: false,
                      },
                    ]),
                  },
                ],
              },
            ],
          },
        ],
      },
    ]);

    const extracted = extractQaObservedCalls({ report, cwd });

    expect(QaObservationExtractionSchema.safeParse(extracted).success).toBe(true);
    expect(extracted.unreadable).toEqual([]);
    expect(extracted.calls.every((call) => QaObservedCallSchema.safeParse(call).success)).toBe(
      true,
    );
    expect(extracted.calls).toEqual([
      {
        caseKey: `e2e/qa/clients.qa.spec.ts:25:${titleValid}`,
        testId: 'QA-clients.detail-T01',
        category: 'T',
        method: 'GET',
        path: '/api/clients/c-1',
        status: 200,
        role: 'admin',
        tenant: 'tenant-a',
      },
      {
        caseKey: `e2e/qa/clients.qa.spec.ts:25:${titleValid}`,
        testId: 'QA-clients.detail-T01',
        category: 'T',
        method: 'GET',
        path: '/api/clients/c-1',
        status: 404,
        role: 'viewer',
        tenant: 'tenant-b',
      },
      {
        caseKey: `e2e/qa/clients.qa.spec.ts:25:${titleValid}`,
        testId: 'QA-clients.detail-T01',
        category: 'T',
        method: 'GET',
        path: '/api/clients/c-1',
        status: 401,
        role: null,
        tenant: null,
      },
      {
        caseKey: `e2e/qa/other.qa.spec.ts:8:${titleInvalid}`,
        testId: null,
        category: null,
        method: 'POST',
        path: '/api/clients',
        status: 201,
        role: 'admin',
        tenant: 'tenant-a',
      },
    ]);
  });

  it('responseIds を持つ観測はその一覧ごと取り出し、持たない観測には項目を足さない', () => {
    const title = '[QA-invoices.detail-T01][B2B:tenant-isolation] 添付は他テナントから消せない';
    const observation = {
      method: 'POST',
      path: '/api/invoices/inv-1/attachments',
      status: 201,
      via: 'apiRequest',
      actor: { tenant: 'tenant-a', role: 'admin' },
      declared: false,
    };
    const report = newPlaywrightReport([
      {
        title,
        file: 'qa/invoices.qa.spec.ts',
        line: 12,
        tags: [],
        tests: [
          {
            expectedStatus: 'passed',
            results: [
              {
                status: 'passed',
                attachments: [
                  {
                    name: 'keel-api-observations',
                    contentType: 'application/json',
                    body: encodeAttachment([
                      { ...observation, responseIds: ['att-1', 'user-1'] },
                      observation,
                    ]),
                  },
                ],
              },
            ],
          },
        ],
      },
    ]);

    const extracted = extractQaObservedCalls({ report, cwd });

    const call = {
      caseKey: `e2e/qa/invoices.qa.spec.ts:12:${title}`,
      testId: 'QA-invoices.detail-T01',
      category: 'T',
      method: 'POST',
      path: '/api/invoices/inv-1/attachments',
      status: 201,
      role: 'admin',
      tenant: 'tenant-a',
    };
    expect(QaObservationExtractionSchema.safeParse(extracted).success).toBe(true);
    expect(extracted.unreadable).toEqual([]);
    expect(extracted.calls).toStrictEqual([{ ...call, responseIds: ['att-1', 'user-1'] }, call]);
  });

  it('responseIds が空でない文字列の配列でない添付は schema_mismatch として読まない', () => {
    const title = '[QA-invoices.detail-T02][B2B:tenant-isolation] 壊れた responseIds';
    const newResult = (responseIds: unknown) => ({
      status: 'passed',
      attachments: [
        {
          name: 'keel-api-observations',
          contentType: 'application/json',
          body: encodeAttachment([
            {
              method: 'POST',
              path: '/api/invoices/inv-1/attachments',
              status: 201,
              via: 'apiRequest',
              actor: { tenant: 'tenant-a', role: 'admin' },
              declared: false,
              responseIds,
            },
          ]),
        },
      ],
    });
    const report = newPlaywrightReport([
      {
        title,
        file: 'qa/invoices.qa.spec.ts',
        line: 20,
        tags: [],
        tests: [
          {
            expectedStatus: 'passed',
            results: [newResult('att-1'), newResult([1]), newResult([''])],
          },
        ],
      },
    ]);

    const extracted = extractQaObservedCalls({ report, cwd });

    expect(extracted.calls).toEqual([]);
    expect(extracted.unreadable.map((item) => item.reason)).toEqual([
      'schema_mismatch',
      'schema_mismatch',
      'schema_mismatch',
    ]);
  });

  it('添付欠落・壊れた base64・壊れた JSON・スキーマ不一致の result は calls を空にし unreadable に理由を残す（添付無しは含めない）', () => {
    const title = '[QA-clients.list-R01][B2B:error-order-401-403-400-404] 検証';
    const unparsedTitle = '規約外のテスト';
    const report = newPlaywrightReport([
      {
        title,
        file: 'qa/clients.qa.spec.ts',
        line: 10,
        tags: [],
        tests: [
          {
            expectedStatus: 'passed',
            results: [
              { status: 'passed', attachments: [] },
              {
                status: 'passed',
                attachments: [{ name: 'keel-api-observations', contentType: 'application/json' }],
              },
              {
                status: 'passed',
                attachments: [
                  {
                    name: 'keel-api-observations',
                    contentType: 'application/json',
                    body: '!!!not-base64!!!',
                  },
                ],
              },
              {
                status: 'passed',
                attachments: [
                  {
                    name: 'keel-api-observations',
                    contentType: 'application/json',
                    body: Buffer.from('{not-json', 'utf8').toString('base64'),
                  },
                ],
              },
              {
                status: 'passed',
                attachments: [
                  {
                    name: 'keel-api-observations',
                    contentType: 'application/json',
                    body: encodeAttachment([{ method: 'GET', path: '/api/clients', status: 200 }]),
                  },
                ],
              },
              {
                status: 'passed',
                attachments: [
                  {
                    name: 'keel-api-observations',
                    contentType: 'application/json',
                    body: encodeAttachment([
                      {
                        method: 'GET',
                        path: '/api/clients',
                        status: 200,
                        via: 'apiRequest',
                        actor: { tenant: 'tenant-a', role: 'admin' },
                        declared: false,
                        unexpectedKey: true,
                      },
                    ]),
                  },
                ],
              },
            ],
          },
        ],
      },
      {
        title: unparsedTitle,
        file: 'qa/unparsed.qa.spec.ts',
        line: 5,
        tags: [],
        tests: [
          {
            expectedStatus: 'passed',
            results: [
              {
                status: 'passed',
                attachments: [
                  {
                    name: 'keel-api-observations',
                    contentType: 'application/json',
                    body: Buffer.from('{broken', 'utf8').toString('base64'),
                  },
                ],
              },
            ],
          },
        ],
      },
    ]);

    const extracted = extractQaObservedCalls({ report, cwd });
    const caseKey = `e2e/qa/clients.qa.spec.ts:10:${title}`;
    expect(extracted.calls).toEqual([]);
    expect(
      extracted.unreadable.every((item) => QaUnreadableObservationSchema.safeParse(item).success),
    ).toBe(true);
    expect(extracted.unreadable).toEqual([
      { caseKey, testId: 'QA-clients.list-R01', reason: 'invalid_base64' },
      { caseKey, testId: 'QA-clients.list-R01', reason: 'invalid_base64' },
      { caseKey, testId: 'QA-clients.list-R01', reason: 'invalid_json' },
      { caseKey, testId: 'QA-clients.list-R01', reason: 'schema_mismatch' },
      { caseKey, testId: 'QA-clients.list-R01', reason: 'schema_mismatch' },
      {
        caseKey: `e2e/qa/unparsed.qa.spec.ts:5:${unparsedTitle}`,
        testId: null,
        reason: 'invalid_json',
      },
    ]);
  });
});

describe('evaluateQaCoverage', () => {
  it('全 4 種別の義務を観測結果と突き合わせ、testIds を重複なし昇順で集計する', () => {
    const featureMap = FeatureMapSchema.parse({
      schemaVersion: 1,
      roles: ['admin', 'viewer'],
      shell: null,
      features: [
        {
          id: 'clients.detail',
          title: '取引先詳細',
          route: '/clients/$id',
          allowedRoles: ['admin', 'viewer'],
          deniedRoles: [],
          seedScenario: 'clients.default',
          sourceFile: 'apps/web/src/routes/clients.$id.tsx',
          ui: [],
          apis: [
            {
              method: 'PATCH',
              path: '/api/clients/{id}',
              roles: ['admin'],
              feature: 'clients',
            },
          ],
        },
      ],
      allApis: [
        {
          method: 'PATCH',
          path: '/api/clients/{id}',
          roles: ['admin'],
          feature: 'clients',
        },
      ],
      diagnostics: {
        authMissing: [],
        missingSeedScenarios: [],
        unmapped: [],
      },
    });

    const obligations = newQaObligations(featureMap);
    const observations: readonly QaObservedCall[] = [
      {
        caseKey: 'e2e/qa/clients.qa.spec.ts:10:r02',
        testId: 'QA-clients.detail-R02',
        category: 'R',
        method: 'patch',
        path: '/api/clients/c-1/?dryRun=false',
        status: 204,
        role: 'admin',
        tenant: 'tenant-a',
      },
      {
        caseKey: 'e2e/qa/clients.qa.spec.ts:20:h01',
        testId: 'QA-clients.detail-H01',
        category: 'H',
        method: 'PATCH',
        path: '/api/clients/c-2',
        status: 200,
        role: 'admin',
        tenant: 'tenant-a',
      },
      {
        caseKey: 'e2e/qa/clients.qa.spec.ts:20:h01',
        testId: 'QA-clients.detail-H01',
        category: 'H',
        method: 'PATCH',
        path: '/api/clients/c-3',
        status: 299,
        role: 'admin',
        tenant: 'tenant-a',
      },
      {
        caseKey: 'e2e/qa/clients.qa.spec.ts:30:unauth',
        testId: null,
        category: 'R',
        method: 'PATCH',
        path: '/api/clients/c-1',
        status: 401,
        role: null,
        tenant: null,
      },
      {
        caseKey: 'e2e/qa/clients.qa.spec.ts:40:r03',
        testId: 'QA-clients.detail-R03',
        category: 'R',
        method: 'Patch',
        path: '/api/clients/c-1',
        status: 403,
        role: 'viewer',
        tenant: 'tenant-a',
      },
      {
        caseKey: 'e2e/qa/clients.qa.spec.ts:50:t01',
        testId: 'QA-clients.detail-T01',
        category: 'H',
        method: 'GET',
        path: '/api/clients/c-owned/?include=summary',
        status: 200,
        role: 'admin',
        tenant: 'tenant-a',
      },
      {
        caseKey: 'e2e/qa/clients.qa.spec.ts:50:t01',
        testId: 'QA-clients.detail-T01',
        category: 'H',
        method: 'PATCH',
        path: '/api/clients/c-owned?retry=1',
        status: 404,
        role: 'admin',
        tenant: 'tenant-b',
      },
      {
        caseKey: 'e2e/qa/health.qa.spec.ts:10:h01',
        testId: 'QA-health-H01',
        category: 'H',
        method: 'GET',
        path: '/api/health',
        status: 200,
        role: null,
        tenant: null,
      },
    ].map(newObservedCall);

    const report = evaluateQaCoverage({
      endpoints: featureMap.allApis,
      obligations,
      observations,
    });

    expect(QaCoverageReportSchema.safeParse(report).success).toBe(true);
    expect(report).toEqual({
      total: 4,
      covered: [
        {
          id: 'unauthenticated:PATCH /api/clients/{id}',
          testIds: [],
        },
        {
          id: 'role_allow:PATCH /api/clients/{id}:admin',
          testIds: ['QA-clients.detail-H01', 'QA-clients.detail-R02'],
        },
        {
          id: 'role_deny:PATCH /api/clients/{id}:viewer',
          testIds: ['QA-clients.detail-R03'],
        },
        {
          id: 'cross_tenant:PATCH /api/clients/{id}',
          testIds: ['QA-clients.detail-T01'],
        },
      ],
      mismatched: [],
      untested: [],
    });
  });

  it('候補ありで条件不一致は mismatched（status・testId 重複なし昇順）、候補なしは untested に分類する', () => {
    const featureMap = FeatureMapSchema.parse({
      schemaVersion: 1,
      roles: ['admin', 'viewer'],
      shell: null,
      features: [],
      allApis: [
        {
          method: 'GET',
          path: '/api/clients/export',
          roles: ['admin'],
          feature: 'clients',
        },
        {
          method: 'GET',
          path: '/api/clients/{id}',
          roles: ['admin'],
          feature: 'clients',
        },
      ],
      diagnostics: {
        authMissing: [],
        missingSeedScenarios: [],
        unmapped: [],
      },
    });

    const obligations = newQaObligations(featureMap);
    const observations: readonly QaObservedCall[] = [
      {
        caseKey: 'e2e/qa/clients.qa.spec.ts:10:h01',
        testId: 'QA-clients-H01',
        category: 'H',
        method: 'GET',
        path: '/api/clients/export',
        status: 200,
        role: 'admin',
        tenant: 'tenant-a',
      },
      {
        caseKey: 'e2e/qa/clients.qa.spec.ts:20:b01',
        testId: 'QA-clients-B02',
        category: 'B',
        method: 'GET',
        path: '/api/clients/c-1',
        status: 300,
        role: 'admin',
        tenant: 'tenant-a',
      },
      {
        caseKey: 'e2e/qa/clients.qa.spec.ts:21:b02',
        testId: 'QA-clients-B01',
        category: 'B',
        method: 'GET',
        path: '/api/clients/c-1',
        status: 199,
        role: 'admin',
        tenant: 'tenant-a',
      },
      {
        caseKey: 'e2e/qa/clients.qa.spec.ts:22:b03',
        testId: 'QA-clients-B01',
        category: 'B',
        method: 'GET',
        path: '/api/clients/c-1',
        status: 199,
        role: 'admin',
        tenant: 'tenant-a',
      },
      {
        caseKey: 'e2e/qa/clients.qa.spec.ts:23:null',
        testId: null,
        category: null,
        method: 'GET',
        path: '/api/clients/c-1',
        status: 199,
        role: 'admin',
        tenant: 'tenant-a',
      },
      {
        caseKey: 'e2e/qa/clients.qa.spec.ts:30:r01',
        testId: 'QA-clients-R01',
        category: 'R',
        method: 'GET',
        path: '/api/clients/c-1',
        status: 401,
        role: 'viewer',
        tenant: 'tenant-a',
      },
      {
        caseKey: 'e2e/qa/clients.qa.spec.ts:31:r02',
        testId: 'QA-clients-R02',
        category: 'R',
        method: 'GET',
        path: '/api/clients/c-1',
        status: 403,
        role: null,
        tenant: null,
      },
      {
        caseKey: 'e2e/qa/clients.qa.spec.ts:40:t01',
        testId: 'QA-clients-T01',
        category: 'T',
        method: 'GET',
        path: '/api/clients/nonexistent',
        status: 404,
        role: 'admin',
        tenant: 'tenant-a',
      },
    ].map(newObservedCall);

    const report = evaluateQaCoverage({
      endpoints: featureMap.allApis,
      obligations,
      observations,
    });

    expect(QaCoverageReportSchema.safeParse(report).success).toBe(true);
    expect(report.total).toBe(7);
    expect(report.covered).toEqual([
      {
        id: 'role_allow:GET /api/clients/export:admin',
        testIds: ['QA-clients-H01'],
      },
    ]);
    expect(
      report.mismatched.map((item) => ({ id: item.obligation.id, observed: item.observed })),
    ).toEqual([
      {
        id: 'unauthenticated:GET /api/clients/{id}',
        observed: [{ status: 403, testId: 'QA-clients-R02' }],
      },
      {
        id: 'role_allow:GET /api/clients/{id}:admin',
        observed: [
          { status: 199, testId: null },
          { status: 199, testId: 'QA-clients-B01' },
          { status: 300, testId: 'QA-clients-B02' },
          { status: 404, testId: 'QA-clients-T01' },
        ],
      },
      {
        id: 'role_deny:GET /api/clients/{id}:viewer',
        observed: [{ status: 401, testId: 'QA-clients-R01' }],
      },
    ]);
    expect(report.untested.map((item) => item.id)).toEqual([
      'unauthenticated:GET /api/clients/export',
      'role_deny:GET /api/clients/export:viewer',
      'cross_tenant:GET /api/clients/{id}',
    ]);
  });

  it('cross_tenant は同一 caseKey 内に別テナントの 2xx 実在証拠がある場合のみ候補とし、404 以外なら mismatched にする', () => {
    const featureMap = FeatureMapSchema.parse({
      schemaVersion: 1,
      roles: ['admin'],
      shell: null,
      features: [],
      allApis: [
        {
          method: 'DELETE',
          path: '/api/clients/{id}',
          roles: ['admin'],
          feature: 'clients',
        },
      ],
      diagnostics: {
        authMissing: [],
        missingSeedScenarios: [],
        unmapped: [],
      },
    });
    const obligations = newQaObligations(featureMap);

    const separateCases = evaluateQaCoverage({
      endpoints: featureMap.allApis,
      obligations,
      observations: [
        {
          caseKey: 'e2e/qa/clients.qa.spec.ts:10:case-a',
          testId: 'QA-clients-H01',
          category: 'H',
          method: 'GET',
          path: '/api/clients/c-1',
          status: 200,
          role: 'admin',
          tenant: 'tenant-a',
        },
        {
          caseKey: 'e2e/qa/clients.qa.spec.ts:20:case-b',
          testId: 'QA-clients-T01',
          category: 'T',
          method: 'DELETE',
          path: '/api/clients/c-1',
          status: 404,
          role: 'admin',
          tenant: 'tenant-b',
        },
      ].map(newObservedCall),
    });
    expect(separateCases.untested.map((item) => item.id)).toContain(
      'cross_tenant:DELETE /api/clients/{id}',
    );

    const sameTenantOnly = evaluateQaCoverage({
      endpoints: featureMap.allApis,
      obligations,
      observations: [
        {
          caseKey: 'e2e/qa/clients.qa.spec.ts:30:same-tenant',
          testId: 'QA-clients-T02',
          category: 'T',
          method: 'GET',
          path: '/api/clients/c-1',
          status: 200,
          role: 'admin',
          tenant: 'tenant-a',
        },
        {
          caseKey: 'e2e/qa/clients.qa.spec.ts:30:same-tenant',
          testId: 'QA-clients-T02',
          category: 'T',
          method: 'DELETE',
          path: '/api/clients/c-1',
          status: 404,
          role: 'admin',
          tenant: 'tenant-a',
        },
      ].map(newObservedCall),
    });
    expect(sameTenantOnly.untested.map((item) => item.id)).toContain(
      'cross_tenant:DELETE /api/clients/{id}',
    );

    const wrongStatus = evaluateQaCoverage({
      endpoints: featureMap.allApis,
      obligations,
      observations: [
        {
          caseKey: 'e2e/qa/clients.qa.spec.ts:40:leak',
          testId: 'QA-clients-T03',
          category: 'T',
          method: 'GET',
          path: '/api/clients/c-1/',
          status: 200,
          role: 'admin',
          tenant: 'tenant-a',
        },
        {
          caseKey: 'e2e/qa/clients.qa.spec.ts:40:leak',
          testId: 'QA-clients-T03',
          category: 'T',
          method: 'DELETE',
          path: '/api/clients/c-1?force=false',
          status: 403,
          role: 'admin',
          tenant: 'tenant-b',
        },
      ].map(newObservedCall),
    });
    expect(
      wrongStatus.mismatched.find(
        (item) => item.obligation.id === 'cross_tenant:DELETE /api/clients/{id}',
      ),
    ).toMatchObject({
      observed: [{ status: 403, testId: 'QA-clients-T03' }],
    });
  });

  it('公開 API への観測は保護対象 API のテンプレートに誤照合されない', () => {
    const featureMap = FeatureMapSchema.parse({
      schemaVersion: 1,
      roles: ['admin'],
      shell: null,
      features: [],
      allApis: [
        {
          method: 'GET',
          path: '/api/clients/{id}',
          roles: ['admin'],
          feature: 'clients',
        },
        {
          method: 'GET',
          path: '/api/clients/summary',
          roles: [],
          feature: 'clients',
        },
      ],
      diagnostics: {
        authMissing: [],
        missingSeedScenarios: [],
        unmapped: [],
      },
    });
    const obligations = newQaObligations(featureMap);
    const report = evaluateQaCoverage({
      endpoints: featureMap.allApis,
      obligations,
      observations: [
        newObservedCall({
          caseKey: 'e2e/qa/clients.qa.spec.ts:10:summary',
          testId: 'QA-clients-H01',
          category: 'H',
          method: 'GET',
          path: '/api/clients/summary',
          status: 200,
          role: 'admin',
          tenant: 'tenant-a',
        }),
      ],
    });
    expect(report.covered).toEqual([]);
    expect(report.untested.map((item) => item.id)).toContain(
      'role_allow:GET /api/clients/{id}:admin',
    );
  });

  it('メソッドごとにルート照合するため、パラメータ名違いや別メソッドの静的ルートで観測が捨てられない', () => {
    const diffParamFeatureMap = FeatureMapSchema.parse({
      schemaVersion: 1,
      roles: ['admin'],
      shell: null,
      features: [],
      allApis: [
        {
          method: 'GET',
          path: '/api/clients/{id}',
          roles: ['admin'],
          feature: 'clients',
        },
        {
          method: 'DELETE',
          path: '/api/clients/{clientId}',
          roles: ['admin'],
          feature: 'clients',
        },
      ],
      diagnostics: {
        authMissing: [],
        missingSeedScenarios: [],
        unmapped: [],
      },
    });
    const diffParamReport = evaluateQaCoverage({
      endpoints: diffParamFeatureMap.allApis,
      obligations: newQaObligations(diffParamFeatureMap),
      observations: [
        {
          caseKey: 'e2e/qa/clients.qa.spec.ts:10:get',
          testId: 'QA-clients-R01',
          category: 'R',
          method: 'GET',
          path: '/api/clients/c-1',
          status: 401,
          role: null,
          tenant: null,
        },
        {
          caseKey: 'e2e/qa/clients.qa.spec.ts:10:get',
          testId: 'QA-clients-H01',
          category: 'H',
          method: 'GET',
          path: '/api/clients/c-1',
          status: 200,
          role: 'admin',
          tenant: 'tenant-a',
        },
        {
          caseKey: 'e2e/qa/clients.qa.spec.ts:10:get',
          testId: 'QA-clients-T01',
          category: 'T',
          method: 'GET',
          path: '/api/clients/c-1',
          status: 404,
          role: 'admin',
          tenant: 'tenant-b',
        },
      ].map(newObservedCall),
    });
    expect(diffParamReport.covered.map((item) => item.id)).toEqual([
      'unauthenticated:GET /api/clients/{id}',
      'role_allow:GET /api/clients/{id}:admin',
      'cross_tenant:GET /api/clients/{id}',
    ]);

    const otherMethodStaticFeatureMap = FeatureMapSchema.parse({
      schemaVersion: 1,
      roles: ['admin'],
      shell: null,
      features: [],
      allApis: [
        {
          method: 'POST',
          path: '/api/clients/export',
          roles: ['admin'],
          feature: 'clients',
        },
        {
          method: 'GET',
          path: '/api/clients/{id}',
          roles: ['admin'],
          feature: 'clients',
        },
      ],
      diagnostics: {
        authMissing: [],
        missingSeedScenarios: [],
        unmapped: [],
      },
    });
    const otherMethodStaticReport = evaluateQaCoverage({
      endpoints: otherMethodStaticFeatureMap.allApis,
      obligations: newQaObligations(otherMethodStaticFeatureMap),
      observations: [
        newObservedCall({
          caseKey: 'e2e/qa/clients.qa.spec.ts:20:export',
          testId: 'QA-clients-R02',
          category: 'R',
          method: 'GET',
          path: '/api/clients/export',
          status: 404,
          role: 'admin',
          tenant: 'tenant-a',
        }),
      ],
    });
    expect(
      otherMethodStaticReport.mismatched.find(
        (item) => item.obligation.id === 'role_allow:GET /api/clients/{id}:admin',
      ),
    ).toMatchObject({
      observed: [{ status: 404, testId: 'QA-clients-R02' }],
    });
  });

  it('cross_tenant は o より前の非 DELETE 2xx 実在証拠があり間に 2xx DELETE が無い場合のみ候補にする', () => {
    const featureMap = FeatureMapSchema.parse({
      schemaVersion: 1,
      roles: ['admin'],
      shell: null,
      features: [],
      allApis: [
        {
          method: 'GET',
          path: '/api/clients/{id}',
          roles: ['admin'],
          feature: 'clients',
        },
        {
          method: 'DELETE',
          path: '/api/clients/{id}',
          roles: ['admin'],
          feature: 'clients',
        },
      ],
      diagnostics: {
        authMissing: [],
        missingSeedScenarios: [],
        unmapped: [],
      },
    });
    const obligations = newQaObligations(featureMap);
    const evalCase = (observations: readonly Record<string, unknown>[]) =>
      evaluateQaCoverage({
        endpoints: featureMap.allApis,
        obligations,
        observations: observations.map(newObservedCall),
      });

    const deleteThenOther = evalCase([
      {
        caseKey: 'e2e/qa/t.qa.spec.ts:10:del-first',
        testId: 'QA-clients-T01',
        category: 'T',
        method: 'DELETE',
        path: '/api/clients/c-1',
        status: 204,
        role: 'admin',
        tenant: 'tenant-a',
      },
      {
        caseKey: 'e2e/qa/t.qa.spec.ts:10:del-first',
        testId: 'QA-clients-T01',
        category: 'T',
        method: 'GET',
        path: '/api/clients/c-1',
        status: 404,
        role: 'admin',
        tenant: 'tenant-b',
      },
      {
        caseKey: 'e2e/qa/t.qa.spec.ts:10:del-first',
        testId: 'QA-clients-T01',
        category: 'T',
        method: 'DELETE',
        path: '/api/clients/c-1',
        status: 404,
        role: 'admin',
        tenant: 'tenant-b',
      },
    ]);
    expect(deleteThenOther.untested.map((item) => item.id)).toContain(
      'cross_tenant:GET /api/clients/{id}',
    );
    expect(deleteThenOther.untested.map((item) => item.id)).toContain(
      'cross_tenant:DELETE /api/clients/{id}',
    );

    const getThenDeleteThenOther = evalCase([
      {
        caseKey: 'e2e/qa/t.qa.spec.ts:20:get-del-other',
        testId: 'QA-clients-T02',
        category: 'T',
        method: 'GET',
        path: '/api/clients/c-1',
        status: 200,
        role: 'admin',
        tenant: 'tenant-a',
      },
      {
        caseKey: 'e2e/qa/t.qa.spec.ts:20:get-del-other',
        testId: 'QA-clients-T02',
        category: 'T',
        method: 'DELETE',
        path: '/api/clients/c-1',
        status: 204,
        role: 'admin',
        tenant: 'tenant-a',
      },
      {
        caseKey: 'e2e/qa/t.qa.spec.ts:20:get-del-other',
        testId: 'QA-clients-T02',
        category: 'T',
        method: 'GET',
        path: '/api/clients/c-1',
        status: 404,
        role: 'admin',
        tenant: 'tenant-b',
      },
    ]);
    expect(getThenDeleteThenOther.untested.map((item) => item.id)).toContain(
      'cross_tenant:GET /api/clients/{id}',
    );

    const otherBeforeOwner = evalCase([
      {
        caseKey: 'e2e/qa/t.qa.spec.ts:30:other-before-owner',
        testId: 'QA-clients-T03',
        category: 'T',
        method: 'GET',
        path: '/api/clients/c-1',
        status: 404,
        role: 'admin',
        tenant: 'tenant-b',
      },
      {
        caseKey: 'e2e/qa/t.qa.spec.ts:30:other-before-owner',
        testId: 'QA-clients-T03',
        category: 'T',
        method: 'GET',
        path: '/api/clients/c-1',
        status: 200,
        role: 'admin',
        tenant: 'tenant-a',
      },
    ]);
    expect(otherBeforeOwner.untested.map((item) => item.id)).toContain(
      'cross_tenant:GET /api/clients/{id}',
    );

    const unauthDeleteInBetween = evalCase([
      {
        caseKey: 'e2e/qa/t.qa.spec.ts:35:unauth-del',
        testId: 'QA-clients-T04',
        category: 'T',
        method: 'GET',
        path: '/api/clients/c-1',
        status: 200,
        role: 'admin',
        tenant: 'tenant-a',
      },
      {
        caseKey: 'e2e/qa/t.qa.spec.ts:35:unauth-del',
        testId: 'QA-clients-T04',
        category: 'T',
        method: 'DELETE',
        path: '/api/clients/c-1',
        status: 204,
        role: null,
        tenant: null,
      },
      {
        caseKey: 'e2e/qa/t.qa.spec.ts:35:unauth-del',
        testId: 'QA-clients-T04',
        category: 'T',
        method: 'GET',
        path: '/api/clients/c-1',
        status: 404,
        role: 'admin',
        tenant: 'tenant-b',
      },
    ]);
    expect(unauthDeleteInBetween.untested.map((item) => item.id)).toContain(
      'cross_tenant:GET /api/clients/{id}',
    );

    const getThenOtherDeleteThenOwnerDelete = evalCase([
      {
        caseKey: 'e2e/qa/t.qa.spec.ts:40:valid-delete',
        testId: 'QA-clients-T05',
        category: 'T',
        method: 'GET',
        path: '/api/clients/c-1',
        status: 200,
        role: 'admin',
        tenant: 'tenant-a',
      },
      {
        caseKey: 'e2e/qa/t.qa.spec.ts:40:valid-delete',
        testId: 'QA-clients-T05',
        category: 'T',
        method: 'DELETE',
        path: '/api/clients/c-1',
        status: 404,
        role: 'admin',
        tenant: 'tenant-b',
      },
      {
        caseKey: 'e2e/qa/t.qa.spec.ts:40:valid-delete',
        testId: 'QA-clients-T05',
        category: 'T',
        method: 'DELETE',
        path: '/api/clients/c-1',
        status: 204,
        role: 'admin',
        tenant: 'tenant-a',
      },
    ]);
    expect(getThenOtherDeleteThenOwnerDelete.covered.map((item) => item.id)).toContain(
      'cross_tenant:DELETE /api/clients/{id}',
    );

    const failedDeleteDoesNotInvalidate = evalCase([
      {
        caseKey: 'e2e/qa/t.qa.spec.ts:50:failed-del',
        testId: 'QA-clients-T06',
        category: 'T',
        method: 'GET',
        path: '/api/clients/c-1',
        status: 200,
        role: 'admin',
        tenant: 'tenant-a',
      },
      {
        caseKey: 'e2e/qa/t.qa.spec.ts:50:failed-del',
        testId: 'QA-clients-T06',
        category: 'T',
        method: 'DELETE',
        path: '/api/clients/c-1',
        status: 403,
        role: 'admin',
        tenant: 'tenant-b',
      },
      {
        caseKey: 'e2e/qa/t.qa.spec.ts:50:failed-del',
        testId: 'QA-clients-T06',
        category: 'T',
        method: 'GET',
        path: '/api/clients/c-1',
        status: 404,
        role: 'admin',
        tenant: 'tenant-b',
      },
    ]);
    expect(failedDeleteDoesNotInvalidate.covered.map((item) => item.id)).toContain(
      'cross_tenant:GET /api/clients/{id}',
    );

    const recreatedAfterDelete = evalCase([
      {
        caseKey: 'e2e/qa/t.qa.spec.ts:60:recreate',
        testId: 'QA-clients-T07',
        category: 'T',
        method: 'GET',
        path: '/api/clients/c-1',
        status: 200,
        role: 'admin',
        tenant: 'tenant-a',
      },
      {
        caseKey: 'e2e/qa/t.qa.spec.ts:60:recreate',
        testId: 'QA-clients-T07',
        category: 'T',
        method: 'DELETE',
        path: '/api/clients/c-1',
        status: 204,
        role: 'admin',
        tenant: 'tenant-a',
      },
      {
        caseKey: 'e2e/qa/t.qa.spec.ts:60:recreate',
        testId: 'QA-clients-T07',
        category: 'T',
        method: 'PUT',
        path: '/api/clients/c-1',
        status: 200,
        role: 'admin',
        tenant: 'tenant-a',
      },
      {
        caseKey: 'e2e/qa/t.qa.spec.ts:60:recreate',
        testId: 'QA-clients-T07',
        category: 'T',
        method: 'GET',
        path: '/api/clients/c-1',
        status: 404,
        role: 'admin',
        tenant: 'tenant-b',
      },
    ]);
    expect(recreatedAfterDelete.covered.map((item) => item.id)).toContain(
      'cross_tenant:GET /api/clients/{id}',
    );
  });

  it('義務が空のときは空のレポートを返す', () => {
    expect(
      evaluateQaCoverage({
        endpoints: [],
        obligations: [],
        observations: [
          newObservedCall({
            caseKey: 'e2e/qa/clients.qa.spec.ts:10:h01',
            testId: 'QA-clients-H01',
            category: 'H',
            method: 'GET',
            path: '/api/clients',
            status: 200,
            role: 'admin',
            tenant: 'tenant-a',
          }),
        ],
      }),
    ).toEqual({
      total: 0,
      covered: [],
      mismatched: [],
      untested: [],
    });
  });
});
