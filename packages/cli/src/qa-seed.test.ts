import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newInternalError, newInvalidArgumentError } from '@keel/runtime';
import {
  QA_RESET_PATH,
  QA_ROLE_HEADER,
  QA_TENANT_HEADER,
  QA_USER_HEADER,
} from '@keel/runtime/qa-protocol';
import { err, errAsync, ok, okAsync } from 'neverthrow';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { type FeatureMap, FeatureMapSchema } from './featuremap.type.ts';
import {
  ProcessIdSchema,
  type QaDaemonParams,
  QaHttpStatusSchema,
  type QaKillRequest,
  QaRunIdSchema,
} from './qa.type.ts';
import { runQaSeed } from './qa-seed.ts';
import {
  QA_SEED_MAX_BODY_BYTES,
  QA_SEED_SCHEMA_VERSION,
  QA_SEED_VOLATILE_MARKER,
  type QaSeedHttpFetch,
  type QaSeedHttpRequest,
  type QaSeedHttpResponse,
  QaSeedReportSchema,
  QaSeedResponseBodyTextSchema,
  type QaSeedRunDeps,
} from './qa-seed.type.ts';
import {
  type CheckResult,
  CheckResultSchema,
  type DirectoryPath,
  DirectoryPathSchema,
  type ExecParams,
  type ExitCode,
  ExitCodeSchema,
} from './runner.type.ts';

const RUN_ID_1 = QaRunIdSchema.parse('qr_20261231_090000_aaaa1111');
const RUN_ID_2 = QaRunIdSchema.parse('qr_20261231_090500_bbbb2222');

const tempDirs: string[] = [];

afterEach(() => {
  tempDirs.splice(0).forEach((dir) => {
    rmSync(dir, { recursive: true, force: true });
  });
});

const createTempProject = (): DirectoryPath => {
  const dir = mkdtempSync(join(tmpdir(), 'keel-qa-seed-'));
  tempDirs.push(dir);
  return DirectoryPathSchema.parse(dir);
};

const newCheckResult = (name: string, stdout = ''): CheckResult =>
  CheckResultSchema.parse({
    status: 'passed',
    ok: true,
    name,
    durationMs: 2,
    exitCode: 0,
    stdout,
    stderr: '',
  });

const newHttpResponse = (status: number, body: unknown): QaSeedHttpResponse => ({
  status: QaHttpStatusSchema.parse(status),
  bodyText: QaSeedResponseBodyTextSchema.parse(
    typeof body === 'string' ? body : JSON.stringify(body),
  ),
});

const newManifest = (scenario: string) => ({
  schemaVersion: 1,
  scenario,
  epoch: '2026-01-01T00:00:00Z',
  tenants: {
    'tenant-a': {
      tenantId: 'tenant-a-org',
      canary: 'canaryaaaa11',
      users: { admin: 'u-a-admin', viewer: 'u-a-viewer' },
    },
    'tenant-b': {
      tenantId: 'tenant-b-org',
      canary: 'canarybbbb22',
      users: { admin: 'u-b-admin', viewer: 'u-b-viewer' },
    },
  },
  entities: {
    'tenant-a': {
      invoices: {
        first: {
          id: '11111111-1111-4111-8111-111111111111',
          state: 'active',
          version: 1,
          label: 'Invoice A1',
        },
      },
    },
    'tenant-b': {
      invoices: {
        first: {
          id: '22222222-2222-4222-8222-222222222222',
          state: 'active',
          version: 1,
          label: 'Invoice B1 canarybbbb22',
        },
      },
    },
  },
  counts: {
    'tenant-a': { invoices: { active: 21, softDeleted: 1 } },
    'tenant-b': { invoices: { active: 3, softDeleted: 0 } },
  },
});

