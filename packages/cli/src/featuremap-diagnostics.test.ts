import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { extractFeatureMap } from './featuremap.ts';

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
