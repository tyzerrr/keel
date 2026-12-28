import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester, newTypedRuleTester } from '../testing/rule-tester.ts';
import { noRawDateFormatRule } from './no-raw-date-format.ts';

const ruleTester = newRuleTester();

const API_FILE = '/repo/apps/api/src/export.ts';

ruleTester.run('no-raw-date-format', noRawDateFormatRule, {
  valid: [
    ...newBypassSnippets({
      target: 'date.toISOString',
      args: 'undefined',
      use: (call) => `export const text = ${call};`,
      filename: API_FILE,
      covers: [
        'wrapper',
        'branch',
        'alias',
        'cycle',
        'member',
        'container',
        'invocation',
        'receiver',
      ],
    }),
    ...newBypassSnippets({
      target: 'globalThis.Intl',
      use: (x) => `export const yen = new ${x}.NumberFormat('ja-JP');`,
      filename: API_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container'],
    }),
    ...newBypassSnippets({
      target: 'registry.Intl',
      use: (x) => `export const formatter = new ${x}.DateTimeFormat('ja-JP');`,
      filename: API_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container'],
    }),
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
      name: '@keel/ui の DateTime 実装ファイルでは JST 固定フォーマッタの定義が許可される',
      filename: '/repo/packages/ui/src/date-time.tsx',
      code: "const fmt = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo' });",
    },
    {
      name: '数値リテラルの toLocaleString は日時整形ではないため許可される',
      filename: '/repo/apps/web/src/features/invoice/View.tsx',
      code: "const a = (12345).toLocaleString('ja-JP'); const b = 10n.toLocaleString('ja-JP');",
    },
    {
      name: 'Intl の DateTimeFormat 以外の分割代入やエイリアス経由の利用は許可される',
      filename: '/repo/apps/web/src/features/invoice/View.tsx',
      code: "const { NumberFormat } = Intl; const intl = Intl; const yen = new intl.NumberFormat('ja-JP');",
    },
    {
      name: '符号付き数値リテラルの toLocaleString は日時整形ではないため許可される',
      filename: '/repo/apps/web/src/features/invoice/View.tsx',
      code: "const a = (-1).toLocaleString('ja-JP'); const b = (+2.5).toLocaleString();",
    },
    {
      name: 'globalThis から Intl 以外の分割代入や Intl の NumberFormat 分割代入は許可される',
      filename: '/repo/apps/web/src/features/invoice/View.tsx',
      code: "const { Intl: { NumberFormat }, location } = globalThis; const { Intl: I } = globalThis; const yen = new I.NumberFormat('ja-JP');",
    },
  ],
  invalid: [
    ...newBypassCases({
      target: 'date.toLocaleDateString',
      args: "'ja-JP'",
      use: (call) => `export const text = ${call};`,
      filename: API_FILE,
      covers: [
        'wrapper',
        'branch',
        'alias',
        'cycle',
        'member',
        'container',
        'invocation',
        'receiver',
      ],
      except: ['nullishSelf'],
      errors: [{ messageId: 'noRawDateFormat', data: { method: 'toLocaleDateString' } }],
    }),
    ...newBypassCases({
      target: 'Intl.DateTimeFormat',
      use: (x) => `export const formatter = new ${x}('ja-JP');`,
      filename: API_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container'],
      except: ['nullishSelf'],
      errors: [{ messageId: 'noIntlDateTimeFormat' }],
    }),
    ...newBypassCases({
      target: 'globalThis.Intl',
      use: (x) => `export const formatter = new ${x}.DateTimeFormat('ja-JP');`,
      filename: API_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container'],
      errors: [{ messageId: 'noIntlDateTimeFormat' }],
    }),
    ...newBypassCases({
      target: 'window.Intl',
      use: (x) => `const { DateTimeFormat: F } = ${x}; export const formatter = new F('ja-JP');`,
      filename: API_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container'],
      errors: [{ messageId: 'noIntlDateTimeFormat' }],
    }),
    {
      name: 'global や多段の globalThis、入れ子の分割代入、引数の既定値を経由した Intl もエラーになる',
      filename: API_FILE,
      code: 'const a = global.Intl.DateTimeFormat(); const b = globalThis.window.Intl.DateTimeFormat(); const { window: { Intl: { DateTimeFormat: c } } } = globalThis; const d = ({ DateTimeFormat } = Intl) => DateTimeFormat; let e; ({ DateTimeFormat: e } = Intl);',
      errors: [
        { messageId: 'noIntlDateTimeFormat' },
        { messageId: 'noIntlDateTimeFormat' },
        { messageId: 'noIntlDateTimeFormat' },
        { messageId: 'noIntlDateTimeFormat' },
        { messageId: 'noIntlDateTimeFormat' },
      ],
    },
    {
      name: '引数や import で受け取った Intl と window でも、これまでどおりエラーになる',
      filename: API_FILE,
      code: "import { Intl as I } from './intl.ts'; import { Intl } from './polyfill.ts'; export const a = Intl.DateTimeFormat(); export const b = (window: Window) => new window.Intl.DateTimeFormat(); export const c = I.DateTimeFormat();",
      errors: [{ messageId: 'noIntlDateTimeFormat' }, { messageId: 'noIntlDateTimeFormat' }],
    },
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
    {
      name: 'apps/api 配下でもタイムゾーン未固定の日時整形はエラーになる',
      filename: '/repo/apps/api/src/export.ts',
      code: "const fmt = new Intl.DateTimeFormat('ja-JP'); const s = date.toLocaleString();",
      errors: [
        { messageId: 'noIntlDateTimeFormat' },
        { messageId: 'noRawDateFormat', data: { method: 'toLocaleString' } },
      ],
    },
    {
      name: 'DateTime 実装以外の packages/ui 配下のファイルではエラーになる',
      filename: '/repo/packages/ui/src/table.tsx',
      code: 'const s = date.toLocaleDateString();',
      errors: [{ messageId: 'noRawDateFormat', data: { method: 'toLocaleDateString' } }],
    },
    {
      name: 'ローカルタイムゾーン依存の toDateString と toTimeString はエラーになる',
      filename: '/repo/apps/web/src/features/invoice/View.tsx',
      code: 'const a = d.toDateString(); const b = d.toTimeString();',
      errors: [
        { messageId: 'noRawDateFormat', data: { method: 'toDateString' } },
        { messageId: 'noRawDateFormat', data: { method: 'toTimeString' } },
      ],
    },
    {
      name: 'call / bind / オプショナルチェーン経由の日時メソッド参照もエラーになる',
      filename: '/repo/apps/web/src/features/invoice/View.tsx',
      code: 'const a = Date.prototype.toLocaleDateString.call(d); const b = d.toLocaleString.bind(d)(); const c = d?.toLocaleTimeString?.();',
      errors: [
        { messageId: 'noRawDateFormat', data: { method: 'toLocaleDateString' } },
        { messageId: 'noRawDateFormat', data: { method: 'toLocaleString' } },
        { messageId: 'noRawDateFormat', data: { method: 'toLocaleTimeString' } },
      ],
    },
    {
      name: 'Intl からの DateTimeFormat の分割代入はエラーになる',
      filename: '/repo/apps/web/src/features/invoice/View.tsx',
      code: 'const { DateTimeFormat } = Intl; const { DateTimeFormat: F } = globalThis.Intl;',
      errors: [{ messageId: 'noIntlDateTimeFormat' }, { messageId: 'noIntlDateTimeFormat' }],
    },
    {
      name: 'Intl を変数に退避した経由の DateTimeFormat もエラーになる',
      filename: '/repo/apps/web/src/features/invoice/View.tsx',
      code: "const intl = Intl; const again = intl; const a = new intl.DateTimeFormat('ja-JP'); const b = again.DateTimeFormat('ja-JP');",
      errors: [{ messageId: 'noIntlDateTimeFormat' }, { messageId: 'noIntlDateTimeFormat' }],
    },
    {
      name: 'self.Intl.DateTimeFormat もエラーになる',
      filename: '/repo/apps/web/src/features/invoice/View.tsx',
      code: "const a = self.Intl.DateTimeFormat('ja-JP');",
      errors: [{ messageId: 'noIntlDateTimeFormat' }],
    },
    {
      name: '分割代入で取り出した日時メソッドはエラーになる',
      filename: '/repo/apps/web/src/features/invoice/View.tsx',
      code: "const { toLocaleDateString } = Date.prototype; const s = toLocaleDateString.call(d); const { toLocaleString: f } = d; const { ['toTimeString']: g } = d;",
      errors: [
        { messageId: 'noRawDateFormat', data: { method: 'toLocaleDateString' } },
        { messageId: 'noRawDateFormat', data: { method: 'toLocaleString' } },
        { messageId: 'noRawDateFormat', data: { method: 'toTimeString' } },
      ],
    },
    {
      name: 'グローバルオブジェクトから分割代入した Intl 経由の DateTimeFormat はエラーになる',
      filename: '/repo/apps/web/src/features/invoice/View.tsx',
      code: "const { Intl: I } = globalThis; const a = new I.DateTimeFormat('ja-JP');",
      errors: [{ messageId: 'noIntlDateTimeFormat' }],
    },
    {
      name: 'グローバルオブジェクトからのネストした分割代入による DateTimeFormat はエラーになる',
      filename: '/repo/apps/web/src/features/invoice/View.tsx',
      code: 'const { Intl: { DateTimeFormat } } = globalThis; const { Intl: { DateTimeFormat: F } } = window;',
      errors: [{ messageId: 'noIntlDateTimeFormat' }, { messageId: 'noIntlDateTimeFormat' }],
    },
  ],
});

