import tsParser from '@typescript-eslint/parser';
import { RuleTester } from '@typescript-eslint/rule-tester';
import { Linter } from '@typescript-eslint/utils/ts-eslint';
import { afterAll, describe, expect, it } from 'vitest';
import { noRealTimeWaitInTestsRule } from './no-real-time-wait-in-tests.ts';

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

ruleTester.run('no-real-time-wait-in-tests', noRealTimeWaitInTestsRule, {
  valid: [
    {
      name: 'Promise.withResolvers と setImmediate は許可される',
      filename: '/repo/apps/api/src/app.test.ts',
      code: 'const gate = Promise.withResolvers(); gate.resolve(); await gate.promise; await new Promise((resolve) => setImmediate(resolve));',
    },
    {
      name: 'setTimeout(resolve, 0) は許可される',
      filename: '/repo/packages/runtime/src/http.test.ts',
      code: 'await new Promise((resolve) => { setTimeout(resolve, 0); });',
    },
    {
      name: '同じテスト内で vi.useFakeTimers() を呼んだ後の setTimeout は許可される',
      filename: '/repo/packages/ui/src/timer.test.ts',
      code: "it('fake', () => { vi.useFakeTimers(); setTimeout(onTimeout, 1000); vi.advanceTimersByTime(1000); });",
    },
    {
      name: '囲む describe の beforeEach で useFakeTimers を呼んでいる場合は許可される',
      filename: '/repo/packages/ui/src/timer.test.ts',
      code: "describe('suite', () => { beforeEach(() => { vi.useFakeTimers(); }); it('t', () => { setTimeout(cb, 100); }); });",
    },
    {
      name: 'allow オプションに一致するテストファイルは許可される',
      filename: '/repo/packages/cli/src/runner.test.ts',
      options: [{ allow: ['packages/cli/src/runner.test.ts'] }],
      code: 'await new Promise((resolve) => setTimeout(resolve, 50));',
    },
    {
      name: 'テスト以外のファイルは対象外',
      filename: '/repo/packages/cli/src/runner.ts',
      code: 'setTimeout(cb, 50); setInterval(poll, 20);',
    },
    {
      name: 'beforeEach で fake にして afterEach / onTestFinished で real に戻す標準パターンは許可される',
      filename: '/repo/packages/ui/src/timer.test.ts',
      code: "describe('suite', () => { beforeEach(() => { vi.useFakeTimers(); }); afterEach(() => { vi.useRealTimers(); }); it('t', () => { setTimeout(cb, 100); }); }); it('finished', () => { vi.useFakeTimers(); onTestFinished(() => vi.useRealTimers()); setTimeout(cb, 100); });",
    },
    {
      name: 'vitest から別名 import した vi と vi から分割代入した useFakeTimers は認識される',
      filename: '/repo/packages/ui/src/timer.test.ts',
      code: "import { vi as v } from 'vitest'; it('a', () => { v.useFakeTimers(); setTimeout(cb, 100); }); it('b', () => { const { useFakeTimers } = vi; useFakeTimers(); setTimeout(cb, 100); });",
    },
  ],
  invalid: [
    {
      name: '正の遅延時間を渡す setTimeout と setInterval はエラーになる',
      filename: '/repo/apps/api/src/app.test.ts',
      code: 'await new Promise((resolve) => { setTimeout(resolve, 50); }); setInterval(poll, 20);',
      errors: [{ messageId: 'noRealTimeWaitInTests' }, { messageId: 'noRealTimeWaitInTests' }],
    },
    {
      name: 'node:timers/promises の setTimeout は遅延 0 でもエラーになる',
      filename: '/repo/apps/api/src/app.test.ts',
      code: "import { setTimeout as sleep } from 'node:timers/promises'; await sleep(0);",
      errors: [{ messageId: 'noRealTimeWaitInTests' }],
    },
    {
      name: 'globalThis["setTimeout"]・別名・間接 .call はエラーになる',
      filename: '/repo/apps/api/src/app.test.ts',
      code: "globalThis['setTimeout'](done, 10); const wait = globalThis.setTimeout; wait.call(globalThis, done, delayMs);",
      errors: [{ messageId: 'noRealTimeWaitInTests' }, { messageId: 'noRealTimeWaitInTests' }],
    },
    {
      name: '別 describe ブロックの vi.useFakeTimers() は他ブロックを免除しない',
      filename: '/repo/packages/ui/src/timer.test.ts',
      code: "describe('a', () => { beforeEach(() => { vi.useFakeTimers(); }); it('ok', () => { setTimeout(cb, 50); }); }); describe('b', () => { it('ng', () => { setTimeout(cb, 50); }); });",
      errors: [{ messageId: 'noRealTimeWaitInTests' }],
    },
    {
      name: 'vi.useRealTimers() の後に呼んだ setTimeout はエラーになる',
      filename: '/repo/packages/ui/src/timer.test.ts',
      code: "it('real', () => { vi.useFakeTimers(); vi.useRealTimers(); setTimeout(cb, 50); });",
      errors: [{ messageId: 'noRealTimeWaitInTests' }],
    },
    {
      name: '未呼び出しヘルパー・内側 beforeEach の useRealTimers・同一 beforeEach 内戻しはエラーになる',
      filename: '/repo/packages/ui/src/timer.test.ts',
      code: "describe('a', () => { const enable = () => { vi.useFakeTimers(); }; it('ng1', () => { setTimeout(cb, 50); }); }); describe('b', () => { beforeEach(() => { vi.useFakeTimers(); }); describe('inner', () => { beforeEach(() => { vi.useRealTimers(); }); it('ng2', () => { setTimeout(cb, 50); }); }); }); describe('c', () => { beforeEach(() => { vi.useFakeTimers(); vi.useRealTimers(); }); it('ng3', () => { setTimeout(cb, 50); }); });",
      errors: [
        { messageId: 'noRealTimeWaitInTests' },
        { messageId: 'noRealTimeWaitInTests' },
        { messageId: 'noRealTimeWaitInTests' },
      ],
    },
    {
      name: 'ローカルシャドーイングされた useFakeTimers / 分割代入 / vi では免除されない',
      filename: '/repo/packages/ui/src/timer.test.ts',
      code: "it('a', () => { const useFakeTimers = () => {}; useFakeTimers(); setTimeout(cb, 50); }); it('b', () => { const { useFakeTimers: fake } = { useFakeTimers: () => {} }; fake(); setTimeout(cb, 50); }); it('c', () => { const vi = { useFakeTimers: () => {} }; vi.useFakeTimers(); setTimeout(cb, 50); });",
      errors: [
        { messageId: 'noRealTimeWaitInTests' },
        { messageId: 'noRealTimeWaitInTests' },
        { messageId: 'noRealTimeWaitInTests' },
      ],
    },
    {
      name: 'it.each / describe.each 内の useFakeTimers は後続テスト・別スイートへ漏れない',
      filename: '/repo/packages/ui/src/timer.test.ts',
      code: "it.each([100])('fake %d', (ms) => { vi.useFakeTimers(); setTimeout(cb, ms); }); it('ng1', () => { setTimeout(cb, 50); }); describe.each(['a'])('suite %s', () => { beforeEach(() => { vi.useFakeTimers(); }); it('ok', () => { setTimeout(cb, 50); }); }); describe('other', () => { it('ng2', () => { setTimeout(cb, 50); }); });",
      errors: [{ messageId: 'noRealTimeWaitInTests' }, { messageId: 'noRealTimeWaitInTests' }],
    },
    {
      name: 'scheduler.wait / timers promises.setTimeout / スプレッド引数付き setTimeout はエラーになる',
      filename: '/repo/apps/api/src/app.test.ts',
      code: "import { scheduler } from 'node:timers/promises'; import { promises } from 'node:timers'; await scheduler.wait(50); await promises.setTimeout(50); setTimeout(...args, 0);",
      errors: [
        { messageId: 'noRealTimeWaitInTests' },
        { messageId: 'noRealTimeWaitInTests' },
        { messageId: 'noRealTimeWaitInTests' },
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
      plugins: { keel: { rules: { 'no-real-time-wait-in-tests': noRealTimeWaitInTestsRule } } },
      rules: { 'keel/no-real-time-wait-in-tests': ['error', { allow }] },
    },
    '/repo/packages/cli/src/runner.test.ts',
  );

describe('no-real-time-wait-in-tests の allow オプション', () => {
  it.each([['/'], ['src'], ['runner.test.ts'], ['packages/cli/'], ['../runner.test.ts']])(
    '広域パターン %s はスキーマで拒否される',
    (pattern) => {
      expect(() => lintWithAllow([pattern])).toThrow(/should match pattern/);
    },
  );

  it.each([['packages/cli/src/runner.test.ts'], ['packages/e2e/src/keel-test.test.ts']])(
    '限定パターン %s は受理される',
    (pattern) => {
      expect(lintWithAllow([pattern])).toEqual([]);
    },
  );
});
