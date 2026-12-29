import { describe, expect, it } from 'vitest';
import {
  FeatureMapCheckReportSchema,
  FeatureMapSchema,
  FeatureShellSchema,
  HttpMethodSchema,
  KeelProjectConfigSchema,
} from './featuremap.type.ts';

describe('HttpMethodSchema', () => {
  it.each(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD', 'TRACE'])(
    '大文字の HTTP メソッド %s を受け入れる',
    (method) => {
      expect(HttpMethodSchema.safeParse(method).success).toBe(true);
    },
  );

  it.each(['get', 'INVALID', ''])('HTTP メソッドではない値 %j を拒否する', (method) => {
    expect(HttpMethodSchema.safeParse(method).success).toBe(false);
  });
});

describe('KeelProjectConfigSchema', () => {
  it('roles を持つ設定と空の設定を受け入れる', () => {
    expect(KeelProjectConfigSchema.safeParse({ roles: ['owner', 'member'] }).success).toBe(true);
    expect(KeelProjectConfigSchema.safeParse({}).success).toBe(true);
  });

  it('キー名を誤記した未知のキーを拒否する', () => {
    expect(KeelProjectConfigSchema.safeParse({ role: ['owner'] }).success).toBe(false);
    expect(KeelProjectConfigSchema.safeParse({ allowedRoles: ['owner'] }).success).toBe(false);
  });
});

describe('FeatureShellSchema', () => {
  it('sourceFile と ui を持つ共有レイアウトを受け入れる', () => {
    expect(
      FeatureShellSchema.safeParse({
        sourceFile: 'apps/web/src/routes/__root.tsx',
        ui: [{ testId: 'shell.tenant-select', kind: 'Select', label: 'テナント' }],
      }).success,
    ).toBe(true);
    expect(
      FeatureShellSchema.safeParse({
        sourceFile: 'apps/web/src/routes/__root.tsx',
        ui: [],
      }).success,
    ).toBe(true);
  });

  it('calls を書かない共有レイアウトは、出力では空の calls を持つ', () => {
    expect(
      FeatureShellSchema.parse({ sourceFile: 'apps/web/src/routes/__root.tsx', ui: [] }),
    ).toEqual({ sourceFile: 'apps/web/src/routes/__root.tsx', ui: [], calls: [] });
  });

  it('空の sourceFile や未知のキーを拒否する', () => {
    expect(FeatureShellSchema.safeParse({ sourceFile: '', ui: [] }).success).toBe(false);
    expect(
      FeatureShellSchema.safeParse({
        sourceFile: 'apps/web/src/routes/__root.tsx',
        ui: [],
        extra: true,
      }).success,
    ).toBe(false);
  });
});

describe('FeatureMapSchema', () => {
  const baseMap = {
    schemaVersion: 1,
    roles: ['admin'],
    features: [],
    allApis: [],
    diagnostics: { authMissing: [], missingSeedScenarios: [], unmapped: [] },
  };

  it('shell が null または共有レイアウトオブジェクトのとき受け入れる', () => {
    expect(FeatureMapSchema.safeParse({ ...baseMap, shell: null }).success).toBe(true);
    expect(
      FeatureMapSchema.safeParse({
        ...baseMap,
        shell: {
          sourceFile: 'apps/web/src/routes/__root.tsx',
          ui: [{ testId: 'shell.tenant-select', kind: 'Select', label: 'テナント' }],
        },
      }).success,
    ).toBe(true);
  });

  it('calls を書かないマップを受け入れ、出力では空の calls を持つ', () => {
    const feature = {
      id: 'clients',
      title: '取引先',
      route: '/clients',
      allowedRoles: ['admin'],
      deniedRoles: [],
      seedScenario: 'default',
      sourceFile: 'apps/web/src/routes/clients.tsx',
      ui: [],
      apis: [],
    };
    const map = FeatureMapSchema.parse({ ...baseMap, shell: null, features: [feature] });

    expect(map.features).toEqual([{ ...feature, calls: [] }]);
  });

  it('shell が欠落した旧形式の FeatureMap を拒否する', () => {
    expect(FeatureMapSchema.safeParse(baseMap).success).toBe(false);
  });
});

describe('FeatureMapCheckReportSchema', () => {
  const emptyDiagnostics = { authMissing: [], missingSeedScenarios: [], unmapped: [] };

  it('drifted が true の失敗レポートは remediation を必須にする', () => {
    expect(
      FeatureMapCheckReportSchema.safeParse({
        command: 'featuremap',
        ok: false,
        exitCode: 1,
        category: 'check_failed',
        drifted: true,
        diagnostics: emptyDiagnostics,
        reasons: ['featuremap_schema_invalid'],
        remediation: 'keel featuremap --out featuremap.json を実行して再生成してください',
      }).success,
    ).toBe(true);
    expect(
      FeatureMapCheckReportSchema.safeParse({
        command: 'featuremap',
        ok: false,
        exitCode: 1,
        category: 'check_failed',
        drifted: true,
        diagnostics: emptyDiagnostics,
        reasons: ['featuremap_schema_invalid'],
      }).success,
    ).toBe(false);
  });

  it('drifted が false の失敗レポートでは remediation を許可しない', () => {
    expect(
      FeatureMapCheckReportSchema.safeParse({
        command: 'featuremap',
        ok: false,
        exitCode: 1,
        category: 'check_failed',
        drifted: false,
        diagnostics: emptyDiagnostics,
        reasons: ['auth_missing'],
      }).success,
    ).toBe(true);
    expect(
      FeatureMapCheckReportSchema.safeParse({
        command: 'featuremap',
        ok: false,
        exitCode: 1,
        category: 'check_failed',
        drifted: false,
        diagnostics: emptyDiagnostics,
        reasons: ['auth_missing'],
        remediation: 'keel featuremap --out featuremap.json',
      }).success,
    ).toBe(false);
  });
});
