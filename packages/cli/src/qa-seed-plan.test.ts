import { QA_ROLE_HEADER, QA_TENANT_HEADER, QA_USER_HEADER } from '@keel/runtime/qa-protocol';
import { describe, expect, it } from 'vitest';
import { type FeatureMap, FeatureMapSchema } from './featuremap.type.ts';
import { QaHttpStatusSchema, type QaRunId, QaRunIdSchema } from './qa.type.ts';
import { QaLocalPathsSchema } from './qa-redact.type.ts';
import {
  QA_SEED_MAX_BODY_BYTES,
  QA_SEED_VOLATILE_MARKER,
  type QaSeedManifest,
  type QaSeedPassResult,
  QaSeedStepSchema,
} from './qa-seed.type.ts';
import {
  newQaSeedPlan,
  newQaSeedSessionHeaders,
  parseQaSeedManifest,
  parseQaSeedPassObservation,
  reconcileQaSeedPasses,
  summarizeQaSeedResponse,
} from './qa-seed-plan.ts';

const RUN_ID_1 = QaRunIdSchema.parse('qr_20261231_015802_118c3cd1');
const RUN_ID_2 = QaRunIdSchema.parse('qr_20261231_020311_99aabbcc');

const LOCAL_PATHS = QaLocalPathsSchema.parse({
  projects: ['/workspace/app'],
  homes: ['/home/tester'],
});

const status = (code: number) => QaHttpStatusSchema.parse(code);

const newFeatureMap = (overrides?: {
  readonly roles?: readonly string[];
  readonly scenarios?: readonly string[];
  readonly apis?: readonly {
    readonly method: string;
    readonly path: string;
    readonly roles: readonly string[];
    readonly feature: string;
  }[];
}): FeatureMap =>
  FeatureMapSchema.parse({
    schemaVersion: 1,
    roles: overrides?.roles ?? ['viewer', 'admin'],
    shell: null,
    features: (overrides?.scenarios ?? ['zeta', 'alpha', 'zeta']).map((scenario, index) => ({
      id: `feat.${index}`,
      title: `機能 ${index}`,
      route: `/f${index}`,
      allowedRoles: ['admin'],
      deniedRoles: ['viewer'],
      seedScenario: scenario,
      sourceFile: `apps/web/src/routes/f${index}.tsx`,
      ui: [],
      apis: [],
      calls: [],
    })),
    allApis: overrides?.apis ?? [
      { method: 'POST', path: '/api/invoices', roles: ['admin'], feature: 'invoices' },
      { method: 'GET', path: '/api/invoices/{id}', roles: ['admin'], feature: 'invoices' },
      { method: 'GET', path: '/api/invoices/:id/lines', roles: ['admin'], feature: 'invoices' },
      { method: 'DELETE', path: '/api/invoices/{id}', roles: ['admin'], feature: 'invoices' },
      { method: 'GET', path: '/api/settings', roles: ['admin'], feature: 'settings' },
      { method: 'GET', path: '/api/invoices', roles: ['admin', 'viewer'], feature: 'invoices' },
    ],
    diagnostics: { authMissing: [], missingSeedScenarios: [], unmapped: [] },
  });

const newRawManifest = (
  scenario = 'alpha',
  overrides?: { readonly epoch?: string; readonly id?: string; readonly label?: string },
) => ({
  schemaVersion: 1,
  scenario,
  epoch: overrides?.epoch ?? '2026-01-01T00:00:00Z',
  tenants: {
    'tenant-a': {
      tenantId: 'tenant-a-id',
      canary: 'canaryaaaa11',
      users: { admin: 'user-a-admin', viewer: 'user-a-viewer' },
    },
    'tenant-b': {
      tenantId: 'tenant-b-id',
      canary: 'canarybbbb22',
      users: { admin: 'user-b-admin' },
    },
  },
  entities: {
    'tenant-a': {
      invoices: {
        first: {
          id: overrides?.id ?? '11111111-1111-4111-8111-111111111111',
          state: 'active',
          version: 1,
          label: overrides?.label ?? 'Invoice 1',
        },
      },
    },
    'tenant-b': {
      invoices: {},
    },
  },
  counts: {
    'tenant-a': { invoices: { active: 21, softDeleted: 1 } },
    'tenant-b': { invoices: { active: 3, softDeleted: 0 } },
  },
});

