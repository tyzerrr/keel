import tsParser from '@typescript-eslint/parser';
import { RuleTester } from '@typescript-eslint/rule-tester';
import { afterAll, describe, it } from 'vitest';
import { noHandwrittenTypeGuardsRule } from './no-handwritten-type-guards.ts';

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

ruleTester.run('no-handwritten-type-guards', noHandwrittenTypeGuardsRule, {
  valid: [
    {
      name: 'boolean を返す判定関数は許可される',
      filename,
      code: "export const isDraft = (status: string): boolean => status === 'draft';",
    },
    {
      name: 'Result を返す検証関数は許可される',
      filename,
      code: "import { ok, type Result } from 'neverthrow'; export const check = (x: unknown): Result<unknown, never> => ok(x);",
    },
    {
      name: 'Zod の safeParse で絞り込むのは許可される',
      filename,
      code: 'export const read = (raw: unknown) => { const parsed = InvoiceSchema.safeParse(raw); return parsed.success ? parsed.data : undefined; };',
    },
    {
      name: 'validateZodSchema(schema, value) で Result を得るのは許可される',
      filename,
      code: 'export const read = (raw: unknown) => validateZodSchema(InvoiceSchema, raw);',
    },
    {
      name: 'kind タグの判別共用体で絞り込むのは許可される',
      filename,
      code: "type Shape = { kind: 'circle'; r: number } | { kind: 'square'; side: number }; export const area = (s: Shape): number => { switch (s.kind) { case 'circle': return s.r * s.r; case 'square': return s.side * s.side; } };",
    },
    {
      name: 'kind の比較で filter するのは許可される',
      filename,
      code: "export const circles = (xs: readonly { kind: 'circle' | 'square' }[]) => xs.filter((x) => x.kind === 'circle');",
    },
    {
      name: 'boolean を返す関数型・メソッドシグネチャは許可される',
      filename,
      code: 'type Check = (x: unknown) => boolean; interface Checker { check(x: unknown): boolean; (x: unknown): boolean; }',
    },
    {
      name: 'is という名前の識別子は型述語ではない',
      filename,
      code: 'export const is = (a: unknown, b: unknown): boolean => Object.is(a, b);',
    },
  ],
  invalid: [
    {
      name: 'アロー関数の x is Foo はエラーになる',
      filename,
      code: "export const isFoo = (x: unknown): x is Foo => typeof x === 'object';",
      errors: [{ messageId: 'noHandwrittenTypeGuard' }],
    },
    {
      name: '関数宣言の x is Foo はエラーになる',
      filename,
      code: "export function isFoo(x: unknown): x is Foo { return typeof x === 'object'; }",
      errors: [{ messageId: 'noHandwrittenTypeGuard' }],
    },
    {
      name: '関数式の x is Foo はエラーになる',
      filename,
      code: "export const isFoo = function (x: unknown): x is Foo { return typeof x === 'object'; };",
      errors: [{ messageId: 'noHandwrittenTypeGuard' }],
    },
    {
      name: 'asserts x is Foo はエラーになる',
      filename,
      code: 'export function assertFoo(x: unknown): asserts x is Foo {}',
      errors: [{ messageId: 'noHandwrittenTypeGuard' }],
    },
    {
      name: '型なしの asserts x もエラーになる',
      filename,
      code: 'export const assertOk = (x: unknown): asserts x => {};',
      errors: [{ messageId: 'noHandwrittenTypeGuard' }],
    },
    {
      name: '関数型エイリアスの x is Foo はエラーになる',
      filename,
      code: 'export type Guard = (x: unknown) => x is Foo;',
      errors: [{ messageId: 'noHandwrittenTypeGuard' }],
    },
    {
      name: 'メソッドシグネチャの x is Foo はエラーになる',
      filename,
      code: 'export type Guards = { guard(x: unknown): x is Foo };',
      errors: [{ messageId: 'noHandwrittenTypeGuard' }],
    },
    {
      name: 'コールシグネチャの x is Foo はエラーになる',
      filename,
      code: 'export interface Guard { (x: unknown): x is Foo }',
      errors: [{ messageId: 'noHandwrittenTypeGuard' }],
    },
    {
      name: 'declare function の x is Foo はエラーになる',
      filename,
      code: 'export declare function isFoo(x: unknown): x is Foo;',
      errors: [{ messageId: 'noHandwrittenTypeGuard' }],
    },
    {
      name: 'オブジェクトリテラルのメソッドの x is Foo はエラーになる',
      filename,
      code: "export const guards = { isFoo(x: unknown): x is Foo { return typeof x === 'object'; } };",
      errors: [{ messageId: 'noHandwrittenTypeGuard' }],
    },
    {
      name: 'this is Foo はエラーになる',
      filename,
      code: 'export interface Node { isLeaf(): this is Leaf }',
      errors: [{ messageId: 'noHandwrittenTypeGuard' }],
    },
    {
      name: 'filter のコールバックに書いた型述語もエラーになる',
      filename,
      code: 'export const defined = (xs: readonly (string | undefined)[]) => xs.filter((x): x is string => x !== undefined);',
      errors: [{ messageId: 'noHandwrittenTypeGuard' }],
    },
    {
      name: 'テストファイルでも型述語はエラーになる',
      filename: '/repo/packages/runtime/src/invoice.test.ts',
      code: "const isFoo = (x: unknown): x is Foo => typeof x === 'object';",
      errors: [{ messageId: 'noHandwrittenTypeGuard' }],
    },
  ],
});
