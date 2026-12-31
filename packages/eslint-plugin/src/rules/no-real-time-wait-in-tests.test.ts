import { Linter } from '@typescript-eslint/utils/ts-eslint';
import { describe, expect, it } from 'vitest';
import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { noRealTimeWaitInTestsRule } from './no-real-time-wait-in-tests.ts';

const ruleTester = newRuleTester();

const filename = '/repo/apps/api/src/app.test.ts';

ruleTester.run('no-real-time-wait-in-tests', noRealTimeWaitInTestsRule, {
  valid: [
    ...newBypassSnippets({
      target: 'setTimeout',
      args: 'done, 0',
      use: (call) => `${call};`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container', 'invocation'],
      except: ['cyclicCall', 'functionBind'],
    }),
    ...newBypassSnippets({
      target: 'clock.setTimeout',
      args: 'done, 50',
      prelude: 'const clock = newClock();',
      use: (call) => `${call};`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container', 'invocation'],
    }),
    {
      name: 'オブジェクトから取り出した vi による偽タイマーも認識される',
      filename,
      code: "import * as vitest from 'vitest'; const { vi: v } = vitest; it('a', () => { v.useFakeTimers(); setTimeout(cb, 100); });",
    },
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
    {
      name: '偽タイマーの間に bind したタイマーを、偽タイマーのまま呼ぶか遅延 0 で呼ぶのは許可される',
      filename,
      code: "import { setTimeout as sleep } from 'node:timers/promises'; it('a', async () => { vi.useFakeTimers(); const wait = sleep.bind(undefined, 50); await wait(); }); it('b', () => { vi.useFakeTimers(); const later = setTimeout.bind(undefined); vi.useRealTimers(); later(done, 0); });",
    },
    {
      name: 'JSX のあるファイルで React から得た値を通しても、余分に報告しない',
      filename: '/repo/apps/api/src/app.test.tsx',
      code: "import React from 'react'; let wait = setTimeout; wait = wait ?? React.useContext(TimerContext); wait(done, 0); export const View = () => <i />;",
    },
  ],
  invalid: [
    ...[
      [
        '同じテストで実タイマーへ戻した後',
        "it('a', async () => { vi.useFakeTimers(); const wait = sleep.bind(undefined, 50); vi.useRealTimers(); await wait(); });",
      ],
      [
        '別のテスト',
        "let wait; it('a', () => { vi.useFakeTimers(); wait = sleep.bind(undefined, 50); }); it('b', async () => { await wait(); });",
      ],
      [
        '遅延を呼び出し側で渡すとき',
        "it('a', () => { vi.useFakeTimers(); const later = setTimeout.bind(undefined); vi.useRealTimers(); later(done, 50); });",
      ],
      [
        'call を通すとき',
        "it('a', async () => { vi.useFakeTimers(); const wait = sleep.bind(undefined, 50); vi.useRealTimers(); await wait.call(null); });",
      ],
      [
        'オブジェクトから取り出すとき',
        "it('a', async () => { vi.useFakeTimers(); const held = { wait: sleep.bind(undefined, 50) }; vi.useRealTimers(); await held.wait(); });",
      ],
      [
        '2 回 bind したとき',
        "it('a', async () => { vi.useFakeTimers(); const wait = sleep.bind(undefined).bind(undefined, 50); vi.useRealTimers(); await wait(); });",
      ],
      [
        'ローカルに束縛した Reflect の apply に入れたとき',
        "it('a', async () => { vi.useFakeTimers(); const Reflect = { apply: sleep.bind(undefined, 50) }; vi.useRealTimers(); await Reflect.apply(held); });",
      ],
    ].map(([place = '', code = '']) => ({
      name: `偽タイマーの間に bind したタイマーを実タイマーで呼ぶとエラーになる: ${place}`,
      filename,
      code: `import { setTimeout as sleep } from 'node:timers/promises'; ${code}`,
      errors: [{ messageId: 'noRealTimeWaitInTests' as const }],
    })),
    {
      name: '実タイマーで bind したタイマーは、免除された別の bind があっても bind した場所で 1 件だけ報告する',
      filename,
      code: "import { setTimeout as sleep } from 'node:timers/promises'; it('a', async () => { vi.useFakeTimers(); const faked = sleep.bind(undefined, 50); await faked(); vi.useRealTimers(); const wait = sleep.bind(undefined, 50); await wait(); });",
      errors: [{ messageId: 'noRealTimeWaitInTests', column: 192 }],
    },
    ...newBypassCases({
      target: 'setTimeout',
      args: 'done, 50',
      use: (call) => `${call};`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container', 'invocation'],
      except: ['cyclicCall'],
      errors: [{ messageId: 'noRealTimeWaitInTests' }],
    }),
    ...newBypassCases({
      target: 'globalThis.setInterval',
      args: 'poll, 0',
      use: (call) => `${call};`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container', 'invocation'],
      errors: [{ messageId: 'noRealTimeWaitInTests' }],
    }),
    ...newBypassCases({
      target: 'timers.setTimeout',
      args: 'done, 50',
      prelude: "import * as timers from 'node:timers';",
      use: (call) => `${call};`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container', 'invocation'],
      errors: [{ messageId: 'noRealTimeWaitInTests' }],
    }),
    ...newBypassCases({
      target: 'timers.promises',
      prelude: "import timers from 'timers';",
      use: (x) => `await ${x}.scheduler.wait(0);`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container'],
      errors: [{ messageId: 'noRealTimeWaitInTests' }],
    }),
    ...newBypassCases({
      target: 'sleep',
      args: '0',
      prelude: "import { setTimeout as sleep } from 'node:timers/promises';",
      use: (call) => `await ${call};`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container', 'invocation'],
      except: ['cyclicCall'],
      errors: [{ messageId: 'noRealTimeWaitInTests' }],
    }),
    {
      name: '即時に呼ぶ bind は、束縛した場所で 1 件だけ報告する',
      filename,
      code: 'setTimeout.bind(undefined)(done, 50);',
      errors: [{ messageId: 'noRealTimeWaitInTests', column: 1, endColumn: 27 }],
    },
    {
      name: '動的 import・require・default import で得たタイマーもエラーになる',
      filename,
      code: "import sleep from 'node:timers/promises'; await sleep(10); await (await import('node:timers/promises')).setTimeout(10); require('timers').setTimeout(done, 10);",
      errors: [
        { messageId: 'noRealTimeWaitInTests' },
        { messageId: 'noRealTimeWaitInTests' },
        { messageId: 'noRealTimeWaitInTests' },
      ],
    },
    {
      name: '型検査を弱めた遅延 0 は 0 と認めない',
      filename,
      code: 'setTimeout(done, 0 as number); setTimeout(done, 0 as const);',
      errors: [{ messageId: 'noRealTimeWaitInTests', line: 1, column: 1 }],
    },
    {
      name: 'テストファイルなら .jsx も対象になる',
      filename: '/repo/apps/web/src/App.test.jsx',
      code: 'setTimeout(done, 50);',
      errors: [{ messageId: 'noRealTimeWaitInTests' }],
    },
    {
      name: '一部だけの偽タイマーと実時間で進む偽タイマーでは免除されない',
      filename,
      code: "it('a', () => { vi.useFakeTimers({ toFake: ['Date'] }); setTimeout(cb, 50); }); it('b', () => { vi.useFakeTimers({ shouldAdvanceTime: true }); setTimeout(cb, 50); });",
      errors: [{ messageId: 'noRealTimeWaitInTests' }, { messageId: 'noRealTimeWaitInTests' }],
    },
    {
      name: '実タイマーへの復帰かもしれない呼び出しも、待機として検査される',
      filename,
      code: '(enabled ? vi.useRealTimers : setTimeout)(cb, 50);',
      errors: [{ messageId: 'noRealTimeWaitInTests' }],
    },
    {
      name: '間接的に実タイマーへ戻した後の setTimeout はエラーになる',
      filename,
      code: "it('a', () => { vi.useFakeTimers(); vi.useRealTimers.call(vi); setTimeout(cb, 50); });",
      errors: [{ messageId: 'noRealTimeWaitInTests' }],
    },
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