const parseManifest = (
  scenario = 'alpha',
  overrides?: { readonly epoch?: string; readonly id?: string; readonly label?: string },
): QaSeedManifest => {
  const firstFeature = newFeatureMap({ scenarios: [scenario] }).features[0];
  if (firstFeature === undefined) {
    throw new Error('missing scenario fixture');
  }
  return parseQaSeedManifest({
    raw: newRawManifest(scenario, overrides),
    expectedScenario: firstFeature.seedScenario,
    localPaths: LOCAL_PATHS,
  })._unsafeUnwrap();
};

describe('newQaSeedPlan', () => {
  it('GET かつパス変数の無い API だけを選び、シナリオ・テナント・ロール・パスの昇順で並べる', () => {
    const plan = newQaSeedPlan(newFeatureMap());

    expect(plan.featureMap.scenarios).toEqual(['alpha', 'zeta']);
    expect(plan.featureMap.roles).toEqual(['admin', 'viewer']);
    expect(plan.featureMap.targets).toEqual([
      { method: 'GET', path: '/api/invoices' },
      { method: 'GET', path: '/api/settings' },
    ]);
    expect(plan.steps).toHaveLength(2 * 2 * 2 * 2);
    expect(
      plan.steps.map((step) => `${step.scenario}|${step.tenant}|${step.role}|${step.path}`),
    ).toEqual([
      'alpha|tenant-a|admin|/api/invoices',
      'alpha|tenant-a|admin|/api/settings',
      'alpha|tenant-a|viewer|/api/invoices',
      'alpha|tenant-a|viewer|/api/settings',
      'alpha|tenant-b|admin|/api/invoices',
      'alpha|tenant-b|admin|/api/settings',
      'alpha|tenant-b|viewer|/api/invoices',
      'alpha|tenant-b|viewer|/api/settings',
      'zeta|tenant-a|admin|/api/invoices',
      'zeta|tenant-a|admin|/api/settings',
      'zeta|tenant-a|viewer|/api/invoices',
      'zeta|tenant-a|viewer|/api/settings',
      'zeta|tenant-b|admin|/api/invoices',
      'zeta|tenant-b|admin|/api/settings',
      'zeta|tenant-b|viewer|/api/invoices',
      'zeta|tenant-b|viewer|/api/settings',
    ]);
  });
});

describe('newQaSeedSessionHeaders', () => {
  it('manifest の tenants から tenantId と userId を引き、未定義ロールは規定形式で補完する', () => {
    const manifest = parseManifest();
    const roles = newFeatureMap().roles;
    const viewerRole = roles.find((role) => role === 'viewer');
    const adminRole = roles.find((role) => role === 'admin');
    if (viewerRole === undefined || adminRole === undefined) {
      throw new Error('missing role fixtures');
    }

    expect(newQaSeedSessionHeaders({ manifest, tenant: 'tenant-a', role: adminRole })).toEqual({
      [QA_TENANT_HEADER]: 'tenant-a-id',
      [QA_ROLE_HEADER]: 'admin',
      [QA_USER_HEADER]: 'user-a-admin',
    });

    expect(newQaSeedSessionHeaders({ manifest, tenant: 'tenant-b', role: viewerRole })).toEqual({
      [QA_TENANT_HEADER]: 'tenant-b-id',
      [QA_ROLE_HEADER]: 'viewer',
      [QA_USER_HEADER]: 'user-viewer-tenant-b-id',
    });
  });
});

