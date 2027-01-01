import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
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
import { runExec } from './runner.ts';
import {
  type CheckResult,
  CheckResultSchema,
  type DirectoryPath,
  DirectoryPathSchema,
  type ExecParams,
  type ExecRunner,
  type ExitCode,
  ExitCodeSchema,
} from './runner.type.ts';

const RUN_ID_1 = QaRunIdSchema.parse('qr_20261231_090000_aaaa1111');
const RUN_ID_2 = QaRunIdSchema.parse('qr_20261231_090500_bbbb2222');

const tempDirs: string[] = [];

afterEach(() => {
  tempDirs.splice(0).forEach((dir) => {
    const keelDir = join(dir, '.keel');
    if (existsSync(keelDir)) {
      chmodSync(keelDir, 0o755);
    }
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

const COMPOSE_OUTPUTS: ReadonlyMap<string, string> = new Map([
  ['docker-compose-ps', 'postgres\n'],
  ['docker-compose-port', '0.0.0.0:5439\n'],
]);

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
  readonly runIds?: readonly (typeof RUN_ID_1)[];
  readonly featureMap?: FeatureMap | 'fail';
  readonly httpFetch: QaSeedHttpFetch;
  readonly alivePids?: readonly number[];
  readonly homeDir?: DirectoryPath;
  readonly exec?: ExecRunner;
  readonly isInterrupted?: () => boolean;
  readonly onSpawnApi?: (info: { readonly pid: number; readonly runId: string }) => void;
}) => {
  const cwd = options.cwd ?? createTempProject();
  const runIdQueue = [...(options.runIds ?? [options.runId ?? RUN_ID_1])];
  let lastRunId = runIdQueue[0] ?? RUN_ID_1;
  const calls: ExecParams[] = [];
  const daemons: {
    readonly params: QaDaemonParams;
    readonly pid: number;
    exitCode: ExitCode | null;
  }[] = [];
  const kills: QaKillRequest[] = [];
  const httpRequests: QaSeedHttpRequest[] = [];
  const alive = new Set(options.alivePids ?? []);
  let nextApiPid = 9101;
  let clock = 1_000;

  const deps: QaSeedRunDeps = {
    now: () => clock,
    newRunId: () => {
      const next = runIdQueue.shift();
      if (next !== undefined) {
        lastRunId = next;
      }
      return lastRunId;
    },
    env: { DATABASE_URL: 'postgresql://keel:secret@127.0.0.1:5439/app' },
    homeDir: options.homeDir ?? createTempProject(),
    exec: (params) => {
      calls.push(params);
      clock += 5;
      if (options.exec !== undefined) {
        return options.exec(params);
      }
      if (params.name === 'git-rev-parse') {
        return okAsync(newCheckResult(params.name, 'abcdef0123456789abcdef0123456789abcdef01'));
      }
      const composeOutput = COMPOSE_OUTPUTS.get(params.name);
      if (composeOutput !== undefined) {
        return okAsync(newCheckResult(params.name, composeOutput));
      }
      return okAsync(newCheckResult(params.name));
    },
    checkPortAvailable: () => okAsync(true),
    spawnDaemon: (params) => {
      const pid = params.name === 'api' ? nextApiPid++ : 9200;
      const daemon: {
        readonly params: QaDaemonParams;
        readonly pid: number;
        exitCode: ExitCode | null;
      } = {
        params,
        pid,
        exitCode: null,
      };
      daemons.push(daemon);
      if (params.name === 'api') {
        options.onSpawnApi?.({ pid, runId: params.env.KEEL_QA_RUN_ID ?? lastRunId });
      }
      return ok({
        name: params.name,
        pid: ProcessIdSchema.parse(daemon.pid),
        logPath: params.logPath,
        exitCode: () => daemon.exitCode,
      });
    },
    probeHealth: () => {
      const activeApiRunId =
        [...daemons].reverse().find((daemon) => daemon.params.name === 'api')?.params.env
          .KEEL_QA_RUN_ID ?? lastRunId;
      return okAsync({ status: 200, runId: activeApiRunId });
    },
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
    isInterrupted: () => options.isInterrupted?.() ?? false,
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
    expect(world.daemons.map((daemon) => daemon.params.name)).toEqual(['api', 'api']);
    expect(world.calls.map((call) => call.name)).not.toContain('web-build');
    expect(world.kills).toEqual([
      { pgid: 9101, signal: 'SIGTERM' },
      { pgid: 9102, signal: 'SIGTERM' },
    ]);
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
    expect(world.kills).toEqual([
      { pgid: 9101, signal: 'SIGTERM' },
      { pgid: 9102, signal: 'SIGTERM' },
    ]);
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
    const homeDir = createTempProject();
    const world = createWorld({
      cwd,
      homeDir,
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
            homePath: `${homeDir}/data`,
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
    expect(rawFile).not.toContain(homeDir);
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

  it('ホームを絶対パスで特定できなければ、何も始めずに config_invalid (exit 2) で止まる', async () => {
    const world = createWorld({
      homeDir: DirectoryPathSchema.parse('relative-home'),
      httpFetch: () => okAsync(newHttpResponse(200, {})),
    });

    const report = QaSeedReportSchema.parse(
      (await runQaSeed({ cwd: world.cwd }, world.deps))._unsafeUnwrap(),
    );

    expect(report).toMatchObject({
      ok: false,
      exitCode: 2,
      error: { phase: 'PREFLIGHT', code: 'config_invalid' },
    });
    expect(world.daemons).toEqual([]);
    expect(existsSync(join(world.cwd, '.keel', 'qa.lock'))).toBe(false);
  });

  it('DATABASE_URL のクエリの port を読み取れなければ、何も始めずに config_invalid (exit 2) で止まる', async () => {
    const world = createWorld({ httpFetch: () => okAsync(newHttpResponse(200, {})) });
    const env = {
      DATABASE_URL: 'postgresql://keel:secret@127.0.0.1/app?port=100000000000000000000000',
    };

    const report = QaSeedReportSchema.parse(
      (await runQaSeed({ cwd: world.cwd }, { ...world.deps, env }))._unsafeUnwrap(),
    );

    expect(report).toMatchObject({
      ok: false,
      exitCode: 2,
      error: { phase: 'PREFLIGHT', code: 'config_invalid' },
    });
    expect(report.error?.message).toContain('1 から 65535 までの整数');
    expect(world.daemons).toEqual([]);
    expect(existsSync(join(world.cwd, '.keel', 'qa.lock'))).toBe(false);
  });

  it('機械全体のロックで lane_busy になったときも、既存の .keel/qa-seed.json を上書きしない', async () => {
    const cwd = createTempProject();
    const homeDir = createTempProject();
    const seedPath = join(cwd, '.keel', 'qa-seed.json');
    const locksDir = join(homeDir, '.keel', 'locks');
    mkdirSync(join(cwd, '.keel'));
    mkdirSync(locksDir, { recursive: true });
    writeFileSync(seedPath, '{"preserved":true}\n');
    writeFileSync(
      join(locksDir, 'port-3101.lock'),
      JSON.stringify({ pid: 777, runId: RUN_ID_2, acquiredAt: '2026-12-31T00:00:00.000Z' }),
    );
    const world = createWorld({
      cwd,
      homeDir,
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
    expect(report.error?.message).toContain('~/.keel/locks/port-3101.lock');
    expect(readFileSync(seedPath, 'utf8')).toBe('{"preserved":true}\n');
  });

  it('F1: 1 周目と 2 周目の間で API を再起動し、起動時に決まる startedAt と pid を <volatile> にする', async () => {
    const cwd = createTempProject();
    let bootSeq = 0;
    const runOnce = async (runIds: readonly (typeof RUN_ID_1)[]) => {
      let currentPid = 0;
      let currentStartedAt = '';
      const world = createWorld({
        cwd,
        runIds,
        onSpawnApi: ({ pid }) => {
          bootSeq += 1;
          currentPid = pid + bootSeq * 100;
          currentStartedAt = `2026-12-31T00:00:0${bootSeq}Z`;
        },
        httpFetch: (request) => {
          const pathname = new URL(request.url).pathname;
          if (request.method === 'POST' && pathname === QA_RESET_PATH) {
            return okAsync(newHttpResponse(200, newManifest('default')));
          }
          if (pathname === '/api/settings') {
            return okAsync(
              newHttpResponse(200, {
                pageSize: 10,
                pid: currentPid,
                startedAt: currentStartedAt,
              }),
            );
          }
          return okAsync(
            newHttpResponse(200, {
              items: [{ id: 'row-1' }],
              pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
            }),
          );
        },
      });
      const report = QaSeedReportSchema.parse(
        (await runQaSeed({ cwd }, world.deps))._unsafeUnwrap(),
      );
      const rawFile = readFileSync(join(cwd, '.keel', 'qa-seed.json'), 'utf8');
      return { world, report, rawFile };
    };

    const run1 = await runOnce([
      QaRunIdSchema.parse('qr_20261231_090000_aaaa1111'),
      QaRunIdSchema.parse('qr_20261231_090001_aaaa2222'),
    ]);
    const run2 = await runOnce([
      QaRunIdSchema.parse('qr_20261231_090500_bbbb1111'),
      QaRunIdSchema.parse('qr_20261231_090501_bbbb2222'),
    ]);

    expect(run1.report.ok).toBe(true);
    expect(run2.report.ok).toBe(true);
    expect(run1.world.daemons.map((daemon) => daemon.params.name)).toEqual(['api', 'api']);
    expect(run1.world.kills).toEqual([
      { pgid: 9101, signal: 'SIGTERM' },
      { pgid: 9102, signal: 'SIGTERM' },
    ]);
    expect(run2.rawFile).toBe(run1.rawFile);
    expect(run1.report.volatiles).toContain('$.observations[2].body.value.pid');
    expect(run1.report.volatiles).toContain('$.observations[2].body.value.startedAt');
    const settingsObs = run1.report.observations.find(
      (obs) => obs.path === '/api/settings' && obs.tenant === 'tenant-a' && obs.role === 'admin',
    );
    expect(settingsObs?.body).toEqual({
      kind: 'json',
      truncated: false,
      value: {
        pageSize: 10,
        pid: QA_SEED_VOLATILE_MARKER,
        startedAt: QA_SEED_VOLATILE_MARKER,
      },
    });
  });

  it('F2: reset 失敗文面では伏せ字してから切り詰め、パスワードや途切れたホームパスを残さない', async () => {
    const padding = 'x'.repeat(491);
    const homeDir = createTempProject();
    const body = `${padding}${homeDir}/project/secret connect failed postgresql://user:mysecretpass@127.0.0.1:5439/keel_qa`;
    const world = createWorld({
      homeDir,
      httpFetch: () => okAsync(newHttpResponse(500, body)),
    });

    const report = QaSeedReportSchema.parse(
      (await runQaSeed({ cwd: world.cwd }, world.deps))._unsafeUnwrap(),
    );
    const rawFile = readFileSync(join(world.cwd, '.keel', 'qa-seed.json'), 'utf8');

    expect(report.ok).toBe(false);
    expect(report.error?.code).toBe('seed_reset_failed');
    expect(report.error?.message).not.toContain('mysecretpass');
    expect(report.error?.message).not.toContain(homeDir.slice(0, 8));
    expect(rawFile).not.toContain('mysecretpass');
    expect(rawFile).not.toContain(homeDir.slice(0, 8));
  });

  it('F3: 前回の ok: true ファイルがあっても、config_invalid や書き込み失敗・読取専用ファイル後の失敗で古い ok: true を残さない', async () => {
    const cwd = createTempProject();
    const okFetch: QaSeedHttpFetch = (request) => {
      if (request.method === 'POST' && new URL(request.url).pathname === QA_RESET_PATH) {
        return okAsync(newHttpResponse(200, newManifest('default')));
      }
      return okAsync(newHttpResponse(200, { ok: true }));
    };

    const initialWorld = createWorld({ cwd, httpFetch: okFetch });
    expect((await runQaSeed({ cwd }, initialWorld.deps))._unsafeUnwrap().ok).toBe(true);
    const seedPath = join(cwd, '.keel', 'qa-seed.json');
    expect(QaSeedReportSchema.parse(JSON.parse(readFileSync(seedPath, 'utf8'))).ok).toBe(true);

    chmodSync(seedPath, 0o444);
    const resetFailWorld = createWorld({
      cwd,
      httpFetch: () => okAsync(newHttpResponse(500, 'reset failed')),
    });
    const resetFailReport = QaSeedReportSchema.parse(
      (await runQaSeed({ cwd }, resetFailWorld.deps))._unsafeUnwrap(),
    );
    expect(resetFailReport.ok).toBe(false);
    expect(QaSeedReportSchema.parse(JSON.parse(readFileSync(seedPath, 'utf8')))).toEqual(
      resetFailReport,
    );

    const secondOkWorld = createWorld({ cwd, httpFetch: okFetch });
    expect((await runQaSeed({ cwd }, secondOkWorld.deps))._unsafeUnwrap().ok).toBe(true);
    writeFileSync(join(cwd, 'keel.config.json'), '{broken json');
    const configFailWorld = createWorld({ cwd, httpFetch: okFetch });
    const configFailReport = QaSeedReportSchema.parse(
      (await runQaSeed({ cwd }, configFailWorld.deps))._unsafeUnwrap(),
    );
    expect(configFailReport).toMatchObject({
      ok: false,
      exitCode: 2,
      error: { code: 'config_invalid' },
    });
    expect(QaSeedReportSchema.parse(JSON.parse(readFileSync(seedPath, 'utf8')))).toEqual(
      configFailReport,
    );

    rmSync(join(cwd, 'keel.config.json'), { force: true });
    const thirdOkWorld = createWorld({ cwd, httpFetch: okFetch });
    expect((await runQaSeed({ cwd }, thirdOkWorld.deps))._unsafeUnwrap().ok).toBe(true);
    let getCount = 0;
    const writeFailWorld = createWorld({
      cwd,
      httpFetch: (request) => {
        if (request.method === 'POST' && new URL(request.url).pathname === QA_RESET_PATH) {
          return okAsync(newHttpResponse(200, newManifest('default')));
        }
        getCount += 1;
        if (getCount === 24) {
          chmodSync(join(cwd, '.keel'), 0o555);
        }
        return okAsync(newHttpResponse(200, { ok: true }));
      },
    });
    const writeFailReport = QaSeedReportSchema.parse(
      (await runQaSeed({ cwd }, writeFailWorld.deps))._unsafeUnwrap(),
    );
    chmodSync(join(cwd, '.keel'), 0o755);
    expect(writeFailReport).toMatchObject({
      ok: false,
      exitCode: 3,
      category: 'infra_error',
      error: { code: 'seed_output_write_failed' },
    });
    expect(existsSync(seedPath)).toBe(false);

    const fourthOkWorld = createWorld({ cwd, httpFetch: okFetch });
    expect((await runQaSeed({ cwd }, fourthOkWorld.deps))._unsafeUnwrap().ok).toBe(true);
    const preservedContent = readFileSync(seedPath, 'utf8');
    writeFileSync(join(cwd, 'keel.config.json'), '{broken json');
    writeFileSync(
      join(cwd, '.keel', 'qa.lock'),
      JSON.stringify({
        pid: 777,
        pgids: [],
        runId: RUN_ID_2,
        acquiredAt: '2026-12-31T00:00:00.000Z',
      }),
    );
    const busyConfigWorld = createWorld({ cwd, alivePids: [777], httpFetch: okFetch });
    const busyConfigReport = QaSeedReportSchema.parse(
      (await runQaSeed({ cwd }, busyConfigWorld.deps))._unsafeUnwrap(),
    );
    expect(busyConfigReport.error?.code).toBe('config_invalid');
    expect(readFileSync(seedPath, 'utf8')).toBe(preservedContent);
  });

  it('F4: .keel/ を .gitignore していない実 Git リポジトリで 2 回流しても git.dirty が false のまま出力がバイト単位で一致する', async () => {
    const cwd = createTempProject();
    execFileSync('git', ['init', '-q'], { cwd });
    execFileSync('git', ['config', 'user.email', 'tester@example.com'], { cwd });
    execFileSync('git', ['config', 'user.name', 'Tester'], { cwd });
    writeFileSync(join(cwd, 'README.md'), 'hello\n');
    execFileSync('git', ['add', 'README.md'], { cwd });
    execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd });

    const execWithRealGit: ExecRunner = (params) => {
      if (params.command === 'git') {
        return runExec(params);
      }
      const composeOutput = COMPOSE_OUTPUTS.get(params.name);
      if (composeOutput !== undefined) {
        return okAsync(newCheckResult(params.name, composeOutput));
      }
      return okAsync(newCheckResult(params.name));
    };
    const stableFetch: QaSeedHttpFetch = (request) => {
      if (request.method === 'POST' && new URL(request.url).pathname === QA_RESET_PATH) {
        return okAsync(newHttpResponse(200, newManifest('default')));
      }
      return okAsync(newHttpResponse(200, { stable: true }));
    };

    const world1 = createWorld({ cwd, exec: execWithRealGit, httpFetch: stableFetch });
    const report1 = QaSeedReportSchema.parse(
      (await runQaSeed({ cwd }, world1.deps))._unsafeUnwrap(),
    );
    const file1 = readFileSync(join(cwd, '.keel', 'qa-seed.json'), 'utf8');

    const world2 = createWorld({ cwd, exec: execWithRealGit, httpFetch: stableFetch });
    const report2 = QaSeedReportSchema.parse(
      (await runQaSeed({ cwd }, world2.deps))._unsafeUnwrap(),
    );
    const file2 = readFileSync(join(cwd, '.keel', 'qa-seed.json'), 'utf8');

    expect(report1.ok).toBe(true);
    expect(report2.ok).toBe(true);
    expect(report1.git.dirty).toBe(false);
    expect(report2.git.dirty).toBe(false);
    expect(file2).toBe(file1);
  });

  it('F5: 観測中に中断 (SIGINT/SIGTERM) されたら exit 130 で停止し API プロセス停止とロック解放を行う', async () => {
    let interrupted = false;
    let getCalls = 0;
    const world = createWorld({
      isInterrupted: () => interrupted,
      httpFetch: (request) => {
        if (request.method === 'POST' && new URL(request.url).pathname === QA_RESET_PATH) {
          return okAsync(newHttpResponse(200, newManifest('default')));
        }
        getCalls += 1;
        if (getCalls === 2) {
          interrupted = true;
        }
        return okAsync(newHttpResponse(200, { ok: true }));
      },
    });

    const report = QaSeedReportSchema.parse(
      (await runQaSeed({ cwd: world.cwd }, world.deps))._unsafeUnwrap(),
    );

    expect(report).toMatchObject({
      ok: false,
      exitCode: 130,
      category: 'interrupted',
      error: { code: 'interrupted' },
    });
    expect(world.kills).toEqual([{ pgid: 9101, signal: 'SIGTERM' }]);
    expect(existsSync(join(world.cwd, '.keel', 'qa.lock'))).toBe(false);
    const written = QaSeedReportSchema.parse(
      JSON.parse(readFileSync(join(world.cwd, '.keel', 'qa-seed.json'), 'utf8')),
    );
    expect(written.ok).toBe(false);
    expect(written.exitCode).toBe(130);
  });

  it.each([
    {
      label: '接続文字列のユーザー名の直後',
      head: 'connect failed postgresql://keel',
      tail: ':hunter2@127.0.0.1:5439/keel_qa ',
    },
    { label: 'password= の途中', head: 'connect failed: host=h pass', tail: 'word=hunter2 ' },
    { label: 'Bearer の途中', head: 'denied: Bea', tail: 'rer hunter2 ' },
  ])(
    'F7: db:push の標準エラー出力は、切れ目が$labelに来ても、伏せてから切る',
    async ({ head, tail }) => {
      const world = createWorld({
        exec: (params) =>
          okAsync(
            params.name === 'schema-push'
              ? CheckResultSchema.parse({
                  status: 'failed',
                  ok: false,
                  name: params.name,
                  durationMs: 2,
                  exitCode: 1,
                  stdout: '',
                  stderr: `${head}${tail.padEnd(1_000, '.')}`,
                })
              : newCheckResult(params.name, COMPOSE_OUTPUTS.get(params.name)),
          ),
        httpFetch: () => okAsync(newHttpResponse(500, 'unused')),
      });

      const report = QaSeedReportSchema.parse(
        (await runQaSeed({ cwd: world.cwd }, world.deps))._unsafeUnwrap(),
      );
      const rawFile = readFileSync(join(world.cwd, '.keel', 'qa-seed.json'), 'utf8');

      expect(report.error?.code).toBe('schema_push_failed');
      expect(report.error?.message).toContain('....');
      expect(JSON.stringify(report)).not.toContain('hunter2');
      expect(rawFile).not.toContain('hunter2');
    },
  );

  it('F11: reset の応答が壊れた JSON のとき、失敗文面には本文を入れず、バイト数だけを書く', async () => {
    const world = createWorld({ httpFetch: () => okAsync(newHttpResponse(200, 'tok_hunter2')) });

    const report = QaSeedReportSchema.parse(
      (await runQaSeed({ cwd: world.cwd }, world.deps))._unsafeUnwrap(),
    );

    expect(report.error?.code).toBe('seed_reset_failed');
    expect(report.error?.message).toContain('11 バイト');
    expect(report.error?.message).not.toContain('tok_');
  });

  it('F7・F9: 生成 ID がキーになり、伏せる値が周ごとに変わる応答でも、2 回流した出力がバイト単位で一致する', async () => {
    const cwd = createTempProject();
    let sequence = 0;
    const runOnce = async (runId: typeof RUN_ID_1) => {
      const world = createWorld({
        cwd,
        runId,
        httpFetch: (request) => {
          if (request.method === 'POST' && new URL(request.url).pathname === QA_RESET_PATH) {
            return okAsync(newHttpResponse(200, newManifest('default')));
          }
          sequence += 1;
          return okAsync(
            newHttpResponse(200, {
              byId: { [`id-${sequence}`]: { name: 'a' } },
              connection: `host=h password=hunter${sequence}`,
              nextPageToken: null,
            }),
          );
        },
      });
      expect((await runQaSeed({ cwd }, world.deps))._unsafeUnwrap().ok).toBe(true);
      return readFileSync(join(cwd, '.keel', 'qa-seed.json'), 'utf8');
    };

    const file1 = await runOnce(RUN_ID_1);
    const file2 = await runOnce(RUN_ID_2);

    expect(file2).toBe(file1);
    expect(file1).not.toMatch(/id-\d|hunter/);
    expect(file1).toContain('"nextPageToken": null');
  });
});
