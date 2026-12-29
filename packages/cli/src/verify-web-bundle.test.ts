import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DirectoryPathSchema } from './runner.type.ts';
import { ViteConfigFileNameSchema } from './verify.type.ts';
import { inspectViteConfigSource, runWebBundleCheck } from './verify-web-bundle.ts';

const tempDirs: string[] = [];

const createTempProject = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'keel-verify-web-bundle-'));
  tempDirs.push(dir);
  return dir;
};

const writeJson = (filePath: string, value: unknown): void => {
  mkdirSync(join(filePath, '..'), { recursive: true });
  writeFileSync(filePath, JSON.stringify(value));
};

const writeWebProject = (
  cwd: string,
  pkg: unknown,
  configs: Readonly<Record<string, string>> = {},
): void => {
  writeJson(join(cwd, 'apps', 'web', 'package.json'), pkg);
  for (const [fileName, content] of Object.entries(configs)) {
    writeFileSync(join(cwd, 'apps', 'web', fileName), content);
  }
};

const VALID_VITE_CONFIG = `
import react from '@vitejs/plugin-react';
import { keelVite } from '@keel/config/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), keelVite()],
});
`;

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('inspectViteConfigSource', () => {
  it.each([
    [
      'defineConfig の plugins 配列に keelVite() を直接呼び出している',
      'vite.config.ts',
      VALID_VITE_CONFIG,
    ],
    [
      'keelVite と defineConfig を別名 import して直接呼び出している',
      'vite.config.mts',
      `
import { keelVite as myKeelVite } from '@keel/config/vite';
import { defineConfig as defineViteConfig } from 'vite';

export default defineViteConfig({
  plugins: [myKeelVite()],
});
`,
    ],
    [
      '文字列リテラル指定子で別名 import して直接呼び出している',
      'vite.config.ts',
      `
import { 'keelVite' as kv } from '@keel/config/vite';

export default {
  plugins: [kv()],
};
`,
    ],
    [
      '名前空間 import のプロパティアクセスで直接呼び出している',
      'vite.config.mjs',
      `
import * as keelVitePreset from '@keel/config/vite';
import * as vite from 'vite';

export default vite.defineConfig({
  plugins: [keelVitePreset.keelVite()],
});
`,
    ],
    [
      '名前空間 import のブラケット記法で直接呼び出している',
      'vite.config.js',
      `
import * as keelVitePreset from '@keel/config/vite';

export default {
  plugins: [keelVitePreset['keelVite']()],
};
`,
    ],
    [
      'vitest/config の defineConfig に直接渡している',
      'vite.config.ts',
      `
import { keelVite } from '@keel/config/vite';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [keelVite()],
});
`,
    ],
    [
      '関数形式の defineConfig が式本体でオブジェクトリテラルを返している',
      'vite.config.ts',
      `
import { keelVite } from '@keel/config/vite';
import { defineConfig } from 'vite';

export default defineConfig(({ mode }) => ({
  mode,
  plugins: [keelVite()],
}));
`,
    ],
    [
      '関数形式の defineConfig のブロック本体が単一の無条件 return でオブジェクトリテラルを返している',
      'vite.config.ts',
      `
import { keelVite } from '@keel/config/vite';
import { defineConfig } from 'vite';

export default defineConfig(({ mode }) => {
  const port = mode === 'development' ? 5173 : 4173;
  return {
    plugins: [keelVite()],
    server: {
      port,
      proxy: {
        '/api': {
          configure: () => {
            return;
          },
        },
      },
    },
  };
});
`,
    ],
    [
      'satisfies と括弧で包まれた設定オブジェクトと plugins 配列を持つ',
      'vite.config.ts',
      `
import { keelVite } from '@keel/config/vite';

export default ({
  plugins: ([keelVite()]) satisfies unknown[],
}) satisfies Record<string, unknown>;
`,
    ],
    [
      'default export された function 宣言が設定オブジェクトリテラルを返している',
      'vite.config.ts',
      `
import { keelVite } from '@keel/config/vite';

export default function () {
  return { plugins: [keelVite()] };
}
`,
    ],
    [
      'スプレッドより後ろに plugins 配列を定義している',
      'vite.config.ts',
      `
import { keelVite } from '@keel/config/vite';
import { defineConfig } from 'vite';

const base = { server: { port: 5173 } };

export default defineConfig({
  ...base,
  plugins: [keelVite()],
});
`,
    ],
  ] as const)('合格: %s', (_label, fileName, source) => {
    expect(inspectViteConfigSource(source, fileName)).toEqual({ kind: 'valid' });
  });

  it.each([
    [
      'keelVite を使っていない',
      `
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
});
`,
    ],
    [
      '手書きの resolve.dedupe だけで keelVite() を使っていない',
      `
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  resolve: { dedupe: ['@tanstack/react-query', 'neverthrow', 'react', 'react-dom', 'zod'] },
});
`,
    ],
    [
      'keelVite を import しただけで未使用',
      `
import react from '@vitejs/plugin-react';
import { keelVite } from '@keel/config/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
});
`,
    ],
    [
      '別モジュールからの keelVite を呼び出している',
      `
import { keelVite } from './local-vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [keelVite()],
});
`,
    ],
    [
      '@keel/config ルートからの keelVite を呼び出している',
      `
import { keelVite } from '@keel/config';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [keelVite()],
});
`,
    ],
    [
      'default import している',
      `
import keelVite from '@keel/config/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [keelVite()],
});
`,
    ],
    [
      'import type のみの参照である',
      `
import type { keelVite } from '@keel/config/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [keelVite()],
});
`,
    ],
    [
      'インラインの type 指定子のみで import している',
      `
import { type keelVite } from '@keel/config/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [keelVite()],
});
`,
    ],
    [
      'オプショナルチェーンで呼び出している',
      `
import { keelVite } from '@keel/config/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [keelVite?.()],
});
`,
    ],
    [
      'ローカル変数で keelVite をシャドーイングしている',
      `
import { keelVite } from '@keel/config/vite';
import { defineConfig } from 'vite';

export default defineConfig(() => {
  const keelVite = () => ({ name: 'fake' });
  return { plugins: [keelVite()] };
});
`,
    ],
    [
      'keelVite を呼び出さず参照だけ入れている',
      `
import { keelVite } from '@keel/config/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [keelVite],
});
`,
    ],
    [
      '論理積による条件式の中で呼び出している',
      `
import { keelVite } from '@keel/config/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [process.env.NODE_ENV === 'production' && keelVite()],
});
`,
    ],
    [
      '三項演算子の中で呼び出している',
      `
import { keelVite } from '@keel/config/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [process.env.NODE_ENV === 'production' ? keelVite() : null],
});
`,
    ],
    [
      'スプレッド内の条件式で呼び出している',
      `
import { keelVite } from '@keel/config/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [...(process.env.CI ? [keelVite()] : [])],
});
`,
    ],
    [
      '変数に代入したプラグインを plugins 配列へ渡している',
      `
import { keelVite } from '@keel/config/vite';
import { defineConfig } from 'vite';

const plugin = keelVite();

export default defineConfig({
  plugins: [plugin],
});
`,
    ],
    [
      '別変数に代入した関数を呼び出している',
      `
import { keelVite } from '@keel/config/vite';
import { defineConfig } from 'vite';

const fn = keelVite;

export default defineConfig({
  plugins: [fn()],
});
`,
    ],
    [
      'plugins 配列自体を省略記法の変数経由にしている',
      `
import { keelVite } from '@keel/config/vite';
import { defineConfig } from 'vite';

const plugins = [keelVite()];

export default defineConfig({
  plugins,
});
`,
    ],
    [
      'plugins 配列をスプレッド変数経由にしている',
      `
import { keelVite } from '@keel/config/vite';
import { defineConfig } from 'vite';

const extra = [keelVite()];

export default defineConfig({
  plugins: [...extra],
});
`,
    ],
    [
      'plugins 配列を入れ子配列にしている',
      `
import { keelVite } from '@keel/config/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [[keelVite()]],
});
`,
    ],
    [
      '設定オブジェクト自体を変数経由で default export している',
      `
import { keelVite } from '@keel/config/vite';
import { defineConfig } from 'vite';

const config = defineConfig({ plugins: [keelVite()] });

export default config;
`,
    ],
    [
      'plugins 以外のプロパティに置いている',
      `
import react from '@vitejs/plugin-react';
import { keelVite } from '@keel/config/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  other: [keelVite()],
});
`,
    ],
    [
      'トップレベルで呼び出しているが plugins に入れていない',
      `
import react from '@vitejs/plugin-react';
import { keelVite } from '@keel/config/vite';
import { defineConfig } from 'vite';

keelVite();

export default defineConfig({
  plugins: [react()],
});
`,
    ],
    [
      '関数形式の defineConfig で条件分岐した片方しか keelVite() を含まない',
      `
import react from '@vitejs/plugin-react';
import { keelVite } from '@keel/config/vite';
import { defineConfig } from 'vite';

export default defineConfig(({ mode }) => {
  if (mode === 'development') {
    return { plugins: [react()] };
  }
  return { plugins: [react(), keelVite()] };
});
`,
    ],
    [
      '関数形式の defineConfig が三項演算子でオブジェクトを切り替えている',
      `
import { keelVite } from '@keel/config/vite';
import { defineConfig } from 'vite';

export default defineConfig(({ mode }) =>
  mode === 'production' ? { plugins: [keelVite()] } : { plugins: [] },
);
`,
    ],
    [
      '関数形式の defineConfig にフォールスルー経路がある',
      `
import { keelVite } from '@keel/config/vite';
import { defineConfig } from 'vite';

export default defineConfig(({ mode }) => {
  if (mode === 'production') {
    return { plugins: [keelVite()] };
  }
});
`,
    ],
    [
      'plugins の後ろにスプレッドがあり上書きされ得る',
      `
import { keelVite } from '@keel/config/vite';
import { defineConfig } from 'vite';

const overrides = {};

export default defineConfig({
  plugins: [keelVite()],
  ...overrides,
});
`,
    ],
    [
      '後続の plugins プロパティで上書きされている',
      `
import react from '@vitejs/plugin-react';
import { keelVite } from '@keel/config/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [keelVite()],
  plugins: [react()],
});
`,
    ],
    [
      'vite 由来ではない自作 defineConfig 関数を使っている',
      `
import { keelVite } from '@keel/config/vite';

const defineConfig = () => ({});

export default defineConfig({
  plugins: [keelVite()],
});
`,
    ],
    [
      'default export が存在しない',
      `
import { keelVite } from '@keel/config/vite';

export const config = { plugins: [keelVite()] };
`,
    ],
    [
      '構文エラーを含む',
      `
import { keelVite } from '@keel/config/vite';
export default defineConfig({ plugins: [keelVite(
`,
    ],
  ])('不合格: %s', (_label, source) => {
    const result = inspectViteConfigSource(source, 'vite.config.ts');

    expect(result.kind).toBe('invalid');
    if (result.kind === 'invalid') {
      expect(result.message).toContain('@keel/config/vite');
      expect(result.message).toContain('keelVite()');
      expect(result.message).toContain('plugins');
    }
  });
});