describe('summarizeQaSeedResponse', () => {
  const step = QaSeedStepSchema.parse({
    scenario: 'alpha',
    tenant: 'tenant-a',
    role: 'admin',
    method: 'GET',
    path: '/api/invoices',
  });

  it('一覧の形（items 配列）は件数・ページ情報・先頭要素のキー一覧だけに要約し中身を入れない', () => {
    const bodyText = JSON.stringify({
      items: [
        { zField: 1, aField: 'secret-row', id: 'inv-1' },
        { zField: 2, aField: 'second-row', id: 'inv-2' },
      ],
      pagination: { total: 21, page: 1, limit: 20, totalPages: 2 },
    });

    const obs = summarizeQaSeedResponse({
      step,
      status: status(200),
      bodyText,
      localPaths: LOCAL_PATHS,
    })._unsafeUnwrap();

    expect(obs.body).toEqual({
      kind: 'list',
      itemCount: 2,
      pagination: { limit: 20, page: 1, total: 21, totalPages: 2 },
      firstItemKeys: ['aField', 'id', 'zField'],
    });
    expect(JSON.stringify(obs)).not.toContain('secret-row');
  });

  it('通常オブジェクトは 4 KB 以下なら本文をそのまま記録し、ローカルパスを伏せる', () => {
    const obs = summarizeQaSeedResponse({
      step,
      status: status(200),
      bodyText: JSON.stringify({
        pageSize: 10,
        exportDir: '/workspace/app/tmp',
        home: '/home/tester/doc',
      }),
      localPaths: LOCAL_PATHS,
    })._unsafeUnwrap();

    expect(obs.body).toEqual({
      kind: 'json',
      truncated: false,
      value: { exportDir: './tmp', home: '~/doc', pageSize: 10 },
    });
  });

  it('4 KB を超えるオブジェクトは最上位キー一覧と truncated: true だけにする', () => {
    const huge = 'x'.repeat(QA_SEED_MAX_BODY_BYTES + 100);
    const obs = summarizeQaSeedResponse({
      step,
      status: status(200),
      bodyText: JSON.stringify({ zeta: huge, alpha: 1 }),
      localPaths: LOCAL_PATHS,
    })._unsafeUnwrap();

    expect(obs.body).toEqual({
      kind: 'truncated',
      truncated: true,
      keys: ['alpha', 'zeta'],
    });
  });

  it.each([
    {
      code: 401,
      body: JSON.stringify({ error: { code: 'UNAUTHENTICATED', message: 'no auth' } }),
      expected: 'UNAUTHENTICATED',
    },
    {
      code: 403,
      body: JSON.stringify({ error: { code: 'PERMISSION_DENIED', message: 'denied' } }),
      expected: 'PERMISSION_DENIED',
    },
    {
      code: 404,
      body: JSON.stringify({ error: { code: 'NOT_FOUND', message: 'missing' } }),
      expected: 'NOT_FOUND',
    },
    { code: 404, body: 'not found', expected: null },
  ])('4xx ($code) はステータスとエラー code ($expected) を記録する', ({ code, body, expected }) => {
    const obs = summarizeQaSeedResponse({
      step,
      status: status(code),
      bodyText: body,
      localPaths: LOCAL_PATHS,
    })._unsafeUnwrap();

    expect(obs.status).toBe(code);
    expect(obs.body).toEqual({ kind: 'error', code: expected });
  });

  it('5xx と JSON として読めない 2xx は QaFailure にする', () => {
    const serverFailure = summarizeQaSeedResponse({
      step,
      status: status(500),
      bodyText: '{"error":{"code":"INTERNAL"}}',
      localPaths: LOCAL_PATHS,
    })._unsafeUnwrapErr();
    expect(serverFailure).toMatchObject({
      exitCode: 1,
      category: 'check_failed',
      code: 'seed_http_error',
      phase: 'OBSERVE',
    });

    const invalidJsonFailure = summarizeQaSeedResponse({
      step,
      status: status(200),
      bodyText: '<html>not json</html>',
      localPaths: LOCAL_PATHS,
    })._unsafeUnwrapErr();
    expect(invalidJsonFailure).toMatchObject({
      exitCode: 1,
      category: 'check_failed',
      code: 'seed_response_invalid',
      phase: 'OBSERVE',
    });
  });

  it('F1: 空文字のキーを含む一覧と 4 KB 超の応答でも例外を投げず ok で要約する', () => {
    const listObs = summarizeQaSeedResponse({
      step,
      status: status(200),
      bodyText: JSON.stringify({ items: [{ '': 1 }] }),
      localPaths: LOCAL_PATHS,
    })._unsafeUnwrap();
    expect(listObs.body).toEqual({
      kind: 'list',
      itemCount: 1,
      pagination: null,
      firstItemKeys: [''],
    });

    const hugeObs = summarizeQaSeedResponse({
      step,
      status: status(200),
      bodyText: JSON.stringify({ '': 'x'.repeat(QA_SEED_MAX_BODY_BYTES + 100) }),
      localPaths: LOCAL_PATHS,
    })._unsafeUnwrap();
    expect(hugeObs.body).toEqual({
      kind: 'truncated',
      truncated: true,
      keys: [''],
    });
  });

  it('F3: 本文が空の 204 や JSON でない 2xx は失敗せず empty / non_json として記録し中身を残さない', () => {
    const emptyObs = summarizeQaSeedResponse({
      step,
      status: status(204),
      bodyText: '',
      localPaths: LOCAL_PATHS,
    })._unsafeUnwrap();
    expect(emptyObs.body).toEqual({ kind: 'empty' });

    const csvObs = summarizeQaSeedResponse({
      step,
      status: status(200),
      contentType: 'text/csv; charset=utf-8',
      bodyText: 'id,name\n1,secret-csv-value\n',
      localPaths: LOCAL_PATHS,
    })._unsafeUnwrap();
    expect(csvObs.body).toEqual({ kind: 'non_json', contentType: 'text/csv' });
    expect(JSON.stringify(csvObs)).not.toContain('secret-csv-value');

    const invalidJsonWithHeader = summarizeQaSeedResponse({
      step,
      status: status(200),
      contentType: 'application/json; charset=utf-8',
      bodyText: 'not-valid-json',
      localPaths: LOCAL_PATHS,
    })._unsafeUnwrapErr();
    expect(invalidJsonWithHeader).toMatchObject({
      exitCode: 1,
      category: 'check_failed',
      code: 'seed_response_invalid',
      phase: 'OBSERVE',
    });
  });

  it('F4: 秘密らしいキー名・接続文字列のパスワード・Bearer・JWT を <redacted> に置き換える', () => {
    const jwt =
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';
    const obs = summarizeQaSeedResponse({
      step,
      status: status(200),
      bodyText: JSON.stringify({
        db: 'postgresql://user:supersecretpass@127.0.0.1:5439/keel_qa',
        password: 'raw-password',
        client_secret: 'raw-secret',
        accessToken: 'raw-token',
        'API-KEY': 'raw-api-key',
        Authorization: 'Basic dXNlcjpwYXNz',
        setCookie: 'sid=abc',
        authHeader: 'Bearer my-bearer-token-999',
        nested: { jwtValue: jwt, author: 'Alice', primaryKey: 'id' },
      }),
      localPaths: LOCAL_PATHS,
    })._unsafeUnwrap();

    expect(obs.body).toEqual({
      kind: 'json',
      truncated: false,
      value: {
        'API-KEY': '<redacted>',
        Authorization: '<redacted>',
        accessToken: '<redacted>',
        authHeader: '<redacted>',
        client_secret: '<redacted>',
        db: 'postgresql://user:<redacted>@127.0.0.1:5439/keel_qa',
        nested: { author: 'Alice', jwtValue: '<redacted>', primaryKey: 'id' },
        password: '<redacted>',
        setCookie: '<redacted>',
      },
    });
    const serialized = JSON.stringify(obs);
    expect(serialized).not.toContain('supersecretpass');
    expect(serialized).not.toContain('raw-password');
    expect(serialized).not.toContain('raw-secret');
    expect(serialized).not.toContain('raw-token');
    expect(serialized).not.toContain('raw-api-key');
    expect(serialized).not.toContain('my-bearer-token-999');
    expect(serialized).not.toContain(jwt);
  });

  it('F6: 安全な整数の範囲を超える数値は丸めず元の文字列表現で残す', () => {
    const obs = summarizeQaSeedResponse({
      step,
      status: status(200),
      bodyText:
        '{"n":12345678901234567890,"neg":-9007199254740992,"safe":9007199254740991,"pi":3.14}',
      localPaths: LOCAL_PATHS,
    })._unsafeUnwrap();

    expect(obs.body).toEqual({
      kind: 'json',
      truncated: false,
      value: {
        n: '12345678901234567890',
        neg: '-9007199254740992',
        pi: 3.14,
        safe: 9007199254740991,
      },
    });
  });
});

