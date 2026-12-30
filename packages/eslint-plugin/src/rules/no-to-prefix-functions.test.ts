import tsParser from '@typescript-eslint/parser';
import { TSESLint } from '@typescript-eslint/utils';
import { describe, expect, it } from 'vitest';
import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { noToPrefixFunctionsRule } from './no-to-prefix-functions.ts';

const ruleTester = newRuleTester();

const INVOICE_FILE = '/repo/packages/runtime/src/invoice.ts';

ruleTester.run('no-to-prefix-functions', noToPrefixFunctionsRule, {
  valid: [
    ...newBypassSnippets({
      target: 'address',
      prelude: "const address = 'a@b.com';",
      use: (x) => `export const toAddress = ${x}; export const mail = { toOwner: ${x} };`,
      filename: INVOICE_FILE,
      covers: ['wrapper', 'branch', 'await', 'alias', 'cycle', 'container'],
    }),
    {
      name: '関数を呼び出した結果を持つ toXxx 変数は許可される',
      filename: INVOICE_FILE,
      code: 'const makeAddress = () => 1; export const toAddress = makeAddress(); export const toOwner = makeAddress.call(undefined);',
    },
    {
      name: 'import した値を既定値や別の値へのプロパティ参照に使う toXxx 変数は許可される',
      filename: INVOICE_FILE,
      code: "import { DEFAULT_ADDRESS, config } from './config'; export const read = (raw?: string) => { const toAddress = raw ?? DEFAULT_ADDRESS; const toOwner = config.owner; return [toAddress, toOwner]; };",
    },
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
    {
      name: '関数ではない値の別名 export は許可される',
      filename: '/repo/packages/runtime/src/mail.ts',
      code: "const address = 'a@b.com'; export { address as toAddress };",
    },
    {
      name: '同名のまま再 export する関数は宣言側でのみ判定される',
      filename: '/repo/packages/runtime/src/invoice.ts',
      code: 'const makeDto = (x: unknown) => x; export { makeDto };',
    },
    {
      name: '関数ではない値を参照する toXxx 変数は許可される',
      filename: '/repo/packages/runtime/src/mail.ts',
      code: "const address = 'a@b.com'; export const toAddress = address;",
    },
    {
      name: 'toJSON / toString / toLocaleString の標準プロトコルメソッドは許可される',
      filename: '/repo/packages/runtime/src/money.ts',
      code: "export const money = { toJSON() { return {}; }, toString: () => 'x', toLocaleString: function toLocaleString() { return 'y'; } };",
    },
    {
      name: '関数ではない値を持つ toXxx プロパティは許可される',
      filename: '/repo/packages/runtime/src/mail.ts',
      code: "export const mail = { toAddress: 'a@b.com' };",
    },
    {
      name: '他モジュールの関数を同名のまま再 export するのは宣言側でのみ判定される',
      filename: '/repo/packages/runtime/src/index.ts',
      code: "export { toDto } from './m'; import { makeDto } from './m'; export { makeDto };",
    },
    {
      name: '型のみの import を toXxx 名で別名 export するのは許可される',
      filename: '/repo/packages/runtime/src/index.ts',
      code: "import type { Dto } from './m'; export type { Dto as toDto }; export { type Row as toRow } from './m';",
    },
    {
      name: 'const のキーに置いた関数ではない値と、標準プロトコルのメソッドは許可される',
      filename: INVOICE_FILE,
      code: "const ADDRESS = 'toAddress'; const STRING = 'toString'; export const mail = { [ADDRESS]: 'a@b.com', [STRING]: () => 'x' };",
    },
  ],
  invalid: [
    ...newBypassCases({
      target: 'makeDto',
      prelude: 'const makeDto = (row: unknown) => row;',
      use: (x) => `export const toDto = ${x};`,
      filename: INVOICE_FILE,
      covers: ['wrapper', 'branch', 'await', 'alias', 'cycle', 'container'],
      errors: [{ messageId: 'noToPrefix', data: { name: 'toDto' } }],
    }),
    ...newBypassCases({
      target: 'mappers.makeDto',
      prelude: 'function build(row: unknown) { return row; } const mappers = { makeDto: build };',
      use: (x) => `export const invoiceMapper = { toDto: ${x} };`,
      filename: INVOICE_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container'],
      errors: [{ messageId: 'noToPrefix', data: { name: 'toDto' } }],
    }),
    ...newBypassCases({
      target: '(row: unknown) => row',
      use: (x) => `const make = (${x}); export { make as toDto };`,
      filename: INVOICE_FILE,
      covers: ['container'],
      errors: [{ messageId: 'noToPrefix', data: { name: 'toDto' } }],
    }),
    ...newBypassCases({
      target: 'makeDto',
      prelude: "import { makeDto } from './m';",
      use: (x) => `export const toDto = ${x};`,
      filename: INVOICE_FILE,
      covers: ['wrapper'],
      errors: [{ messageId: 'noToPrefix', data: { name: 'toDto' } }],
    }),
    {
      name: 'bind した関数を持つ toXxx 変数はエラーになる',
      filename: INVOICE_FILE,
      code: 'const makeDto = (kind: string, row: unknown) => [kind, row]; export const toDto = makeDto.bind(undefined, "a");',
      errors: [{ messageId: 'noToPrefix', data: { name: 'toDto' } }],
    },
    {
      name: '静的な文字列の算出キーに置いた toXxx 関数もエラーになる',
      filename: INVOICE_FILE,
      code: "export const mapper = { ['toDto']: (row: unknown) => row, [`toRow`](row: unknown) { return row; } };",
      errors: [
        { messageId: 'noToPrefix', data: { name: 'toDto' } },
        { messageId: 'noToPrefix', data: { name: 'toRow' } },
      ],
    },
    {
      name: 'ラップや分岐で変数やプロパティへ入れた同名の名前付き関数式は 1 件だけ報告される',
      filename: INVOICE_FILE,
      code: 'export const toDto = function toDto(x: unknown) { return x; } satisfies unknown; export const mapper = { toRow: enabled ? function toRow(x: unknown) { return x; } : undefined };',
      errors: [
        { messageId: 'noToPrefix', data: { name: 'toDto' } },
        { messageId: 'noToPrefix', data: { name: 'toRow' } },
      ],
    },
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
    {
      name: '関数の別名 export で toXxx 名を公開するとエラーになる',
      filename: '/repo/packages/runtime/src/invoice.ts',
      code: 'const makeDto = (x: unknown) => x; export { makeDto as toDto };',
      errors: [{ messageId: 'noToPrefix', data: { name: 'toDto' } }],
    },
    {
      name: '関数宣言の別名 export もエラーになる',
      filename: '/repo/packages/runtime/src/invoice.ts',
      code: 'function makeRow(x: unknown) { return x; } export { makeRow as toRow };',
      errors: [{ messageId: 'noToPrefix', data: { name: 'toRow' } }],
    },
    {
      name: '関数変数を toXxx 名へ再束縛するとエラーになる',
      filename: '/repo/packages/runtime/src/invoice.ts',
      code: 'const makeDto = (x: unknown) => x; export const toDto = makeDto;',
      errors: [{ messageId: 'noToPrefix', data: { name: 'toDto' } }],
    },
    {
      name: 'オブジェクトの toXxx メソッドと関数プロパティはエラーになる',
      filename: '/repo/packages/runtime/src/invoice.ts',
      code: 'const makeDto = (x: unknown) => x; export const invoiceMapper = { toDto: (x: unknown) => x, toRow(x: unknown) { return x; }, toLine: makeDto };',
      errors: [
        { messageId: 'noToPrefix', data: { name: 'toDto' } },
        { messageId: 'noToPrefix', data: { name: 'toRow' } },
        { messageId: 'noToPrefix', data: { name: 'toLine' } },
      ],
    },
    {
      name: '名前付き関数式の toXxx 名はエラーになる',
      filename: '/repo/packages/runtime/src/invoice.ts',
      code: 'export const mapper = function toDto(x: unknown) { return x; };',
      errors: [{ messageId: 'noToPrefix', data: { name: 'toDto' } }],
    },
    {
      name: '変数名と同名の名前付き関数式は 1 件だけ報告される',
      filename: '/repo/packages/runtime/src/invoice.ts',
      code: 'export const toDto = function toDto(x: unknown) { return x; };',
      errors: [{ messageId: 'noToPrefix', data: { name: 'toDto' } }],
    },
    {
      name: 'プロパティ名と同名の名前付き関数式は 1 件だけ報告される',
      filename: '/repo/packages/runtime/src/invoice.ts',
      code: 'export const mapper = { toDto: function toDto(x: unknown) { return x; } };',
      errors: [{ messageId: 'noToPrefix', data: { name: 'toDto' } }],
    },
    {
      name: '条件式で選ばれる関数の toXxx 変数はエラーになる',
      filename: '/repo/packages/runtime/src/invoice.ts',
      code: 'export const pick = (flag: boolean) => { const toDto = flag ? (x: unknown) => x : (x: unknown) => [x]; return toDto; };',
      errors: [{ messageId: 'noToPrefix', data: { name: 'toDto' } }],
    },
    {
      name: '他モジュールの関数を toXxx 名で再 export するとエラーになる',
      filename: '/repo/packages/runtime/src/index.ts',
      code: "export { makeDto as toDto } from './m';",
      errors: [{ messageId: 'noToPrefix', data: { name: 'toDto' } }],
    },
    {
      name: 'import した関数を toXxx 名で別名 export するとエラーになる',
      filename: '/repo/packages/runtime/src/index.ts',
      code: "import { makeDto } from './m'; export { makeDto as toDto };",
      errors: [{ messageId: 'noToPrefix', data: { name: 'toDto' } }],
    },
    {
      name: 'import した関数を toXxx 変数やプロパティへ再束縛するとエラーになる',
      filename: '/repo/packages/runtime/src/index.ts',
      code: "import { makeDto } from './m'; export const toDto = makeDto; export const mapper = { toRow: makeDto };",
      errors: [
        { messageId: 'noToPrefix', data: { name: 'toDto' } },
        { messageId: 'noToPrefix', data: { name: 'toRow' } },
      ],
    },
    {
      name: 'satisfies で包んだ関数参照の toXxx 変数はエラーになる',
      filename: '/repo/packages/runtime/src/invoice.ts',
      code: 'const f = (x: unknown) => x; export const toDto = f satisfies unknown;',
      errors: [{ messageId: 'noToPrefix', data: { name: 'toDto' } }],
    },
    {
      name: 'const の変数やオブジェクトで決まる算出キーに置いた toXxx 関数も 1 件ずつエラーになる',
      filename: INVOICE_FILE,
      code: "const DTO = 'toDto'; const KEYS = { row: 'toRow' }; export const arrow = { [DTO]: (row: unknown) => row }; export const method = { [KEYS.row](row: unknown) { return row; } }; export const named = { [DTO]: function toDto(row: unknown) { return row; } };",
      errors: [
        { messageId: 'noToPrefix', data: { name: 'toDto' } },
        { messageId: 'noToPrefix', data: { name: 'toRow' } },
        { messageId: 'noToPrefix', data: { name: 'toDto' } },
      ],
    },
    {
      name: 'await した同名の名前付き関数式は 1 件だけ報告される',
      filename: INVOICE_FILE,
      code: 'export const toDto = await function toDto(x: unknown) { return x; };',
      errors: [{ messageId: 'noToPrefix', data: { name: 'toDto' } }],
    },
  ],
});

describe('no-to-prefix-functions の allow オプション', () => {
  const verifyWithAllow = (allow: readonly string[]) =>
    new TSESLint.Linter({ configType: 'flat', cwd: '/repo' }).verify(
      'export const value = 1;',
      {
        files: ['**/*.ts'],
        languageOptions: { parser: tsParser },
        plugins: { keel: { rules: { 'no-to-prefix-functions': noToPrefixFunctionsRule } } },
        rules: { 'keel/no-to-prefix-functions': ['error', { allow }] },
      },
      '/repo/packages/runtime/src/value.ts',
    );

  it('承認済みの toHttpResponse は設定できる', () => {
    expect(verifyWithAllow(['toHttpResponse'])).toEqual([]);
  });

  it('未承認の関数名を allow に追加すると設定検証で拒否される', () => {
    expect(() => verifyWithAllow(['toDto'])).toThrow(/no-to-prefix-functions/);
  });
});
