import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  CanaryTokenSchema,
  defineSeedScenarios,
  KeelEnvSchema,
  newInternalError,
  SeedEntityCountsSchema,
  SeedEntityRefSchema,
  SeedEpochSchema,
  SeedScenarioNameSchema,
  TenantIdSchema,
  UserIdSchema,
  validateZodSchema,
} from '@keel/runtime';
import {
  createKeelApp,
  createUnavailableIdempotencyStore,
  keelPublicRoute,
  keelRoute,
  renderOpenApiDocument,
} from '@keel/runtime/http';
import { createKeelQaApp } from '@keel/runtime/qa';
import { createFakeKeelDatabase } from '@keel/runtime/testing';
import { okAsync } from 'neverthrow';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { parseExecParams, resolveBin, runExec } from './runner.ts';
import {
  CheckResultSchema,
  CommandNameSchema,
  type DirectoryPath,
  DirectoryPathSchema,
  type ExecParams,
  type ExecRunner,
} from './runner.type.ts';
import { runOpenApiCheck } from './verify-openapi.ts';

const tempDirs: string[] = [];

const createTempProject = (): DirectoryPath => {
  const dir = mkdtempSync(join(tmpdir(), 'keel-verify-openapi-'));
  tempDirs.push(dir);
  return DirectoryPathSchema.parse(dir);
};

const writeApiPackageJson = (cwd: DirectoryPath, content: string): void => {
  mkdirSync(join(cwd, 'apps', 'api'), { recursive: true });
  writeFileSync(join(cwd, 'apps', 'api', 'package.json'), content);
};

const newFeatureMapWithRoles = (
  apis: readonly {
    readonly method: string;
    readonly path: string;
    readonly roles: readonly string[];
  }[],
): string =>
  JSON.stringify({
    schemaVersion: 1,
    roles: ['admin'],
    shell: null,
    features: [],
    allApis: apis.map((api) => ({ ...api, feature: 'clients' })),
    diagnostics: { authMissing: [], missingSeedScenarios: [], unmapped: [] },
  });

const newFeatureMapJson = (
  apis: readonly { readonly method: string; readonly path: string }[],
): string => newFeatureMapWithRoles(apis.map((api) => ({ ...api, roles: ['admin'] })));

const newOpenApiDocText = (
  paths: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
): string =>
  `${JSON.stringify(
    {
      components: { parameters: {}, schemas: {} },
      info: { title: 'Test API', version: '0.1.0' },
      openapi: '3.0.0',
      paths,
    },
    null,
    2,
  )}\n`;

const newFakeExec = (response: {
  readonly ok: boolean;
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode?: number;
}): { readonly calls: ExecParams[]; readonly exec: ExecRunner } => {
  const calls: ExecParams[] = [];
  const exec: ExecRunner = (params) => {
    calls.push(params);
    return validateZodSchema(CheckResultSchema, {
      status: response.ok ? 'passed' : 'failed',
      ok: response.ok,
      name: params.name,
      durationMs: 3,
      exitCode: response.ok ? 0 : (response.exitCode ?? 1),
      stdout: response.stdout.trim(),
      stderr: response.stderr.trim(),
    })
      .mapErr(newInternalError)
      .asyncAndThen((result) => okAsync(result));
  };
  return { calls, exec };
};

const GENERATE_COMMAND = 'pnpm --silent --dir apps/api run openapi:print > openapi.json';

const SAMPLE_APIS = [
  { method: 'GET', path: '/api/clients' },
  { method: 'POST', path: '/api/clients' },
  { method: 'GET', path: '/api/clients/{id}' },
];

const SAMPLE_DOC_TEXT = newOpenApiDocText({
  '/api/clients': {
    get: { responses: { '200': { description: 'ok' } } },
    post: { responses: { '201': { description: 'created' } } },
  },
  '/api/clients/{id}': {
    get: { responses: { '200': { description: 'detail' } } },
  },
});