describe('reconcileQaSeedPasses', () => {
  const step = QaSeedStepSchema.parse({
    scenario: 'alpha',
    tenant: 'tenant-a',
    role: 'admin',
    method: 'GET',
    path: '/api/settings',
  });

  it('2 回で値が違う場所を <volatile> に置き換え、JSON パスを volatiles に記録する', () => {
    const manifestA = parseManifest('alpha', { id: '11111111-1111-4111-8111-111111111111' });
    const manifestB = parseManifest('alpha', { id: '22222222-2222-4222-8222-222222222222' });
    const first: QaSeedPassResult = {
      manifests: { [step.scenario]: manifestA },
      observations: [
        parseQaSeedPassObservation({
          step,
          status: status(200),
          bodyText: JSON.stringify({ pageSize: 10, serverTime: '2026-01-01T00:00:00Z' }),
          localPaths: LOCAL_PATHS,
        })._unsafeUnwrap(),
      ],
    };
    const second: QaSeedPassResult = {
      manifests: { [step.scenario]: manifestB },
      observations: [
        parseQaSeedPassObservation({
          step,
          status: status(200),
          bodyText: JSON.stringify({ pageSize: 10, serverTime: '2026-01-01T00:00:05Z' }),
          localPaths: LOCAL_PATHS,
        })._unsafeUnwrap(),
      ],
    };

    const reconciled = reconcileQaSeedPasses({ first, second, runId: RUN_ID_1 })._unsafeUnwrap();
    expect(reconciled.observations[0]?.body).toEqual({
      kind: 'json',
      truncated: false,
      value: { pageSize: 10, serverTime: QA_SEED_VOLATILE_MARKER },
    });
    expect(reconciled.manifests[step.scenario]?.entities['tenant-a'].invoices?.first?.id).toBe(
      QA_SEED_VOLATILE_MARKER,
    );
    expect(reconciled.volatiles).toEqual([
      '$.manifests.alpha.entities["tenant-a"].invoices.first.id',
      '$.observations[0].body.value.serverTime',
    ]);
  });

  it('ステータスが 1 回目と 2 回目で違えば置き換えずに seed_status_unstable で失敗する', () => {
    const manifest = parseManifest('alpha');
    const first: QaSeedPassResult = {
      manifests: { [step.scenario]: manifest },
      observations: [
        parseQaSeedPassObservation({
          step,
          status: status(200),
          bodyText: JSON.stringify({ ok: true }),
          localPaths: LOCAL_PATHS,
        })._unsafeUnwrap(),
      ],
    };
    const second: QaSeedPassResult = {
      manifests: { [step.scenario]: manifest },
      observations: [
        parseQaSeedPassObservation({
          step,
          status: status(403),
          bodyText: JSON.stringify({ error: { code: 'PERMISSION_DENIED' } }),
          localPaths: LOCAL_PATHS,
        })._unsafeUnwrap(),
      ],
    };

    const failure = reconcileQaSeedPasses({ first, second, runId: RUN_ID_1 })._unsafeUnwrapErr();
    expect(failure).toMatchObject({
      exitCode: 1,
      category: 'check_failed',
      code: 'seed_status_unstable',
      phase: 'OBSERVE',
    });
  });

  it('実行 ID と同じ値・含む値は 2 回一致しても <volatile> になり、別実行 ID の 2 回が一致し無関係な値は保つ', () => {
    const healthStep = QaSeedStepSchema.parse({
      scenario: 'alpha',
      tenant: 'tenant-a',
      role: 'admin',
      method: 'GET',
      path: '/api/health',
    });
    const runWithId = (runId: QaRunId) => {
      const manifest = parseManifest('alpha');
      const obs = parseQaSeedPassObservation({
        step: healthStep,
        status: status(200),
        bodyText: JSON.stringify({
          ok: true,
          runId,
          detail: `boot:${runId}`,
          fallback: { runId: 'static-not-run-id' },
          service: 'api',
          tags: ['stable', `tag-${runId}`],
        }),
        localPaths: LOCAL_PATHS,
      })._unsafeUnwrap();
      const pass: QaSeedPassResult = {
        manifests: { [healthStep.scenario]: manifest },
        observations: [obs],
      };
      return reconcileQaSeedPasses({ first: pass, second: pass, runId })._unsafeUnwrap();
    };

    const reconciled1 = runWithId(RUN_ID_1);
    const reconciled2 = runWithId(RUN_ID_2);

    expect(reconciled1).toEqual(reconciled2);
    expect(reconciled1.observations[0]?.body).toEqual({
      kind: 'json',
      truncated: false,
      value: {
        detail: QA_SEED_VOLATILE_MARKER,
        fallback: { runId: 'static-not-run-id' },
        ok: true,
        runId: QA_SEED_VOLATILE_MARKER,
        service: 'api',
        tags: ['stable', QA_SEED_VOLATILE_MARKER],
      },
    });
    expect(reconciled1.volatiles).toEqual([
      '$.observations[0].body.value.detail',
      '$.observations[0].body.value.runId',
      '$.observations[0].body.value.tags[1]',
    ]);
  });

  it('一覧の pagination・エラーの code・manifest に実行 ID が含まれる場合も <volatile> と volatiles に記録する', () => {
    const listStep = QaSeedStepSchema.parse({
      scenario: 'alpha',
      tenant: 'tenant-a',
      role: 'admin',
      method: 'GET',
      path: '/api/invoices',
    });
    const deniedStep = QaSeedStepSchema.parse({
      scenario: 'alpha',
      tenant: 'tenant-a',
      role: 'viewer',
      method: 'GET',
      path: '/api/settings',
    });
    const runWithId = (runId: QaRunId) => {
      const manifest = parseManifest('alpha', { label: `Invoice ${runId}` });
      const listObs = parseQaSeedPassObservation({
        step: listStep,
        status: status(200),
        bodyText: JSON.stringify({
          items: [{ id: 'inv-1' }],
          pagination: { page: 1, limit: 20, nextCursor: `cursor_${runId}`, total: 1 },
        }),
        localPaths: LOCAL_PATHS,
      })._unsafeUnwrap();
      const dynamicErrorObs = parseQaSeedPassObservation({
        step: deniedStep,
        status: status(403),
        bodyText: JSON.stringify({ error: { code: `ERR_${runId}` } }),
        localPaths: LOCAL_PATHS,
      })._unsafeUnwrap();
      const staticErrorObs = parseQaSeedPassObservation({
        step: deniedStep,
        status: status(403),
        bodyText: JSON.stringify({ error: { code: 'PERMISSION_DENIED' } }),
        localPaths: LOCAL_PATHS,
      })._unsafeUnwrap();
      const pass: QaSeedPassResult = {
        manifests: { [listStep.scenario]: manifest },
        observations: [listObs, dynamicErrorObs, staticErrorObs],
      };
      return reconcileQaSeedPasses({ first: pass, second: pass, runId })._unsafeUnwrap();
    };

    const reconciled1 = runWithId(RUN_ID_1);
    const reconciled2 = runWithId(RUN_ID_2);

    expect(reconciled1).toEqual(reconciled2);
    expect(
      reconciled1.manifests[listStep.scenario]?.entities['tenant-a'].invoices?.first?.label,
    ).toBe(QA_SEED_VOLATILE_MARKER);
    expect(reconciled1.observations[0]?.body).toEqual({
      kind: 'list',
      itemCount: 1,
      pagination: { limit: 20, nextCursor: QA_SEED_VOLATILE_MARKER, page: 1, total: 1 },
      firstItemKeys: ['id'],
    });
    expect(reconciled1.observations[1]?.body).toEqual({
      kind: 'error',
      code: QA_SEED_VOLATILE_MARKER,
    });
    expect(reconciled1.observations[2]?.body).toEqual({
      kind: 'error',
      code: 'PERMISSION_DENIED',
    });
    expect(reconciled1.volatiles).toEqual([
      '$.manifests.alpha.entities["tenant-a"].invoices.first.label',
      '$.observations[0].body.pagination.nextCursor',
      '$.observations[1].body.code',
    ]);
  });

  it('F2: 4 KB 境界を揮発値の桁数で跨いでも、実行をまたいで同じ kind と出力になる', () => {
    const padLength = QA_SEED_MAX_BODY_BYTES - '{"pad":"","uptimeMs":9998}'.length;
    const pad = 'x'.repeat(padLength);
    const reconcilePair = (firstValue: number | string, secondValue: number | string) => {
      const manifest = parseManifest('alpha');
      const first: QaSeedPassResult = {
        manifests: { [step.scenario]: manifest },
        observations: [
          parseQaSeedPassObservation({
            step,
            status: status(200),
            bodyText: JSON.stringify({ pad, uptimeMs: firstValue }),
            localPaths: LOCAL_PATHS,
          })._unsafeUnwrap(),
        ],
      };
      const second: QaSeedPassResult = {
        manifests: { [step.scenario]: manifest },
        observations: [
          parseQaSeedPassObservation({
            step,
            status: status(200),
            bodyText: JSON.stringify({ pad, uptimeMs: secondValue }),
            localPaths: LOCAL_PATHS,
          })._unsafeUnwrap(),
        ],
      };
      return reconcileQaSeedPasses({ first, second, runId: RUN_ID_1 })._unsafeUnwrap();
    };

    const runFourDigits = reconcilePair(9998, 9999);
    const runFiveDigits = reconcilePair(10001, 10002);

    expect(runFourDigits).toEqual(runFiveDigits);
    expect(runFourDigits.observations[0]?.body).toEqual({
      kind: 'truncated',
      truncated: true,
      keys: ['pad', 'uptimeMs'],
    });

    const shorterPad = 'x'.repeat(
      QA_SEED_MAX_BODY_BYTES - '{"pad":"","uptimeMs":"<volatile>"}'.length,
    );
    const reconcileShrinking = (v1: string, v2: string) => {
      const manifest = parseManifest('alpha');
      const first: QaSeedPassResult = {
        manifests: { [step.scenario]: manifest },
        observations: [
          parseQaSeedPassObservation({
            step,
            status: status(200),
            bodyText: JSON.stringify({ pad: shorterPad, uptimeMs: v1 }),
            localPaths: LOCAL_PATHS,
          })._unsafeUnwrap(),
        ],
      };
      const second: QaSeedPassResult = {
        manifests: { [step.scenario]: manifest },
        observations: [
          parseQaSeedPassObservation({
            step,
            status: status(200),
            bodyText: JSON.stringify({ pad: shorterPad, uptimeMs: v2 }),
            localPaths: LOCAL_PATHS,
          })._unsafeUnwrap(),
        ],
      };
      return reconcileQaSeedPasses({ first, second, runId: RUN_ID_1 })._unsafeUnwrap();
    };

    const longVolatile = reconcileShrinking('a'.repeat(40), 'b'.repeat(40));
    const shortVolatile = reconcileShrinking('a', 'b');
    expect(longVolatile).toEqual(shortVolatile);
    expect(longVolatile.observations[0]?.body).toEqual({
      kind: 'json',
      truncated: false,
      value: { pad: shorterPad, uptimeMs: QA_SEED_VOLATILE_MARKER },
    });
  });

  it('F5: 1 回目に pagination が無く 2 回目にある一覧は <volatile> として統合する', () => {
    const listStep = QaSeedStepSchema.parse({
      scenario: 'alpha',
      tenant: 'tenant-a',
      role: 'admin',
      method: 'GET',
      path: '/api/invoices',
    });
    const manifest = parseManifest('alpha');
    const first: QaSeedPassResult = {
      manifests: { [listStep.scenario]: manifest },
      observations: [
        parseQaSeedPassObservation({
          step: listStep,
          status: status(200),
          bodyText: JSON.stringify({ items: [{ id: 'inv-1' }] }),
          localPaths: LOCAL_PATHS,
        })._unsafeUnwrap(),
      ],
    };
    const second: QaSeedPassResult = {
      manifests: { [listStep.scenario]: manifest },
      observations: [
        parseQaSeedPassObservation({
          step: listStep,
          status: status(200),
          bodyText: JSON.stringify({
            items: [{ id: 'inv-1' }],
            pagination: { page: 1, limit: 20, total: 1 },
          }),
          localPaths: LOCAL_PATHS,
        })._unsafeUnwrap(),
      ],
    };

    const reconciled = reconcileQaSeedPasses({ first, second, runId: RUN_ID_1 })._unsafeUnwrap();
    expect(reconciled.observations[0]?.body).toEqual({
      kind: 'list',
      itemCount: 1,
      pagination: QA_SEED_VOLATILE_MARKER,
      firstItemKeys: ['id'],
    });
    expect(reconciled.volatiles).toEqual(['$.observations[0].body.pagination']);
  });
});
