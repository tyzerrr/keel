import tsParser from '@typescript-eslint/parser';
import { RuleTester } from '@typescript-eslint/rule-tester';
import { Linter } from '@typescript-eslint/utils/ts-eslint';
import { afterAll, describe, expect, it } from 'vitest';
import { noBlindAsyncWaitInTestsRule } from './no-blind-async-wait-in-tests.ts';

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

ruleTester.run('no-blind-async-wait-in-tests', noBlindAsyncWaitInTestsRule, {
  valid: [
    {
      name: 'Promise.withResolvers の同期バリアは許可される',
      filename: '/repo/apps/api/src/routes.test.ts',
      code: 'const entered = Promise.withResolvers(); const pending = app.request(); await entered.promise; gate.resolve();',
    },
    {
      name: 'モックの return Promise.resolve(...) と Promise.resolve().then(...) は許可される',
      filename: '/repo/packages/e2e/src/keel-test.test.ts',
      code: 'const mock = () => Promise.resolve(1); const chain = Promise.resolve().then(() => 2); const val = await Promise.resolve(42);',
    },
    {
      name: 'setTimeout(resolve, 0) は許可される',
      filename: '/repo/packages/runtime/src/http.test.ts',
      code: 'await new Promise((resolve) => { setTimeout(resolve, 0); });',
    },
    {
      name: 'vi.useFakeTimers() 下の new Promise(setTimeout) は許可される',
      filename: '/repo/packages/ui/src/timer.test.ts',
      code: "it('fake', () => { vi.useFakeTimers(); return new Promise((resolve) => setTimeout(resolve, 50)); });",
    },
    {
      name: 'allow オプションに一致するテストファイルは許可される',
      filename: '/repo/packages/runtime/src/idempotency.test.ts',
      options: [{ allow: ['packages/runtime/src/idempotency.test.ts'] }],
      code: 'await Promise.resolve();',
    },
    {
      name: 'テスト以外のファイルは対象外',
      filename: '/repo/packages/runtime/src/idempotency.ts',
      code: 'await Promise.resolve();',
    },
    {
      name: 'beforeEach fake + afterEach real の標準構成・値利用 SequenceExpression・ローカルシャドーイング Promise は許可される',
      filename: '/repo/packages/ui/src/timer.test.ts',
      code: "describe('suite', () => { beforeEach(() => { vi.useFakeTimers(); }); afterEach(() => { vi.useRealTimers(); }); it('t', () => new Promise((resolve) => setTimeout(resolve, 50))); }); const v = (sideEffect(), await Promise.resolve(1)); const run = async () => { const Promise = { resolve: () => 1 }; await Promise.resolve(); };",
    },
  ],
  invalid: [
    {
      name: '式文の await Promise.resolve() はエラーになる',
      filename: '/repo/apps/api/src/routes.test.ts',
      code: 'await Promise.resolve(); await Promise.resolve();',
      errors: [{ messageId: 'noBlindAsyncWaitInTests' }, { messageId: 'noBlindAsyncWaitInTests' }],
    },
    {
      name: 'globalThis.Promise["resolve"]()・分割代入・const 変数経由・void await もエラーになる',
      filename: '/repo/apps/api/src/routes.test.ts',
      code: "await globalThis.Promise['resolve'](); const { resolve } = Promise; await resolve(); const p = Promise.resolve(); void (await p); await Promise.resolve.call(Promise);",
      errors: [
        { messageId: 'noBlindAsyncWaitInTests' },
        { messageId: 'noBlindAsyncWaitInTests' },
        { messageId: 'noBlindAsyncWaitInTests' },
        { messageId: 'noBlindAsyncWaitInTests' },
      ],
    },
    {
      name: 'new Promise((resolve) => setTimeout(resolve, 50)) やブロック本体形式はエラーになる',
      filename: '/repo/apps/api/src/routes.test.ts',
      code: 'await new Promise((resolve) => setTimeout(resolve, 50)); await new Promise((resolve) => { globalThis.setTimeout(resolve, delayMs); });',
      errors: [{ messageId: 'noBlindAsyncWaitInTests' }, { messageId: 'noBlindAsyncWaitInTests' }],
    },
    {
      name: '未呼出ヘルパーや afterEach の useFakeTimers では免除されず、useRealTimers 後・別 describe からも分離される',
      filename: '/repo/packages/ui/src/timer.test.ts',
      code: "describe('a', () => { const unused = () => { vi.useFakeTimers(); }; afterEach(() => { vi.useFakeTimers(); }); it('ng1', () => new Promise((resolve) => setTimeout(resolve, 50))); }); describe('b', () => { beforeEach(() => { vi.useFakeTimers(); }); it('ng2', () => { vi.useRealTimers(); return new Promise((resolve) => setTimeout(resolve, 50)); }); }); describe('c', () => { it('ng3', () => new Promise((resolve) => setTimeout(resolve, 50))); });",
      errors: [
        { messageId: 'noBlindAsyncWaitInTests' },
        { messageId: 'noBlindAsyncWaitInTests' },
        { messageId: 'noBlindAsyncWaitInTests' },
      ],
    },
    {
      name: 'Promise.resolve.bind(Promise)・SequenceExpression・satisfies ラップはエラーになる',
      filename: '/repo/apps/api/src/routes.test.ts',
      code: 'await Promise.resolve.bind(Promise)(); const flush = Promise.resolve.bind(Promise); await flush(); (await Promise.resolve(), sideEffect()); (0, await Promise.resolve()); (await Promise.resolve()) satisfies void;',
      errors: [
        { messageId: 'noBlindAsyncWaitInTests' },
        { messageId: 'noBlindAsyncWaitInTests' },
        { messageId: 'noBlindAsyncWaitInTests' },
        { messageId: 'noBlindAsyncWaitInTests' },
        { messageId: 'noBlindAsyncWaitInTests' },
      ],
    },
  ],
});

const linter = new Linter({ configType: 'flat', cwd: '/repo' });

const lintWithAllow = (allow: readonly string[]) =>
  linter.verify(
    'export const value = 1;',
    {
      files: ['**/*.test.ts'],
      plugins: { keel: { rules: { 'no-blind-async-wait-in-tests': noBlindAsyncWaitInTestsRule } } },
      rules: { 'keel/no-blind-async-wait-in-tests': ['error', { allow }] },
    },
    '/repo/packages/runtime/src/idempotency.test.ts',
  );

describe('no-blind-async-wait-in-tests の allow オプション', () => {
  it.each([
    ['/'],
    ['src'],
    ['idempotency.test.ts'],
    ['packages/runtime/'],
    ['../idempotency.test.ts'],
  ])('広域パターン %s はスキーマで拒否される', (pattern) => {
    expect(() => lintWithAllow([pattern])).toThrow(/should match pattern/);
  });

  it.each([
    ['packages/cli/src/runner.test.ts'],
    ['packages/e2e/src/keel-test.test.ts'],
    ['packages/runtime/src/idempotency.test.ts'],
  ])('限定パターン %s は受理される', (pattern) => {
    expect(lintWithAllow([pattern])).toEqual([]);
  });
});
