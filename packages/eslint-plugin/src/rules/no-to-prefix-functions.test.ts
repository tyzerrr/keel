import tsParser from '@typescript-eslint/parser';
import { RuleTester } from '@typescript-eslint/rule-tester';
import { afterAll, describe, it } from 'vitest';
import { noToPrefixFunctionsRule } from './no-to-prefix-functions.js';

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

ruleTester.run('no-to-prefix-functions', noToPrefixFunctionsRule, {
  valid: [
    {
      name: 'newXxx や parseXxx の命名は許可される',
      filename: '/repo/packages/runtime/src/invoice.ts',
      code: 'export const newInvoice = () => ({}); export const parseInvoice = (raw: unknown) => raw;',
    },
    {
      name: 'to の直後が小文字または終端の関数名は許可される',
      filename: '/repo/packages/runtime/src/math.ts',
      code: 'export const total = (xs: readonly number[]) => xs.length; export function toggle(v: boolean) { return !v; } const to = () => 1;',
    },
    {
      name: '他オブジェクトのメソッド呼び出し (toString など) は報告されない',
      filename: '/repo/packages/runtime/src/format.ts',
      code: 'export const format = (value: number, date: Date) => `${value.toString()}:${date.toISOString()}`;',
    },
    {
      name: '関数ではない変数の toXxx 名は許可される',
      filename: '/repo/packages/runtime/src/mail.ts',
      code: "export const toAddress = 'user@example.com'; export const toDate = new Date();",
    },
    {
      name: 'allow オプションで許可した関数名は報告されない',
      filename: '/repo/packages/runtime/src/http-error.ts',
      options: [{ allow: ['toHttpResponse'] }],
      code: 'export const toHttpResponse = (error: unknown) => ({ status: 500, body: error });',
    },
  ],
  invalid: [
    {
      name: 'toXxx 形式の関数宣言はエラーになる',
      filename: '/repo/packages/runtime/src/invoice.ts',
      code: 'export function toInvoice(raw: unknown) { return raw; }',
      errors: [{ messageId: 'noToPrefix', data: { name: 'toInvoice' } }],
    },
    {
      name: 'toXxx 形式のアロー関数変数はエラーになる',
      filename: '/repo/packages/runtime/src/invoice.ts',
      code: 'export const toDto = (row: unknown) => row;',
      errors: [{ messageId: 'noToPrefix', data: { name: 'toDto' } }],
    },
    {
      name: 'toXxx 形式の関数式変数もエラーになる',
      filename: '/repo/packages/runtime/src/invoice.ts',
      code: 'const toMoney = function (value: number) { return value; };',
      errors: [{ messageId: 'noToPrefix', data: { name: 'toMoney' } }],
    },
    {
      name: 'allow 未指定時の toHttpResponse はエラーになる',
      filename: '/repo/packages/runtime/src/http-error.ts',
      code: 'export const toHttpResponse = (error: unknown) => ({ status: 500, body: error });',
      errors: [{ messageId: 'noToPrefix', data: { name: 'toHttpResponse' } }],
    },
    {
      name: 'ローカルスコープの toXxx アロー関数もエラーになる',
      filename: '/repo/packages/runtime/src/invoice.ts',
      code: 'export const run = () => { const toLabel = (id: string) => id; return toLabel("a"); };',
      errors: [{ messageId: 'noToPrefix', data: { name: 'toLabel' } }],
    },
  ],
});
