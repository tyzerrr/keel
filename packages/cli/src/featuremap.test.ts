import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkFeatureMap, extractFeatureMap } from './featuremap.ts';
import { FeatureMapSchema } from './featuremap.type.ts';

const tempDirs: string[] = [];

const createTempProject = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'keel-fm-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const writeRoute = (
  root: string,
  fileName: string,
  params: { readonly featureId: string; readonly allowedRoles: string },
): void => {
  mkdirSync(join(root, 'apps/web/src/routes'), { recursive: true });
  writeFileSync(
    join(root, 'apps/web/src/routes', fileName),
    `
export const Route = createFileRoute('/${fileName.replace('.tsx', '')}')({
  staticData: {
    featureId: '${params.featureId}',
    title: '画面',
    allowedRoles: ${params.allowedRoles},
    seedScenario: 'default',
  },
});
`,
  );
};

const writeApi = (root: string, feature: string, roles: string): void => {
  mkdirSync(join(root, 'apps/api/src/features', feature), { recursive: true });
  writeFileSync(
    join(root, 'apps/api/src/features', feature, 'routes.ts'),
    `
const listRoute = createRoute({
  method: 'get',
  path: '/api/${feature}',
  middleware: [requireRole(${roles})],
});
app.openapi(listRoute, () => {});
`,
  );
};

