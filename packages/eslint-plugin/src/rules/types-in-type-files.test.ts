import { newRuleTester } from '../testing/rule-tester.ts';
import { typesInTypeFilesRule } from './types-in-type-files.ts';

const ruleTester = newRuleTester();

const typeCode = 'export type InvoiceId = string;';

const EXEMPT_FILES: readonly string[] = [
  '/repo/src/a.type.ts',
  '/repo/src/a.type.tsx',
  '/repo/src/a.type.mts',
  '/repo/src/a.type.cts',
  '/repo/src/a.test.ts',
  '/repo/src/a.test.tsx',
  '/repo/src/a.test.mts',
  '/repo/src/a.test.cts',
  '/repo/src/a.spec.ts',
  '/repo/src/a.spec.tsx',
  '/repo/src/a.spec.mts',
  '/repo/src/a.spec.cts',
  '/repo/src/a.d.ts',
  '/repo/src/a.d.mts',
  '/repo/src/a.d.cts',
  'C:\\repo\\src\\a.type.ts',
  'C:\\repo\\src\\a.test.ts',
  'C:\\repo\\src\\a.d.ts',
];

const CHECKED_FILES: readonly string[] = [
  '/repo/src/a.test.js',
  '/repo/src/a.test.jsx',
  '/repo/src/a.test.mjs',
  '/repo/src/a.test.cjs',
  '/repo/src/a.spec.js',
  '/repo/src/a.spec.jsx',
  '/repo/src/a.spec.mjs',
  '/repo/src/a.spec.cjs',
  '/repo/src/a.type.js',
  '/repo/src/a.ts',
  '/repo/src/a.tsx',
  '/repo/src/a.mts',
  '/repo/src/test.ts',
  '/repo/src/type.ts',
  '/repo/src/a.testing.ts',
  '/repo/src/a.test.util.ts',
  '/repo/src/a.test.ts/b.ts',
  'C:\\repo\\src\\a.ts',
  'C:\\repo\\src\\a.test.js',
];

ruleTester.run('types-in-type-files', typesInTypeFilesRule, {
  valid: [
    ...EXEMPT_FILES.map((filename) => ({
      name: `${filename} は免除される`,
      filename,
      code: typeCode,
    })),
    {
      name: '*.type.ts での type / interface 宣言は許可される',
      filename: '/repo/packages/runtime/src/invoice.type.ts',
      code: 'export type InvoiceId = string; export interface Invoice { readonly id: InvoiceId; }',
    },
    {
      name: '*.type.tsx での型宣言は許可される',
      filename: '/repo/packages/ui/src/Button.type.tsx',
      code: 'export interface ButtonProps { readonly label: string; } export type Variant = "primary" | "secondary";',
    },
    {
      name: '*.test.ts と *.test.tsx ではテスト用の型宣言が許可される',
      filename: '/repo/packages/runtime/src/invoice.test.ts',
      code: 'type Fixture = { readonly id: string }; interface MockRow { readonly name: string; }',
    },
    {
      name: '*.type.mts での型宣言は許可される',
      filename: '/repo/packages/runtime/src/invoice.type.mts',
      code: 'export type InvoiceId = string;',
    },
    {
      name: '*.type.cts での型宣言は許可される',
      filename: '/repo/packages/runtime/src/invoice.type.cts',
      code: 'export interface Invoice { readonly id: string; }',
    },
    {
      name: '*.test.mts でのテスト用型宣言は許可される',
      filename: '/repo/packages/runtime/src/invoice.test.mts',
      code: 'type Fixture = { readonly id: string };',
    },
    {
      name: 'Playwright の *.spec.ts でのフィクスチャ型宣言は許可される',
      filename: '/repo/apps/web/e2e/invoice.spec.ts',
      code: 'type Fixture = { readonly tenantId: string };',
    },
    {
      name: '*.spec.tsx での型宣言は許可される',
      filename: '/repo/packages/ui/src/Button.spec.tsx',
      code: 'interface Case { readonly title: string; }',
    },
    {
      name: '*.d.mts の型宣言ファイルは免除される',
      filename: '/repo/apps/web/src/env.d.mts',
      code: 'interface ImportMetaEnv { readonly VITE_API_URL: string; }',
    },
    {
      name: '公開境界 index.ts での export type 再 export は許可される',
      filename: '/repo/packages/runtime/src/index.ts',
      code: "export type { AppError } from './errors.type.js';",
    },
    {
      name: '*.test.tsx でもテスト用の型宣言が許可される',
      filename: '/repo/packages/ui/src/Button.test.tsx',
      code: 'type Case = { readonly title: string };',
    },
    {
      name: '*.d.ts の型宣言ファイルは免除される',
      filename: '/repo/apps/web/src/env.d.ts',
      code: 'interface ImportMetaEnv { readonly VITE_API_URL: string; } type GlobalId = string;',
    },
    {
      name: '引数や戻り値位置のインライン型リテラルは通常ファイルでも許可される',
      filename: '/repo/packages/runtime/src/errors.ts',
      code: 'export const make = (input: { readonly field: string; readonly message: string }): { readonly ok: boolean } => ({ ok: input.field.length > 0 });',
    },
    {
      name: 'import type や通常の関数実装は通常ファイルで許可される',
      filename: '/repo/packages/runtime/src/errors.ts',
      code: "import type { AppError } from './errors.type.js'; export const format = (err: AppError): string => err.kind;",
    },
  ],
  invalid: [
    ...CHECKED_FILES.map((filename) => ({
      name: `${filename} は免除されない`,
      filename,
      code: typeCode,
      errors: [{ messageId: 'typesInTypeFiles' as const }],
    })),
    {
      name: '通常 .ts ファイルの type エイリアス宣言はエラーになる',
      filename: '/repo/packages/runtime/src/invoice.ts',
      code: 'export type InvoiceId = string;',
      errors: [{ messageId: 'typesInTypeFiles' }],
    },
    {
      name: '通常 .tsx ファイルの interface 宣言はエラーになる',
      filename: '/repo/packages/ui/src/Button.tsx',
      code: 'export interface ButtonProps { readonly label: string; }',
      errors: [{ messageId: 'typesInTypeFiles' }],
    },
    {
      name: '通常 .ts ファイルの enum と const enum 宣言はリテラルユニオン型への置換を促すエラーになる',
      filename: '/repo/packages/runtime/src/status.ts',
      code: 'export enum Status { Draft } const enum Kind { A }',
      errors: [
        { messageId: 'enumNotAllowedInImplFiles' },
        { messageId: 'enumNotAllowedInImplFiles' },
      ],
    },
    {
      name: '関数内部のローカルな type 宣言も通常ファイルではエラーになる',
      filename: '/repo/packages/runtime/src/invoice.ts',
      code: 'export const compute = () => { type Local = { readonly a: number }; const value: Local = { a: 1 }; return value; };',
      errors: [{ messageId: 'typesInTypeFiles' }],
    },
  ],
});