describe('runWebBundleCheck', () => {
  it('apps/web ディレクトリが無い場合は skipped を返す', async () => {
    const cwd = DirectoryPathSchema.parse(createTempProject());

    const check = (await runWebBundleCheck(cwd))._unsafeUnwrap();

    expect(check).toMatchObject({
      name: 'web-bundle',
      status: 'skipped',
      ok: true,
      skipped: true,
      exitCode: 0,
      reason: expect.stringContaining('apps/web'),
    });
  });

  it('apps/web はあるが package.json が無い場合は fail-closed で失敗する', async () => {
    const cwd = DirectoryPathSchema.parse(createTempProject());
    mkdirSync(join(cwd, 'apps', 'web'), { recursive: true });

    const check = (await runWebBundleCheck(cwd))._unsafeUnwrap();

    expect(check).toMatchObject({
      name: 'web-bundle',
      status: 'failed',
      ok: false,
      exitCode: 2,
    });
    expect(check.stderr).toContain('apps/web/package.json');
  });

  it('apps/web/package.json が壊れた JSON の場合は失敗する', async () => {
    const cwd = DirectoryPathSchema.parse(createTempProject());
    mkdirSync(join(cwd, 'apps', 'web'), { recursive: true });
    writeFileSync(join(cwd, 'apps', 'web', 'package.json'), '{broken');

    const check = (await runWebBundleCheck(cwd))._unsafeUnwrap();

    expect(check).toMatchObject({
      name: 'web-bundle',
      status: 'failed',
      ok: false,
      exitCode: 2,
    });
    expect(check.stderr).toContain('apps/web/package.json');
  });

  it('apps/web/package.json が @keel/ui に依存していない場合は skipped を返す', async () => {
    const cwd = DirectoryPathSchema.parse(createTempProject());
    writeWebProject(cwd, { name: 'web', dependencies: { react: '^19.2.0' } });

    const check = (await runWebBundleCheck(cwd))._unsafeUnwrap();

    expect(check).toMatchObject({
      name: 'web-bundle',
      status: 'skipped',
      ok: true,
      skipped: true,
      exitCode: 0,
      reason: expect.stringContaining('@keel/ui'),
    });
    if (check.status === 'skipped') {
      expect(check.reason).toContain('node_modules/@keel/ui');
    }
  });

  it.each(['dependencies', 'devDependencies', 'peerDependencies'])(
    '%s に @keel/ui があり vite.config が見つからない場合は失敗する',
    async (field) => {
      const cwd = DirectoryPathSchema.parse(createTempProject());
      writeWebProject(cwd, { name: 'web', [field]: { '@keel/ui': '^0.1.0' } });

      const check = (await runWebBundleCheck(cwd))._unsafeUnwrap();

      expect(check).toMatchObject({
        name: 'web-bundle',
        status: 'failed',
        ok: false,
        exitCode: 2,
      });
      expect(check.stderr).toContain('apps/web/vite.config.{ts,mts,cts,js,mjs,cjs}');
      expect(check.stderr).toContain('@keel/config/vite');
      expect(check.stderr).toContain('keelVite()');
    },
  );

  it('複数の vite.config.* が存在する場合は曖昧さを許さず失敗する', async () => {
    const cwd = DirectoryPathSchema.parse(createTempProject());
    writeWebProject(
      cwd,
      { name: 'web', dependencies: { '@keel/ui': '^0.1.0' } },
      {
        'vite.config.ts': VALID_VITE_CONFIG,
        'vite.config.mjs': VALID_VITE_CONFIG,
      },
    );

    const check = (await runWebBundleCheck(cwd))._unsafeUnwrap();

    expect(check).toMatchObject({
      name: 'web-bundle',
      status: 'failed',
      ok: false,
      exitCode: 2,
    });
    expect(check.stderr).toContain('vite.config.ts');
    expect(check.stderr).toContain('vite.config.mjs');
  });

  it('vite.config.ts が読み込めない場合は失敗する', async () => {
    const cwd = DirectoryPathSchema.parse(createTempProject());
    writeWebProject(cwd, { name: 'web', dependencies: { '@keel/ui': '^0.1.0' } });
    mkdirSync(join(cwd, 'apps', 'web', 'vite.config.ts'));

    const check = (await runWebBundleCheck(cwd))._unsafeUnwrap();

    expect(check).toMatchObject({
      name: 'web-bundle',
      status: 'failed',
      ok: false,
      exitCode: 2,
    });
    expect(check.stderr).toContain('apps/web/vite.config.ts');
  });

  it.each(['vite.config.ts', 'vite.config.mts', 'vite.config.js', 'vite.config.mjs'])(
    '%s に keelVite() が直接入っている場合は成功する',
    async (fileName) => {
      const cwd = DirectoryPathSchema.parse(createTempProject());
      writeWebProject(
        cwd,
        { name: 'web', type: 'module', dependencies: { '@keel/ui': '^0.1.0' } },
        { [fileName]: VALID_VITE_CONFIG },
      );

      const check = (await runWebBundleCheck(cwd))._unsafeUnwrap();

      expect(check).toMatchObject({
        name: 'web-bundle',
        status: 'passed',
        ok: true,
        exitCode: 0,
      });
    },
  );

  it.each(['vite.config.ts', 'vite.config.js'])(
    'apps/web/package.json に "type": "module" がない場合、%s に keelVite() が直接入っていても CommonJS 扱いのため失敗し "type": "module" の設定を案内する',
    async (fileName) => {
      const cwd = DirectoryPathSchema.parse(createTempProject());
      writeWebProject(
        cwd,
        { name: 'web', dependencies: { '@keel/ui': '^0.1.0' } },
        { [fileName]: VALID_VITE_CONFIG },
      );

      const check = (await runWebBundleCheck(cwd))._unsafeUnwrap();

      expect(check).toMatchObject({
        name: 'web-bundle',
        status: 'failed',
        ok: false,
        exitCode: 1,
      });
      expect(check.stderr).toContain(`apps/web/${fileName}`);
      expect(check.stderr).toContain('ESM 専用');
      expect(check.stderr).toContain('CommonJS');
      expect(check.stderr).toContain('apps/web/package.json');
      expect(check.stderr).toContain('"type": "module"');
      expect(check.stderr).toContain('apps/web/vite.config.ts');
      expect(check.stderr).toContain('@keel/config/vite');
      expect(check.stderr).toContain('keelVite()');
    },
  );

  it.each(['vite.config.mts', 'vite.config.mjs'])(
    'apps/web/package.json に "type": "module" がなくても %s に keelVite() が直接入っている場合は成功する',
    async (fileName) => {
      const cwd = DirectoryPathSchema.parse(createTempProject());
      writeWebProject(
        cwd,
        { name: 'web', dependencies: { '@keel/ui': '^0.1.0' } },
        { [fileName]: VALID_VITE_CONFIG },
      );

      const check = (await runWebBundleCheck(cwd))._unsafeUnwrap();

      expect(check).toMatchObject({
        name: 'web-bundle',
        status: 'passed',
        ok: true,
        exitCode: 0,
      });
    },
  );

  it('keelVite() が不足しており Node 解決で @keel/ui の peer 実体が分離している場合は診断に peer 名を含め cwd 絶対パスを含めない', async () => {
    const cwd = DirectoryPathSchema.parse(createTempProject());
    const externalKeelUiDir = join(createTempProject(), 'packages', 'ui');
    writeJson(join(externalKeelUiDir, 'package.json'), {
      name: '@keel/ui',
      version: '0.1.0',
      peerDependencies: {
        '@tanstack/react-query': '^5.0.0',
        neverthrow: '^8.2.0',
        react: '^19.2.0',
      },
    });
    writeJson(join(externalKeelUiDir, 'node_modules', '@tanstack', 'react-query', 'package.json'), {
      name: '@tanstack/react-query',
      version: '5.76.0',
    });
    writeJson(join(externalKeelUiDir, 'node_modules', 'neverthrow', 'package.json'), {
      name: 'neverthrow',
      version: '8.2.0',
    });

    const sharedReactDir = join(cwd, 'node_modules', 'react');
    writeJson(join(sharedReactDir, 'package.json'), { name: 'react', version: '19.2.0' });
    mkdirSync(join(externalKeelUiDir, 'node_modules'), { recursive: true });
    symlinkSync(sharedReactDir, join(externalKeelUiDir, 'node_modules', 'react'), 'dir');

    writeJson(
      join(cwd, 'apps', 'web', 'node_modules', '@tanstack', 'react-query', 'package.json'),
      {
        name: '@tanstack/react-query',
        version: '5.76.0',
      },
    );
    writeJson(join(cwd, 'apps', 'web', 'node_modules', 'neverthrow', 'package.json'), {
      name: 'neverthrow',
      version: '8.2.0',
    });
    mkdirSync(join(cwd, 'apps', 'web', 'node_modules', '@keel'), { recursive: true });
    symlinkSync(externalKeelUiDir, join(cwd, 'apps', 'web', 'node_modules', '@keel', 'ui'), 'dir');

    writeWebProject(
      cwd,
      { name: 'web', type: 'module', dependencies: { '@keel/ui': 'link:../packages/ui' } },
      {
        'vite.config.ts': `
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
export default defineConfig({ plugins: [react()] });
`,
      },
    );

    const check = (await runWebBundleCheck(cwd))._unsafeUnwrap();

    expect(check).toMatchObject({
      name: 'web-bundle',
      status: 'failed',
      ok: false,
      exitCode: 1,
    });
    expect(check.stderr).toContain('@keel/config/vite');
    expect(check.stderr).toContain('keelVite()');
    expect(check.stderr).toMatch(/分離している peer 依存: @tanstack\/react-query, neverthrow$/);
    expect(check.stderr).not.toContain(cwd);
    expect(check.stderr).not.toContain(externalKeelUiDir);
  });

  it('Node 解決で peer 実体が分離していても keelVite() が設定されていれば成功する', async () => {
    const cwd = DirectoryPathSchema.parse(createTempProject());
    const externalKeelUiDir = join(createTempProject(), 'packages', 'ui');
    writeJson(join(externalKeelUiDir, 'package.json'), {
      name: '@keel/ui',
      version: '0.1.0',
      peerDependencies: { '@tanstack/react-query': '^5.0.0' },
    });
    writeJson(join(externalKeelUiDir, 'node_modules', '@tanstack', 'react-query', 'package.json'), {
      name: '@tanstack/react-query',
      version: '5.76.0',
    });
    writeJson(
      join(cwd, 'apps', 'web', 'node_modules', '@tanstack', 'react-query', 'package.json'),
      {
        name: '@tanstack/react-query',
        version: '5.76.0',
      },
    );
    mkdirSync(join(cwd, 'apps', 'web', 'node_modules', '@keel'), { recursive: true });
    symlinkSync(externalKeelUiDir, join(cwd, 'apps', 'web', 'node_modules', '@keel', 'ui'), 'dir');
    writeWebProject(
      cwd,
      { name: 'web', type: 'module', dependencies: { '@keel/ui': 'link:../packages/ui' } },
      { 'vite.config.ts': VALID_VITE_CONFIG },
    );

    const check = (await runWebBundleCheck(cwd))._unsafeUnwrap();

    expect(check).toMatchObject({
      name: 'web-bundle',
      status: 'passed',
      ok: true,
      exitCode: 0,
    });
  });

  it('apps/web/package.json に @keel/ui 宣言がなくてもルート node_modules/@keel/ui に実体があり keelVite() が無い場合は失敗する', async () => {
    const cwd = DirectoryPathSchema.parse(createTempProject());
    writeJson(join(cwd, 'node_modules', '@keel', 'ui', 'package.json'), {
      name: '@keel/ui',
      version: '0.1.0',
    });
    writeWebProject(
      cwd,
      { name: 'web', type: 'module', dependencies: { react: '^19.2.0' } },
      {
        'vite.config.ts': `
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
export default defineConfig({ plugins: [react()] });
`,
      },
    );

    const check = (await runWebBundleCheck(cwd))._unsafeUnwrap();

    expect(check).toMatchObject({
      name: 'web-bundle',
      status: 'failed',
      ok: false,
      exitCode: 1,
    });
    expect(check.stderr).toContain('@keel/config/vite');
    expect(check.stderr).toContain('keelVite()');
  });

  it('apps/web/package.json に @keel/ui 宣言がなくてもルート node_modules/@keel/ui に実体があり keelVite() がある場合は成功する', async () => {
    const cwd = DirectoryPathSchema.parse(createTempProject());
    writeJson(join(cwd, 'node_modules', '@keel', 'ui', 'package.json'), {
      name: '@keel/ui',
      version: '0.1.0',
    });
    writeWebProject(
      cwd,
      { name: 'web', type: 'module', dependencies: { react: '^19.2.0' } },
      { 'vite.config.ts': VALID_VITE_CONFIG },
    );

    const check = (await runWebBundleCheck(cwd))._unsafeUnwrap();

    expect(check).toMatchObject({
      name: 'web-bundle',
      status: 'passed',
      ok: true,
      exitCode: 0,
    });
  });

  it('apps/web/package.json に @keel/ui 宣言がなくても apps/web/node_modules/@keel/ui に実体があり keelVite() が無い場合は失敗する', async () => {
    const cwd = DirectoryPathSchema.parse(createTempProject());
    writeJson(join(cwd, 'apps', 'web', 'node_modules', '@keel', 'ui', 'package.json'), {
      name: '@keel/ui',
      version: '0.1.0',
    });
    writeWebProject(
      cwd,
      { name: 'web', type: 'module', dependencies: { react: '^19.2.0' } },
      {
        'vite.config.ts': `
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
export default defineConfig({ plugins: [react()] });
`,
      },
    );

    const check = (await runWebBundleCheck(cwd))._unsafeUnwrap();

    expect(check).toMatchObject({
      name: 'web-bundle',
      status: 'failed',
      ok: false,
      exitCode: 1,
    });
    expect(check.stderr).toContain('@keel/config/vite');
    expect(check.stderr).toContain('keelVite()');
  });

  it('vite.config.cjs と keelVite() 入りの vite.config.mts が併存する場合は両方のファイル名を示して失敗する', async () => {
    const cwd = DirectoryPathSchema.parse(createTempProject());
    writeWebProject(
      cwd,
      { name: 'web', dependencies: { '@keel/ui': '^0.1.0' } },
      {
        'vite.config.cjs': 'module.exports = { plugins: [] };\n',
        'vite.config.mts': VALID_VITE_CONFIG,
      },
    );

    const check = (await runWebBundleCheck(cwd))._unsafeUnwrap();

    expect(check).toMatchObject({
      name: 'web-bundle',
      status: 'failed',
      ok: false,
      exitCode: 2,
    });
    expect(check.stderr).toContain('vite.config.cjs');
    expect(check.stderr).toContain('vite.config.mts');
  });

  it('vite.config.cjs だけで module.exports 形式の場合は vite.config.ts への移行と keelVite() の組み込みを示して失敗する', async () => {
    const cwd = DirectoryPathSchema.parse(createTempProject());
    writeWebProject(
      cwd,
      { name: 'web', dependencies: { '@keel/ui': '^0.1.0' } },
      {
        'vite.config.cjs': 'module.exports = { plugins: [] };\n',
      },
    );

    const check = (await runWebBundleCheck(cwd))._unsafeUnwrap();

    expect(check).toMatchObject({
      name: 'web-bundle',
      status: 'failed',
      ok: false,
      exitCode: 1,
    });
    expect(check.stderr).not.toContain('見つかりません');
    expect(check.stderr).toContain('apps/web/vite.config.cjs');
    expect(check.stderr).toContain('CommonJS');
    expect(check.stderr).toContain('apps/web/package.json');
    expect(check.stderr).toContain('"type": "module"');
    expect(check.stderr).toContain('apps/web/vite.config.ts');
    expect(check.stderr).toContain('@keel/config/vite');
    expect(check.stderr).toContain('keelVite()');
  });

  it('vite.config.cts だけで export default に keelVite() を直接組み込んでいても ESM 専用のため vite.config.ts への移行を示して失敗する', async () => {
    const cwd = DirectoryPathSchema.parse(createTempProject());
    writeWebProject(
      cwd,
      { name: 'web', dependencies: { '@keel/ui': '^0.1.0' } },
      {
        'vite.config.cts': VALID_VITE_CONFIG,
      },
    );

    const check = (await runWebBundleCheck(cwd))._unsafeUnwrap();

    expect(check).toMatchObject({
      name: 'web-bundle',
      status: 'failed',
      ok: false,
      exitCode: 1,
    });
    expect(check.stderr).toContain('apps/web/vite.config.cts');
    expect(check.stderr).toContain('ESM 専用');
    expect(check.stderr).toContain('CommonJS');
    expect(check.stderr).toContain('apps/web/package.json');
    expect(check.stderr).toContain('"type": "module"');
    expect(check.stderr).toContain('apps/web/vite.config.ts');
    expect(check.stderr).toContain('@keel/config/vite');
    expect(check.stderr).toContain('keelVite()');
    expect(check.stderr).not.toContain('apps/web/vite.config.cts の plugins 配列');
  });

  it('vite.config.cjs だけで export default に keelVite() を直接組み込んでいても ESM 専用のため vite.config.ts への移行を示して失敗する', async () => {
    const cwd = DirectoryPathSchema.parse(createTempProject());
    writeWebProject(
      cwd,
      { name: 'web', dependencies: { '@keel/ui': '^0.1.0' } },
      {
        'vite.config.cjs': VALID_VITE_CONFIG,
      },
    );

    const check = (await runWebBundleCheck(cwd))._unsafeUnwrap();

    expect(check).toMatchObject({
      name: 'web-bundle',
      status: 'failed',
      ok: false,
      exitCode: 1,
    });
    expect(check.stderr).toContain('apps/web/vite.config.cjs');
    expect(check.stderr).toContain('ESM 専用');
    expect(check.stderr).toContain('CommonJS');
    expect(check.stderr).toContain('apps/web/package.json');
    expect(check.stderr).toContain('"type": "module"');
    expect(check.stderr).toContain('apps/web/vite.config.ts');
    expect(check.stderr).toContain('@keel/config/vite');
    expect(check.stderr).toContain('keelVite()');
    expect(check.stderr).not.toContain('apps/web/vite.config.cjs の plugins 配列');
  });

  it('vite.config.cts に export default があっても keelVite() がない場合は vite.config.cts への追記ではなく vite.config.ts への移行を示して失敗する', async () => {
    const cwd = DirectoryPathSchema.parse(createTempProject());
    writeWebProject(
      cwd,
      { name: 'web', dependencies: { '@keel/ui': '^0.1.0' } },
      {
        'vite.config.cts': `
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
export default defineConfig({ plugins: [react()] });
`,
      },
    );

    const check = (await runWebBundleCheck(cwd))._unsafeUnwrap();

    expect(check).toMatchObject({
      name: 'web-bundle',
      status: 'failed',
      ok: false,
      exitCode: 1,
    });
    expect(check.stderr).toContain('apps/web/vite.config.cts');
    expect(check.stderr).toContain('ESM 専用');
    expect(check.stderr).toContain('apps/web/vite.config.ts');
    expect(check.stderr).not.toContain('apps/web/vite.config.cts の plugins 配列');
  });

  it('ViteConfigFileNameSchema は Vite の DEFAULT_CONFIG_FILES と一致する 6 候補を定義している', () => {
    expect(ViteConfigFileNameSchema.options.toSorted()).toEqual([
      'vite.config.cjs',
      'vite.config.cts',
      'vite.config.js',
      'vite.config.mjs',
      'vite.config.mts',
      'vite.config.ts',
    ]);
  });
});
