import { describe, expect, it } from 'vitest';
import {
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