const createReadyProject = (options?: {
  readonly apis?: readonly { readonly method: string; readonly path: string }[];
  readonly openApiFile?: string | null;
  readonly featureMapFile?: string | null;
}): DirectoryPath => {
  const cwd = createTempProject();
  writeApiPackageJson(
    cwd,
    JSON.stringify({ scripts: { 'openapi:print': 'tsx src/openapi-print.ts' } }),
  );
  if (options?.featureMapFile !== null) {
    writeFileSync(
      join(cwd, 'featuremap.json'),
      options?.featureMapFile ?? newFeatureMapJson(options?.apis ?? SAMPLE_APIS),
    );
  }
  if (options?.openApiFile !== null) {
    writeFileSync(join(cwd, 'openapi.json'), options?.openApiFile ?? SAMPLE_DOC_TEXT);
  }
  return cwd;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('runOpenApiCheck', () => {
  it('apps/api ディレクトリが無い場合は skipped を返す', async () => {
    const cwd = createTempProject();
    const { calls, exec } = newFakeExec({ ok: true, stdout: SAMPLE_DOC_TEXT, stderr: '' });

    const check = (await runOpenApiCheck(exec, cwd))._unsafeUnwrap();

    expect(check).toMatchObject({
      name: 'openapi',
      status: 'skipped',
      ok: true,
      skipped: true,
      exitCode: 0,
      reason: expect.stringContaining('apps/api'),
    });
    expect(calls).toHaveLength(0);
  });

  it('1. スクリプトがない場合は openapi_script_missing で失敗し実行しない', async () => {
    const cwd = createTempProject();
    writeApiPackageJson(cwd, JSON.stringify({ scripts: { build: 'tsc' } }));
    const { calls, exec } = newFakeExec({ ok: true, stdout: SAMPLE_DOC_TEXT, stderr: '' });

    const check = (await runOpenApiCheck(exec, cwd))._unsafeUnwrap();

    expect(check).toMatchObject({
      name: 'openapi',
      status: 'failed',
      ok: false,
      exitCode: 2,
      failureKind: 'openapi_script_missing',
    });
    expect(check.stderr).toContain('openapi:print');
    expect(calls).toHaveLength(0);
  });

  it('旧スクリプト名 openapi:check だけあっても openapi_script_missing で失敗する', async () => {
    const cwd = createTempProject();
    writeApiPackageJson(
      cwd,
      JSON.stringify({ scripts: { 'openapi:check': 'tsx src/openapi-check.ts' } }),
    );
    const { calls, exec } = newFakeExec({ ok: true, stdout: SAMPLE_DOC_TEXT, stderr: '' });

    const check = (await runOpenApiCheck(exec, cwd))._unsafeUnwrap();

    expect(check).toMatchObject({
      status: 'failed',
      ok: false,
      exitCode: 2,
      failureKind: 'openapi_script_missing',
    });
    expect(calls).toHaveLength(0);
  });

  it('apps/api/package.json が無いまたは壊れた JSON の場合も openapi_script_missing で失敗する', async () => {
    const cwdMissing = createTempProject();
    mkdirSync(join(cwdMissing, 'apps', 'api'), { recursive: true });
    const cwdBroken = createTempProject();
    writeApiPackageJson(cwdBroken, '{broken');
    const { exec } = newFakeExec({ ok: true, stdout: SAMPLE_DOC_TEXT, stderr: '' });

    const missingCheck = (await runOpenApiCheck(exec, cwdMissing))._unsafeUnwrap();
    const brokenCheck = (await runOpenApiCheck(exec, cwdBroken))._unsafeUnwrap();

    expect(missingCheck).toMatchObject({
      status: 'failed',
      ok: false,
      exitCode: 2,
      failureKind: 'openapi_script_missing',
    });
    expect(brokenCheck).toMatchObject({
      status: 'failed',
      ok: false,
      exitCode: 2,
      failureKind: 'openapi_script_missing',
    });
  });

  it('openapi:print コマンド自体が失敗した場合は openapi_command_failed で失敗する', async () => {
    const cwd = createReadyProject();
    const { exec } = newFakeExec({ ok: false, stdout: '', stderr: 'boom', exitCode: 1 });

    const check = (await runOpenApiCheck(exec, cwd))._unsafeUnwrap();

    expect(check).toMatchObject({
      name: 'openapi',
      status: 'failed',
      ok: false,
      exitCode: 1,
      failureKind: 'openapi_command_failed',
      stderr: 'boom',
    });
  });

  it('2. 出力が JSON でない場合は openapi_invalid_json で失敗する', async () => {
    const cwd = createReadyProject();
    const { exec } = newFakeExec({ ok: true, stdout: '> api openapi:print\n{}\n', stderr: '' });

    const check = (await runOpenApiCheck(exec, cwd))._unsafeUnwrap();

    expect(check).toMatchObject({
      name: 'openapi',
      status: 'failed',
      ok: false,
      exitCode: 2,
      failureKind: 'openapi_invalid_json',
    });
    expect(check.stderr).toContain('JSON');
  });

  it.each([
    ['paths がないオブジェクト', JSON.stringify({ openapi: '3.0.0', info: { title: 'api' } })],
    ['トップレベルが配列', JSON.stringify([])],
    ['paths が null', JSON.stringify({ paths: null })],
    ['paths が配列', JSON.stringify({ paths: [] })],
    ['paths のエントリがオブジェクトでない', JSON.stringify({ paths: { '/api/clients': 'bad' } })],
    [
      'HTTP メソッドの値がオブジェクトでない',
      JSON.stringify({ paths: { '/api/clients': { get: null } } }),
    ],
  ])('3. %s の場合は openapi_invalid_document で失敗する', async (_label, stdout) => {
    const cwd = createReadyProject({ openApiFile: stdout });
    const { exec } = newFakeExec({ ok: true, stdout, stderr: '' });

    const check = (await runOpenApiCheck(exec, cwd))._unsafeUnwrap();

    expect(check).toMatchObject({
      name: 'openapi',
      status: 'failed',
      ok: false,
      exitCode: 2,
      failureKind: 'openapi_invalid_document',
    });
    expect(check.stderr).toContain('paths');
  });

  it('4. featuremap.json と不一致の場合は openapi_featuremap_mismatch で差分を列挙する', async () => {
    const cwd = createReadyProject({
      apis: [...SAMPLE_APIS, { method: 'DELETE', path: '/api/clients/{id}' }],
    });
    const stdout = newOpenApiDocText({
      '/api/clients': {
        get: { responses: { '200': { description: 'ok' } } },
        post: { responses: { '201': { description: 'created' } } },
      },
      '/api/clients/{id}': {
        get: { responses: { '200': { description: 'detail' } } },
      },
      '/api/extra': {
        patch: { responses: { '200': { description: 'extra' } } },
      },
    });
    writeFileSync(join(cwd, 'openapi.json'), stdout);
    const { exec } = newFakeExec({ ok: true, stdout, stderr: '' });

    const check = (await runOpenApiCheck(exec, cwd))._unsafeUnwrap();

    expect(check).toMatchObject({
      name: 'openapi',
      status: 'failed',
      ok: false,
      exitCode: 1,
      failureKind: 'openapi_featuremap_mismatch',
    });
    expect(check.stderr).toContain('- OpenAPI に未登録: DELETE /api/clients/{id}');
    expect(check.stderr).toContain('- featuremap.json に未登録: PATCH /api/extra');
  });

  it('x-keel-access と featuremap.json のロールの食い違いを、エンドポイントの差に続けて全件列挙する', async () => {
    const featureMapFile = newFeatureMapWithRoles([
      { method: 'GET', path: '/api/z', roles: ['admin'] },
      { method: 'POST', path: '/api/a', roles: [] },
      { method: 'GET', path: '/api/a', roles: ['admin', 'viewer'] },
      { method: 'GET', path: '/api/gone', roles: ['admin'] },
    ]);
    const stdout = newOpenApiDocText({
      '/api/z': { get: { 'x-keel-access': 'public' } },
      '/api/a': {
        post: { 'x-keel-access': ['admin'] },
        get: { 'x-keel-access': ['viewer'] },
      },
      '/api/new': { get: { 'x-keel-access': ['admin'] } },
    });
    const cwd = createReadyProject({ featureMapFile, openApiFile: stdout });
    const { exec } = newFakeExec({ ok: true, stdout, stderr: '' });

    const check = (await runOpenApiCheck(exec, cwd))._unsafeUnwrap();

    expect(check).toMatchObject({
      status: 'failed',
      exitCode: 1,
      failureKind: 'openapi_featuremap_mismatch',
    });
    expect(check.stderr.split('\n').slice(1)).toEqual([
      '- OpenAPI に未登録: GET /api/gone',
      '- featuremap.json に未登録: GET /api/new',
      '- ロールの不一致: GET /api/a (OpenAPI: viewer / featuremap.json: admin, viewer)',
      '- ロールの不一致: GET /api/z (OpenAPI: 公開 / featuremap.json: admin)',
      '- ロールの不一致: POST /api/a (OpenAPI: admin / featuremap.json: ロールなし)',
    ]);
  });

  it('カンマを含む 1 つのロールと、2 つのロールを一致とみなさない', async () => {
    const featureMapFile = newFeatureMapWithRoles([
      { method: 'GET', path: '/api/a', roles: ['admin', 'viewer'] },
    ]);
    const stdout = newOpenApiDocText({ '/api/a': { get: { 'x-keel-access': ['admin, viewer'] } } });
    const cwd = createReadyProject({ featureMapFile, openApiFile: stdout });
    const { exec } = newFakeExec({ ok: true, stdout, stderr: '' });

    const check = (await runOpenApiCheck(exec, cwd))._unsafeUnwrap();

    expect(check).toMatchObject({ failureKind: 'openapi_featuremap_mismatch' });
  });

  it('同じメソッドとパスが featuremap.json に 2 件あれば、一致しない側を報告する', async () => {
    const featureMapFile = newFeatureMapWithRoles([
      { method: 'GET', path: '/api/a', roles: ['admin'] },
      { method: 'GET', path: '/api/a', roles: ['viewer'] },
    ]);
    const stdout = newOpenApiDocText({ '/api/a': { get: { 'x-keel-access': ['admin'] } } });
    const cwd = createReadyProject({ featureMapFile, openApiFile: stdout });
    const { exec } = newFakeExec({ ok: true, stdout, stderr: '' });

    const check = (await runOpenApiCheck(exec, cwd))._unsafeUnwrap();

    expect(check.stderr.split('\n').slice(1)).toEqual([
      '- ロールの不一致: GET /api/a (OpenAPI: admin / featuremap.json: viewer)',
    ]);
  });

  it.each([
    ['空の配列', []],
    ['未知の文字列', 'private'],
    ['文字列以外の要素', [1]],
    ['null', null],
  ])(
    'x-keel-access が%sの場合は、ロールなしのルートとも一致とみなさない',
    async (_label, access) => {
      const featureMapFile = newFeatureMapWithRoles([{ method: 'GET', path: '/api/a', roles: [] }]);
      const stdout = newOpenApiDocText({ '/api/a': { get: { 'x-keel-access': access } } });
      const cwd = createReadyProject({ featureMapFile, openApiFile: stdout });
      const { exec } = newFakeExec({ ok: true, stdout, stderr: '' });

      const check = (await runOpenApiCheck(exec, cwd))._unsafeUnwrap();

      expect(check).toMatchObject({ failureKind: 'openapi_featuremap_mismatch' });
      expect(check.stderr.split('\n').slice(1)).toEqual(['- x-keel-access の値が不正: GET /api/a']);
    },
  );

  it('keelRoute と keelPublicRoute のアプリの文書は、順序の違うロールと公開ルートを一致とみなす', async () => {
    const app = createKeelApp({
      authenticate: () => null,
      db: createFakeKeelDatabase({ now: () => new Date('2026-01-01T00:00:00Z') }),
      idempotencyStore: createUnavailableIdempotencyStore(),
      reportInternalError: () => undefined,
      routes: [
        keelPublicRoute({
          method: 'get',
          path: '/api/health',
          request: {},
          response: { status: 204, description: '稼働中' },
          handler: () => okAsync(undefined),
        }),
        keelRoute({
          method: 'get',
          path: '/api/clients',
          access: ['viewer', 'admin'],
          request: {},
          response: { status: 204, description: '一覧' },
          handler: () => okAsync(undefined),
        }),
      ],
    })._unsafeUnwrap();
    const stdout = renderOpenApiDocument(app, {
      openapi: '3.0.0',
      info: { title: 'Test API', version: '0.1.0' },
    })._unsafeUnwrap();
    const newProjectWithHealthRoles = (roles: readonly string[]): DirectoryPath =>
      createReadyProject({
        featureMapFile: newFeatureMapWithRoles([
          { method: 'GET', path: '/api/clients', roles: ['admin', 'viewer'] },
          { method: 'GET', path: '/api/health', roles },
        ]),
        openApiFile: stdout,
      });
    const { exec } = newFakeExec({ ok: true, stdout, stderr: '' });

    const matched = await runOpenApiCheck(exec, newProjectWithHealthRoles([]));
    const mismatched = await runOpenApiCheck(exec, newProjectWithHealthRoles(['admin']));

    expect(matched._unsafeUnwrap()).toMatchObject({ status: 'passed' });
    expect(mismatched._unsafeUnwrap().stderr).toContain(
      '- ロールの不一致: GET /api/health (OpenAPI: 公開 / featuremap.json: admin)',
    );
  });

  it('/doc も特別扱いせず、featuremap.json に無ければ失敗する', async () => {
    const stdout = newOpenApiDocText({ '/doc': { get: {} } });
    const cwd = createReadyProject({ apis: [], openApiFile: stdout });
    const { exec } = newFakeExec({ ok: true, stdout, stderr: '' });

    const check = (await runOpenApiCheck(exec, cwd))._unsafeUnwrap();

    expect(check).toMatchObject({ failureKind: 'openapi_featuremap_mismatch' });
    expect(check.stderr).toContain('- featuremap.json に未登録: GET /doc');
  });

  it('featuremap.json が無い場合は openapi_featuremap_missing で失敗する', async () => {
    const cwd = createReadyProject({ featureMapFile: null });
    const { exec } = newFakeExec({ ok: true, stdout: SAMPLE_DOC_TEXT, stderr: '' });

    const check = (await runOpenApiCheck(exec, cwd))._unsafeUnwrap();

    expect(check).toMatchObject({
      status: 'failed',
      ok: false,
      exitCode: 2,
      failureKind: 'openapi_featuremap_missing',
    });
    expect(check.stderr).toContain('keel featuremap --out featuremap.json');
  });

  it('featuremap.json の形式が不正な場合は openapi_featuremap_invalid で失敗し再生成コマンドを案内する', async () => {
    const cwd = createReadyProject({ featureMapFile: '{}' });
    const { exec } = newFakeExec({ ok: true, stdout: SAMPLE_DOC_TEXT, stderr: '' });

    const check = (await runOpenApiCheck(exec, cwd))._unsafeUnwrap();

    expect(check).toMatchObject({
      status: 'failed',
      ok: false,
      exitCode: 2,
      failureKind: 'openapi_featuremap_invalid',
    });
    expect(check.stderr).toContain('featuremap.json');
    expect(check.stderr).toContain('keel featuremap --out featuremap.json');
  });

  it('featuremap.json が壊れた JSON の場合も openapi_featuremap_invalid で失敗し再生成コマンドを案内する', async () => {
    const cwd = createReadyProject({ featureMapFile: '{broken' });
    const { exec } = newFakeExec({ ok: true, stdout: SAMPLE_DOC_TEXT, stderr: '' });

    const check = (await runOpenApiCheck(exec, cwd))._unsafeUnwrap();

    expect(check).toMatchObject({
      status: 'failed',
      ok: false,
      exitCode: 2,
      failureKind: 'openapi_featuremap_invalid',
    });
    expect(check.stderr).toContain('featuremap.json');
    expect(check.stderr).toContain('keel featuremap --out featuremap.json');
  });

  it('5. openapi.json がない場合は openapi_file_missing で失敗し生成コマンドを案内する', async () => {
    const cwd = createReadyProject({ openApiFile: null });
    const { exec } = newFakeExec({ ok: true, stdout: SAMPLE_DOC_TEXT, stderr: '' });

    const check = (await runOpenApiCheck(exec, cwd))._unsafeUnwrap();

    expect(check).toMatchObject({
      name: 'openapi',
      status: 'failed',
      ok: false,
      exitCode: 2,
      failureKind: 'openapi_file_missing',
    });
    expect(check.stderr).toContain('openapi.json');
    expect(check.stderr).toContain(GENERATE_COMMAND);
  });

  it('openapi.json が読み込めない場合は openapi_file_unreadable で失敗する', async () => {
    const cwd = createReadyProject({ openApiFile: null });
    mkdirSync(join(cwd, 'openapi.json'));
    const { exec } = newFakeExec({ ok: true, stdout: SAMPLE_DOC_TEXT, stderr: '' });

    const check = (await runOpenApiCheck(exec, cwd))._unsafeUnwrap();

    expect(check).toMatchObject({
      status: 'failed',
      ok: false,
      exitCode: 2,
      failureKind: 'openapi_file_unreadable',
    });
    expect(check.stderr).toContain(GENERATE_COMMAND);
  });

  it('6. openapi.json がずれている（1 バイトでも違う）場合は openapi_file_drifted で失敗し生成コマンドを案内する', async () => {
    const cwd = createReadyProject({ openApiFile: SAMPLE_DOC_TEXT.trimEnd() });
    const { exec } = newFakeExec({ ok: true, stdout: SAMPLE_DOC_TEXT, stderr: '' });

    const check = (await runOpenApiCheck(exec, cwd))._unsafeUnwrap();

    expect(check).toMatchObject({
      name: 'openapi',
      status: 'failed',
      ok: false,
      exitCode: 1,
      failureKind: 'openapi_file_drifted',
    });
    expect(check.stderr).toContain('openapi.json');
    expect(check.stderr).toContain(GENERATE_COMMAND);
  });

  it('7. featuremap.json と openapi.json が一致する場合は passed を返し pnpm --silent で実行する', async () => {
    const docWithIgnored = newOpenApiDocText({
      '/__qa/reset': { post: { responses: { '200': { description: 'qa' } } } },
      '/api/clients': {
        get: { responses: { '200': { description: 'ok' } } },
        post: { responses: { '201': { description: 'created' } } },
      },
      '/api/clients/{id}': {
        get: { responses: { '200': { description: 'detail' } } },
      },
    });
    const cwd = createReadyProject({ openApiFile: docWithIgnored });
    const { calls, exec } = newFakeExec({ ok: true, stdout: docWithIgnored, stderr: '' });

    const check = (await runOpenApiCheck(exec, cwd))._unsafeUnwrap();

    expect(check).toMatchObject({
      name: 'openapi',
      status: 'passed',
      ok: true,
      exitCode: 0,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.command).toBe('pnpm');
    expect(calls[0]?.args).toEqual(['--silent', '--dir', 'apps/api', 'run', 'openapi:print']);
    expect(calls[0]?.cwd).toBe(cwd);
  });

  it('renderOpenApiDocument の出力がプリセット biome.json による biome format と 1 バイトも違わず一致し verify も通る', async () => {
    const TenantSchema = z
      .object({
        tenantId: TenantIdSchema,
        canary: CanaryTokenSchema,
        users: z.object({ admin: UserIdSchema, viewer: UserIdSchema }).readonly(),
      })
      .readonly();
    const EntitiesSchema = z
      .object({ invoices: z.record(z.string(), SeedEntityRefSchema).readonly() })
      .readonly();
    const CountsSchema = z.object({ invoices: SeedEntityCountsSchema }).readonly();
    const ManifestSchema = z
      .object({
        schemaVersion: z.literal(1),
        scenario: SeedScenarioNameSchema,
        epoch: SeedEpochSchema,
        email: z.string().email(),
        id: z.string().uuid(),
        shortEnum: z.enum(['active', 'archived']),
        longEnum: z.enum([
          'status_value_alpha_001',
          'status_value_beta_002',
          'status_value_gamma_003',
          'status_value_delta_004',
        ]),
        japaneseEnum: z.enum([
          'あいうえおかきくけこさしすせそたちつてと',
          'なにぬねのはひふへほまみむめもやゆよらり',
        ]),
        tenants: z.object({ 'tenant-a': TenantSchema, 'tenant-b': TenantSchema }).readonly(),
        entities: z.object({ 'tenant-a': EntitiesSchema, 'tenant-b': EntitiesSchema }).readonly(),
        counts: z.object({ 'tenant-a': CountsSchema, 'tenant-b': CountsSchema }).readonly(),
      })
      .strict()
      .readonly();
    const seedRegistry = defineSeedScenarios({
      default: {
        epoch: '2026-01-01T00:00:00Z',
        run: () =>
          ManifestSchema.parse({
            schemaVersion: 1,
            scenario: 'default',
            epoch: '2026-01-01T00:00:00Z',
            email: 'a@example.com',
            id: '00000000-0000-4000-8000-000000000000',
            shortEnum: 'active',
            longEnum: 'status_value_alpha_001',
            japaneseEnum: 'あいうえおかきくけこさしすせそたちつてと',
            tenants: {
              'tenant-a': {
                tenantId: 'tenant-a',
                canary: 'cnrya1x9q3',
                users: { admin: 'user-admin-a', viewer: 'user-viewer-a' },
              },
              'tenant-b': {
                tenantId: 'tenant-b',
                canary: 'cnryb7f4k2',
                users: { admin: 'user-admin-b', viewer: 'user-viewer-b' },
              },
            },
            entities: { 'tenant-a': { invoices: {} }, 'tenant-b': { invoices: {} } },
            counts: {
              'tenant-a': { invoices: { active: 0, softDeleted: 0 } },
              'tenant-b': { invoices: { active: 0, softDeleted: 0 } },
            },
          }),
      },
    });
    const app = createKeelQaApp({
      routes: [],
      db: createFakeKeelDatabase({ now: () => new Date('2026-01-01T00:00:00Z') }),
      idempotencyStore: createUnavailableIdempotencyStore(),
      reportInternalError: () => undefined,
      keelEnv: KeelEnvSchema.parse('qa'),
      roleSchema: z.enum(['admin', 'viewer']),
      seed: { manifestSchema: ManifestSchema, registry: seedRegistry },
    })._unsafeUnwrap();

    const rendered = renderOpenApiDocument(app, {
      openapi: '3.0.0',
      info: { version: '0.1.0', title: 'Biome Match API' },
    })._unsafeUnwrap();

    const cwd = createReadyProject({ apis: [], openApiFile: rendered });
    const presetBiomePath = resolve(import.meta.dirname, '../../config/presets/biome.json');
    writeFileSync(
      join(cwd, 'biome.json'),
      JSON.stringify({ root: true, extends: [presetBiomePath] }, null, 2),
    );

    const biomeBin = resolveBin(
      DirectoryPathSchema.parse(resolve(import.meta.dirname, '..')),
      CommandNameSchema.parse('biome'),
    );
    const biomeResult = (
      await parseExecParams({
        name: 'biome',
        command: biomeBin,
        args: ['format', 'openapi.json'],
        cwd,
      }).asyncAndThen(runExec)
    )._unsafeUnwrap();

    expect(biomeResult.ok).toBe(true);
    expect(biomeResult.exitCode).toBe(0);
    expect(biomeResult.stdout).toBe('');
    expect(biomeResult.stderr).toContain('Checked 1 file');
    expect(biomeResult.stderr).not.toContain('Formatter would have printed');
    expect(readFileSync(join(cwd, 'openapi.json'), 'utf8')).toBe(rendered);

    const { exec } = newFakeExec({ ok: true, stdout: rendered, stderr: '' });
    const verifyCheck = (await runOpenApiCheck(exec, cwd))._unsafeUnwrap();
    expect(verifyCheck).toMatchObject({ name: 'openapi', status: 'passed', ok: true, exitCode: 0 });
  });

  it('本物の runExec で実行しても、生成したままの openapi.json は passed になる', async () => {
    const cwd = createReadyProject();
    writeApiPackageJson(cwd, JSON.stringify({ scripts: { 'openapi:print': 'node print.mjs' } }));
    writeFileSync(
      join(cwd, 'apps', 'api', 'print.mjs'),
      `process.stdout.write(${JSON.stringify(SAMPLE_DOC_TEXT)});\n`,
    );

    const check = (await runOpenApiCheck(runExec, cwd))._unsafeUnwrap();

    expect(check).toMatchObject({ name: 'openapi', status: 'passed', ok: true, exitCode: 0 });
  });
});
