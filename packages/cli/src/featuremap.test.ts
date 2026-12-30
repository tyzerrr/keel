import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkFeatureMap, extractFeatureMap } from './featuremap.ts';
import { FeatureMapCheckReportSchema, FeatureMapSchema } from './featuremap.type.ts';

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

const writeApiRoute = (root: string, relativePath: string, routeOptions: string): void => {
  writeProjectFile(
    root,
    relativePath,
    `
const route = createRoute({
  method: 'get',
  path: '/api/items',
  ${routeOptions}
});
app.openapi(route, () => {});
`,
  );
};

const writeSeedRoute = (root: string, fileName: string, seedScenario: string): void => {
  writeProjectFile(
    root,
    join('apps/web/src/routes', fileName),
    `
export const Route = createFileRoute('/${fileName.replace('.tsx', '')}')({
  staticData: {
    featureId: '${fileName.replace('.tsx', '')}.view',
    title: '画面',
    allowedRoles: ['admin'],
    seedScenario: '${seedScenario}',
  },
});
`,
  );
};

const writeFreshFeatureMap = (root: string): void => {
  const map = extractFeatureMap(root)._unsafeUnwrap();
  writeFileSync(join(root, 'featuremap.json'), `${JSON.stringify(map, null, 2)}\n`);
};

