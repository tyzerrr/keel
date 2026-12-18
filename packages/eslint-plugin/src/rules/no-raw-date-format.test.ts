import tsParser from '@typescript-eslint/parser';
import { RuleTester } from '@typescript-eslint/rule-tester';
import { afterAll, describe, it } from 'vitest';
import { noRawDateFormatRule } from './no-raw-date-format.js';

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

ruleTester.run('no-raw-date-format', noRawDateFormatRule, {
  valid: [
    {
      name: '@keel/ui の DateTime コンポーネントによる表示は許可される',
      filename: '/repo/apps/web/src/features/invoice/View.tsx',
      code: "import { DateTime } from '@keel/ui'; export const View = ({ d }: { d: string }) => <DateTime testId='inv.date' value={d} />;",
    },
    {
      name: 'Intl.NumberFormat や toISOString の使用は許可される',
      filename: '/repo/apps/web/src/features/invoice/View.tsx',
      code: "const yen = new Intl.NumberFormat('ja-JP').format(1000); const iso = date.toISOString();",
    },
    {
      name: 'packages/ui 配下では DateTime コンポーネント実装のため許可される',
      filename: '/repo/packages/ui/src/DateTime.tsx',
      code: "const fmt = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo' }); const s = date.toLocaleDateString();",
    },
    {
      name: 'apps/api 配下は対象外として許可される',
      filename: '/repo/apps/api/src/export.ts',
      code: "const fmt = new Intl.DateTimeFormat('ja-JP'); const s = date.toLocaleString();",
    },
  ],
  invalid: [
    {
      name: 'toLocaleString の呼び出しはエラーになる',
      filename: '/repo/apps/web/src/features/invoice/View.tsx',
      code: 'export const View = ({ d }: { d: Date }) => <span>{d.toLocaleString()}</span>;',
      errors: [{ messageId: 'noRawDateFormat', data: { method: 'toLocaleString' } }],
    },
    {
      name: 'toLocaleDateString の呼び出しはエラーになる',
      filename: '/repo/apps/web/src/features/invoice/View.tsx',
      code: "export const View = ({ d }: { d: Date }) => <span>{d.toLocaleDateString('ja-JP')}</span>;",
      errors: [{ messageId: 'noRawDateFormat', data: { method: 'toLocaleDateString' } }],
    },
    {
      name: 'toLocaleTimeString の呼び出しはエラーになる',
      filename: '/repo/apps/web/src/features/invoice/View.tsx',
      code: 'export const View = ({ d }: { d: Date }) => <span>{d.toLocaleTimeString()}</span>;',
      errors: [{ messageId: 'noRawDateFormat', data: { method: 'toLocaleTimeString' } }],
    },
    {
      name: 'new Intl.DateTimeFormat の直接使用はエラーになる',
      filename: '/repo/apps/web/src/features/invoice/View.tsx',
      code: "const fmt = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo' });",
      errors: [{ messageId: 'noIntlDateTimeFormat' }],
    },
    {
      name: 'new なしの Intl.DateTimeFormat 呼び出しもエラーになる',
      filename: '/repo/apps/web/src/features/invoice/View.tsx',
      code: "const text = Intl.DateTimeFormat('ja-JP').format(date);",
      errors: [{ messageId: 'noIntlDateTimeFormat' }],
    },
    {
      name: 'globalThis.Intl.DateTimeFormat や参照のエイリアスもエラーになる',
      filename: '/repo/apps/web/src/features/invoice/View.tsx',
      code: "const a = globalThis.Intl.DateTimeFormat('ja-JP'); const Formatter = Intl.DateTimeFormat;",
      errors: [{ messageId: 'noIntlDateTimeFormat' }, { messageId: 'noIntlDateTimeFormat' }],
    },
  ],
});
