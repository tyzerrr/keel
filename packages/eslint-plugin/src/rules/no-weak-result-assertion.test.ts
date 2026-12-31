import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { noWeakResultAssertionRule } from './no-weak-result-assertion.ts';

const ruleTester = newRuleTester();

const TEST_BODY = "it('a', () => { const result = run();";

const filename = '/repo/packages/runtime/src/invoice.test.ts';

const jsx = { parserOptions: { ecmaFeatures: { jsx: true } } };

ruleTester.run('no-weak-result-assertion', noWeakResultAssertionRule, {
  valid: [
    ...newBypassSnippets({
      target: 'result.isOk()',
      prelude: TEST_BODY,
      use: (x) => `expect(${x}).toBe(true); expect(result._unsafeUnwrap()).toBe(1); });`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container'],
    }),
    ...newBypassSnippets({
      target: 'result.length',
      prelude: TEST_BODY,
      use: (x) => `expect(${x}).toBe(true); });`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container'],
    }),
    {
      name: '真偽値以外との比較や、matcher を実行していない bind は対象外',
      filename,
      code: "it('a', () => { const result = run(); expect(result.isOk()).toBe(expected); expect(result.isOk(1)).toBe(true); const check = expect(result.isOk()).toBe.bind(null); });",
    },
    {
      name: '具体的な値を検証するマッチャーは許可される',
      filename,
      code: "it('a', () => { expect(flag).toBe(true); expect(el.textContent).toBe('保存'); expect(el).not.toBeNull(); expect(list).toEqual([1]); expect(isOk()).toBe(true); });",
    },
    {
      name: 'isOk の後に _unsafeUnwrap で成功値を検証するのは許可される',
      filename,
      code: "it('a', () => { const result = parseInvoice(raw); expect(result.isOk()).toBe(true); expect(result._unsafeUnwrap()).toEqual({ id: 'a' }); });",
    },
    {
      name: 'isErr の後に _unsafeUnwrapErr().kind を検証するのは許可される',
      filename,
      code: "it('a', () => { const result = parseInvoice(raw); expect(result.isErr()).toBe(true); expect(result._unsafeUnwrapErr().kind).toBe('InvalidArgument'); });",
    },
    {
      name: 'if (result.isOk()) の中で value を検証するのは許可される',
      filename,
      code: "test('a', () => { const result = run(); expect(result.isOk()).toEqual(true); if (result.isOk()) { expect(result.value).toBe(1); } });",
    },
    {
      name: 'error・match・ブラケット記法での検証も許可される',
      filename,
      code: "it('a', () => { const a = run(); expect(a.isErr()).toBe(true); expect(a.error.kind).toBe('NotFound'); const b = run(); expect(b.isOk()).toBe(false); b.match(() => {}, (e) => expect(e.kind).toBe('X')); const c = run(); expect(c.isOk()).not.toBe(false); expect(c['value']).toBe(1); const d = run(); expect(d.isErr()).toBe(true); expect(d['_unsafeUnwrapErr']().kind).toBe('X'); });",
    },
    {
      name: 'toEqual(ok(...)) / toStrictEqual(err(...)) で Result 全体を検証するのは許可される',
      filename,
      code: "import { err, ok } from 'neverthrow'; it('a', () => { const a = run(); expect(a.isOk()).toBe(true); expect(a).toEqual(ok(1)); const b = run(); expect(b.isErr()).toBe(true); expect(b).toStrictEqual(err(e)); });",
    },
    {
      name: 'isOk の前に中身を検証していても同じテスト内なら許可される',
      filename,
      code: "it('a', () => { const result = run(); expect(result._unsafeUnwrap()).toBe(1); expect(result.isOk()).toBe(true); });",
    },
    {
      name: 'it.each / test.each / it.only / test.concurrent のコールバック内での検証は許可される',
      filename,
      code: "it.each([1, 2])('a %s', (n) => { const r = run(n); expect(r.isOk()).toBe(true); expect(r._unsafeUnwrap()).toBe(n); }); test.each`a`('b', async () => { const r = await runAsync(); expect(r.isErr()).toBe(true); expect(r._unsafeUnwrapErr().kind).toBe('X'); }); it.only('c', () => { const r = run(); expect(r.isOk()).toBe(true); expect(r.value).toBe(1); }); test.concurrent('d', () => { const r = run(); expect(r.isOk()).toBe(true); expect(r).toEqual(ok(1)); });",
    },
    {
      name: 'テスト外のヘルパー関数内での検証は許可される',
      filename,
      code: 'const expectOk = (r: Result<number, E>) => { expect(r.isOk()).toBe(true); expect(r._unsafeUnwrap()).toBe(1); }; function expectErr(r: Result<number, E>) { expect(r.isErr()).toBe(true); expect(r.error).toBeDefined(); }',
    },
    {
      name: 'テストファイル以外は対象外',
      filename: '/repo/packages/runtime/src/invoice.ts',
      code: "it('a', () => { expect(x).toBeTruthy(); expect(y).toBeFalsy(); expect(parse(raw).isErr()).toBe(true); const r = run(); expect(r.isOk()).toBe(true); });",
    },
    {
      name: 'test / spec を含んでもテスト拡張子でないファイルは対象外',
      filename: '/repo/packages/runtime/src/test-helpers.ts',
      code: 'expect(x).toBeTruthy();',
    },
    {
      name: 'spec.tsx でも中身を検証していれば許可される',
      filename: '/repo/apps/web/src/features/invoice/View.spec.tsx',
      code: "it('a', () => { const r = run(); expect(r.isOk()).toBe(true); expect(r._unsafeUnwrap()).toBe(1); render(<View />); expect(screen.getByRole('button').textContent).toBe('保存'); });",
      languageOptions: jsx,
    },
    {
      name: '借用したマッチャーのレシーバでも、中身を検証していれば許可される',
      filename,
      code: "import * as vitest from 'vitest'; it('a', () => { const result = run(); vitest.expect(result.isOk()).toBe(true); expect(1).toBe.call(expect(result.isOk()), true); expect(1).toBe.call(expect(flag), true); expect(result._unsafeUnwrap()).toBe(1); });",
    },
  ],
  invalid: [
    ...newBypassCases({
      target: 'expect(value).toBeTruthy',
      args: '',
      prelude: TEST_BODY,
      use: (call) => `${call}; });`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container', 'invocation', 'receiver'],
      errors: [{ messageId: 'noTruthyMatcher' }],
    }),
    ...newBypassCases({
      target: 'result.isOk()',
      prelude: TEST_BODY,
      use: (x) => `expect(${x}).toBe(true); });`,
      filename,
      covers: ['wrapper', 'branch', 'await', 'alias', 'cycle', 'container'],
      errors: [{ messageId: 'weakResultAssertion' }],
    }),
    ...newBypassCases({
      target: 'result.isErr',
      args: '',
      prelude: TEST_BODY,
      use: (call) => `expect(${call}).toBe(true); });`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container', 'invocation', 'receiver'],
      errors: [{ messageId: 'weakResultAssertion' }],
    }),
    ...newBypassCases({
      target: 'expect',
      args: 'result.isOk()',
      prelude: TEST_BODY,
      use: (call) => `${call}.toBe(true); });`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'container', 'invocation'],
      errors: [{ messageId: 'weakResultAssertion' }],
    }),
    ...newBypassCases({
      target: 'expect(result.isOk()).toBe',
      args: 'true',
      prelude: TEST_BODY,
      use: (call) => `${call}; });`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container', 'invocation', 'receiver'],
      errors: [{ messageId: 'weakResultAssertion' }],
    }),
    ...newBypassCases({
      target: 'true',
      prelude: TEST_BODY,
      use: (x) => `expect(result.isOk()).not.toEqual(${x}); });`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'container'],
      errors: [{ messageId: 'weakResultAssertion' }],
    }),
    {
      name: '別名 import した expect や、変数に入れた assertion 経由の検証もエラーになる',
      filename,
      code: "import { expect as check } from 'vitest'; it('a', () => { const result = run(); check(result.isOk()).toBe(true); check.soft(result.isErr()).toBe(false); const assertion = check(result.isOk()); assertion.not.toBe(false); });",
      errors: [
        { messageId: 'weakResultAssertion' },
        { messageId: 'weakResultAssertion' },
        { messageId: 'weakResultAssertion' },
      ],
    },
    {
      name: '別名の expect で Result 全体を比べても、中身の検証とはみなさない',
      filename,
      code: "it('a', () => { const result = run(); expect(result.isOk()).toBe(true); (enabled ? expect : fallback)(result).toEqual(ok(1)); });",
      errors: [{ messageId: 'weakResultAssertion' }],
    },
    {
      name: '.test.jsx でも toBeTruthy はエラーになる',
      filename: '/repo/apps/web/src/features/invoice/View.test.jsx',
      code: 'expect(x).toBeTruthy();',
      errors: [{ messageId: 'noTruthyMatcher' }],
    },
    {
      name: 'toBeTruthy / toBeFalsy はエラーになる',
      filename,
      code: "it('a', () => { expect(screen.getByText('保存')).toBeTruthy(); expect(value).toBeFalsy(); });",
      errors: [{ messageId: 'noTruthyMatcher' }, { messageId: 'noTruthyMatcher' }],
    },
    {
      name: 'not・soft・poll・resolves・await 付きの toBeTruthy / toBeFalsy もエラーになる',
      filename,
      code: "it('a', async () => { expect(x).not.toBeTruthy(); expect(x).not.toBeFalsy(); expect.soft(x).toBeTruthy(); await expect.poll(() => x).toBeTruthy(); await expect(promise).resolves.toBeFalsy(); });",
      errors: [
        { messageId: 'noTruthyMatcher' },
        { messageId: 'noTruthyMatcher' },
        { messageId: 'noTruthyMatcher' },
        { messageId: 'noTruthyMatcher' },
        { messageId: 'noTruthyMatcher' },
      ],
    },
    {
      name: "ブラケット記法の ['toBeTruthy']() / ['toBeFalsy']() もエラーになる",
      filename,
      code: "it('a', () => { expect(x)['toBeTruthy'](); expect(x)[`toBeFalsy`](); const assertion = expect(x); assertion.toBeTruthy(); });",
      errors: [
        { messageId: 'noTruthyMatcher' },
        { messageId: 'noTruthyMatcher' },
        { messageId: 'noTruthyMatcher' },
      ],
    },
    {
      name: 'spec.tsx でも toBeTruthy はエラーになる',
      filename: '/repo/apps/web/src/features/invoice/View.spec.tsx',
      code: "it('a', () => { render(<View />); expect(screen.getByRole('button')).toBeTruthy(); });",
      languageOptions: jsx,
      errors: [{ messageId: 'noTruthyMatcher' }],
    },
    {
      name: 'test.mts でも toBeFalsy はエラーになる',
      filename: '/repo/packages/cli/src/a.test.mts',
      code: 'expect(x).toBeFalsy();',
      errors: [{ messageId: 'noTruthyMatcher' }],
    },
    {
      name: 'test.cjs でも toBeTruthy はエラーになる',
      filename: '/repo/packages/cli/scripts/a.test.cjs',
      code: 'expect(x).toBeTruthy();',
      errors: [{ messageId: 'noTruthyMatcher' }],
    },
    {
      name: '識別子以外の Result に対する isOk / isErr の検証は常にエラーになる',
      filename,
      code: "it('a', async () => { expect(parseFoo(input).isErr()).toBe(true); expect((await run()).isOk()).toBe(true); expect(results[0].isOk()).toBe(true); expect(ctx.result.isErr()).toEqual(true); });",
      errors: [
        { messageId: 'weakResultAssertion' },
        { messageId: 'weakResultAssertion' },
        { messageId: 'weakResultAssertion' },
        { messageId: 'weakResultAssertion' },
      ],
    },
    {
      name: '中身を検証しない isOk / isErr の真偽アサーションはエラーになる',
      filename,
      code: "it('a', () => { const a = run(); expect(a.isOk()).toBe(true); const b = run(); expect(b.isErr()).toBe(true); const c = run(); expect(c.isOk()).toEqual(true); const d = run(); expect(d.isErr()).toEqual(true); const e = run(); expect(e.isOk()).toBe(false); const f = run(); expect(f.isErr()).toBe(false); const g = run(); expect(g.isOk()).not.toBe(false); const h = run(); expect(h.isErr()).not.toBe(false); const i = run(); expect(i.isOk()).toStrictEqual(true); const j = run(); expect.soft(j.isOk()).toBe(true); });",
      errors: [
        { messageId: 'weakResultAssertion' },
        { messageId: 'weakResultAssertion' },
        { messageId: 'weakResultAssertion' },
        { messageId: 'weakResultAssertion' },
        { messageId: 'weakResultAssertion' },
        { messageId: 'weakResultAssertion' },
        { messageId: 'weakResultAssertion' },
        { messageId: 'weakResultAssertion' },
        { messageId: 'weakResultAssertion' },
        { messageId: 'weakResultAssertion' },
      ],
    },
    {
      name: 'if (result.isOk()) {} で value を読まない場合はエラーになる',
      filename,
      code: "it('a', () => { const result = run(); expect(result.isOk()).toBe(true); if (result.isOk()) { expect(result.isErr()).toBe(false); } });",
      errors: [{ messageId: 'weakResultAssertion' }, { messageId: 'weakResultAssertion' }],
    },
    {
      name: '再代入や isOk / isErr の呼び出しだけでは中身の検証とみなさない',
      filename,
      code: "it('a', () => { let result = run(); result = runAgain(); const ok1 = result.isOk(); const err1 = result.isErr(); expect(result.isOk()).toBe(true); });",
      errors: [{ messageId: 'weakResultAssertion' }],
    },
    {
      name: '別のテストでの検証や別変数・シャドーイングした変数の検証は数えない',
      filename,
      code: "describe('a', () => { const shared = run(); it('x', () => { expect(shared.isOk()).toBe(true); }); it('y', () => { expect(shared._unsafeUnwrap()).toBe(1); }); it('z', () => { const r = run(); const other = run(); expect(r.isOk()).toBe(true); expect(other.value).toBe(1); [run()].map((r) => r.value); }); });",
      errors: [{ messageId: 'weakResultAssertion' }, { messageId: 'weakResultAssertion' }],
    },
    {
      name: '呼び出さない _unsafeUnwrap 参照や ok / err 以外との比較は検証とみなさない',
      filename,
      code: "it('a', () => { const a = run(); expect(a.isOk()).toBe(true); const unwrap = a._unsafeUnwrap; const b = run(); expect(b.isOk()).toBe(true); expect(b).toEqual(expected); const c = run(); expect(c.isErr()).toBe(true); expect(c).not.toEqual(ok(1)); });",
      errors: [
        { messageId: 'weakResultAssertion' },
        { messageId: 'weakResultAssertion' },
        { messageId: 'weakResultAssertion' },
      ],
    },
    {
      name: '別の関数の同名引数で value を読んでもヘルパー内の isOk アサーションはエラーになる',
      filename,
      code: 'const expectOk = (r: Result<number, E>) => { expect(r.isOk()).toBe(true); }; const read = (r: Result<number, E>) => r.value;',
      errors: [{ messageId: 'weakResultAssertion' }],
    },
    {
      name: '名前空間 import・globalThis・テストコンテキスト・動的 import の expect もエラーになる',
      filename,
      code: "import * as vitest from 'vitest'; it('a', async (ctx) => { const result = run(); vitest.expect(result.isOk()).toBe(true); vitest.expect.soft(result.isOk()).toBe(true); globalThis.expect(result.isOk()).toBe(true); ctx.expect(result.isOk()).toBe(true); const { expect: check } = await import('vitest'); check(result.isOk()).toBe(true); });",
      errors: [
        { messageId: 'weakResultAssertion' },
        { messageId: 'weakResultAssertion' },
        { messageId: 'weakResultAssertion' },
        { messageId: 'weakResultAssertion' },
        { messageId: 'weakResultAssertion' },
      ],
    },
    {
      name: '別の expect から借りたマッチャーに not 付きのレシーバを渡してもエラーになる',
      filename,
      code: "it('a', () => { const result = run(); expect(1).toBe.call(expect(result.isOk()).not, false); Reflect.apply(expect(1).toEqual, expect(result.isErr()), [true]); });",
      errors: [{ messageId: 'weakResultAssertion' }, { messageId: 'weakResultAssertion' }],
    },
    {
      name: 'JSX のあるファイルで React から得た値を通しても見逃さない',
      filename: '/repo/apps/web/src/features/invoices/save.test.tsx',
      code: "import React from 'react'; it('a', () => { const ref = React.createRef(); expect(ref.current.isOk()).toBe(true); }); export const View = () => <i />;",
      errors: [{ messageId: 'weakResultAssertion' }],
    },
  ],
});
