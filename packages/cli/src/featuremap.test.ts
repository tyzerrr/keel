import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { extractFeatureMap } from './featuremap.js';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('keel featuremap AST extractor', () => {
  it('extracts route staticData, imported UI testIds, and Hono OpenAPI endpoints', () => {
    const root = mkdtempSync(join(tmpdir(), 'keel-fm-'));
    tempDirs.push(root);

    mkdirSync(join(root, 'apps/web/src/routes'), { recursive: true });
    mkdirSync(join(root, 'apps/web/src/features/invoice'), { recursive: true });
    mkdirSync(join(root, 'apps/api/src/features/invoice'), { recursive: true });

    writeFileSync(
      join(root, 'apps/web/src/features/invoice/InvoiceForm.tsx'),
      `
import { Button, TextField } from '@keel/ui';
export function InvoiceForm() {
  return (
    <div>
      <TextField testId="invoice.edit.title-input" label="件名" />
      <Button testId="invoice.edit.save-btn">保存</Button>
    </div>
  );
}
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
});
app.openapi(updateInvoiceRoute, requireRole(['admin', 'accounting']), () => {});
`,
    );

    const result = extractFeatureMap(root);
    expect(result.features).toHaveLength(1);
    const entry = result.features[0];
    expect(entry).toBeDefined();
    expect(entry?.id).toBe('invoice.edit');
    expect(entry?.allowedRoles).toEqual(['admin', 'accounting']);
    expect(entry?.deniedRoles).toEqual(['viewer']);
    expect(entry?.ui).toEqual([
      { testId: 'invoice.edit.save-btn', kind: 'Button', label: '保存' },
      { testId: 'invoice.edit.title-input', kind: 'TextField', label: '件名' },
    ]);
    expect(entry?.apis).toEqual([
      {
        method: 'PATCH',
        path: '/api/invoices/{id}',
        roles: ['admin', 'accounting'],
        feature: 'invoice',
      },
    ]);
  });
});
