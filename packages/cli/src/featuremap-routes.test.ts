import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import { ExtractedRouteEntrySchema } from './featuremap.type.ts';
import { newTsProject } from './featuremap-ast.ts';
import {
  extractRouteEntries,
  extractRoutesWithDiagnostics,
  validateInFile,
} from './featuremap-routes.ts';

const tempDirs: string[] = [];

const createTempProject = (files: Readonly<Record<string, string>>): string => {
  const dir = mkdtempSync(join(tmpdir(), 'keel-fm-routes-'));
  tempDirs.push(dir);
  mkdirSync(join(dir, 'apps/web/src/routes'), { recursive: true });
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
};

const routeSource = (importLines: string, featureId: string, component: string): string => `
${importLines}
export const Route = createFileRoute('/${featureId}')({
  staticData: {
    featureId: '${featureId}',
    title: '画面',
    allowedRoles: ['admin'],
    seedScenario: 'default',
  },
  component: ${component},
});
`;

const extractOk = (cwd: string) => extractRouteEntries(newTsProject(), cwd)._unsafeUnwrap();

const extractErr = (cwd: string) => extractRouteEntries(newTsProject(), cwd)._unsafeUnwrapErr();

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('validateInFile', () => {
  it('ブランドつきのスキーマなら、結果がそのブランドの型になる', () => {
    const schema = z.string().brand<'ScreenName'>();
    const value = validateInFile(schema, '請求書', 'routes/a.tsx')._unsafeUnwrap();

    expectTypeOf(value).not.toBeAny();
    expectTypeOf(value).toEqualTypeOf<string & z.BRAND<'ScreenName'>>();
    expectTypeOf(value).not.toExtend<string & z.BRAND<'FieldName'>>();
    expect(value).toBe('請求書');
  });

  it('transform のスキーマなら、結果が変換した後の型になる', () => {
    const schema = z.string().transform((text) => text.length);
    const value = validateInFile(schema, 'keel', 'routes/a.tsx')._unsafeUnwrap();

    expectTypeOf(value).not.toBeAny();
    expectTypeOf(value).toEqualTypeOf<number>();
    expect(value).toBe(4);
  });

  it('検証に失敗したら、違反の文言の前にファイルのパスを付けて返す', () => {
    const schema = z.string().min(1, '入力してください');

    expect(validateInFile(schema, '', 'routes/a.tsx')._unsafeUnwrapErr()).toMatchObject({
      kind: 'InvalidArgument',
      message: 'routes/a.tsx: 入力してください',
    });
  });
});

