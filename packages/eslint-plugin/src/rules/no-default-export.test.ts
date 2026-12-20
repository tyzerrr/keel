import tsParser from '@typescript-eslint/parser';
import { RuleTester } from '@typescript-eslint/rule-tester';
import { TSESLint } from '@typescript-eslint/utils';
import { afterAll, describe, expect, it } from 'vitest';
import { noDefaultExportRule } from './no-default-export.js';

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tsParser,
    ecmaVersion: 2023,
    sourceType: 'module',
  },
});

const filename = '/repo/packages/runtime/src/invoice.ts';

ruleTester.run('no-default-export', noDefaultExportRule, {
  valid: [
    {
      name: '名前付きエクスポートは許可される',
      filename,
      code: 'export const invoice = 1; export function newInvoice() { return invoice; }',
    },
    {
      name: 'default 以外の再エクスポートや別名エクスポートは許可される',
      filename,
      code: "const a = 1; export { a, a as invoice }; export { default as helper } from './other.js'; export * as utils from './other.js';",
    },
    {
      name: '設定ファイル (*.config.ts) はデフォルトで許可される',
      filename: '/repo/packages/ui/vitest.config.ts',
      code: 'export default { test: {} };',
    },
    {
      name: 'ルート直下の eslint.config.js はデフォルトで許可される',
      filename: 'eslint.config.js',
      code: 'export default [];',
    },
    {
      name: '設定ファイルの型宣言 (eslint.config.d.mts) はデフォルトで許可される',
      filename: '/repo/packages/config/presets/eslint.config.d.mts',
      code: 'declare const config: readonly unknown[]; export default config;',
    },
    {
      name: 'eslint-plugin のエントリポイント (packages/eslint-plugin/src/index.ts) はデフォルトで許可される',
      filename: '/repo/packages/eslint-plugin/src/index.ts',
      code: 'const plugin = {}; export default plugin;',
    },
    {
      name: 'Windows パス区切りの設定ファイルも許可される',
      filename: 'C:\\repo\\packages\\config\\presets\\eslint.config.mjs',
      code: 'export default [];',
    },
    {
      name: 'allowFiles に指定したファイルは許可される',
      filename: '/repo/apps/web/src/router.tsx',
      options: [{ allowFiles: ['apps/web/src/router.tsx'] }],
      code: 'const router = {}; export default router;',
    },
  ],
  invalid: [
    {
      name: '関数宣言の export default は禁止',
      filename,
      code: 'export default function issueInvoice() { return 1; }',
      errors: [{ messageId: 'noDefaultExport' }],
    },
    {
      name: 'クラスの export default は禁止',
      filename,
      code: 'export default class Invoice {}',
      errors: [{ messageId: 'noDefaultExport' }],
    },
    {
      name: '式の export default は禁止',
      filename,
      code: 'export default 1;',
      errors: [{ messageId: 'noDefaultExport' }],
    },
    {
      name: 'export { foo as default } は禁止',
      filename,
      code: 'const foo = 1; export { foo as default };',
      errors: [{ messageId: 'noDefaultExport' }],
    },
    {
      name: "文字列リテラルでの export { foo as 'default' } は禁止",
      filename,
      code: "const foo = 1; export { foo as 'default' };",
      errors: [{ messageId: 'noDefaultExport' }],
    },
    {
      name: '再エクスポートによる export { default } from は禁止',
      filename,
      code: "export { default } from './other.js';",
      errors: [{ messageId: 'noDefaultExport' }],
    },
    {
      name: '再エクスポートによる export { foo as default } from は禁止',
      filename,
      code: "export { foo as default } from './other.js';",
      errors: [{ messageId: 'noDefaultExport' }],
    },
    {
      name: '型のみの export type { Foo as default } も禁止',
      filename,
      code: 'type Foo = { readonly id: string }; export type { Foo as default };',
      errors: [{ messageId: 'noDefaultExport' }],
    },
    {
      name: '名前空間再エクスポートによる export * as default も禁止',
      filename,
      code: "export * as default from './other.js';",
      errors: [{ messageId: 'noDefaultExport' }],
    },
    {
      name: 'config.ts のように *.config.* でないファイルは対象',
      filename: '/repo/packages/runtime/src/config.ts',
      code: 'export default { port: 3000 };',
      errors: [{ messageId: 'noDefaultExport' }],
    },
    {
      name: 'allowFiles に含まれないファイルは対象',
      filename: '/repo/apps/web/src/main.tsx',
      options: [{ allowFiles: ['apps/web/src/router.tsx'] }],
      code: 'export default 1;',
      errors: [{ messageId: 'noDefaultExport' }],
    },
  ],
});

const linter = new TSESLint.Linter({ configType: 'flat', cwd: '/repo' });

const lintWithAllowFiles = (allowFiles: readonly string[]) =>
  linter.verify(
    'export const value = 1;',
    {
      files: ['**/*.{ts,tsx,mts,cts}'],
      plugins: { keel: { rules: { 'no-default-export': noDefaultExportRule } } },
      rules: { 'keel/no-default-export': ['error', { allowFiles }] },
    },
    '/repo/apps/web/src/router.tsx',
  );

describe('no-default-export の allowFiles オプション', () => {
  it.each([
    ['*'],
    ['/'],
    ['**/*.ts'],
    ['index.ts'],
    ['../a.ts'],
    ['src/'],
    ['/repo/apps/web/src/router.tsx'],
    ['apps/*/src/router.tsx'],
  ])('広すぎる・不正なパターン %s はスキーマ検証で拒否される', (pattern) => {
    expect(() => lintWithAllowFiles([pattern])).toThrow(/no-default-export/);
  });

  it('リポジトリ相対のファイルパスは設定できる', () => {
    expect(
      lintWithAllowFiles([
        'apps/web/src/router.tsx',
        'packages/config/presets/eslint.config.d.mts',
      ]),
    ).toEqual([]);
  });
});
