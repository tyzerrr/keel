import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { newTsProject } from './featuremap-ast.js';
import { extractRouteEntries } from './featuremap-routes.js';
import { ExtractedRouteEntrySchema } from './featuremap.type.js';

const tempDirs: string[] = [];

const createTempProject = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'keel-fm-routes-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('extractRouteEntries', () => {
  it('createFileRoute の staticData と到達可能なコンポーネントの testId を抽出する', () => {
    const cwd = createTempProject();
    mkdirSync(join(cwd, 'apps/web/src/routes'), { recursive: true });
    mkdirSync(join(cwd, 'apps/web/src/features/invoice'), { recursive: true });

    writeFileSync(
      join(cwd, 'apps/web/src/features/invoice/InvoiceForm.tsx'),
      `
import { Button, TextField } from '@keel/ui';
export const InvoiceForm = () => (
  <div>
    <TextField testId="invoice.edit.title" label="件名" />
    <Button testId="invoice.edit.save">保存</Button>
    <div data-testid="invoice.edit.note">{"long".repeat(20)}</div>
  </div>
);
`,
    );

    writeFileSync(
      join(cwd, 'apps/web/src/routes/__root.tsx'),
      `
export const Route = createFileRoute('/__root')({
  staticData: {
    featureId: 'root',
    title: 'ルート',
    allowedRoles: ['admin'],
    seedScenario: 'root',
  },
});
`,
    );

    writeFileSync(
      join(cwd, 'apps/web/src/routes/invoices.$id.edit.tsx'),
      `
import { InvoiceForm } from '@/features/invoice/InvoiceForm';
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

    const project = newTsProject();
    const entries = extractRouteEntries(project, cwd);

    expect(entries).toHaveLength(1);
    const entry = entries[0];
    expect(entry).toBeDefined();
    expect(ExtractedRouteEntrySchema.safeParse(entry).success).toBe(true);
    expect(entry).toEqual({
      id: 'invoice.edit',
      title: '請求書編集',
      route: '/invoices/$id/edit',
      allowedRoles: ['admin', 'accounting'],
      seedScenario: 'invoice-editable',
      sourceFile: 'apps/web/src/routes/invoices.$id.edit.tsx',
      ui: [
        { testId: 'invoice.edit.note', kind: 'div' },
        { testId: 'invoice.edit.save', kind: 'Button', label: '保存' },
        { testId: 'invoice.edit.title', kind: 'TextField', label: '件名' },
      ],
    });
  });

  it('循環インポートを含むコンポーネント群でも無限ループせずに testId を収集する', () => {
    const cwd = createTempProject();
    mkdirSync(join(cwd, 'apps/web/src/routes'), { recursive: true });
    mkdirSync(join(cwd, 'apps/web/src/components'), { recursive: true });

    writeFileSync(
      join(cwd, 'apps/web/src/components/A.tsx'),
      `
import { B } from './B.js';
export const A = () => <div testId="cycle.a"><B /></div>;
`,
    );
    writeFileSync(
      join(cwd, 'apps/web/src/components/B.tsx'),
      `
import { A } from './A.js';
export const B = () => <span testId="cycle.b">{String(Boolean(A))}</span>;
`,
    );
    writeFileSync(
      join(cwd, 'apps/web/src/routes/cycle.tsx'),
      `
import { A } from '../components/A.js';
export const Route = createFileRoute('/cycle')({
  staticData: {
    featureId: 'cycle.view',
    title: '循環確認',
    allowedRoles: ['admin'],
    seedScenario: 'default',
  },
  component: A,
});
`,
    );

    const project = newTsProject();
    const entries = extractRouteEntries(project, cwd);

    expect(entries).toHaveLength(1);
    expect(entries[0]?.ui.map((el) => el.testId)).toEqual(['cycle.a', 'cycle.b']);
  });

  it('apps/web/src が存在しない場合は空配列を返す', () => {
    const cwd = createTempProject();
    const project = newTsProject();

    expect(extractRouteEntries(project, cwd)).toEqual([]);
  });
});
