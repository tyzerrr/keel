import tsParser from '@typescript-eslint/parser';
import { RuleTester } from '@typescript-eslint/rule-tester';
import { afterAll, describe, it } from 'vitest';
import { noFunctionsInTypeFilesRule } from './no-functions-in-type-files.js';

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

ruleTester.run('no-functions-in-type-files', noFunctionsInTypeFilesRule, {
  valid: [
    {
      name: '型定義と関数型のプロパティシグネチャは許可される',
      filename: '/repo/packages/runtime/src/invoice.type.ts',
      code: 'export type InvoiceId = string; export interface Handler { readonly run: (id: InvoiceId) => void; }',
    },
    {
      name: 'Zod スキーマ定数と refine / transform のインラインコールバックは許可される',
      filename: '/repo/packages/runtime/src/invoice.type.ts',
      code: `
        import { z } from 'zod';
        export const InvoiceIdSchema = z.string().refine((value) => value.length > 0);
        export const TrimmedSchema = z.string().transform((value) => value.trim());
        export type InvoiceId = z.infer<typeof InvoiceIdSchema>;
      `,
    },
    {
      name: '関数ではないモジュール定数は許可される',
      filename: '/repo/packages/runtime/src/roles.type.ts',
      code: "export const ROLES = ['admin', 'viewer'];",
    },
    {
      name: '通常ファイル (*.ts / *.tsx) では関数宣言・アロー関数が許可される',
      filename: '/repo/packages/runtime/src/invoice.ts',
      code: 'export function helper() { return 1; } export const run = () => 2;',
    },
  ],
  invalid: [
    {
      name: '*.type.ts 内の関数宣言はエラーになる',
      filename: '/repo/packages/runtime/src/invoice.type.ts',
      code: 'function helper() { return 1; }',
      errors: [{ messageId: 'noFunctionInTypeFile' }],
    },
    {
      name: '*.type.tsx 内の export された関数宣言はエラーになる',
      filename: '/repo/packages/ui/src/Button.type.tsx',
      code: 'export function renderLabel() { return <span />; }',
      errors: [{ messageId: 'noFunctionInTypeFile' }],
    },
    {
      name: '*.type.ts 内のモジュールレベルのアロー関数変数はエラーになる',
      filename: '/repo/packages/runtime/src/invoice.type.ts',
      code: 'export const newInvoice = (id: string) => ({ id });',
      errors: [{ messageId: 'noFunctionInTypeFile' }],
    },
    {
      name: '*.type.ts 内のモジュールレベルの関数式変数はエラーになる',
      filename: '/repo/packages/runtime/src/invoice.type.ts',
      code: 'const parseInvoice = function (id: string) { return id; };',
      errors: [{ messageId: 'noFunctionInTypeFile' }],
    },
    {
      name: 'satisfies で型チェックされたモジュールレベル関数もエラーになる',
      filename: '/repo/packages/runtime/src/invoice.type.ts',
      code: 'export const fn = ((x: number) => x) satisfies unknown;',
      errors: [{ messageId: 'noFunctionInTypeFile' }],
    },
    {
      name: 'export default のアロー関数や関数宣言もエラーになる',
      filename: '/repo/packages/runtime/src/invoice.type.ts',
      code: 'export default () => 1;',
      errors: [{ messageId: 'noFunctionInTypeFile' }],
    },
  ],
});
