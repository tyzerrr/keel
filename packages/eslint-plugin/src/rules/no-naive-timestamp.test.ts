import tsParser from '@typescript-eslint/parser';
import { RuleTester } from '@typescript-eslint/rule-tester';
import { afterAll, describe, it } from 'vitest';
import { noNaiveTimestampRule } from './no-naive-timestamp.js';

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

ruleTester.run('no-naive-timestamp', noNaiveTimestampRule, {
  valid: [
    {
      name: 'withTimezone: true を指定した timestamp は許可される',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "const col = timestamp('issued_at', { withTimezone: true });",
    },
    {
      name: '他オプションと併用して withTimezone: true を指定した場合も許可される',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "const col = timestamp('issued_at', { mode: 'date', withTimezone: true });",
    },
    {
      name: 'timestamp 以外のカラム定義関数は対象外',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "const col = text('invoice_number');",
    },
  ],
  invalid: [
    {
      name: 'オプションなしの timestamp はエラーになる',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "const col = timestamp('issued_at');",
      errors: [{ messageId: 'requireTimezone' }],
    },
    {
      name: '空オブジェクトを渡した timestamp はエラーになる',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "const col = timestamp('issued_at', {});",
      errors: [{ messageId: 'requireTimezone' }],
    },
    {
      name: 'withTimezone: false を指定した timestamp はエラーになる',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "const col = timestamp('issued_at', { withTimezone: false });",
      errors: [{ messageId: 'requireTimezone' }],
    },
    {
      name: 'withTimezone に変数や式を渡した timestamp はエラーになる',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "const col = timestamp('issued_at', { withTimezone: useTz });",
      errors: [{ messageId: 'requireTimezone' }],
    },
    {
      name: '第 2 引数がオブジェクトリテラルでない timestamp はエラーになる',
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "const col = timestamp('issued_at', options);",
      errors: [{ messageId: 'requireTimezone' }],
    },
  ],
});
