import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { newTsProject } from './featuremap-ast.ts';
import { extractRoutesWithDiagnostics } from './featuremap-routes.ts';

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

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('extractRoutesWithDiagnostics の shell 抽出', () => {
  const extractWithDiagnosticsOk = (cwd: string) =>
    extractRoutesWithDiagnostics(newTsProject(), cwd)._unsafeUnwrap();

  const extractWithDiagnosticsErr = (cwd: string) =>
    extractRoutesWithDiagnostics(newTsProject(), cwd)._unsafeUnwrapErr();

  it('__root ファイルがない場合は shell を null にする', () => {
    const cwd = createTempProject({
      'apps/web/src/routes/invoices.tsx': routeSource('', 'invoice.list', 'undefined'),
    });

    const result = extractWithDiagnosticsOk(cwd);

    expect(result.shell).toBeNull();
    expect(result.routeEntries.map((entry) => entry.id)).toEqual(['invoice.list']);
  });

  it('apps/web/src が存在しない場合も shell を null にする', () => {
    const dir = mkdtempSync(join(tmpdir(), 'keel-fm-routes-'));
    tempDirs.push(dir);

    const result = extractWithDiagnosticsOk(dir);

    expect(result.shell).toBeNull();
    expect(result.routeEntries).toEqual([]);
    expect(result.unmapped).toEqual([]);
  });

  it('__root.tsx があるが testId がない場合は空配列の ui を返し unmapped に含めない', () => {
    const cwd = createTempProject({
      'apps/web/src/routes/__root.tsx': `
export const Route = createRootRoute({
  component: () => <div><Outlet /></div>,
});
`,
    });

    const result = extractWithDiagnosticsOk(cwd);

    expect(result.shell).toEqual({
      sourceFile: 'apps/web/src/routes/__root.tsx',
      ui: [],
      calls: [],
    });
    expect(result.routeEntries).toEqual([]);
    expect(result.unmapped).toEqual([]);
  });

  it('__root.tsx 直下の testId と data-testid を testId 順で抽出する', () => {
    const cwd = createTempProject({
      'apps/web/src/routes/__root.tsx': `
export const Route = createRootRoute({
  component: () => (
    <header>
      <Select testId="shell.tenant-select" label="テナント" />
      <Link data-testid="shell.nav-home">ホーム</Link>
    </header>
  ),
});
`,
    });

    const result = extractWithDiagnosticsOk(cwd);

    expect(result.shell).toEqual({
      sourceFile: 'apps/web/src/routes/__root.tsx',
      ui: [
        { testId: 'shell.nav-home', kind: 'Link', label: 'ホーム' },
        { testId: 'shell.tenant-select', kind: 'Select', label: 'テナント' },
      ],
      calls: [],
    });
  });

  it('__root.tsx からローカル import で到達するファイルの testId を抽出し、import type とルートファイルは含めない', () => {
    const cwd = createTempProject({
      'apps/web/src/shared/session-bar.tsx': `
import { Select } from '@keel/ui';
export const SessionBar = () => (
  <header>
    <Link data-testid="shell.nav-clients">取引先一覧</Link>
    <Select testId="shell.role-select" label="ロール" />
  </header>
);
`,
      'apps/web/src/shared/unused.tsx': `
export type UnusedProps = { readonly id: string };
export const Unused = () => <div testId="shell.unused" />;
`,
      'apps/web/src/shared/index.ts': `
export { SessionBar } from './session-bar.tsx';
`,
      'apps/web/src/routes/__root.tsx': `
import { SessionBar } from '@/shared';
import type { UnusedProps } from '../shared/unused.tsx';
export const Route = createRootRoute({ component: SessionBar });
`,
      'apps/web/src/routes/invoices.tsx': `
export const Route = createFileRoute('/invoices')({
  staticData: {
    featureId: 'invoice.list',
    title: '請求書一覧',
    allowedRoles: ['admin'],
    seedScenario: 'default',
  },
  component: () => <Button testId="invoice.create">作成</Button>,
});
`,
    });

    const result = extractWithDiagnosticsOk(cwd);

    expect(result.shell).toEqual({
      sourceFile: 'apps/web/src/routes/__root.tsx',
      ui: [
        { testId: 'shell.nav-clients', kind: 'Link', label: '取引先一覧' },
        { testId: 'shell.role-select', kind: 'Select', label: 'ロール' },
      ],
      calls: [],
    });
    expect(result.routeEntries[0]?.ui).toEqual([
      { testId: 'invoice.create', kind: 'Button', label: '作成' },
    ]);
  });

  it.each(['__root.ts', '__root.mts', '__root.cts'])(
    '%s 拡張子のルートファイルからも到達可能な testId を抽出する',
    (rootFileName) => {
      const cwd = createTempProject({
        'apps/web/src/shared/Header.tsx': `
export const Header = () => <Button testId="shell.logout">ログアウト</Button>;
`,
        [`apps/web/src/routes/${rootFileName}`]: `
import { Header } from '../shared/Header.tsx';
export const Route = createRootRoute({ component: Header });
`,
      });

      const result = extractWithDiagnosticsOk(cwd);

      expect(result.shell).toEqual({
        sourceFile: `apps/web/src/routes/${rootFileName}`,
        ui: [{ testId: 'shell.logout', kind: 'Button', label: 'ログアウト' }],
        calls: [],
      });
    },
  );

  it('対になる __root.lazy.tsx がある場合はその testId も shell.ui に含める', () => {
    const cwd = createTempProject({
      'apps/web/src/routes/__root.tsx': `
export const Route = createRootRoute({});
`,
      'apps/web/src/routes/__root.lazy.tsx': `
export const Route = createLazyRootRoute({
  component: () => <Button testId="shell.lazy-btn">切替</Button>,
});
`,
    });

    const result = extractWithDiagnosticsOk(cwd);

    expect(result.shell).toEqual({
      sourceFile: 'apps/web/src/routes/__root.tsx',
      ui: [{ testId: 'shell.lazy-btn', kind: 'Button', label: '切替' }],
      calls: [],
    });
    expect(result.routeEntries).toEqual([]);
    expect(result.unmapped).toEqual([]);
  });

  it('サブディレクトリ配下の __root.tsx は shell として扱わない', () => {
    const cwd = createTempProject({
      'apps/web/src/routes/admin/__root.tsx': `
export const Route = createRootRoute({
  component: () => <div testId="nested.root" />,
});
`,
    });

    const result = extractWithDiagnosticsOk(cwd);

    expect(result.shell).toBeNull();
  });

  it('apps/web/src/routes 直下に複数の __root ファイルがある場合は InvalidArgument エラーを返す', () => {
    const cwd = createTempProject({
      'apps/web/src/routes/__root.tsx': 'export const Route = createRootRoute({});',
      'apps/web/src/routes/__root.ts': 'export const Route = createRootRoute({});',
    });

    const error = extractWithDiagnosticsErr(cwd);

    expect(error.kind).toBe('InvalidArgument');
    expect(error.message).toContain('__root');
  });

  it.each([
    [
      '動的 import()',
      {
        'apps/web/src/shared/SessionBar.tsx': "export const loadNav = () => import('./Nav.tsx');",
        'apps/web/src/routes/__root.tsx': `
import { loadNav } from '../shared/SessionBar.tsx';
export const Route = createRootRoute({ component: () => <div>{String(Boolean(loadNav))}</div> });
`,
      },
      'apps/web/src/shared/SessionBar.tsx',
    ],
    [
      '解決できないローカル import',
      {
        'apps/web/src/routes/__root.tsx': `
import { MissingBar } from '../shared/missing-bar.tsx';
export const Route = createRootRoute({ component: MissingBar });
`,
      },
      '../shared/missing-bar.tsx',
    ],
    [
      'testId の後ろの JSX スプレッド',
      {
        'apps/web/src/shared/SessionBar.tsx': `
export const SessionBar = (props: Record<string, unknown>) => (
  <Button testId="shell.nav" {...props}>移動</Button>
);
`,
        'apps/web/src/routes/__root.tsx': `
import { SessionBar } from '../shared/SessionBar.tsx';
export const Route = createRootRoute({ component: SessionBar });
`,
      },
      'apps/web/src/shared/SessionBar.tsx',
    ],
    [
      '動的な testId',
      {
        'apps/web/src/routes/__root.tsx': `
const id = 'shell.' + String(1);
export const Route = createRootRoute({ component: () => <div testId={id} /> });
`,
      },
      'apps/web/src/routes/__root.tsx',
    ],
  ])(
    '__root から到達するファイルに %s がある場合は InvalidArgument エラーを返す',
    (_label, files, expectedFragment) => {
      const cwd = createTempProject(files);

      const error = extractWithDiagnosticsErr(cwd);

      expect(error.kind).toBe('InvalidArgument');
      expect(error.message).toContain(expectedFragment);
    },
  );
});

