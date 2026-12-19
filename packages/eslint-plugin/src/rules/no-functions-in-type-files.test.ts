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
      name: 'Zod の lazy / preprocess に渡すインラインコールバックは許可される',
      filename: '/repo/packages/runtime/src/tree.type.ts',
      code: `
        import { z } from 'zod';
        export const NodeSchema = z.lazy(() => z.object({ children: z.array(NodeSchema) }));
        export const AmountSchema = z.preprocess((value) => Number(value), z.number());
      `,
    },
    {
      name: 'Zod の refine / transform 内で使う配列高階メソッドのコールバックは許可される',
      filename: '/repo/packages/runtime/src/invoice.type.ts',
      code: `
        import { z } from 'zod';
        declare const LineSchema: z.ZodType<{ id: string; amount: number }>;
        export const LinesSchema = z
          .array(LineSchema)
          .refine((lines) => new Set(lines.map((line) => line.id)).size === lines.length)
          .refine((lines) => lines.every((line) => line.amount >= 0))
          .transform((lines) => lines.reduce((sum, line) => sum + line.amount, 0));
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
    {
      name: 'コンパニオンオブジェクトのアロー関数プロパティとメソッド省略記法はエラーになる',
      filename: '/repo/packages/runtime/src/invoice.type.ts',
      code: 'export const Invoice = { parse: (raw: unknown) => raw, create(id: string) { return { id }; } };',
      errors: [{ messageId: 'noFunctionInTypeFile' }, { messageId: 'noFunctionInTypeFile' }],
    },
    {
      name: '配列要素としての関数はエラーになる',
      filename: '/repo/packages/runtime/src/invoice.type.ts',
      code: 'export const handlers = [() => 1];',
      errors: [{ messageId: 'noFunctionInTypeFile' }],
    },
    {
      name: 'IIFE で生成した関数はエラーになる',
      filename: '/repo/packages/runtime/src/invoice.type.ts',
      code: 'export const parse = (() => (x: string) => x)();',
      errors: [{ messageId: 'noFunctionInTypeFile' }, { messageId: 'noFunctionInTypeFile' }],
    },
    {
      name: '三項演算子で選ばれる関数はエラーになる',
      filename: '/repo/packages/runtime/src/invoice.type.ts',
      code: 'declare const flag: boolean; export const fn = flag ? () => 1 : () => 2;',
      errors: [{ messageId: 'noFunctionInTypeFile' }, { messageId: 'noFunctionInTypeFile' }],
    },
    {
      name: '宣言後の代入で格納される関数はエラーになる',
      filename: '/repo/packages/runtime/src/invoice.type.ts',
      code: 'let fn: () => number; fn = () => 1;',
      errors: [{ messageId: 'noFunctionInTypeFile' }],
    },
    {
      name: 'Object.freeze でラップした関数はエラーになる',
      filename: '/repo/packages/runtime/src/invoice.type.ts',
      code: 'export const parse = Object.freeze((x: string) => x);',
      errors: [{ messageId: 'noFunctionInTypeFile' }],
    },
    {
      name: 'ブロック内で定義された関数はエラーになる',
      filename: '/repo/packages/runtime/src/invoice.type.ts',
      code: '{ const inner = () => 1; }',
      errors: [{ messageId: 'noFunctionInTypeFile' }],
    },
    {
      name: '関数を返すコールバックを呼び出しに渡す場合はエラーになる',
      filename: '/repo/packages/runtime/src/invoice.type.ts',
      code: 'declare const wrap: (f: () => unknown) => unknown; export const parse = wrap(() => (x: string) => x);',
      errors: [{ messageId: 'noFunctionInTypeFile' }, { messageId: 'noFunctionInTypeFile' }],
    },
    {
      name: '任意の関数呼び出しに渡したコールバックはエラーになる',
      filename: '/repo/packages/runtime/src/invoice.type.ts',
      code: "import { identity } from './identity.js'; export const parseInvoice = identity((raw: unknown) => ({ id: String(raw) }));",
      errors: [{ messageId: 'noFunctionInTypeFile' }],
    },
    {
      name: '関数合成ユーティリティに渡したコールバックはエラーになる',
      filename: '/repo/packages/runtime/src/invoice.type.ts',
      code: "import { flow } from 'lodash/fp'; export const trim = flow((s: string) => s.trim());",
      errors: [{ messageId: 'noFunctionInTypeFile' }],
    },
    {
      name: 'globalThis.Object.freeze でラップした関数はエラーになる',
      filename: '/repo/packages/runtime/src/invoice.type.ts',
      code: 'export const parse = globalThis.Object.freeze((x: string) => x);',
      errors: [{ messageId: 'noFunctionInTypeFile' }],
    },
    {
      name: "Object['freeze'] でラップした関数はエラーになる",
      filename: '/repo/packages/runtime/src/invoice.type.ts',
      code: "export const parse = Object['freeze']((x: string) => x);",
      errors: [{ messageId: 'noFunctionInTypeFile' }],
    },
    {
      name: 'refine コールバック内でローカル関数変数を定義するとエラーになる',
      filename: '/repo/packages/runtime/src/invoice.type.ts',
      code: "import { z } from 'zod'; export const S = z.string().refine((s) => { const fn = () => s.length > 0; return fn(); });",
      errors: [{ messageId: 'noFunctionInTypeFile' }],
    },
    {
      name: 'スキーマ外のトップレベルの配列高階メソッド呼び出しのコールバックはエラーになる',
      filename: '/repo/packages/runtime/src/invoice.type.ts',
      code: 'declare const lines: ReadonlyArray<{ id: string }>; export const ids = lines.map((l) => l.id);',
      errors: [{ messageId: 'noFunctionInTypeFile' }],
    },
    {
      name: 'refine 内の配列高階メソッドで関数を返すコールバックはエラーになる',
      filename: '/repo/packages/runtime/src/invoice.type.ts',
      code: "import { z } from 'zod'; export const S = z.array(z.string()).transform((xs) => xs.map((x) => () => x));",
      errors: [{ messageId: 'noFunctionInTypeFile' }, { messageId: 'noFunctionInTypeFile' }],
    },
    {
      name: 'transform 内の reduce の初期値に渡した関数はエラーになる',
      filename: '/repo/packages/runtime/src/invoice.type.ts',
      code: "import { z } from 'zod'; export const S = z.array(z.number()).transform((xs) => xs.reduce((acc) => acc, (n: number) => n * 2));",
      errors: [{ messageId: 'noFunctionInTypeFile' }],
    },
    {
      name: 'refine 内の map の thisArg に渡した関数はエラーになる',
      filename: '/repo/packages/runtime/src/invoice.type.ts',
      code: "import { z } from 'zod'; export const S = z.array(z.string()).refine((xs) => xs.map((x) => x, () => 1).length > 0);",
      errors: [{ messageId: 'noFunctionInTypeFile' }],
    },
    {
      name: 'declare function による関数宣言はエラーになる',
      filename: '/repo/packages/runtime/src/invoice.type.ts',
      code: 'export declare function parse(raw: string): string;',
      errors: [{ messageId: 'noFunctionInTypeFile' }],
    },
  ],
});