describe('extractFeatureMap', () => {
  it('ルート staticData・到達可能な UI testId・Hono OpenAPI エンドポイントを統合して抽出する', () => {
    const root = createTempProject();
    mkdirSync(join(root, 'apps/web/src/routes'), { recursive: true });
    mkdirSync(join(root, 'apps/web/src/features/invoice'), { recursive: true });
    mkdirSync(join(root, 'apps/api/src/features/invoice'), { recursive: true });

    writeFileSync(
      join(root, 'apps/web/src/features/invoice/InvoiceForm.tsx'),
      `
import { Button, TextField } from '@keel/ui';
export const InvoiceForm = () => (
  <div>
    <TextField testId="invoice.edit.title-input" label="件名" />
    <Button testId="invoice.edit.save-btn">保存</Button>
  </div>
);
`,
    );

    writeFileSync(
      join(root, 'apps/web/src/routes/invoices.$id.edit.tsx'),
      `
import { InvoiceForm } from '../features/invoice/InvoiceForm';
export const Route = createFileRoute('/invoices/$id/edit')({
  staticData: {
    featureId: 'invoice.edit',
    title: '請求書編集',
    allowedRoles: ['admin', 'accounting'],
    seedScenario: 'invoice-editable',
  },
  component: InvoiceForm,
});
`,
    );

    writeFileSync(
      join(root, 'apps/api/src/features/invoice/routes.ts'),
      `
const updateInvoiceRoute = createRoute({
  method: 'patch',
  path: '/api/invoices/{id}',
  middleware: [requireRole(['admin', 'accounting'])],
});
app.openapi(updateInvoiceRoute, () => {});
`,
    );

    const result = extractFeatureMap(root);

    expect(result.isOk()).toBe(true);
    const map = result._unsafeUnwrap();
    expect(FeatureMapSchema.safeParse(map).success).toBe(true);
    expect(map.schemaVersion).toBe(1);
    expect(map.roles).toEqual(['admin', 'accounting', 'viewer']);
    expect(map.shell).toBeNull();
    expect(map.features).toHaveLength(1);
    expect(map.features[0]).toEqual({
      id: 'invoice.edit',
      title: '請求書編集',
      route: '/invoices/$id/edit',
      allowedRoles: ['admin', 'accounting'],
      deniedRoles: ['viewer'],
      seedScenario: 'invoice-editable',
      sourceFile: 'apps/web/src/routes/invoices.$id.edit.tsx',
      ui: [
        { testId: 'invoice.edit.save-btn', kind: 'Button', label: '保存' },
        { testId: 'invoice.edit.title-input', kind: 'TextField', label: '件名' },
      ],
      apis: [
        {
          method: 'PATCH',
          path: '/api/invoices/{id}',
          roles: ['accounting', 'admin'],
          feature: 'invoice',
        },
      ],
      calls: [],
    });
  });

  it('keel.config.json の roles 設定から deniedRoles を算出する', () => {
    const root = createTempProject();
    mkdirSync(join(root, 'apps/web/src/routes'), { recursive: true });
    writeFileSync(
      join(root, 'keel.config.json'),
      JSON.stringify({ roles: ['owner', 'editor', 'guest'] }),
    );
    writeFileSync(
      join(root, 'apps/web/src/routes/settings.tsx'),
      `
export const Route = createFileRoute('/settings')({
  staticData: {
    featureId: 'settings.view',
    title: '設定',
    allowedRoles: ['owner'],
    seedScenario: 'default',
  },
});
`,
    );

    const result = extractFeatureMap(root);

    expect(result.isOk()).toBe(true);
    const map = result._unsafeUnwrap();
    expect(map.roles).toEqual(['owner', 'editor', 'guest']);
    expect(map.features[0]?.deniedRoles).toEqual(['editor', 'guest']);
  });

  it('keel.config.json が不正な JSON の場合は InvalidArgument エラーを返す', () => {
    const root = createTempProject();
    writeFileSync(join(root, 'keel.config.json'), '{invalid');

    const result = extractFeatureMap(root);

    expect(result.isErr()).toBe(true);
    expect(result._unsafeUnwrapErr().kind).toBe('InvalidArgument');
  });

  it('keel.config.json の roles が空配列の場合は InvalidArgument エラーを返す', () => {
    const root = createTempProject();
    writeFileSync(join(root, 'keel.config.json'), JSON.stringify({ roles: [] }));

    const result = extractFeatureMap(root);

    expect(result.isErr()).toBe(true);
    expect(result._unsafeUnwrapErr().kind).toBe('InvalidArgument');
  });
  it('ルートの allowedRoles に未定義ロールがある場合は InvalidArgument エラーを返す', () => {
    const root = createTempProject();
    writeRoute(root, 'invoices.tsx', { featureId: 'invoice.list', allowedRoles: "['admni']" });

    const result = extractFeatureMap(root);

    expect(result._unsafeUnwrapErr().kind).toBe('InvalidArgument');
  });

  it('API の requireRole に未定義ロールがある場合は InvalidArgument エラーを返す', () => {
    const root = createTempProject();
    writeApi(root, 'invoices', "['owner']");

    const result = extractFeatureMap(root);

    expect(result._unsafeUnwrapErr()).toMatchObject({
      kind: 'InvalidArgument',
      message: expect.stringContaining(
        "未定義のロール 'owner' が access または requireRole に指定されています",
      ),
    });
  });

  it('featureId が複数ルートで重複する場合は InvalidArgument エラーを返す', () => {
    const root = createTempProject();
    writeRoute(root, 'invoices.tsx', { featureId: 'invoice.list', allowedRoles: "['admin']" });
    writeRoute(root, 'bills.tsx', { featureId: 'invoice.list', allowedRoles: "['admin']" });

    const result = extractFeatureMap(root);

    expect(result._unsafeUnwrapErr().kind).toBe('InvalidArgument');
  });

  it('keel.config.json の roles が重複する場合は InvalidArgument エラーを返す', () => {
    const root = createTempProject();
    writeFileSync(join(root, 'keel.config.json'), JSON.stringify({ roles: ['admin', 'admin'] }));

    const result = extractFeatureMap(root);

    expect(result._unsafeUnwrapErr().kind).toBe('InvalidArgument');
  });

  it('ルートの allowedRoles が空の場合は InvalidArgument エラーを返す', () => {
    const root = createTempProject();
    writeRoute(root, 'invoices.tsx', { featureId: 'invoice.list', allowedRoles: '[]' });

    const result = extractFeatureMap(root);

    expect(result._unsafeUnwrapErr().kind).toBe('InvalidArgument');
  });

  it('ルート記述のスキーマ違反は Internal ではなく InvalidArgument エラーを返す', () => {
    const root = createTempProject();
    writeRoute(root, 'invoices.tsx', { featureId: 'invoice.list', allowedRoles: "['admin', '']" });

    const result = extractFeatureMap(root);

    expect(result._unsafeUnwrapErr().kind).toBe('InvalidArgument');
  });

  it('allowedRoles の重複と順序を roles の定義順に正規化する', () => {
    const root = createTempProject();
    writeRoute(root, 'invoices.tsx', {
      featureId: 'invoice.list',
      allowedRoles: "['accounting', 'admin', 'admin']",
    });

    const map = extractFeatureMap(root)._unsafeUnwrap();

    expect(map.features[0]?.allowedRoles).toEqual(['admin', 'accounting']);
    expect(map.features[0]?.deniedRoles).toEqual(['viewer']);
  });

  it.each([
    ['company.list', 'companies'],
    ['status.list', 'statuses'],
    ['invoice.list', 'invoices'],
  ])('featureId %s と API feature %s を突合する', (featureId, apiFeature) => {
    const root = createTempProject();
    writeRoute(root, 'list.tsx', { featureId, allowedRoles: "['admin']" });
    writeApi(root, apiFeature, "['admin']");

    const map = extractFeatureMap(root)._unsafeUnwrap();

    expect(map.features[0]?.apis.map((api) => api.feature)).toEqual([apiFeature]);
  });

  it('ページが呼ぶ API を、allApis と突き合わせられる表記で calls に出し、機能名による apis は変えない', () => {
    const root = createTempProject();
    writeApi(root, 'clients', "['admin']");
    writeProjectFile(
      root,
      'apps/web/src/features/clients/api.ts',
      `
import { apiGet } from '@keel/ui';
export const listClients = () => apiGet({ path: '/api/clients', schema });
`,
    );
    writeProjectFile(
      root,
      'apps/web/src/routes/home.tsx',
      `
import { listClients } from '../features/clients/api.ts';
export const Route = createFileRoute('/home')({
  staticData: { featureId: 'home', title: '画面', allowedRoles: ['admin'], seedScenario: 'default' },
});
`,
    );

    const map = extractFeatureMap(root)._unsafeUnwrap();
    const [feature] = map.features;

    expect(feature?.calls).toEqual([{ method: 'GET', path: '/api/clients', kind: 'query' }]);
    expect(feature?.apis).toEqual([]);
    expect(map.allApis.map(({ method, path }) => ({ method, path }))).toEqual(
      feature?.calls.map(({ method, path }) => ({ method, path })),
    );
  });

  it('__root.tsx があるが testId がない場合は shell.ui を空配列で返す', () => {
    const root = createTempProject();
    writeProjectFile(
      root,
      'apps/web/src/routes/__root.tsx',
      'export const Route = createRootRoute({ component: () => <div><Outlet /></div> });',
    );

    const map = extractFeatureMap(root)._unsafeUnwrap();

    expect(map.shell).toEqual({
      sourceFile: 'apps/web/src/routes/__root.tsx',
      ui: [],
      calls: [],
    });
  });

  it('__root.tsx 直下とローカル import 先の testId を shell.ui に抽出する', () => {
    const root = createTempProject();
    writeProjectFile(
      root,
      'apps/web/src/shared/session-bar.tsx',
      `
import { Select } from '@keel/ui';
export const SessionBar = () => (
  <header>
    <Link data-testid="shell.nav-clients">取引先一覧</Link>
    <Select testId="shell.tenant-select" label="テナント" />
  </header>
);
`,
    );
    writeProjectFile(
      root,
      'apps/web/src/routes/__root.tsx',
      `
import { SessionBar } from '../shared/session-bar.tsx';
export const Route = createRootRoute({
  component: () => (
    <div data-testid="shell.frame">
      <SessionBar />
      <Outlet />
    </div>
  ),
});
`,
    );
    writeRoute(root, 'invoices.tsx', { featureId: 'invoice.list', allowedRoles: "['admin']" });

    const map = extractFeatureMap(root)._unsafeUnwrap();

    expect(map.shell).toEqual({
      sourceFile: 'apps/web/src/routes/__root.tsx',
      ui: [
        { testId: 'shell.frame', kind: 'div' },
        { testId: 'shell.nav-clients', kind: 'Link', label: '取引先一覧' },
        { testId: 'shell.tenant-select', kind: 'Select', label: 'テナント' },
      ],
      calls: [],
    });
    expect(map.features.map((feature) => feature.id)).toEqual(['invoice.list']);
  });

  it.each([
    [
      '動的 import()',
      {
        'apps/web/src/shared/session-bar.tsx': "export const load = () => import('./nav.tsx');",
        'apps/web/src/routes/__root.tsx':
          "import { load } from '../shared/session-bar.tsx';\nexport const Route = createRootRoute({ component: () => <div>{String(Boolean(load))}</div> });",
      },
      'apps/web/src/shared/session-bar.tsx',
    ],
    [
      '解決できないローカル import',
      {
        'apps/web/src/routes/__root.tsx':
          "import { Missing } from '../shared/missing.tsx';\nexport const Route = createRootRoute({ component: Missing });",
      },
      '../shared/missing.tsx',
    ],
    [
      'testId の後ろの JSX スプレッド',
      {
        'apps/web/src/shared/session-bar.tsx':
          'export const SessionBar = (props: Record<string, unknown>) => <Button testId="shell.nav" {...props}>移動</Button>;',
        'apps/web/src/routes/__root.tsx':
          "import { SessionBar } from '../shared/session-bar.tsx';\nexport const Route = createRootRoute({ component: SessionBar });",
      },
      'apps/web/src/shared/session-bar.tsx',
    ],
  ])(
    '__root.tsx から到達するファイルに %s がある場合は InvalidArgument エラーを返す',
    (_label, files, expectedFragment) => {
      const root = createTempProject();
      for (const [relativePath, content] of Object.entries(files)) {
        writeProjectFile(root, relativePath, content);
      }

      const error = extractFeatureMap(root)._unsafeUnwrapErr();

      expect(error).toMatchObject({
        kind: 'InvalidArgument',
        message: expect.stringContaining(expectedFragment),
      });
    },
  );
});

