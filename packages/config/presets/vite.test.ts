import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  KEEL_UI_DEDUPE_PACKAGES,
  type KeelViteConfig,
  type KeelVitePlugin,
  keelVite,
} from './vite.mjs';

const presetsDir = dirname(fileURLToPath(import.meta.url));
const configPackageDir = resolve(presetsDir, '..');
const packagesDir = resolve(configPackageDir, '..');

const ConfigPackageSchema = z.object({
  exports: z.record(z.string(), z.unknown()),
  dependencies: z.record(z.string(), z.string()).optional(),
  peerDependencies: z.record(z.string(), z.string()).optional(),
  devDependencies: z.record(z.string(), z.string()).optional(),
});

const UiPackageSchema = z.object({
  peerDependencies: z.record(z.string(), z.string()),
});

const readJson = (filePath: string): unknown => JSON.parse(readFileSync(filePath, 'utf8'));

describe('@keel/config/vite プリセット', () => {
  it('package.json が ./vite サブパスを公開し vite へ依存していない', () => {
    const parsed = ConfigPackageSchema.safeParse(readJson(join(configPackageDir, 'package.json')));
    expect(parsed.success).toBe(true);
    if (!parsed.success) {
      return;
    }
    const manifest = parsed.data;

    expect(manifest.exports['./vite']).toEqual({
      types: './presets/vite.d.mts',
      import: './presets/vite.mjs',
    });
    expect(existsSync(join(presetsDir, 'vite.mjs'))).toBe(true);
    expect(existsSync(join(presetsDir, 'vite.d.mts'))).toBe(true);
    expect(manifest.dependencies).not.toHaveProperty('vite');
    expect(manifest.peerDependencies).not.toHaveProperty('vite');
    expect(manifest.devDependencies).not.toHaveProperty('vite');
  });

  it('vite.mjs は vite を含め外部モジュールを一切 import しない', () => {
    const source = readFileSync(join(presetsDir, 'vite.mjs'), 'utf8');
    const { importedFiles } = ts.preProcessFile(source, true, true);

    expect(importedFiles).toEqual([]);
  });

  it('KEEL_UI_DEDUPE_PACKAGES は packages/ui/package.json の peerDependencies と完全一致する', () => {
    const parsed = UiPackageSchema.safeParse(readJson(join(packagesDir, 'ui', 'package.json')));
    expect(parsed.success).toBe(true);
    if (!parsed.success) {
      return;
    }
    const uiPeers = Object.keys(parsed.data.peerDependencies).toSorted();

    expect(Object.isFrozen(KEEL_UI_DEDUPE_PACKAGES)).toBe(true);
    expect([...KEEL_UI_DEDUPE_PACKAGES]).toEqual(uiPeers);
    expect([...KEEL_UI_DEDUPE_PACKAGES]).toEqual([
      '@tanstack/react-query',
      'neverthrow',
      'react',
      'react-dom',
      'zod',
    ]);
  });

  it('keelVite() は resolve.dedupe を返すプレーンな Vite プラグインオブジェクトを返す', () => {
    const plugin: KeelVitePlugin = keelVite();
    const config: KeelViteConfig = plugin.config();
    const dedupeAsMutable: string[] = config.resolve.dedupe;

    expect(Object.getPrototypeOf(plugin)).toBe(Object.prototype);
    expect(plugin.name).toBe('@keel/config/vite');
    expect(config).toEqual({
      resolve: {
        dedupe: ['@tanstack/react-query', 'neverthrow', 'react', 'react-dom', 'zod'],
      },
    });
    expect(dedupeAsMutable).toEqual([
      '@tanstack/react-query',
      'neverthrow',
      'react',
      'react-dom',
      'zod',
    ]);
  });

  it('config() が返す dedupe 配列を変更しても元の定数や次回呼び出しに影響しない', () => {
    const plugin = keelVite();
    const first = plugin.config();
    first.resolve.dedupe.push('mutated-package');

    const second = plugin.config();

    expect([...KEEL_UI_DEDUPE_PACKAGES]).toEqual([
      '@tanstack/react-query',
      'neverthrow',
      'react',
      'react-dom',
      'zod',
    ]);
    expect(second.resolve.dedupe).toEqual([
      '@tanstack/react-query',
      'neverthrow',
      'react',
      'react-dom',
      'zod',
    ]);
  });
});
