import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { extractFeatureMap } from './featuremap.ts';
import {
  FeatureMapCheckReportSchema,
  FeatureMapSchema,
  FeatureShellSchema,
  HttpMethodSchema,
  KeelProjectConfigSchema,
} from './featuremap.type.ts';
import { resolveProjectShape } from './project-shape.ts';
import { readQaConfig } from './qa-env.ts';
import { DirectoryPathSchema } from './runner.type.ts';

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

  it.each([[['api']], [['web']], [['api', 'web']]])(
    '使うアプリの宣言 %j を、そのままの値で受け入れる',
    (apps) => {
      expect(KeelProjectConfigSchema.parse({ roles: ['owner'], apps })).toEqual({
        roles: ['owner'],
        apps,
      });
    },
  );

  it('使うアプリの宣言を省いた設定には、項目を足さない', () => {
    expect(KeelProjectConfigSchema.parse({ roles: ['owner'] })).toEqual({ roles: ['owner'] });
  });

  it.each([
    ['空の一覧', [], 'apps には api か web を 1 つ以上書いてください'],
    ['知らない名前', ['backend'], 'apps に書けるのは api と web だけです（パスは書けません）'],
    [
      '知っている名前と知らない名前',
      ['api', 'worker'],
      'apps に書けるのは api と web だけです（パスは書けません）',
    ],
    ['重複', ['api', 'api'], 'apps に同じ名前を 2 回書けません'],
    ['一覧ではない値', 'api', 'apps は ["api"] のような一覧で書いてください'],
    ['キーと値の組', { api: 'apps/api' }, 'apps は ["api"] のような一覧で書いてください'],
    ['null', null, 'apps は ["api"] のような一覧で書いてください'],
  ])('使うアプリの宣言が%sのとき拒否する', (_label, apps, message) => {
    const { success, error } = KeelProjectConfigSchema.safeParse({ apps });

    expect(success).toBe(false);
    expect(error?.issues.map((issue) => issue.message)).toEqual([message]);
  });

  it('QA の証跡の公開の設定は、"text" をそのままの値で受け入れる', () => {
    const config = { qa: { apiPort: 3201, publicEvidence: 'text' } };

    expect(KeelProjectConfigSchema.parse(config)).toEqual(config);
  });

  it('QA の証跡の公開の設定を省いた qa には、項目を足さない', () => {
    expect(KeelProjectConfigSchema.parse({ qa: {} })).toEqual({ qa: {} });
  });

  it.each([
    ['full'],
    ['all'],
    ['TEXT'],
    [''],
    [' text'],
    ['text\n'],
    [true],
    [1],
    [null],
    [['text']],
    [{ value: 'text' }],
  ])('QA の証跡の公開の設定が %j のとき、書ける値を伝えて拒否する', (publicEvidence) => {
    const { success, error } = KeelProjectConfigSchema.safeParse({ qa: { publicEvidence } });

    expect(success).toBe(false);
    expect(error?.issues.map((issue) => issue.message)).toEqual([
      'qa.publicEvidence に書ける値は "text" だけです',
    ]);
  });

  it.each([
    { name: 'extractFeatureMap', read: extractFeatureMap },
    { name: 'readQaConfig', read: readQaConfig },
    { name: 'resolveProjectShape', read: resolveProjectShape },
  ])(
    '$name は、QA の証跡の公開の設定が "text" なら止まらず、"full" なら書ける値を伝える',
    ({ read }) => {
      const cwd = DirectoryPathSchema.parse(
        realpathSync(mkdtempSync(join(tmpdir(), 'keel-config-'))),
      );
      onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
      ['.git', 'apps/api/src'].forEach((path) => {
        mkdirSync(join(cwd, path), { recursive: true });
      });
      const readWith = (publicEvidence: string) => {
        const config = { apps: ['api'], qa: { publicEvidence } };
        writeFileSync(join(cwd, 'keel.config.json'), JSON.stringify(config));
        return read(cwd);
      };

      expect(readWith('text')._unsafeUnwrap()).toBeDefined();
      expect(JSON.stringify(readWith('full')._unsafeUnwrapErr())).toContain(
        'qa.publicEvidence に書ける値は',
      );
    },
  );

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