const writeProjectFile = (root: string, relativePath: string, content: string): void => {
  mkdirSync(dirname(join(root, relativePath)), { recursive: true });
  writeFileSync(join(root, relativePath), content);
};

describe('extractFeatureMap / checkFeatureMap の shell. testId 規約と衝突検査', () => {
  const unwrapInvalidArgumentMessage = (
    error:
      | { readonly kind: 'InvalidArgument'; readonly message: string }
      | { readonly kind: 'Internal' },
  ): string => {
    expect(error.kind).toBe('InvalidArgument');
    return error.kind === 'InvalidArgument' ? error.message : '';
  };

  it('shell.ui と features[].ui の testId が衝突すると extractFeatureMap と checkFeatureMap の両方が InvalidArgument で失敗する', () => {
    const root = createTempProject();
    writeProjectFile(
      root,
      'apps/web/src/shared/SessionBar.tsx',
      'export const SessionBar = () => <Link data-testid="shell.nav-clients">取引先</Link>;',
    );
    writeProjectFile(
      root,
      'apps/web/src/routes/__root.tsx',
      "import { SessionBar } from '../shared/SessionBar.tsx';\nexport const Route = createRootRoute({ component: SessionBar });",
    );
    writeProjectFile(
      root,
      'apps/web/src/features/clients/ClientsPage.tsx',
      'export const ClientsPage = () => <Button testId="shell.nav-clients">取引先</Button>;',
    );
    writeProjectFile(
      root,
      'apps/web/src/routes/clients.tsx',
      `
import { ClientsPage } from '../features/clients/ClientsPage.tsx';
export const Route = createFileRoute('/clients')({
  staticData: { featureId: 'clients.list', title: '取引先一覧', allowedRoles: ['admin'], seedScenario: 'default' },
  component: ClientsPage,
});
`,
    );
    writeFileSync(
      join(root, 'featuremap.json'),
      JSON.stringify({
        schemaVersion: 1,
        roles: ['admin', 'accounting', 'viewer'],
        shell: null,
        features: [],
        allApis: [],
        diagnostics: { authMissing: [], missingSeedScenarios: [], unmapped: [] },
      }),
    );

    const extractMessage = unwrapInvalidArgumentMessage(extractFeatureMap(root)._unsafeUnwrapErr());
    const checkMessage = unwrapInvalidArgumentMessage(checkFeatureMap(root)._unsafeUnwrapErr());

    for (const message of [extractMessage, checkMessage]) {
      expect(message).toContain('shell.nav-clients');
      expect(message).toContain('apps/web/src/shared/SessionBar.tsx');
      expect(message).toContain('apps/web/src/features/clients/ClientsPage.tsx');
      expect(message).toContain('shell.');
      expect(message).toContain('機能名');
    }
  });

  it('shell.ui に shell. で始まらない testId があると extractFeatureMap と checkFeatureMap の両方が失敗する', () => {
    const root = createTempProject();
    writeProjectFile(
      root,
      'apps/web/src/routes/__root.tsx',
      'export const Route = createRootRoute({ component: () => <Link data-testid="nav.home">ホーム</Link> });',
    );

    const extractMessage = unwrapInvalidArgumentMessage(extractFeatureMap(root)._unsafeUnwrapErr());
    const checkMessage = unwrapInvalidArgumentMessage(checkFeatureMap(root)._unsafeUnwrapErr());

    expect(extractMessage).toContain('nav.home');
    expect(checkMessage).toBe(extractMessage);
  });

  it('__root がない（shell が null）場合でも features[].ui に shell. で始まる testId があると失敗する', () => {
    const root = createTempProject();
    writeProjectFile(
      root,
      'apps/web/src/routes/invoices.tsx',
      `
export const Route = createFileRoute('/invoices')({
  staticData: { featureId: 'invoices.list', title: '請求書一覧', allowedRoles: ['admin'], seedScenario: 'default' },
  component: () => <Button testId="shell.create">作成</Button>,
});
`,
    );

    const extractMessage = unwrapInvalidArgumentMessage(extractFeatureMap(root)._unsafeUnwrapErr());
    const checkMessage = unwrapInvalidArgumentMessage(checkFeatureMap(root)._unsafeUnwrapErr());

    expect(extractMessage).toContain('shell.create');
    expect(extractMessage).toContain('apps/web/src/routes/invoices.tsx');
    expect(checkMessage).toBe(extractMessage);
  });

  it('複数違反を最初の 1 件で止めず決定的な順序で全部返す', () => {
    const root = createTempProject();
    writeProjectFile(
      root,
      'apps/web/src/routes/__root.tsx',
      `
export const Route = createRootRoute({
  component: () => (
    <div>
      <Link data-testid="beta.nav">B</Link>
      <Link data-testid="alpha.nav">A</Link>
    </div>
  ),
});
`,
    );
    writeProjectFile(
      root,
      'apps/web/src/routes/clients.tsx',
      `
export const Route = createFileRoute('/clients')({
  staticData: { featureId: 'clients.list', title: '取引先', allowedRoles: ['admin'], seedScenario: 'default' },
  component: () => (
    <div>
      <Button testId="shell.z">Z</Button>
      <Button testId="shell.a">A</Button>
    </div>
  ),
});
`,
    );

    const message = unwrapInvalidArgumentMessage(extractFeatureMap(root)._unsafeUnwrapErr());

    expect(message).toContain('alpha.nav');
    expect(message).toContain('beta.nav');
    expect(message).toContain('shell.a');
    expect(message).toContain('shell.z');
    expect(message.indexOf('alpha.nav')).toBeLessThan(message.indexOf('beta.nav'));
    expect(message.indexOf('shell.a')).toBeLessThan(message.indexOf('shell.z'));
  });

  it('別ルートどうしの非 shell. testId 重複はエラーにしない', () => {
    const root = createTempProject();
    writeProjectFile(
      root,
      'apps/web/src/routes/__root.tsx',
      'export const Route = createRootRoute({ component: () => <Link data-testid="shell.nav">ナビ</Link> });',
    );
    writeProjectFile(
      root,
      'apps/web/src/routes/clients.tsx',
      `
export const Route = createFileRoute('/clients')({
  staticData: { featureId: 'clients.list', title: '取引先', allowedRoles: ['admin'], seedScenario: 'default' },
  component: () => <Button testId="common.submit">保存</Button>,
});
`,
    );
    writeProjectFile(
      root,
      'apps/web/src/routes/invoices.tsx',
      `
export const Route = createFileRoute('/invoices')({
  staticData: { featureId: 'invoices.list', title: '請求書', allowedRoles: ['admin'], seedScenario: 'default' },
  component: () => <Button testId="common.submit">保存</Button>,
});
`,
    );

    const map = extractFeatureMap(root)._unsafeUnwrap();

    expect(map.shell?.ui.map((el) => el.testId)).toEqual(['shell.nav']);
    expect(map.features.map((feature) => feature.id)).toEqual(['clients.list', 'invoices.list']);
  });
});
