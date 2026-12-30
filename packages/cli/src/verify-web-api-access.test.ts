import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FeatureMapSchema } from './featuremap.type.ts';
import { DirectoryPathSchema } from './runner.type.ts';
import type { VerifyCheckResult } from './verify.type.ts';
import { describeWebApiAccessViolations, runWebApiAccessCheck } from './verify-web-api-access.ts';

const PAGE_FILE = 'apps/web/src/routes/clients.tsx';
const SHELL_FILE = 'apps/web/src/routes/__root.tsx';

const tempDirs: string[] = [];

const createTempProject = (files: Readonly<Record<string, string>>): string => {
  const dir = mkdtempSync(join(tmpdir(), 'keel-verify-web-api-'));
  tempDirs.push(dir);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const newFeature = (allowedRoles: readonly string[], calls: readonly unknown[]) => ({
  id: 'clients',
  title: '取引先',
  route: '/clients',
  allowedRoles,
  deniedRoles: [],
  seedScenario: 'default',
  sourceFile: PAGE_FILE,
  ui: [],
  apis: [],
  calls,
});

const LIST = { method: 'GET', path: '/api/clients', kind: 'query' };
const CREATE = { method: 'POST', path: '/api/clients', kind: 'mutation' };

const newMap = (params: {
  readonly features?: readonly unknown[];
  readonly shellCalls?: readonly unknown[];
  readonly listRoles?: readonly string[];
  readonly createRoles?: readonly string[];
  readonly extraApis?: readonly unknown[];
}) =>
  FeatureMapSchema.parse({
    schemaVersion: 1,
    roles: ['admin', 'accounting', 'viewer'],
    shell:
      params.shellCalls === undefined
        ? null
        : { sourceFile: SHELL_FILE, ui: [], calls: params.shellCalls },
    features: params.features ?? [],
    allApis: [
      {
        method: 'GET',
        path: '/api/clients',
        roles: params.listRoles ?? ['admin', 'viewer'],
        feature: 'clients',
      },
      {
        method: 'POST',
        path: '/api/clients',
        roles: params.createRoles ?? ['admin'],
        feature: 'clients',
      },
      ...(params.extraApis ?? []),
    ],
    diagnostics: { authMissing: [], missingSeedScenarios: [], unmapped: [] },
  });

describe('describeWebApiAccessViolations', () => {
  it('取得の API が画面の全ロールを許可し、更新の API が 1 つでも重なれば違反にしない', () => {
    const map = newMap({ features: [newFeature(['admin', 'viewer'], [LIST, CREATE])] });

    expect(describeWebApiAccessViolations(map)).toEqual([]);
  });

  it('取得の API が画面のロールを 1 つでも許可していなければ違反にする', () => {
    const map = newMap({ features: [newFeature(['admin', 'accounting', 'viewer'], [LIST])] });

    expect(describeWebApiAccessViolations(map)).toEqual([
      `- 読み取れないロールがある: ${PAGE_FILE} は admin, accounting, viewer に開かれていますが、GET /api/clients は accounting を許可していません`,
    ]);
  });

  it('更新の API が画面のロールと 1 つも重ならなければ違反にする', () => {
    const map = newMap({ features: [newFeature(['accounting', 'viewer'], [CREATE])] });

    expect(describeWebApiAccessViolations(map)).toEqual([
      `- 更新できるロールがない: ${PAGE_FILE} を開ける accounting, viewer のどれも、POST /api/clients (admin) を実行できません`,
    ]);
  });

  it('API のほうが広いとき・公開の API のときは違反にしない', () => {
    const map = newMap({
      features: [newFeature(['viewer'], [LIST, CREATE])],
      listRoles: ['admin', 'accounting', 'viewer'],
      createRoles: [],
    });

    expect(describeWebApiAccessViolations(map)).toEqual([]);
  });

  it('allApis にない API を呼んでいれば、メソッドだけが違う場合も違反にする', () => {
    const map = newMap({
      features: [
        newFeature(
          ['admin'],
          [
            { method: 'DELETE', path: '/api/clients', kind: 'mutation' },
            { method: 'GET', path: '/api/clients/{id}', kind: 'query' },
          ],
        ),
      ],
    });

    expect(describeWebApiAccessViolations(map)).toEqual([
      `- API がない: ${PAGE_FILE} が呼ぶ DELETE /api/clients のルート定義が apps/api にありません`,
      `- API がない: ${PAGE_FILE} が呼ぶ GET /api/clients/{id} のルート定義が apps/api にありません`,
    ]);
  });

  it('共有レイアウトの呼び出しは、いずれかの画面を開ける全ロールで検査する', () => {
    const narrow = newMap({ features: [newFeature(['admin'], [])], shellCalls: [LIST] });
    const wide = newMap({
      features: [newFeature(['admin'], []), { ...newFeature(['accounting'], []), id: 'home' }],
      shellCalls: [LIST],
    });

    expect(describeWebApiAccessViolations(narrow)).toEqual([]);
    expect(describeWebApiAccessViolations(wide)).toEqual([
      `- 読み取れないロールがある: ${SHELL_FILE} は admin, accounting に開かれていますが、GET /api/clients は accounting を許可していません`,
    ]);
  });
});

describe('describeWebApiAccessViolations の境界', () => {
  const DETAIL_API = {
    method: 'GET',
    path: '/api/clients/{clientId}/notes/{noteId}',
    roles: ['admin'],
    feature: 'clients',
  };
  const DETAIL_CALL = { method: 'GET', path: '/api/clients/{id}/notes/{key}', kind: 'query' };

  it('開けるロールがまだ 1 つもなければ、ロールは比べず、API がないことだけを報告する', () => {
    const missing = { method: 'POST', path: '/api/unknown', kind: 'mutation' };
    const shellOnly = newMap({ shellCalls: [LIST, CREATE, missing] });
    const emptyPage = newMap({ features: [newFeature([], [LIST, CREATE, missing])] });

    expect(describeWebApiAccessViolations(shellOnly)).toEqual([
      `- API がない: ${SHELL_FILE} が呼ぶ POST /api/unknown のルート定義が apps/api にありません`,
    ]);
    expect(describeWebApiAccessViolations(emptyPage)).toEqual([
      `- API がない: ${PAGE_FILE} が呼ぶ POST /api/unknown のルート定義が apps/api にありません`,
    ]);
  });

  it('パスパラメータの名前だけが違う API は同じルートとして検査し、画面側の書き方で表示する', () => {
    const newDetailMap = (allowedRoles: readonly string[]) =>
      newMap({ features: [newFeature(allowedRoles, [DETAIL_CALL])], extraApis: [DETAIL_API] });

    expect(describeWebApiAccessViolations(newDetailMap(['admin']))).toEqual([]);
    expect(describeWebApiAccessViolations(newDetailMap(['admin', 'viewer']))).toEqual([
      `- 読み取れないロールがある: ${PAGE_FILE} は admin, viewer に開かれていますが、GET /api/clients/{id}/notes/{key} は viewer を許可していません`,
    ]);
  });

  it('固定の文字列とパラメータは、同じルートとみなさない', () => {
    const call = { method: 'GET', path: '/api/clients/new/notes/{id}', kind: 'query' };
    const map = newMap({ features: [newFeature(['admin'], [call])], extraApis: [DETAIL_API] });

    expect(describeWebApiAccessViolations(map)).toEqual([
      `- API がない: ${PAGE_FILE} が呼ぶ GET /api/clients/new/notes/{id} のルート定義が apps/api にありません`,
    ]);
  });
});

describe('runWebApiAccessCheck', () => {
  const run = async (cwd: string): Promise<VerifyCheckResult> =>
    (await runWebApiAccessCheck(DirectoryPathSchema.parse(cwd)))._unsafeUnwrap();

  const newProject = (apiFunction: string): Readonly<Record<string, string>> => ({
    'apps/api/src/features/clients/routes.ts': `
import { keelRoute } from '@keel/runtime/http';
export const list = keelRoute({ method: 'get', path: '/api/clients', access: ['admin'], request: {}, response, handler });
`,
    'apps/web/src/features/clients/api.ts': `
import { apiGet } from '@keel/ui';
export const listClients = () => ${apiFunction};
`,
    [PAGE_FILE]: `
import { listClients } from '../features/clients/api.ts';
export const Route = createFileRoute('/clients')({
  staticData: { featureId: 'clients', title: '取引先', allowedRoles: ['admin', 'viewer'], seedScenario: 'default' },
});
`,
  });

  it('apps/web がなければ対象外にする', async () => {
    expect(await run(createTempProject({ 'package.json': '{}' }))).toMatchObject({
      name: 'web-api-access',
      status: 'skipped',
      reason: expect.stringContaining('apps/web'),
    });
  });

  it('コミットされた featuremap.json ではなく、ソースから生成したマップを検査する', async () => {
    const cwd = createTempProject({
      ...newProject("apiGet({ path: '/api/clients', schema })"),
      'featuremap.json': JSON.stringify(newMap({})),
    });

    const check = await run(cwd);

    expect(check).toMatchObject({ name: 'web-api-access', status: 'failed', exitCode: 1 });
    expect(check.stderr).toContain('allowedRoles');
    expect(check.stderr).toContain('GET /api/clients は viewer を許可していません');
  });

  it('ロールが噛み合っていれば成功する', async () => {
    const files = newProject("apiGet({ path: '/api/clients', schema })");
    const page = files[PAGE_FILE]?.replace("['admin', 'viewer']", "['admin']") ?? '';

    expect(await run(createTempProject({ ...files, [PAGE_FILE]: page }))).toMatchObject({
      status: 'passed',
      exitCode: 0,
    });
  });

  it('呼び出しを読めなければ、理由を示して失敗する', async () => {
    const check = await run(createTempProject(newProject("apiFetch('/clients')")));

    expect(check).toMatchObject({ status: 'failed', exitCode: 2 });
    expect(check.stderr).toContain('apps/web/src/features/clients/api.ts: listClients');
  });
});