describe('extractFeatureMap の diagnostics', () => {
  it('認可も公開宣言も無い API を authMissing に path・method・feature 順で記録する', () => {
    const root = createTempProject();
    writeProjectFile(
      root,
      'apps/api/src/features/invoices/routes.ts',
      `
const listRoute = createRoute({ method: 'get', path: '/api/invoices' });
const deleteRoute = createRoute({ method: 'delete', path: '/api/invoices' });
const getRoute = createRoute({
  method: 'get',
  path: '/api/invoices/{id}',
  middleware: [requireRole(['admin'])],
});
app.openapi(listRoute, () => {});
app.openapi(deleteRoute, () => {});
app.openapi(getRoute, () => {});
`,
    );

    const map = extractFeatureMap(root)._unsafeUnwrap();

    expect(map.diagnostics.authMissing).toEqual([
      {
        method: 'DELETE',
        path: '/api/invoices',
        feature: 'invoices',
        sourceFile: 'apps/api/src/features/invoices/routes.ts',
      },
      {
        method: 'GET',
        path: '/api/invoices',
        feature: 'invoices',
        sourceFile: 'apps/api/src/features/invoices/routes.ts',
      },
    ]);
    expect(map.allApis.map((api) => `${api.method} ${api.path}`)).toEqual([
      'DELETE /api/invoices',
      'GET /api/invoices',
      'GET /api/invoices/{id}',
    ]);
  });

  it.each([
    ["auth: 'public',"],
    ['public: true,'],
    ['middleware: [publicRoute()],'],
    ['middleware: [allowPublic()],'],
  ])('%s で明示的に公開宣言した API は authMissing に含めない', (routeOptions) => {
    const root = createTempProject();
    writeApiRoute(root, 'apps/api/src/features/health/routes.ts', routeOptions);

    const map = extractFeatureMap(root)._unsafeUnwrap();

    expect(map.diagnostics.authMissing).toEqual([]);
    expect(map.allApis).toEqual([
      { method: 'GET', path: '/api/items', roles: [], feature: 'health' },
    ]);
  });

  it.each([["auth: 'private',"], ['public: false,'], ['middleware: [logger()],']])(
    '%s は公開宣言とみなさず authMissing に記録する',
    (routeOptions) => {
      const root = createTempProject();
      writeApiRoute(root, 'apps/api/src/features/items/routes.ts', routeOptions);

      const map = extractFeatureMap(root)._unsafeUnwrap();

      expect(map.diagnostics.authMissing.map((d) => d.sourceFile)).toEqual([
        'apps/api/src/features/items/routes.ts',
      ]);
    },
  );

  it('adapter/presentation/routes 配下の API も対象にし、テスト・型ファイルは除外する', () => {
    const root = createTempProject();
    writeApiRoute(root, 'apps/api/src/adapter/presentation/routes/items.ts', '');
    writeApiRoute(root, 'apps/api/src/adapter/presentation/routes/items.test.ts', '');
    writeApiRoute(root, 'apps/api/src/adapter/presentation/routes/items.type.ts', '');
    writeApiRoute(root, 'apps/api/src/adapter/presentation/routes/items.spec.ts', '');

    const map = extractFeatureMap(root)._unsafeUnwrap();

    expect(map.diagnostics.authMissing).toEqual([
      {
        method: 'GET',
        path: '/api/items',
        feature: 'items',
        sourceFile: 'apps/api/src/adapter/presentation/routes/items.ts',
      },
    ]);
  });

  it('defineSeedScenarios に登録されていない seedScenario を missingSeedScenarios に記録する', () => {
    const root = createTempProject();
    writeProjectFile(
      root,
      'apps/api/src/__qa/seed.ts',
      `
import { defineSeedScenarios } from '@keel/runtime';
export const registry = defineSeedScenarios({
  default: () => seedDefault(),
  'invoice-editable': () => seedEditable(),
});
`,
    );
    writeSeedRoute(root, 'invoices.tsx', 'invoice-editable');
    writeSeedRoute(root, 'bills.tsx', 'bill-overdue');
    writeSeedRoute(root, 'archive.tsx', 'archived');

    const map = extractFeatureMap(root)._unsafeUnwrap();

    expect(map.diagnostics.missingSeedScenarios).toEqual([
      {
        featureId: 'archive.view',
        seedScenario: 'archived',
        sourceFile: 'apps/web/src/routes/archive.tsx',
      },
      {
        featureId: 'bills.view',
        seedScenario: 'bill-overdue',
        sourceFile: 'apps/web/src/routes/bills.tsx',
      },
    ]);
  });

  it.each([
    ["export const SEED_SCENARIOS = ['default', 'empty'] as const;"],
    ['export const SEED_SCENARIOS = { default: seedDefault, empty: seedEmpty };'],
    [
      "import { defineSeedScenarios } from '@keel/runtime';\nexport const SEED_SCENARIOS = defineSeedScenarios({ default: seedDefault, empty: seedEmpty });",
    ],
  ])('SEED_SCENARIOS の登録を読み取る: %s', (source) => {
    const root = createTempProject();
    writeProjectFile(root, 'apps/api/src/__qa/scenarios.ts', source);
    writeSeedRoute(root, 'empty.tsx', 'empty');
    writeSeedRoute(root, 'missing.tsx', 'not-registered');

    const map = extractFeatureMap(root)._unsafeUnwrap();

    expect(map.diagnostics.missingSeedScenarios).toEqual([
      {
        featureId: 'missing.view',
        seedScenario: 'not-registered',
        sourceFile: 'apps/web/src/routes/missing.tsx',
      },
    ]);
  });

  it.each([
    ["const BASE = ['default'];\nexport const SEED_SCENARIOS = [...BASE, 'empty'];"],
    ['export const SEED_SCENARIOS = buildScenarios();'],
    ['export const SEED_SCENARIOS = { default: seedDefault, ...extra };'],
    ['export const SEED_SCENARIOS = { [KEY]: seedDefault };'],
    [
      "import { defineSeedScenarios } from '@keel/runtime';\nexport const SEED_SCENARIOS = defineSeedScenarios({ default: seedDefault, ...extra });",
    ],
    [
      "import { defineSeedScenarios } from '@keel/runtime';\nconst registry = defineSeedScenarios({ default: seedDefault });\nexport const SEED_SCENARIOS = registry.names;",
    ],
    ['export const registry = defineSeedScenarios({ default: seedDefault, ...extra });'],
    ['export const registry = defineSeedScenarios({ [KEY]: seedDefault });'],
    ['export const registry = defineSeedScenarios(dynamicScenarios);'],
  ])(
    '静的に解析できないシードシナリオ登録は黙殺せず InvalidArgument エラーを返す: %s',
    (source) => {
      const root = createTempProject();
      writeProjectFile(root, 'apps/api/src/__qa/scenarios.ts', source);

      const error = extractFeatureMap(root)._unsafeUnwrapErr();

      expect(error).toMatchObject({
        kind: 'InvalidArgument',
        message: expect.stringContaining('apps/api/src/__qa/scenarios.ts'),
      });
    },
  );

  it('SEED_SCENARIOS に変数参照を渡したときのエラーメッセージに直し方を示す', () => {
    const root = createTempProject();
    writeProjectFile(
      root,
      'apps/api/src/__qa/scenarios.ts',
      "import { defineSeedScenarios } from '@keel/runtime';\nconst registry = defineSeedScenarios({ default: seedDefault });\nexport const SEED_SCENARIOS = registry.names;",
    );

    const error = extractFeatureMap(root)._unsafeUnwrapErr();

    expect(error).toMatchObject({
      kind: 'InvalidArgument',
      message: expect.stringContaining('defineSeedScenarios'),
    });
  });

  it('.mts の __qa ファイルに書かれた SEED_SCENARIOS も読み取る', () => {
    const root = createTempProject();
    writeProjectFile(
      root,
      'apps/api/src/__qa/scenarios.mts',
      "export const SEED_SCENARIOS = ['empty'];",
    );
    writeSeedRoute(root, 'missing.tsx', 'not-registered');

    const map = extractFeatureMap(root)._unsafeUnwrap();

    expect(map.diagnostics.missingSeedScenarios).toEqual([
      {
        featureId: 'missing.view',
        seedScenario: 'not-registered',
        sourceFile: 'apps/web/src/routes/missing.tsx',
      },
    ]);
  });

  it('__qa のテストファイルに書かれた登録は無視する', () => {
    const root = createTempProject();
    writeProjectFile(
      root,
      'apps/api/src/__qa/seed.test.ts',
      "export const SEED_SCENARIOS = ['default'];",
    );
    writeSeedRoute(root, 'invoices.tsx', 'anything');

    const map = extractFeatureMap(root)._unsafeUnwrap();

    expect(map.diagnostics.missingSeedScenarios).toEqual([]);
  });

  it('seed シナリオの登録が見つからない場合は missingSeedScenarios を空にする', () => {
    const root = createTempProject();
    writeSeedRoute(root, 'invoices.tsx', 'anything');

    const map = extractFeatureMap(root)._unsafeUnwrap();

    expect(map.diagnostics).toEqual({ authMissing: [], missingSeedScenarios: [], unmapped: [] });
  });

  it('静的に解析できないルートは中断せず unmapped に sourceFile 順で記録する', () => {
    const root = createTempProject();
    writeProjectFile(
      root,
      'apps/web/src/routes/b-meta.tsx',
      `
const ROUTE_META = { featureId: 'b.view', title: 'B', allowedRoles: ['admin'], seedScenario: 'default' };
export const Route = createFileRoute('/b')({ staticData: ROUTE_META });
`,
    );
    writeProjectFile(
      root,
      'apps/web/src/routes/a-roles.tsx',
      `
export const Route = createFileRoute('/a')({
  staticData: { featureId: 'a.view', title: 'A', allowedRoles: ADMIN_ONLY, seedScenario: 'default' },
});
`,
    );
    writeProjectFile(
      root,
      'apps/web/src/routes/c-id.tsx',
      `
export const Route = createFileRoute('/c')({
  staticData: { featureId: newId(), title: 'C', allowedRoles: ['admin'], seedScenario: 'default' },
});
`,
    );
    writeProjectFile(
      root,
      'apps/web/src/routes/d-path.tsx',
      `
export const Route = createFileRoute(PATH)({
  staticData: { featureId: 'd.view', title: 'D', allowedRoles: ['admin'], seedScenario: 'default' },
});
`,
    );
    writeProjectFile(root, 'apps/web/src/routes/e-none.tsx', 'export const Route = route();');
    writeProjectFile(
      root,
      'apps/web/src/routes/f-missing.tsx',
      "export const Route = createFileRoute('/f')({ component: () => null });",
    );
    writeSeedRoute(root, 'ok.tsx', 'default');

    const map = extractFeatureMap(root)._unsafeUnwrap();

    expect(map.diagnostics.unmapped.map((d) => d.sourceFile)).toEqual([
      'apps/web/src/routes/a-roles.tsx',
      'apps/web/src/routes/b-meta.tsx',
      'apps/web/src/routes/c-id.tsx',
      'apps/web/src/routes/d-path.tsx',
      'apps/web/src/routes/e-none.tsx',
      'apps/web/src/routes/f-missing.tsx',
    ]);
    expect(map.diagnostics.unmapped.every((d) => d.reason.length > 0)).toBe(true);
    expect(map.diagnostics.unmapped[1]?.reason).toContain('staticData');
    expect(map.features.map((feature) => feature.id)).toEqual(['ok.view']);
  });

  it('staticData のスプレッド・計算キー・名前空間経由の createFileRoute も unmapped に記録する', () => {
    const root = createTempProject();
    writeProjectFile(
      root,
      'apps/web/src/routes/a-spread.tsx',
      `
export const Route = createFileRoute('/a')({
  staticData: { ...BASE, featureId: 'a.view', title: 'A', allowedRoles: ['admin'], seedScenario: 'default' },
});
`,
    );
    writeProjectFile(
      root,
      'apps/web/src/routes/b-override.tsx',
      `
export const Route = createFileRoute('/b')({
  staticData: { featureId: 'b.view', title: 'B', allowedRoles: ['admin'], seedScenario: 'default' },
  ...override,
});
`,
    );
    writeProjectFile(
      root,
      'apps/web/src/routes/c-ns.tsx',
      `
import * as Router from '@tanstack/react-router';
export const Route = Router.createFileRoute('/c')({
  staticData: { featureId: 'c.view', title: 'C', allowedRoles: ['admin'], seedScenario: 'default' },
});
`,
    );

    const map = extractFeatureMap(root)._unsafeUnwrap();

    expect(map.diagnostics.unmapped.map((d) => d.sourceFile)).toEqual([
      'apps/web/src/routes/a-spread.tsx',
      'apps/web/src/routes/b-override.tsx',
      'apps/web/src/routes/c-ns.tsx',
    ]);
    expect(map.features).toEqual([]);
  });

  it('対になる通常ルートがない lazy ルートは unmapped ではなく InvalidArgument エラーを返す', () => {
    const root = createTempProject();
    writeProjectFile(
      root,
      'apps/web/src/routes/invoices.lazy.tsx',
      "export const Route = createLazyFileRoute('/invoices')({ component: () => null });",
    );

    expect(extractFeatureMap(root)._unsafeUnwrapErr()).toMatchObject({
      kind: 'InvalidArgument',
      message: expect.stringContaining('apps/web/src/routes/invoices.lazy.tsx'),
    });
  });

  it('動的な testId は unmapped ではなく InvalidArgument エラーを返す', () => {
    const root = createTempProject();
    writeProjectFile(
      root,
      'apps/web/src/routes/invoices.tsx',
      `
export const Route = createFileRoute('/invoices')({
  staticData: { featureId: 'invoice.list', title: '一覧', allowedRoles: ['admin'], seedScenario: 'default' },
  component: () => <Button testId={id}>保存</Button>,
});
`,
    );

    expect(extractFeatureMap(root)._unsafeUnwrapErr().kind).toBe('InvalidArgument');
  });

  it('keel.config.json の qa 設定を受け入れる', () => {
    const root = createTempProject();
    writeFileSync(
      join(root, 'keel.config.json'),
      JSON.stringify({
        roles: ['admin'],
        qa: { backend: 'docker', apiPort: 18080, webPort: 14173 },
      }),
    );

    expect(extractFeatureMap(root)._unsafeUnwrap().roles).toEqual(['admin']);
  });

  it.each([
    [{ qa: { backend: 'podman' } }],
    [{ qa: { apiPort: 0 } }],
    [{ qa: { webPort: 70000 } }],
    [{ qa: { unknown: true } }],
  ])('keel.config.json の不正な qa 設定 %j は InvalidArgument エラーを返す', (config) => {
    const root = createTempProject();
    writeFileSync(join(root, 'keel.config.json'), JSON.stringify(config));

    expect(extractFeatureMap(root)._unsafeUnwrapErr().kind).toBe('InvalidArgument');
  });
});