const DEFAULT_FEATURE_MAP: FeatureMap = FeatureMapSchema.parse({
  schemaVersion: 1,
  roles: ['viewer', 'admin'],
  shell: null,
  features: [
    {
      id: 'invoice.list',
      title: '請求書一覧',
      route: '/invoices',
      allowedRoles: ['admin', 'viewer'],
      deniedRoles: [],
      seedScenario: 'default',
      sourceFile: 'apps/web/src/routes/invoices.tsx',
      ui: [],
      apis: [],
      calls: [],
    },
  ],
  allApis: [
    { method: 'POST', path: '/api/invoices', roles: ['admin'], feature: 'invoices' },
    { method: 'GET', path: '/api/invoices/{id}', roles: ['admin', 'viewer'], feature: 'invoices' },
    { method: 'GET', path: '/api/audit-logs', roles: ['admin'], feature: 'audit' },
    { method: 'GET', path: '/api/invoices', roles: ['admin', 'viewer'], feature: 'invoices' },
    { method: 'GET', path: '/api/settings', roles: ['admin'], feature: 'settings' },
  ],
  diagnostics: { authMissing: [], missingSeedScenarios: [], unmapped: [] },
});

const createWorld = (options: {
  readonly cwd?: DirectoryPath;
  readonly runId?: typeof RUN_ID_1;
  readonly featureMap?: FeatureMap | 'fail';
  readonly httpFetch: QaSeedHttpFetch;
  readonly alivePids?: readonly number[];
  readonly homeDir?: DirectoryPath;
}) => {
  const cwd = options.cwd ?? createTempProject();
  const runId = options.runId ?? RUN_ID_1;
  const calls: ExecParams[] = [];
  const daemons: {
    readonly params: QaDaemonParams;
    readonly pid: number;
    exitCode: ExitCode | null;
  }[] = [];
  const kills: QaKillRequest[] = [];
  const httpRequests: QaSeedHttpRequest[] = [];
  const alive = new Set(options.alivePids ?? []);
  let clock = 1_000;

  const deps: QaSeedRunDeps = {
    now: () => clock,
    newRunId: () => runId,
    env: { DATABASE_URL: 'postgresql://keel:secret@127.0.0.1:5439/app' },
    homeDir: options.homeDir ?? DirectoryPathSchema.parse('/home/tester'),
    exec: (params) => {
      calls.push(params);
      clock += 5;
      if (params.name === 'git-rev-parse') {
        return okAsync(newCheckResult(params.name, 'abcdef0123456789abcdef0123456789abcdef01'));
      }
      if (params.name === 'docker-compose-ps') {
        return okAsync(newCheckResult(params.name, 'postgres\n'));
      }
      return okAsync(newCheckResult(params.name));
    },
    checkPortAvailable: () => okAsync(true),
    spawnDaemon: (params) => {
      const daemon: {
        readonly params: QaDaemonParams;
        readonly pid: number;
        exitCode: ExitCode | null;
      } = {
        params,
        pid: params.name === 'api' ? 9101 : 9102,
        exitCode: null,
      };
      daemons.push(daemon);
      return ok({
        name: params.name,
        pid: ProcessIdSchema.parse(daemon.pid),
        logPath: params.logPath,
        exitCode: () => daemon.exitCode,
      });
    },
    probeHealth: () => okAsync({ status: 200, runId }),
    currentPid: () => ProcessIdSchema.parse(4242),
    isProcessAlive: (pid) => alive.has(pid),
    killProcessGroup: (request) => {
      kills.push(request);
      const daemon = daemons.find((candidate) => candidate.pid === request.pgid);
      if (daemon !== undefined) {
        daemon.exitCode = ExitCodeSchema.parse(143);
      }
    },
    sleep: (durationMs) => {
      clock += durationMs;
      return okAsync(undefined);
    },
    isInterrupted: () => false,
    extractFeatureMap: () =>
      options.featureMap === 'fail'
        ? err(newInvalidArgumentError('featuremap failed'))
        : ok(options.featureMap ?? DEFAULT_FEATURE_MAP),
    httpFetch: (request) => {
      httpRequests.push(request);
      return options.httpFetch(request);
    },
  };

  return { cwd, calls, daemons, kills, httpRequests, deps };
};

