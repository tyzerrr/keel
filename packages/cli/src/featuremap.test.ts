import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { extractFeatureMap } from './featuremap.js';
import { FeatureMapSchema } from './featuremap.type.js';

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
      message: expect.stringContaining("未定義のロール 'owner' が requireRole に指定されています"),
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
});