newTypedRuleTester().run('no-raw-date-format (typed)', noRawDateFormatRule, {
  valid: [
    {
      name: '型情報で number と判定できる変数の toLocaleString は許可される',
      filename: 'file.ts',
      code: "const count: number = 12345; const text = count.toLocaleString('ja-JP');",
    },
    {
      name: '型情報で bigint と判定できる変数の toLocaleString は許可される',
      filename: 'file.ts',
      code: "const id = 10n; const text = id.toLocaleString('ja-JP');",
    },
    {
      name: '型情報で number と判定できるプロパティの toLocaleString は許可される',
      filename: 'file.ts',
      code: "const invoice: { readonly total: number } = { total: 1000 }; const text = invoice.total.toLocaleString('ja-JP');",
    },
    {
      name: 'Branded な number 型の toLocaleString は許可される',
      filename: 'file.ts',
      code: "type Money = number & { readonly __brand: 'Money' }; declare const m: Money; const text = m.toLocaleString('ja-JP');",
    },
    {
      name: '数値 enum 型の toLocaleString は許可される',
      filename: 'file.ts',
      code: 'enum E { A = 1, B = 2 } declare const e: E; const text = e.toLocaleString();',
    },
    {
      name: '単一メンバーの数値 enum 型の toLocaleString は許可される',
      filename: 'file.ts',
      code: 'enum E { A = 1 } const e: E = E.A; const text = e.toLocaleString();',
    },
  ],
  invalid: [
    {
      name: 'Date と number の union の toLocaleString はエラーになる',
      filename: 'file.ts',
      code: 'const d: Date | number = new Date(); const s = d.toLocaleString();',
      errors: [{ messageId: 'noRawDateFormat', data: { method: 'toLocaleString' } }],
    },
    {
      name: '型情報で Date と判定できる変数の toLocaleString はエラーになる',
      filename: 'file.ts',
      code: 'const d = new Date(); const s = d.toLocaleString();',
      errors: [{ messageId: 'noRawDateFormat', data: { method: 'toLocaleString' } }],
    },
    {
      name: 'Branded な Date 型の toLocaleString はエラーになる',
      filename: 'file.ts',
      code: "type At = Date & { readonly __brand: 'At' }; declare const d: At; const s = d.toLocaleString();",
      errors: [{ messageId: 'noRawDateFormat', data: { method: 'toLocaleString' } }],
    },
    {
      name: 'Branded number と Date の union の toLocaleString はエラーになる',
      filename: 'file.ts',
      code: "type Money = number & { readonly __brand: 'Money' }; declare const v: Money | Date; const s = v.toLocaleString();",
      errors: [{ messageId: 'noRawDateFormat', data: { method: 'toLocaleString' } }],
    },
    {
      name: '文字列 enum 型の toLocaleString はエラーになる',
      filename: 'file.ts',
      code: "enum S { A = 'a', B = 'b' } declare const s: S; const t = s.toLocaleString();",
      errors: [{ messageId: 'noRawDateFormat', data: { method: 'toLocaleString' } }],
    },
    {
      name: 'number 型でも toLocaleString 以外の日時メソッド名はエラーになる',
      filename: 'file.ts',
      code: 'const n: number = 1; const { toLocaleDateString } = Date.prototype; const s = toLocaleDateString.call(n);',
      errors: [{ messageId: 'noRawDateFormat', data: { method: 'toLocaleDateString' } }],
    },
  ],
});