describe('extractRoutesWithDiagnostics の shell. testId 規約と衝突検査', () => {
  const extractWithDiagnosticsOk = (cwd: string) =>
    extractRoutesWithDiagnostics(newTsProject(), cwd)._unsafeUnwrap();

  const extractWithDiagnosticsErr = (cwd: string) =>
    extractRoutesWithDiagnostics(newTsProject(), cwd)._unsafeUnwrapErr();

  it('shell.ui と features[].ui に同じ testId がある場合は双方の定義ファイルと直し方を示す InvalidArgument を返す', () => {
    const cwd = createTempProject({
      'apps/web/src/shared/Header.tsx': `
export const Header = () => <Button testId="shell.nav-clients">取引先</Button>;
`,
      'apps/web/src/routes/__root.tsx': `
import { Header } from '../shared/Header.tsx';
export const Route = createRootRoute({ component: Header });
`,
      'apps/web/src/features/clients/ClientsPage.tsx': `
export const ClientsPage = () => <Button testId="shell.nav-clients">一覧</Button>;
`,
      'apps/web/src/routes/clients.tsx': routeSource(
        "import { ClientsPage } from '../features/clients/ClientsPage.tsx';",
        'clients.list',
        'ClientsPage',
      ),
    });

    const error = extractWithDiagnosticsErr(cwd);

    expect(error.kind).toBe('InvalidArgument');
    expect(error.message).toContain('[衝突]');
    expect(error.message).toContain('[画面接頭辞]');
    expect(error.message).not.toContain('[共有ファイル]');
    expect(error.message).toContain('shell.nav-clients');
    expect(error.message).toContain('apps/web/src/shared/Header.tsx');
    expect(error.message).toContain('apps/web/src/routes/__root.tsx');
    expect(error.message).toContain('apps/web/src/features/clients/ClientsPage.tsx');
    expect(error.message).toContain('apps/web/src/routes/clients.tsx');
    expect(error.message).toContain('shell.');
    expect(error.message).toContain('機能名');
  });

  it('共有部品が __root と画面の両方から import されて非 shell. の testId が衝突する場合は共有ファイル区分で案内し接頭辞案内を出さない', () => {
    const cwd = createTempProject({
      'apps/web/src/shared/Banner.tsx': `
export const Banner = () => <div data-testid="common.banner">お知らせ</div>;
`,
      'apps/web/src/routes/__root.tsx': `
import { Banner } from '../shared/Banner.tsx';
export const Route = createRootRoute({ component: Banner });
`,
      'apps/web/src/routes/clients.tsx': routeSource(
        "import { Banner } from '../shared/Banner.tsx';",
        'clients.list',
        'Banner',
      ),
    });

    const error = extractWithDiagnosticsErr(cwd);

    expect(error.kind).toBe('InvalidArgument');
    expect(error.message).toContain('common.banner');
    expect(error.message).toContain('apps/web/src/shared/Banner.tsx');
    expect(error.message).toContain('apps/web/src/routes/__root.tsx');
    expect(error.message).toContain('apps/web/src/routes/clients.tsx');
    expect(error.message).toContain('[衝突]');
    expect(error.message).toContain('[共有ファイル]');
    expect(error.message).toContain('testId の変更では直りません');
    expect(error.message).not.toContain('[共有レイアウト接頭辞]');
    expect(error.message).not.toContain('[画面接頭辞]');
  });

  it('部品と補助関数が同居するファイルから画面が補助関数だけ import した場合は共有ファイル区分で案内し接頭辞案内を出さない', () => {
    const cwd = createTempProject({
      'apps/web/src/shared/session-bar.tsx': `
export const formatRole = (role: string): string => role.toUpperCase();
export const SessionBar = () => <div data-testid="shell.role">{formatRole('admin')}</div>;
`,
      'apps/web/src/routes/__root.tsx': `
import { SessionBar } from '../shared/session-bar.tsx';
export const Route = createRootRoute({ component: SessionBar });
`,
      'apps/web/src/routes/clients.tsx': `
import { formatRole } from '../shared/session-bar.tsx';
export const Route = createFileRoute('/clients')({
  staticData: { featureId: 'clients.list', title: '取引先一覧', allowedRoles: ['admin'], seedScenario: 'default' },
  component: () => <div data-testid="clients.role">{formatRole('viewer')}</div>,
});
`,
    });

    const error = extractWithDiagnosticsErr(cwd);

    expect(error.kind).toBe('InvalidArgument');
    expect(error.message).toContain('[衝突]');
    expect(error.message).toContain('[共有ファイル]');
    expect(error.message).toContain('shell.role');
    expect(error.message).toContain('apps/web/src/shared/session-bar.tsx');
    expect(error.message).toContain('apps/web/src/routes/__root.tsx');
    expect(error.message).toContain('apps/web/src/routes/clients.tsx');
    expect(error.message).toContain('testId の変更では直りません');
    expect(error.message).not.toContain('[共有レイアウト接頭辞]');
    expect(error.message).not.toContain('[画面接頭辞]');
  });

  it('バレルファイルが共有レイアウト部品と補助関数を名前付き再 export し画面が補助関数だけ import した場合は共有ファイル区分で案内する', () => {
    const cwd = createTempProject({
      'apps/web/src/shared/session-bar.tsx': `
export const SessionBar = () => <div data-testid="shell.role">admin</div>;
`,
      'apps/web/src/shared/format-role.ts': `
export const formatRole = (role: string): string => role.toUpperCase();
`,
      'apps/web/src/shared/index.ts': `
export { SessionBar } from './session-bar.tsx';
export { formatRole } from './format-role.ts';
`,
      'apps/web/src/routes/__root.tsx': `
import { SessionBar } from '../shared/index.ts';
export const Route = createRootRoute({ component: SessionBar });
`,
      'apps/web/src/routes/clients.tsx': `
import { formatRole } from '../shared/index.ts';
export const Route = createFileRoute('/clients')({
  staticData: { featureId: 'clients.list', title: '取引先一覧', allowedRoles: ['admin'], seedScenario: 'default' },
  component: () => <div data-testid="clients.role">{formatRole('viewer')}</div>,
});
`,
    });

    const error = extractWithDiagnosticsErr(cwd);

    expect(error.kind).toBe('InvalidArgument');
    expect(error.message).toContain('[衝突]');
    expect(error.message).toContain('[共有ファイル]');
    expect(error.message).toContain('shell.role');
    expect(error.message).toContain('apps/web/src/shared/session-bar.tsx');
    expect(error.message).toContain('apps/web/src/routes/__root.tsx');
    expect(error.message).toContain('apps/web/src/routes/clients.tsx');
    expect(error.message).toContain('testId の変更では直りません');
    expect(error.message).not.toContain('[共有レイアウト接頭辞]');
    expect(error.message).not.toContain('[画面接頭辞]');
  });

  it.each([
    [
      '__root.tsx 直下',
      {
        'apps/web/src/routes/__root.tsx':
          'export const Route = createRootRoute({ component: () => <Link data-testid="nav.home">ホーム</Link> });',
      },
      'nav.home',
      'apps/web/src/routes/__root.tsx',
    ],
    [
      '__root.tsx のローカル import 先',
      {
        'apps/web/src/shared/SessionBar.tsx':
          'export const SessionBar = () => <Select testId="header.tenant" label="テナント" />;',
        'apps/web/src/routes/__root.tsx':
          "import { SessionBar } from '../shared/SessionBar.tsx';\nexport const Route = createRootRoute({ component: SessionBar });",
      },
      'header.tenant',
      'apps/web/src/shared/SessionBar.tsx',
    ],
    [
      '__root.lazy.tsx',
      {
        'apps/web/src/routes/__root.tsx': 'export const Route = createRootRoute({});',
        'apps/web/src/routes/__root.lazy.tsx':
          'export const Route = createLazyRootRoute({ component: () => <Button testId="Shell.nav">切替</Button> });',
      },
      'Shell.nav',
      'apps/web/src/routes/__root.lazy.tsx',
    ],
    [
      'ドット無しの shell',
      {
        'apps/web/src/routes/__root.tsx':
          'export const Route = createRootRoute({ component: () => <div data-testid="shell" /> });',
      },
      'shell',
      'apps/web/src/routes/__root.tsx',
    ],
  ])(
    'shell.ui に shell. で始まらない testId がある場合（%s）は InvalidArgument を返す',
    (_label, files, badTestId, expectedFile) => {
      const cwd = createTempProject(files);

      const error = extractWithDiagnosticsErr(cwd);

      expect(error.kind).toBe('InvalidArgument');
      expect(error.message).toContain(badTestId);
      expect(error.message).toContain(expectedFile);
      expect(error.message).toContain('shell.');
    },
  );

  it('shell が null（__root なし）のときも features[].ui の shell. 接頭辞を拒否する', () => {
    const cwd = createTempProject({
      'apps/web/src/features/invoices/Form.tsx': `
export const Form = () => <Button testId="shell.save">保存</Button>;
`,
      'apps/web/src/routes/invoices.tsx': routeSource(
        "import { Form } from '../features/invoices/Form.tsx';",
        'invoices.edit',
        'Form',
      ),
    });

    const error = extractWithDiagnosticsErr(cwd);

    expect(error.kind).toBe('InvalidArgument');
    expect(error.message).toContain('shell.save');
    expect(error.message).toContain('apps/web/src/features/invoices/Form.tsx');
    expect(error.message).toContain('apps/web/src/routes/invoices.tsx');
    expect(error.message).toContain('機能名');
  });

  it('複数の違反があるときは最初の 1 件で止めず全部を決定的な順序で列挙する', () => {
    const cwd = createTempProject({
      'apps/web/src/routes/__root.tsx': `
export const Route = createRootRoute({
  component: () => (
    <div>
      <Link data-testid="z.shell-bad">Z</Link>
      <Link data-testid="a.shell-bad">A</Link>
      <Link data-testid="common.dup">Dup</Link>
      <Link data-testid="shell.shared-dup">Shared</Link>
    </div>
  ),
});
`,
      'apps/web/src/routes/zeta.tsx': `
export const Route = createFileRoute('/zeta')({
  staticData: { featureId: 'zeta.view', title: 'Z', allowedRoles: ['admin'], seedScenario: 'default' },
  component: () => (
    <div>
      <Button testId="shell.z-btn">Z</Button>
      <Button testId="common.dup">Dup</Button>
    </div>
  ),
});
`,
      'apps/web/src/routes/alpha.tsx': `
export const Route = createFileRoute('/alpha')({
  staticData: { featureId: 'alpha.view', title: 'A', allowedRoles: ['admin'], seedScenario: 'default' },
  component: () => (
    <div>
      <Button testId="shell.a-btn">A</Button>
      <Button testId="shell.shared-dup">Shared</Button>
    </div>
  ),
});
`,
    });

    const firstMessage = extractWithDiagnosticsErr(cwd).message;
    const secondMessage = extractWithDiagnosticsErr(cwd).message;

    expect(secondMessage).toBe(firstMessage);
    for (const id of [
      'a.shell-bad',
      'z.shell-bad',
      'common.dup',
      'shell.shared-dup',
      'shell.a-btn',
      'shell.z-btn',
    ]) {
      expect(firstMessage).toContain(id);
    }
    expect(firstMessage.indexOf('a.shell-bad')).toBeLessThan(firstMessage.indexOf('z.shell-bad'));
    expect(firstMessage.indexOf('shell.a-btn')).toBeLessThan(firstMessage.indexOf('shell.z-btn'));
  });

  it('別ルートどうしで同じ非 shell. の testId がある場合や shellfish. のような別接頭辞は許可する', () => {
    const cwd = createTempProject({
      'apps/web/src/routes/__root.tsx': `
export const Route = createRootRoute({
  component: () => <Link data-testid="shell.nav-home">ホーム</Link>,
});
`,
      'apps/web/src/routes/alpha.tsx': `
export const Route = createFileRoute('/alpha')({
  staticData: { featureId: 'alpha.view', title: 'A', allowedRoles: ['admin'], seedScenario: 'default' },
  component: () => <Button testId="shared.submit">送信</Button>,
});
`,
      'apps/web/src/routes/shellfish.tsx': `
export const Route = createFileRoute('/shellfish')({
  staticData: { featureId: 'shellfish.list', title: 'S', allowedRoles: ['admin'], seedScenario: 'default' },
  component: () => (
    <div>
      <Button testId="shared.submit">送信</Button>
      <Button testId="shellfish.create">作成</Button>
    </div>
  ),
});
`,
    });

    const result = extractWithDiagnosticsOk(cwd);

    expect(result.shell?.ui.map((el) => el.testId)).toEqual(['shell.nav-home']);
    expect(result.routeEntries.map((entry) => entry.id)).toEqual(['alpha.view', 'shellfish.list']);
  });

  it('対になる .lazy.tsx や複数画面で共有された部品の shell. 接頭辞違反でも全定義ファイルを示す', () => {
    const cwd = createTempProject({
      'apps/web/src/shared/BadWidget.tsx': `
export const BadWidget = () => <Button testId="shell.shared-bad">共有</Button>;
`,
      'apps/web/src/routes/alpha.tsx': routeSource(
        "import { BadWidget } from '../shared/BadWidget.tsx';",
        'alpha.view',
        'BadWidget',
      ),
      'apps/web/src/routes/beta.tsx': `
export const Route = createFileRoute('/beta')({
  staticData: { featureId: 'beta.view', title: 'B', allowedRoles: ['admin'], seedScenario: 'default' },
});
`,
      'apps/web/src/routes/beta.lazy.tsx': `
import { BadWidget } from '../shared/BadWidget.tsx';
export const Route = createLazyFileRoute('/beta')({
  component: () => (
    <div>
      <BadWidget />
      <Button testId="shell.lazy-bad">遅延</Button>
    </div>
  ),
});
`,
    });

    const error = extractWithDiagnosticsErr(cwd);

    expect(error.kind).toBe('InvalidArgument');
    expect(error.message).toContain('shell.lazy-bad');
    expect(error.message).toContain('apps/web/src/routes/beta.lazy.tsx');
    expect(error.message).toContain('shell.shared-bad');
    expect(error.message).toContain('apps/web/src/shared/BadWidget.tsx');
    expect(error.message).toContain('apps/web/src/routes/alpha.tsx');
    expect(error.message).toContain('apps/web/src/routes/beta.tsx');
    expect(error.message.indexOf('shell.lazy-bad')).toBeLessThan(
      error.message.indexOf('shell.shared-bad'),
    );
  });
});
