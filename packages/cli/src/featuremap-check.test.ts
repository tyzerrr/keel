import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkFeatureMap, extractFeatureMap } from './featuremap.ts';
import { FeatureMapCheckReportSchema } from './featuremap.type.ts';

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