describe('extractRouteEntries', () => {
  it('createFileRoute の staticData と到達可能なコンポーネントの testId を抽出する', () => {
    const cwd = createTempProject({
      'apps/web/src/features/invoice/InvoiceForm.tsx': `
import { Button, TextField } from '@keel/ui';
export const InvoiceForm = () => (
  <div>
    <TextField testId="invoice.edit.title" label="件名" />
    <Button testId="invoice.edit.save">保存</Button>
    <div data-testid="invoice.edit.note">{"long".repeat(20)}</div>
  </div>
);
`,
      'apps/web/src/routes/__root.tsx': `
export const Route = createRootRoute({});
`,
      'apps/web/src/routes/invoices.$id.edit.tsx': `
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
    });

    const entries = extractOk(cwd);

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
      calls: [],
    });
  });

  it('循環インポートを含むコンポーネント群でも無限ループせずに testId を収集する', () => {
    const cwd = createTempProject({
      'apps/web/src/components/A.tsx': `
import { B } from './B.js';
export const A = () => <div testId="cycle.a"><B /></div>;
`,
      'apps/web/src/components/B.tsx': `
import { A } from './A.js';
export const B = () => <span testId="cycle.b">{String(Boolean(A))}</span>;
`,
      'apps/web/src/routes/cycle.tsx': routeSource(
        "import { A } from '../components/A.js';",
        'cycle.view',
        'A',
      ),
    });

    expect(extractOk(cwd)[0]?.ui.map((el) => el.testId)).toEqual(['cycle.a', 'cycle.b']);
  });

  it('apps/web/src が存在しない場合は空配列を返す', () => {
    const dir = mkdtempSync(join(tmpdir(), 'keel-fm-routes-'));
    tempDirs.push(dir);

    expect(extractOk(dir)).toEqual([]);
  });

  it('バレルファイルの再 export を辿って testId を収集する', () => {
    const cwd = createTempProject({
      'apps/web/src/features/invoice/InvoiceForm.tsx': `
export const InvoiceForm = () => <form testId="invoice.form" />;
`,
      'apps/web/src/features/invoice/InvoiceList.tsx': `
export const InvoiceList = () => <ul testId="invoice.list" />;
`,
      'apps/web/src/features/invoice/index.ts': `
export { InvoiceForm } from './InvoiceForm.js';
export * from './InvoiceList.js';
`,
      'apps/web/src/routes/invoices.tsx': routeSource(
        "import { InvoiceForm, InvoiceList } from '@/features/invoice';",
        'invoice.list',
        'InvoiceForm',
      ),
    });

    expect(extractOk(cwd)[0]?.ui.map((el) => el.testId)).toEqual(['invoice.form', 'invoice.list']);
  });

  it('拡張子付きの @/ import を解決し、import type の参照先は含めない', () => {
    const cwd = createTempProject({
      'apps/web/src/features/invoice/InvoiceForm.tsx': `
export const InvoiceForm = () => <form testId="invoice.form" />;
`,
      'apps/web/src/features/invoice/Unused.tsx': `
export type UnusedProps = { readonly id: string };
export const Unused = () => <div testId="invoice.unused" />;
`,
      'apps/web/src/routes/invoices.tsx': routeSource(
        [
          "import { InvoiceForm } from '@/features/invoice/InvoiceForm.js';",
          "import type { UnusedProps } from '@/features/invoice/Unused.js';",
        ].join('\n'),
        'invoice.list',
        'InvoiceForm',
      ),
    });

    expect(extractOk(cwd)[0]?.ui.map((el) => el.testId)).toEqual(['invoice.form']);
  });

  it('ルートでないファイル（テスト・- 接頭辞・対になる lazy ルート）は対象外にする', () => {
    const cwd = createTempProject({
      'apps/web/src/routes/invoices.tsx': routeSource('', 'invoice.list', 'undefined'),
      'apps/web/src/routes/invoices.lazy.tsx': `
export const Route = createLazyFileRoute('/invoices')({ component: () => null });
`,
      'apps/web/src/routes/invoices.test.tsx': `
export const sample = 1;
`,
      'apps/web/src/routes/-components/Header.tsx': `
export const Header = () => <header testId="header" />;
`,
    });

    expect(extractOk(cwd).map((entry) => entry.id)).toEqual(['invoice.list']);
  });

  it('.ts 拡張子の __root ルートは対象外にして他のルートを抽出する', () => {
    const cwd = createTempProject({
      'apps/web/src/routes/__root.ts': `
export const Route = createRootRoute({});
`,
      'apps/web/src/routes/invoices.tsx': routeSource('', 'invoice.list', 'undefined'),
    });

    expect(extractOk(cwd).map((entry) => entry.id)).toEqual(['invoice.list']);
  });

  it('対になる lazy ルートのコンポーネントから到達できる testId も抽出する', () => {
    const cwd = createTempProject({
      'apps/web/src/routes/invoices.tsx': `
export const Route = createFileRoute('/invoices')({
  staticData: {
    featureId: 'invoice.list',
    title: '請求書一覧',
    allowedRoles: ['admin'],
    seedScenario: 'default',
  },
});
`,
      'apps/web/src/routes/invoices.lazy.tsx': `
import { Button } from '@keel/ui';
export const Route = createLazyFileRoute('/invoices')({
  component: () => <Button testId="invoice.list.create">新規</Button>,
});
`,
    });

    expect(extractOk(cwd)[0]?.ui).toEqual([
      { testId: 'invoice.list.create', kind: 'Button', label: '新規' },
    ]);
  });

  it('対になる通常ルートがない lazy ルートは InvalidArgument エラーを返す', () => {
    const cwd = createTempProject({
      'apps/web/src/routes/invoices.lazy.tsx': `
export const Route = createLazyFileRoute('/invoices')({ component: () => null });
`,
    });

    const error = extractErr(cwd);

    expect(error.kind).toBe('InvalidArgument');
    expect(error.message).toContain('apps/web/src/routes/invoices.lazy.tsx');
  });

  it('staticData が欠落したルートはファイルパス付きの InvalidArgument エラーを返す', () => {
    const cwd = createTempProject({
      'apps/web/src/routes/invoices.tsx': `
export const Route = createFileRoute('/invoices')({ component: () => null });
`,
    });

    const error = extractErr(cwd);

    expect(error.kind).toBe('InvalidArgument');
    expect(error.message).toContain('apps/web/src/routes/invoices.tsx');
  });

  it('staticData が変数参照のルートは InvalidArgument エラーを返す', () => {
    const cwd = createTempProject({
      'apps/web/src/routes/invoices.tsx': `
const ROUTE_META = { featureId: 'invoice.list', title: '一覧', allowedRoles: ['admin'], seedScenario: 'default' };
export const Route = createFileRoute('/invoices')({ staticData: ROUTE_META });
`,
    });

    const error = extractErr(cwd);

    expect(error.kind).toBe('InvalidArgument');
    expect(error.message).toContain('apps/web/src/routes/invoices.tsx');
  });

  it('createFileRoute を含まないルートファイル（別名 import 等）は InvalidArgument エラーを返す', () => {
    const cwd = createTempProject({
      'apps/web/src/routes/invoices.tsx': `
import { createFileRoute as route } from '@tanstack/react-router';
export const Route = route('/invoices')({
  staticData: { featureId: 'invoice.list', title: '一覧', allowedRoles: ['admin'], seedScenario: 'default' },
});
`,
    });

    const error = extractErr(cwd);

    expect(error.kind).toBe('InvalidArgument');
    expect(error.message).toContain('apps/web/src/routes/invoices.tsx');
  });

  it('allowedRoles が空・空文字を含む場合は例外ではなく InvalidArgument エラーを返す', () => {
    const emptyRoles = createTempProject({
      'apps/web/src/routes/invoices.tsx': `
export const Route = createFileRoute('/invoices')({
  staticData: { featureId: 'invoice.list', title: '一覧', allowedRoles: [], seedScenario: 'default' },
});
`,
    });
    const blankRole = createTempProject({
      'apps/web/src/routes/invoices.tsx': `
export const Route = createFileRoute('/invoices')({
  staticData: { featureId: 'invoice.list', title: '一覧', allowedRoles: [''], seedScenario: 'default' },
});
`,
    });

    expect(extractErr(emptyRoles).kind).toBe('InvalidArgument');
    expect(extractErr(blankRole).kind).toBe('InvalidArgument');
    expect(extractErr(blankRole).message).toContain('apps/web/src/routes/invoices.tsx');
  });

  it('動的な testId は InvalidArgument エラーを返す', () => {
    const cwd = createTempProject({
      'apps/web/src/components/Dynamic.tsx': `
const dynamicId = 'invoice.' + String(1);
export const Dynamic = () => <div testId={dynamicId} />;
`,
      'apps/web/src/routes/invoices.tsx': routeSource(
        "import { Dynamic } from '../components/Dynamic.js';",
        'invoice.list',
        'Dynamic',
      ),
    });

    const error = extractErr(cwd);

    expect(error.kind).toBe('InvalidArgument');
    expect(error.message).toContain('apps/web/src/components/Dynamic.tsx');
  });

  it('@keel/ui 以外の要素でも props 経由の動的な data-testid は InvalidArgument エラーを返す', () => {
    const cwd = createTempProject({
      'apps/web/src/components/Card.tsx': `
export const Card = ({ testId }: { readonly testId: string }) => <section data-testid={testId} />;
`,
      'apps/web/src/routes/invoices.tsx': routeSource(
        "import { Card } from '../components/Card.js';",
        'invoice.list',
        'Card',
      ),
    });

    const error = extractErr(cwd);

    expect(error.kind).toBe('InvalidArgument');
    expect(error.message).toContain('apps/web/src/components/Card.tsx');
    expect(error.message).toContain('<section>');
  });

  it('import の記述順やロケールに依存せず同一の出力を返す', () => {
    const components = {
      'apps/web/src/components/First.tsx': `
export const First = () => <button testId="shared.action">先</button>;
`,
      'apps/web/src/components/Second.tsx': `
export const Second = () => (
  <div>
    <button testId="shared.action">後</button>
    <span testId="shared.a" />
    <span testId="shared.B" />
  </div>
);
`,
    };
    const forward = createTempProject({
      ...components,
      'apps/web/src/routes/page.tsx': routeSource(
        "import { First } from '../components/First.js';\nimport { Second } from '../components/Second.js';",
        'page.view',
        'First',
      ),
    });
    const backward = createTempProject({
      ...components,
      'apps/web/src/routes/page.tsx': routeSource(
        "import { Second } from '../components/Second.js';\nimport { First } from '../components/First.js';",
        'page.view',
        'First',
      ),
    });

    const forwardUi = extractOk(forward)[0]?.ui;

    expect(extractOk(backward)[0]?.ui).toEqual(forwardUi);
    expect(forwardUi?.map((el) => el.testId)).toEqual(['shared.B', 'shared.a', 'shared.action']);
  });

  it('スプレッド属性の後ろにある静的 testId は許可し、testId の後ろにあるスプレッド属性は InvalidArgument エラーを返す', () => {
    const validCwd = createTempProject({
      'apps/web/src/components/ValidButton.tsx': `
export const ValidButton = (props: Record<string, unknown>) => (
  <Button {...props} testId="invoice.save">保存</Button>
);
`,
      'apps/web/src/routes/invoices.tsx': routeSource(
        "import { ValidButton } from '../components/ValidButton.tsx';",
        'invoice.list',
        'ValidButton',
      ),
    });
    const overwrittenCwd = createTempProject({
      'apps/web/src/components/OverwrittenButton.tsx': `
export const OverwrittenButton = (props: Record<string, unknown>) => (
  <Button testId="invoice.save" {...props}>保存</Button>
);
`,
      'apps/web/src/routes/invoices.tsx': routeSource(
        "import { OverwrittenButton } from '../components/OverwrittenButton.tsx';",
        'invoice.list',
        'OverwrittenButton',
      ),
    });

    expect(extractOk(validCwd)[0]?.ui).toEqual([
      { testId: 'invoice.save', kind: 'Button', label: '保存' },
    ]);
    const error = extractErr(overwrittenCwd);
    expect(error.kind).toBe('InvalidArgument');
    expect(error.message).toContain('apps/web/src/components/OverwrittenButton.tsx');
  });

  it('同一要素に重複した testId があり後勝ち側が動的な場合は InvalidArgument エラーを返す', () => {
    const cwd = createTempProject({
      'apps/web/src/components/DupButton.tsx': `
export const DupButton = ({ id }: { readonly id: string }) => (
  <Button testId="invoice.save" testId={id}>保存</Button>
);
`,
      'apps/web/src/routes/invoices.tsx': routeSource(
        "import { DupButton } from '../components/DupButton.tsx';",
        'invoice.list',
        'DupButton',
      ),
    });

    const error = extractErr(cwd);

    expect(error.kind).toBe('InvalidArgument');
    expect(error.message).toContain('apps/web/src/components/DupButton.tsx');
  });

  it('解決できないローカル TS/TSX モジュールの import は黙殺せず InvalidArgument エラーを返す', () => {
    const cwd = createTempProject({
      'apps/web/src/routes/invoices.tsx': routeSource(
        "import { MissingPage } from '../features/missing/Page.tsx';",
        'invoice.list',
        'MissingPage',
      ),
    });

    const error = extractErr(cwd);

    expect(error.kind).toBe('InvalidArgument');
    expect(error.message).toContain('../features/missing/Page.tsx');
  });

  it('ローカルの CSS や JSON の import と .mts モジュールの import は正当に扱う', () => {
    const cwd = createTempProject({
      'apps/web/src/features/invoice/helper.mts': `
export const labelText = '保存';
`,
      'apps/web/src/features/invoice/Page.tsx': `
import './styles.css';
import data from './data.json';
import { labelText } from './helper.mts';
export const Page = () => <Button testId="invoice.save">{labelText}{String(Boolean(data))}</Button>;
`,
      'apps/web/src/routes/invoices.tsx': routeSource(
        "import { Page } from '../features/invoice/Page.tsx';",
        'invoice.list',
        'Page',
      ),
    });

    expect(extractOk(cwd)[0]?.ui.map((el) => el.testId)).toEqual(['invoice.save']);
  });

  it('クエリ付きアセット import やメディア拡張子の import を含む画面からも testId を抽出する', () => {
    const cwd = createTempProject({
      'apps/web/src/features/invoice/worker.ts': `
export const workerReady = true;
`,
      'apps/web/src/features/invoice/Page.tsx': `
import cssUrl from './x.css?url';
import Logo from './logo.svg?react';
import rawDoc from './doc.md?raw';
import Worker from './worker.ts?worker';
import banner from './a.avif';
import manual from './a.pdf';
import font from './a.otf';
import clip from './a.mp4';
export const Page = () => (
  <Button testId="invoice.save">
    {String(Boolean(cssUrl && Logo && rawDoc && Worker && banner && manual && font && clip))}
  </Button>
);
`,
      'apps/web/src/routes/invoices.tsx': routeSource(
        "import { Page } from '../features/invoice/Page.tsx';",
        'invoice.list',
        'Page',
      ),
    });

    expect(extractOk(cwd)[0]?.ui.map((el) => el.testId)).toEqual(['invoice.save']);
  });

  it('解決できないクエリ付きローカルモジュール import は引き続き InvalidArgument エラーを返す', () => {
    const cwd = createTempProject({
      'apps/web/src/features/invoice/Page.tsx': `
import missingUrl from './missing?url';
export const Page = () => <Button testId="invoice.save">{String(Boolean(missingUrl))}</Button>;
`,
      'apps/web/src/routes/invoices.tsx': routeSource(
        "import { Page } from '../features/invoice/Page.tsx';",
        'invoice.list',
        'Page',
      ),
    });

    const error = extractErr(cwd);

    expect(error.kind).toBe('InvalidArgument');
    expect(error.message).toContain('./missing?url');
  });

  it('npm パッケージの静的文字列による動的 import() を含む画面からは testId を抽出する', () => {
    const cwd = createTempProject({
      'apps/web/src/features/invoice/ExportButton.tsx': `
export const exportExcel = () => import('xlsx');
export const ExportButton = () => <Button testId="invoice.export">出力</Button>;
`,
      'apps/web/src/routes/invoices.tsx': routeSource(
        "import { ExportButton } from '../features/invoice/ExportButton.tsx';",
        'invoice.list',
        'ExportButton',
      ),
    });

    expect(extractOk(cwd)[0]?.ui.map((el) => el.testId)).toEqual(['invoice.export']);
  });

  it.each([
    ['相対パスの動的 import()', "export const loadPanel = () => import('./Panel.tsx');"],
    ['@/ パスの動的 import()', "export const loadPanel = () => import('@/Panel');"],
    ['式を渡す動的 import()', 'export const loadPanel = (path: string) => import(path);'],
  ])('到達可能なモジュール内の %s は黙殺せず InvalidArgument エラーを返す', (_label, source) => {
    const cwd = createTempProject({
      'apps/web/src/features/invoice/LazyPanel.tsx': source,
      'apps/web/src/routes/invoices.tsx': routeSource(
        "import { loadPanel } from '../features/invoice/LazyPanel.tsx';",
        'invoice.list',
        'loadPanel',
      ),
    });

    const error = extractErr(cwd);

    expect(error.kind).toBe('InvalidArgument');
    expect(error.message).toContain('apps/web/src/features/invoice/LazyPanel.tsx');
  });

  it('.mts の通常ルートと対になる .lazy.tsx ルートを正しく組として扱う', () => {
    const cwd = createTempProject({
      'apps/web/src/routes/invoices.mts': `
export const Route = createFileRoute('/invoices')({
  staticData: {
    featureId: 'invoice.list',
    title: '請求書一覧',
    allowedRoles: ['admin'],
    seedScenario: 'default',
  },
});
`,
      'apps/web/src/routes/invoices.lazy.tsx': `
import { Button } from '@keel/ui';
export const Route = createLazyFileRoute('/invoices')({
  component: () => <Button testId="invoice.list.create">新規</Button>,
});
`,
    });

    expect(extractOk(cwd)[0]?.ui).toEqual([
      { testId: 'invoice.list.create', kind: 'Button', label: '新規' },
    ]);
  });

  it.each([
    [
      'staticData 内のスプレッド構文',
      `
export const Route = createFileRoute('/a')({
  staticData: { ...BASE, featureId: 'a.view', title: 'A', allowedRoles: ['admin'], seedScenario: 'default' },
});
`,
    ],
    [
      'staticData 内の計算プロパティ名',
      `
export const Route = createFileRoute('/a')({
  staticData: { featureId: 'a.view', title: 'A', allowedRoles: ['admin'], seedScenario: 'default', ['allowedRoles']: dynamicRoles },
});
`,
    ],
    [
      'staticData より後ろのスプレッド構文',
      `
export const Route = createFileRoute('/a')({
  staticData: { featureId: 'a.view', title: 'A', allowedRoles: ['admin'], seedScenario: 'default' },
  ...overrideConfig,
});
`,
    ],
    [
      '有効な createFileRoute と同居する別名 createFileRoute 呼び出し',
      `
import { createFileRoute, createFileRoute as route } from '@tanstack/react-router';
export const Route = createFileRoute('/a')({
  staticData: { featureId: 'a.view', title: 'A', allowedRoles: ['admin'], seedScenario: 'default' },
});
export const Extra = route('/b')({
  staticData: { featureId: 'b.view', title: 'B', allowedRoles: ['admin'], seedScenario: 'default' },
});
`,
    ],
    [
      '有効な createFileRoute と同居する未カリー化 createFileRoute 呼び出し',
      `
import { createFileRoute } from '@tanstack/react-router';
export const Route = createFileRoute('/a')({
  staticData: { featureId: 'a.view', title: 'A', allowedRoles: ['admin'], seedScenario: 'default' },
});
export const factory = createFileRoute('/b');
`,
    ],
  ])('%s は黙殺せず InvalidArgument エラーを返す', (_label, source) => {
    const cwd = createTempProject({ 'apps/web/src/routes/a.tsx': source });

    const error = extractErr(cwd);

    expect(error.kind).toBe('InvalidArgument');
    expect(error.message).toContain('apps/web/src/routes/a.tsx');
  });

  it('ローカル再 export を別名 import した createFileRoute が有効な定義と同居していても InvalidArgument エラーを返す', () => {
    const cwd = createTempProject({
      'apps/web/src/router.ts': "export { createFileRoute } from '@tanstack/react-router';",
      'apps/web/src/routes/a.tsx': `
import { createFileRoute } from '@tanstack/react-router';
import { createFileRoute as r } from '../router';
export const Route = createFileRoute('/a')({
  staticData: { featureId: 'a.view', title: 'A', allowedRoles: ['admin'], seedScenario: 'default' },
});
export const Extra = r('/b')({
  staticData: { featureId: 'b.view', title: 'B', allowedRoles: ['admin'], seedScenario: 'default' },
});
`,
    });

    const error = extractErr(cwd);

    expect(error.kind).toBe('InvalidArgument');
    expect(error.message).toContain('apps/web/src/routes/a.tsx');
    expect(error.message).toContain('createFileRoute');
  });
});

describe('ページと共有レイアウトが呼ぶ API の抽出', () => {
  const CLIENTS_API = 'apps/web/src/features/clients/api.ts';
  const API_SOURCE = `
import { apiGet, apiMutation } from '@keel/ui';
export type Query = { q: string };
export const listClients = () => apiGet({ path: '/api/clients', schema });
export const getClient = () => apiGet({ path: '/api/clients/{id}', params, schema });
export const createClient = () => apiMutation({ method: 'POST', path: '/api/clients', body, schema });
export const deleteClient = () => apiMutation({ method: 'DELETE', path: '/api/clients/{id}', params, schema });
`;

  it('ルートからたどれるファイルが import した API 関数だけを、path・method の順で重複なく出す', () => {
    const cwd = createTempProject({
      [CLIENTS_API]: API_SOURCE,
      'apps/web/src/features/clients/components/ClientsList.tsx': `
import { createClient, listClients as list, type Query } from '../api.ts';
export const ClientsList = () => null;
`,
      'apps/web/src/features/clients/index.ts':
        "export { ClientsList } from './components/ClientsList.tsx';",
      'apps/web/src/routes/clients.tsx': `
import { ClientsList } from '@/features/clients/index.ts';
import { listClients } from '@/features/clients/api.ts';
${routeSource('', 'clients', 'ClientsList')}
`,
      'apps/web/src/routes/clients.lazy.tsx':
        "import { getClient } from '../features/clients/api';",
      'apps/web/src/routes/home.tsx': routeSource(
        "import type { deleteClient } from '../features/clients/api.ts';",
        'home',
        'undefined',
      ),
    });

    expect(extractOk(cwd).map(({ id, calls }) => ({ id, calls }))).toEqual([
      {
        id: 'clients',
        calls: [
          { method: 'GET', path: '/api/clients', kind: 'query' },
          { method: 'POST', path: '/api/clients', kind: 'mutation' },
          { method: 'GET', path: '/api/clients/{id}', kind: 'query' },
        ],
      },
      { id: 'home', calls: [] },
    ]);
  });

  it('__root からたどれるファイルの呼び出しは shell.calls に出し、ページには出さない', () => {
    const cwd = createTempProject({
      [CLIENTS_API]: API_SOURCE,
      'apps/web/src/shared/session-bar.tsx':
        "import { listClients } from '../features/clients/api.ts'; export const SessionBar = () => null;",
      'apps/web/src/routes/__root.tsx': `
import { SessionBar } from '../shared/session-bar.tsx';
export const Route = createRootRoute({ component: SessionBar });
`,
      'apps/web/src/routes/home.tsx': routeSource('', 'home', 'undefined'),
    });

    const result = extractRoutesWithDiagnostics(newTsProject(), cwd)._unsafeUnwrap();

    expect(result.shell?.calls).toEqual([{ method: 'GET', path: '/api/clients', kind: 'query' }]);
    expect(result.routeEntries.map(({ calls }) => calls)).toEqual([[]]);
  });

  it('読めない形の API 関数を import していると、読み飛ばさずにエラーにする', () => {
    const cwd = createTempProject({
      [CLIENTS_API]: "export const listClients = () => apiFetch('/clients');",
      'apps/web/src/routes/clients.tsx': routeSource(
        "import { listClients } from '../features/clients/api.ts';",
        'clients',
        'undefined',
      ),
    });

    const error = extractErr(cwd);

    expect(error.kind).toBe('InvalidArgument');
    expect(error.message).toContain(`${CLIENTS_API}: listClients`);
  });
});