describe('checkFeatureMap', () => {
  const createCleanProject = (): string => {
    const root = createTempProject();
    writeSeedRoute(root, 'invoices.tsx', 'default');
    writeApi(root, 'invoices', "['admin']");
    return root;
  };

  it('featuremap.json が最新の抽出結果と一致し診断が空なら ok を返す', () => {
    const root = createCleanProject();
    writeFreshFeatureMap(root);

    const report = checkFeatureMap(root)._unsafeUnwrap();

    expect(FeatureMapCheckReportSchema.safeParse(report).success).toBe(true);
    expect(report).toEqual({
      command: 'featuremap',
      ok: true,
      exitCode: 0,
      category: 'ok',
      drifted: false,
      diagnostics: { authMissing: [], missingSeedScenarios: [], unmapped: [] },
      reasons: [],
    });
  });

  it('キー順や整形が異なるだけの featuremap.json はドリフトとみなさない', () => {
    const root = createCleanProject();
    const map = extractFeatureMap(root)._unsafeUnwrap();
    const reordered = {
      diagnostics: map.diagnostics,
      allApis: map.allApis,
      features: map.features,
      shell: map.shell,
      roles: map.roles,
      schemaVersion: map.schemaVersion,
    };
    writeFileSync(join(root, 'featuremap.json'), JSON.stringify(reordered));

    expect(checkFeatureMap(root)._unsafeUnwrap()).toMatchObject({ ok: true, drifted: false });
  });

  it('calls のない古い featuremap.json は、ドリフトとして再生成を案内する', () => {
    const root = createCleanProject();
    const map = extractFeatureMap(root)._unsafeUnwrap();
    const withoutCalls = JSON.stringify(map, (key, value: unknown) =>
      key === 'calls' ? undefined : value,
    );
    writeFileSync(join(root, 'featuremap.json'), withoutCalls);

    expect(checkFeatureMap(root)._unsafeUnwrap()).toMatchObject({
      ok: false,
      drifted: true,
      reasons: ['featuremap_drifted'],
    });
  });

  it('featuremap.json が無い場合は check_failed を返す', () => {
    const root = createCleanProject();

    expect(checkFeatureMap(root)._unsafeUnwrap()).toMatchObject({
      ok: false,
      exitCode: 1,
      category: 'check_failed',
      drifted: true,
      reasons: ['featuremap_missing'],
    });
  });

  it('featuremap.json が壊れた JSON の場合は check_failed を返す', () => {
    const root = createCleanProject();
    writeFileSync(join(root, 'featuremap.json'), '{broken');

    expect(checkFeatureMap(root)._unsafeUnwrap()).toMatchObject({
      ok: false,
      category: 'check_failed',
      reasons: ['featuremap_invalid_json'],
    });
  });

  it('featuremap.json が FeatureMap スキーマに違反する場合は check_failed を返す', () => {
    const root = createCleanProject();
    writeFileSync(join(root, 'featuremap.json'), JSON.stringify({ schemaVersion: 2 }));

    expect(checkFeatureMap(root)._unsafeUnwrap()).toMatchObject({
      ok: false,
      category: 'check_failed',
      drifted: true,
      reasons: ['featuremap_schema_invalid'],
      remediation: expect.stringContaining('keel featuremap --out featuremap.json'),
    });
  });

  it('shell が欠落した旧形式の featuremap.json は featuremap_schema_invalid で失敗し再生成コマンドを案内する', () => {
    const root = createCleanProject();
    const map = extractFeatureMap(root)._unsafeUnwrap();
    const withoutShell = {
      schemaVersion: map.schemaVersion,
      roles: map.roles,
      features: map.features,
      allApis: map.allApis,
      diagnostics: map.diagnostics,
    };
    writeFileSync(join(root, 'featuremap.json'), JSON.stringify(withoutShell));

    expect(checkFeatureMap(root)._unsafeUnwrap()).toMatchObject({
      ok: false,
      exitCode: 1,
      category: 'check_failed',
      drifted: true,
      reasons: ['featuremap_schema_invalid'],
      remediation: expect.stringContaining('keel featuremap --out featuremap.json'),
    });
  });

  it('__root.tsx の testId が変化した場合は featuremap_drifted と再生成コマンドを返す', () => {
    const root = createCleanProject();
    writeProjectFile(
      root,
      'apps/web/src/routes/__root.tsx',
      'export const Route = createRootRoute({ component: () => <Link data-testid="shell.nav-home">ホーム</Link> });',
    );
    writeFreshFeatureMap(root);
    writeProjectFile(
      root,
      'apps/web/src/routes/__root.tsx',
      'export const Route = createRootRoute({ component: () => <Link data-testid="shell.nav-clients">取引先</Link> });',
    );

    expect(checkFeatureMap(root)._unsafeUnwrap()).toMatchObject({
      ok: false,
      exitCode: 1,
      category: 'check_failed',
      drifted: true,
      reasons: ['featuremap_drifted'],
      remediation: expect.stringContaining('keel featuremap --out featuremap.json'),
    });
  });

  it('手で編集された featuremap.json はドリフトとして check_failed を返す', () => {
    const root = createCleanProject();
    writeFreshFeatureMap(root);
    const path = join(root, 'featuremap.json');
    writeFileSync(path, readFileSync(path, 'utf8').replace('画面', '手書きの画面名'));

    expect(checkFeatureMap(root)._unsafeUnwrap()).toMatchObject({
      ok: false,
      exitCode: 1,
      category: 'check_failed',
      drifted: true,
      reasons: ['featuremap_drifted'],
    });
  });

  it('未知のキーが追加された featuremap.json もドリフトとして扱う', () => {
    const root = createCleanProject();
    const map = extractFeatureMap(root)._unsafeUnwrap();
    writeFileSync(join(root, 'featuremap.json'), JSON.stringify({ ...map, note: 'hand-edited' }));

    expect(checkFeatureMap(root)._unsafeUnwrap()).toMatchObject({
      ok: false,
      drifted: true,
      reasons: ['featuremap_drifted'],
    });
  });

  it('authMissing が残っている場合は featuremap.json が最新でも check_failed を返す', () => {
    const root = createCleanProject();
    writeApiRoute(root, 'apps/api/src/features/items/routes.ts', '');
    writeFreshFeatureMap(root);

    const report = checkFeatureMap(root)._unsafeUnwrap();

    expect(report).toMatchObject({
      ok: false,
      exitCode: 1,
      category: 'check_failed',
      drifted: false,
      reasons: ['auth_missing'],
    });
    expect(report.diagnostics.authMissing).toHaveLength(1);
  });

  it('missingSeedScenarios が残っている場合は check_failed を返す', () => {
    const root = createCleanProject();
    writeProjectFile(root, 'apps/api/src/__qa/seed.ts', "export const SEED_SCENARIOS = ['empty'];");
    writeFreshFeatureMap(root);

    expect(checkFeatureMap(root)._unsafeUnwrap()).toMatchObject({
      ok: false,
      category: 'check_failed',
      drifted: false,
      reasons: ['missing_seed_scenarios'],
    });
  });

  it.each([
    ["const BASE = ['default'];\nexport const SEED_SCENARIOS = [...BASE, 'empty'];"],
    ['export const SEED_SCENARIOS = buildScenarios();'],
    ['export const registry = defineSeedScenarios({ default: seedDefault, ...extra });'],
  ])(
    '静的に解析できないシードシナリオ登録は checkFeatureMap でも fail-closed で InvalidArgument を返す: %s',
    (source) => {
      const root = createCleanProject();
      writeProjectFile(root, 'apps/api/src/__qa/seed.ts', source);

      const error = checkFeatureMap(root)._unsafeUnwrapErr();

      expect(error).toMatchObject({
        kind: 'InvalidArgument',
        message: expect.stringContaining('apps/api/src/__qa/seed.ts'),
      });
    },
  );

  it('unmapped が残っている場合は check_failed を返す', () => {
    const root = createCleanProject();
    writeProjectFile(
      root,
      'apps/web/src/routes/meta.tsx',
      "export const Route = createFileRoute('/meta')({ staticData: ROUTE_META });",
    );
    writeFreshFeatureMap(root);

    expect(checkFeatureMap(root)._unsafeUnwrap()).toMatchObject({
      ok: false,
      category: 'check_failed',
      drifted: false,
      reasons: ['unmapped_routes'],
    });
  });

  it('ドリフトと複数の診断が同時にある場合はすべての理由を決定的な順序で返す', () => {
    const root = createCleanProject();
    writeApiRoute(root, 'apps/api/src/features/items/routes.ts', '');
    writeProjectFile(
      root,
      'apps/web/src/routes/meta.tsx',
      "export const Route = createFileRoute('/meta')({ staticData: ROUTE_META });",
    );

    expect(checkFeatureMap(root)._unsafeUnwrap().reasons).toEqual([
      'featuremap_missing',
      'auth_missing',
      'unmapped_routes',
    ]);
  });

  it('抽出自体が失敗する場合は InvalidArgument エラーを返す', () => {
    const root = createCleanProject();
    writeFileSync(join(root, 'keel.config.json'), '{invalid');

    expect(checkFeatureMap(root)._unsafeUnwrapErr().kind).toBe('InvalidArgument');
  });
});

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