describe('runQaSeed', () => {
  it('毎回 GET の直前に POST /__qa/reset を呼び、GET で監査ログが増えるアプリでも順序非依存で同じ初期件数を観測する', async () => {
    let auditLogCount = 0;
    let tick = 0;

    const world = createWorld({
      httpFetch: (request) => {
        const parsedUrl = new URL(request.url);
        if (request.method === 'POST' && parsedUrl.pathname === QA_RESET_PATH) {
          auditLogCount = 2;
          const payload = z
            .object({ scenario: z.string() })
            .parse(JSON.parse(request.body ?? '{}'));
          return okAsync(newHttpResponse(200, newManifest(payload.scenario)));
        }
        auditLogCount += 1;
        const role = request.headers[QA_ROLE_HEADER];
        const tenantId = request.headers[QA_TENANT_HEADER];
        if (parsedUrl.pathname === '/api/audit-logs') {
          if (role !== 'admin') {
            return okAsync(
              newHttpResponse(403, { error: { code: 'PERMISSION_DENIED', message: 'forbidden' } }),
            );
          }
          return okAsync(
            newHttpResponse(200, {
              items: Array.from({ length: auditLogCount }, (_, idx) => ({ id: `log-${idx}` })),
              pagination: { page: 1, limit: 20, total: auditLogCount, totalPages: 1 },
            }),
          );
        }
        if (parsedUrl.pathname === '/api/invoices') {
          const total = tenantId === 'tenant-a-org' ? 21 : 3;
          return okAsync(
            newHttpResponse(200, {
              items: [{ id: 'inv-1', amount: 1000 }],
              pagination: { page: 1, limit: 20, total, totalPages: total > 20 ? 2 : 1 },
            }),
          );
        }
        if (parsedUrl.pathname === '/api/settings') {
          tick += 1;
          if (role !== 'admin') {
            return okAsync(
              newHttpResponse(403, { error: { code: 'PERMISSION_DENIED', message: 'forbidden' } }),
            );
          }
          return okAsync(
            newHttpResponse(200, {
              pageSize: 10,
              serverTime: `2026-01-01T00:00:0${tick}Z`,
              userId: request.headers[QA_USER_HEADER],
            }),
          );
        }
        return okAsync(newHttpResponse(404, { error: { code: 'NOT_FOUND', message: 'missing' } }));
      },
    });

    const report = QaSeedReportSchema.parse(
      (await runQaSeed({ cwd: world.cwd }, world.deps))._unsafeUnwrap(),
    );

    expect(report.schema).toBe(QA_SEED_SCHEMA_VERSION);
    expect(report.ok).toBe(true);
    expect(report.exitCode).toBe(0);
    expect(world.daemons.map((daemon) => daemon.params.name)).toEqual(['api']);
    expect(world.calls.map((call) => call.name)).not.toContain('web-build');
    expect(world.kills).toEqual([{ pgid: 9101, signal: 'SIGTERM' }]);
    expect(existsSync(join(world.cwd, '.keel', 'qa.lock'))).toBe(false);

    const requestSequence = world.httpRequests.map(
      (req) => `${req.method} ${new URL(req.url).pathname}`,
    );
    const singlePassSteps = 2 * 2 * 3;
    expect(requestSequence).toHaveLength(singlePassSteps * 2 * 2);
    for (let index = 0; index < requestSequence.length; index += 2) {
      expect(requestSequence[index]).toBe(`POST ${QA_RESET_PATH}`);
      expect(requestSequence[index + 1]?.startsWith('GET ')).toBe(true);
    }
    expect(requestSequence.some((entry) => entry.includes('{id}'))).toBe(false);
    expect(requestSequence.some((entry) => entry === 'POST /api/invoices')).toBe(false);

    const adminAuditObs = report.observations.filter(
      (obs) => obs.path === '/api/audit-logs' && obs.role === 'admin',
    );
    expect(adminAuditObs).toHaveLength(2);
    adminAuditObs.forEach((obs) => {
      expect(obs.body).toEqual({
        kind: 'list',
        itemCount: 3,
        pagination: { limit: 20, page: 1, total: 3, totalPages: 1 },
        firstItemKeys: ['id'],
      });
    });

    const viewerAuditObs = report.observations.find(
      (obs) => obs.path === '/api/audit-logs' && obs.role === 'viewer',
    );
    expect(viewerAuditObs).toMatchObject({
      status: 403,
      body: { kind: 'error', code: 'PERMISSION_DENIED' },
    });

    const adminSettings = report.observations.find(
      (obs) => obs.path === '/api/settings' && obs.tenant === 'tenant-a' && obs.role === 'admin',
    );
    expect(adminSettings?.body).toEqual({
      kind: 'json',
      truncated: false,
      value: {
        pageSize: 10,
        serverTime: QA_SEED_VOLATILE_MARKER,
        userId: 'u-a-admin',
      },
    });
    expect(report.volatiles).toContain('$.observations[2].body.value.serverTime');

    const written = readFileSync(join(world.cwd, '.keel', 'qa-seed.json'), 'utf8');
    expect(JSON.parse(written)).toEqual(report);
  });

  it('異なる runId と異なる応答時刻でも、同じコミットで 2 回流した出力ファイルがバイト単位で一致する', async () => {
    const cwd = createTempProject();
    let callCounter = 0;
    const makeFetch = (): QaSeedHttpFetch => (request) => {
      const pathname = new URL(request.url).pathname;
      if (request.method === 'POST' && pathname === QA_RESET_PATH) {
        return okAsync(newHttpResponse(200, newManifest('default')));
      }
      callCounter += 1;
      if (pathname === '/api/settings') {
        return okAsync(
          newHttpResponse(200, {
            now: `2026-12-31T00:00:${String(callCounter).padStart(2, '0')}Z`,
            pageSize: 20,
            huge: 'a'.repeat(10),
          }),
        );
      }
      if (pathname === '/api/audit-logs') {
        return okAsync(
          newHttpResponse(200, {
            payload: 'x'.repeat(QA_SEED_MAX_BODY_BYTES + 200),
            note: `seq-${callCounter}`,
          }),
        );
      }
      return okAsync(
        newHttpResponse(200, {
          items: [{ id: `id-${callCounter}`, name: 'item' }],
          pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
        }),
      );
    };

    const world1 = createWorld({ cwd, runId: RUN_ID_1, httpFetch: makeFetch() });
    const report1 = (await runQaSeed({ cwd }, world1.deps))._unsafeUnwrap();
    const file1 = readFileSync(join(cwd, '.keel', 'qa-seed.json'), 'utf8');

    const world2 = createWorld({ cwd, runId: RUN_ID_2, httpFetch: makeFetch() });
    const report2 = (await runQaSeed({ cwd }, world2.deps))._unsafeUnwrap();
    const file2 = readFileSync(join(cwd, '.keel', 'qa-seed.json'), 'utf8');

    expect(report1.ok).toBe(true);
    expect(report2.ok).toBe(true);
    expect(file2).toBe(file1);
    expect(file1).not.toContain(RUN_ID_1);
    expect(file1).not.toContain(RUN_ID_2);
  });

  it('応答本文に KEEL_QA_RUN_ID を含む場合も <volatile> と volatiles に記録し、実行 ID だけ違う 2 回の出力が一致する', async () => {
    const cwd = createTempProject();
    const featureMap = FeatureMapSchema.parse({
      ...DEFAULT_FEATURE_MAP,
      allApis: [
        { method: 'GET', path: '/api/audit-logs', roles: ['admin'], feature: 'audit' },
        { method: 'GET', path: '/api/health', roles: ['admin', 'viewer'], feature: 'health' },
        { method: 'GET', path: '/api/invoices', roles: ['admin', 'viewer'], feature: 'invoices' },
      ],
    });
    const makeFetch =
      (runId: typeof RUN_ID_1): QaSeedHttpFetch =>
      (request) => {
        const pathname = new URL(request.url).pathname;
        if (request.method === 'POST' && pathname === QA_RESET_PATH) {
          return okAsync(newHttpResponse(200, newManifest('default')));
        }
        if (pathname === '/api/health') {
          return okAsync(
            newHttpResponse(200, {
              ok: true,
              runId,
              service: 'api',
              trace: `req-${runId}`,
              staticMeta: { runId: 'fixed-value' },
            }),
          );
        }
        if (pathname === '/api/invoices') {
          return okAsync(
            newHttpResponse(200, {
              items: [{ id: 'inv-1' }],
              pagination: { page: 1, limit: 20, nextCursor: `cur-${runId}`, total: 1 },
            }),
          );
        }
        const role = request.headers[QA_ROLE_HEADER];
        if (role !== 'admin') {
          return okAsync(newHttpResponse(403, { error: { code: `DENIED_${runId}` } }));
        }
        return okAsync(newHttpResponse(404, { error: { code: 'NOT_FOUND' } }));
      };

    const world1 = createWorld({
      cwd,
      runId: RUN_ID_1,
      featureMap,
      httpFetch: makeFetch(RUN_ID_1),
    });
    const report1 = QaSeedReportSchema.parse(
      (await runQaSeed({ cwd }, world1.deps))._unsafeUnwrap(),
    );
    const file1 = readFileSync(join(cwd, '.keel', 'qa-seed.json'), 'utf8');

    const world2 = createWorld({
      cwd,
      runId: RUN_ID_2,
      featureMap,
      httpFetch: makeFetch(RUN_ID_2),
    });
    const report2 = QaSeedReportSchema.parse(
      (await runQaSeed({ cwd }, world2.deps))._unsafeUnwrap(),
    );
    const file2 = readFileSync(join(cwd, '.keel', 'qa-seed.json'), 'utf8');

    expect(report1.ok).toBe(true);
    expect(report2.ok).toBe(true);
    expect(file2).toBe(file1);
    expect(file1).not.toContain(RUN_ID_1);
    expect(file1).not.toContain(RUN_ID_2);

    const healthObs = report1.observations.find(
      (obs) => obs.path === '/api/health' && obs.tenant === 'tenant-a' && obs.role === 'admin',
    );
    expect(healthObs?.body).toEqual({
      kind: 'json',
      truncated: false,
      value: {
        ok: true,
        runId: QA_SEED_VOLATILE_MARKER,
        service: 'api',
        staticMeta: { runId: 'fixed-value' },
        trace: QA_SEED_VOLATILE_MARKER,
      },
    });
    const invoiceObs = report1.observations.find(
      (obs) => obs.path === '/api/invoices' && obs.tenant === 'tenant-a' && obs.role === 'admin',
    );
    expect(invoiceObs?.body).toEqual({
      kind: 'list',
      itemCount: 1,
      pagination: { limit: 20, nextCursor: QA_SEED_VOLATILE_MARKER, page: 1, total: 1 },
      firstItemKeys: ['id'],
    });
    const viewerAuditObs = report1.observations.find(
      (obs) => obs.path === '/api/audit-logs' && obs.tenant === 'tenant-a' && obs.role === 'viewer',
    );
    expect(viewerAuditObs?.body).toEqual({
      kind: 'error',
      code: QA_SEED_VOLATILE_MARKER,
    });
    const adminAuditObs = report1.observations.find(
      (obs) => obs.path === '/api/audit-logs' && obs.tenant === 'tenant-a' && obs.role === 'admin',
    );
    expect(adminAuditObs?.body).toEqual({
      kind: 'error',
      code: 'NOT_FOUND',
    });
    expect(report1.volatiles).toContain('$.observations[1].body.value.runId');
    expect(report1.volatiles).toContain('$.observations[1].body.value.trace');
    expect(report1.volatiles).toContain('$.observations[2].body.pagination.nextCursor');
    expect(report1.volatiles).toContain('$.observations[3].body.code');
  });

  it('2 回でステータスが変わったら置き換えずに seed_status_unstable で失敗し、ok: false を書き出す', async () => {
    let settingsCalls = 0;
    const world = createWorld({
      httpFetch: (request) => {
        const pathname = new URL(request.url).pathname;
        if (request.method === 'POST' && pathname === QA_RESET_PATH) {
          return okAsync(newHttpResponse(200, newManifest('default')));
        }
        if (pathname === '/api/settings') {
          settingsCalls += 1;
          return okAsync(
            settingsCalls <= 4
              ? newHttpResponse(200, { pageSize: 10 })
              : newHttpResponse(403, { error: { code: 'PERMISSION_DENIED' } }),
          );
        }
        return okAsync(
          newHttpResponse(200, {
            items: [],
            pagination: { page: 1, limit: 20, total: 0, totalPages: 0 },
          }),
        );
      },
    });

    const report = QaSeedReportSchema.parse(
      (await runQaSeed({ cwd: world.cwd }, world.deps))._unsafeUnwrap(),
    );

    expect(report).toMatchObject({
      ok: false,
      exitCode: 1,
      category: 'check_failed',
      observations: [],
      manifests: {},
      error: { phase: 'OBSERVE', code: 'seed_status_unstable' },
    });
    const written = QaSeedReportSchema.parse(
      JSON.parse(readFileSync(join(world.cwd, '.keel', 'qa-seed.json'), 'utf8')),
    );
    expect(written).toEqual(report);
    expect(world.kills).toEqual([{ pgid: 9101, signal: 'SIGTERM' }]);
  });

  it.each([
    {
      label: '5xx 応答',
      expectedCode: 'seed_http_error',
      expectedExitCode: 1,
      onGet: () => okAsync(newHttpResponse(500, { error: { code: 'INTERNAL' } })),
    },
    {
      label: '接続失敗',
      expectedCode: 'seed_request_failed',
      expectedExitCode: 3,
      onGet: () => errAsync(newInternalError(new Error('ECONNREFUSED'))),
    },
    {
      label: 'JSON として読めない 2xx',
      expectedCode: 'seed_response_invalid',
      expectedExitCode: 1,
      onGet: () => okAsync(newHttpResponse(200, 'not-json')),
    },
  ])(
    '$label では失敗終了コードになり ok: false を書き出し TEARDOWN する',
    async ({ expectedCode, expectedExitCode, onGet }) => {
      const world = createWorld({
        httpFetch: (request) => {
          if (request.method === 'POST' && new URL(request.url).pathname === QA_RESET_PATH) {
            return okAsync(newHttpResponse(200, newManifest('default')));
          }
          return onGet();
        },
      });

      const report = QaSeedReportSchema.parse(
        (await runQaSeed({ cwd: world.cwd }, world.deps))._unsafeUnwrap(),
      );

      expect(report.ok).toBe(false);
      expect(report.exitCode).toBe(expectedExitCode);
      expect(report.error?.code).toBe(expectedCode);
      expect(report.observations).toEqual([]);
      const written = QaSeedReportSchema.parse(
        JSON.parse(readFileSync(join(world.cwd, '.keel', 'qa-seed.json'), 'utf8')),
      );
      expect(written.ok).toBe(false);
      expect(world.kills).toEqual([{ pgid: 9101, signal: 'SIGTERM' }]);
    },
  );

  it('401・403・404 は握りつぶさずエラー code とともに記録し、レスポンス内のローカルパスを伏せる', async () => {
    const cwd = createTempProject();
    const world = createWorld({
      cwd,
      httpFetch: (request) => {
        const pathname = new URL(request.url).pathname;
        if (request.method === 'POST' && pathname === QA_RESET_PATH) {
          return okAsync(newHttpResponse(200, newManifest('default')));
        }
        if (pathname === '/api/audit-logs') {
          return okAsync(
            newHttpResponse(401, { error: { code: 'UNAUTHENTICATED', message: 'login' } }),
          );
        }
        if (pathname === '/api/invoices') {
          return okAsync(
            newHttpResponse(404, { error: { code: 'NOT_FOUND', message: 'missing' } }),
          );
        }
        return okAsync(
          newHttpResponse(200, {
            exportPath: `${cwd}/tmp/out.csv`,
            homePath: '/home/tester/data',
          }),
        );
      },
    });

    const report = QaSeedReportSchema.parse((await runQaSeed({ cwd }, world.deps))._unsafeUnwrap());

    expect(report.ok).toBe(true);
    expect(report.observations.find((obs) => obs.path === '/api/audit-logs')).toMatchObject({
      status: 401,
      body: { kind: 'error', code: 'UNAUTHENTICATED' },
    });
    expect(report.observations.find((obs) => obs.path === '/api/invoices')).toMatchObject({
      status: 404,
      body: { kind: 'error', code: 'NOT_FOUND' },
    });
    expect(report.observations.find((obs) => obs.path === '/api/settings')?.body).toEqual({
      kind: 'json',
      truncated: false,
      value: { exportPath: './tmp/out.csv', homePath: '~/data' },
    });
    const rawFile = readFileSync(join(cwd, '.keel', 'qa-seed.json'), 'utf8');
    expect(rawFile).not.toContain(cwd);
    expect(rawFile).not.toContain('/home/tester');
  });

  it('POST /__qa/reset が 500 を返したら seed_reset_failed (exit 4) で失敗する', async () => {
    const world = createWorld({
      httpFetch: () => okAsync(newHttpResponse(500, { error: { code: 'INTERNAL' } })),
    });

    const report = QaSeedReportSchema.parse(
      (await runQaSeed({ cwd: world.cwd }, world.deps))._unsafeUnwrap(),
    );

    expect(report).toMatchObject({
      ok: false,
      exitCode: 4,
      category: 'app_setup_error',
      error: { phase: 'OBSERVE', code: 'seed_reset_failed' },
    });
    expect(world.kills).toEqual([{ pgid: 9101, signal: 'SIGTERM' }]);
  });

  it('extractFeatureMap が失敗したら featuremap_extract_failed (exit 4) で失敗する', async () => {
    const world = createWorld({
      featureMap: 'fail',
      httpFetch: () => okAsync(newHttpResponse(200, {})),
    });

    const report = QaSeedReportSchema.parse(
      (await runQaSeed({ cwd: world.cwd }, world.deps))._unsafeUnwrap(),
    );

    expect(report).toMatchObject({
      ok: false,
      exitCode: 4,
      category: 'app_setup_error',
      featureMap: null,
      error: { phase: 'PREFLIGHT', code: 'featuremap_extract_failed' },
    });
    expect(world.daemons).toEqual([]);
  });

  it('lane_busy のときは exit 5 を返し既存の .keel/qa-seed.json を上書きしない', async () => {
    const cwd = createTempProject();
    mkdirSync(join(cwd, '.keel'), { recursive: true });
    const existingSeed = '{"preserved":true}\n';
    writeFileSync(join(cwd, '.keel', 'qa-seed.json'), existingSeed);
    writeFileSync(
      join(cwd, '.keel', 'qa.lock'),
      JSON.stringify({
        pid: 777,
        pgids: [],
        runId: RUN_ID_2,
        acquiredAt: '2026-12-31T00:00:00.000Z',
      }),
    );

    const world = createWorld({
      cwd,
      alivePids: [777],
      httpFetch: () => okAsync(newHttpResponse(200, {})),
    });

    const report = QaSeedReportSchema.parse((await runQaSeed({ cwd }, world.deps))._unsafeUnwrap());

    expect(report).toMatchObject({
      ok: false,
      exitCode: 5,
      category: 'lock_unavailable',
      error: { phase: 'PREFLIGHT', code: 'lane_busy' },
    });
    expect(readFileSync(join(cwd, '.keel', 'qa-seed.json'), 'utf8')).toBe(existingSeed);
  });
});
