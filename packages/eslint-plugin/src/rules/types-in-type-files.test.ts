import tsParser from '@typescript-eslint/parser';
import { RuleTester } from '@typescript-eslint/rule-tester';
import { afterAll, describe, it } from 'vitest';
import { typesInTypeFilesRule } from './types-in-type-files.js';

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tsParser,
    ecmaVersion: 2023,
    sourceType: 'module',
    parserOptions: {
      ecmaFeatures: { jsx: true },
    },
  },
});

ruleTester.run('types-in-type-files', typesInTypeFilesRule, {
  valid: [
    {
      name: '*.type.ts での type / interface / enum 宣言は許可される',
      filename: '/repo/packages/runtime/src/invoice.type.ts',
      code: 'export type InvoiceId = string; export interface Invoice { readonly id: InvoiceId; } export enum Status { Draft }',
    },
    {
      name: '*.type.tsx での型宣言は許可される',
      filename: '/repo/packages/ui/src/Button.type.tsx',
      code: 'export interface ButtonProps { readonly label: string; } export type Variant = "primary" | "secondary";',
    },
    {
      name: '*.test.ts と *.test.tsx ではテスト用の型宣言が許可される',
      filename: '/repo/packages/runtime/src/invoice.test.ts',
      code: 'type Fixture = { readonly id: string }; interface MockRow { readonly name: string; } enum Mode { Test }',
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
      name: '通常 .ts ファイルの enum と const enum 宣言はエラーになる',
      filename: '/repo/packages/runtime/src/status.ts',
      code: 'export enum Status { Draft } const enum Kind { A }',
      errors: [{ messageId: 'typesInTypeFiles' }, { messageId: 'typesInTypeFiles' }],
    },
    {
      name: '関数内部のローカルな type 宣言も通常ファイルではエラーになる',
      filename: '/repo/packages/runtime/src/invoice.ts',
      code: 'export const compute = () => { type Local = { readonly a: number }; const value: Local = { a: 1 }; return value; };',
      errors: [{ messageId: 'typesInTypeFiles' }],
    },
  ],
});
