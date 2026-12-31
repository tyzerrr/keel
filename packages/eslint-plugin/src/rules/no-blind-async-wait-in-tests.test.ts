import { Linter } from '@typescript-eslint/utils/ts-eslint';
import { describe, expect, it } from 'vitest';
import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { noBlindAsyncWaitInTestsRule } from './no-blind-async-wait-in-tests.ts';

const ruleTester = newRuleTester();

const filename = '/repo/apps/api/src/routes.test.ts';

ruleTester.run('no-blind-async-wait-in-tests', noBlindAsyncWaitInTestsRule, {
  valid: [
    ...newBypassSnippets({
      target: 'gate.resolve',
      args: '',
      prelude: 'const gate = Promise.withResolvers();',
      use: (call) => `await ${call};`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container', 'invocation'],
    }),
    ...newBypassSnippets({
      target: 'setTimeout',
      args: 'resolve, 0',
      use: (call) => `await new Promise((resolve) => ${call});`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container', 'invocation'],
    }),
    {
      name: '実際の処理を待つ可能性がある await は許可される',
      filename,
      code: 'await (enabled ? run() : Promise.resolve()); await (pending ?? Promise.resolve()); let settled = Promise.resolve(); settled = run(); await settled; const check = async (given = Promise.resolve()) => { await given; };',
    },
    ...[
      'const gate = Promise.withResolvers(); await (enabled ? gate.promise : Promise.resolve());',
      'const { promise } = Promise.withResolvers(); await (enabled ? promise : Promise.resolve());',
      'await (pending.promise ?? Promise.resolve());',
      'const gate = Promise.withResolvers(); let settled = Promise.resolve(); settled = gate.promise; await settled;',
      'const check = async ({ given = Promise.resolve() }) => { await given; };',
      'const box = { held: Promise.resolve(), ...other }; await box.held;',
      "import { gate } from './gate.ts'; await (enabled ? gate.promise : Promise.resolve());",
      'const list = [...others, Promise.resolve()]; await list[0];',
      'const box = { held: Promise.resolve() }; box.held = gate.promise; await box.held;',
      'await Promise.resolve(gate).promise;',
      'await (enabled ? { done: true } : Promise.resolve());',
      'const box = {}; await box.held;',
    ].map((code) => ({
      name: `プロパティから取り出した値を待つ可能性がある await は許可される: ${code}`,
      filename,
      code,
    })),
    {
      name: 'オブジェクトから取り出した vi による偽タイマーも認識される',
      filename,
      code: "import * as vitest from 'vitest'; const { vi: v } = vitest; it('a', () => { v.useFakeTimers(); return new Promise((resolve) => setTimeout(resolve, 50)); });",
    },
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
    {
      name: 'JSX のあるファイルで React から得た値を通しても、余分に報告しない',
      filename: '/repo/apps/api/src/routes.test.tsx',
      code: "import React from 'react'; let wait = setTimeout; wait = wait ?? React.useContext(TimerContext); await new Promise((resolve) => wait(resolve, 0)); export const View = () => <i />;",
    },
  ],
  invalid: [
    ...newBypassCases({
      target: 'Promise.resolve',
      args: '',
      use: (call) => `await ${call};`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container', 'invocation'],
      errors: [{ messageId: 'noBlindAsyncWaitInTests' }],
    }),
    ...newBypassCases({
      target: 'globalThis.Promise',
      use: (x) => `await ${x}.resolve();`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container'],
      errors: [{ messageId: 'noBlindAsyncWaitInTests' }],
    }),
    ...newBypassCases({
      target: 'Promise.resolve()',
      use: (x) => `await ${x};`,
      filename,
      covers: ['wrapper', 'await', 'alias', 'container'],
      except: ['branchedAlias', 'reassignedAlias'],
      errors: [{ messageId: 'noBlindAsyncWaitInTests' }],
    }),
    ...newBypassCases({
      target: 'Promise',
      use: (x) => `await new ${x}((resolve) => setTimeout(resolve, 50));`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container'],
      errors: [{ messageId: 'noBlindAsyncWaitInTests' }],
    }),
    ...newBypassCases({
      target: 'globalThis.setTimeout',
      args: 'resolve, 50',
      use: (call) => `await new Promise((resolve) => ${call});`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container', 'invocation'],
      errors: [{ messageId: 'noBlindAsyncWaitInTests' }],
    }),
    ...newBypassCases({
      target: '((resolve) => setTimeout(resolve, 50))',
      use: (x) => `await new Promise(${x});`,
      filename,
      covers: ['wrapper'],
      errors: [{ messageId: 'noBlindAsyncWaitInTests' }],
    }),
    ...[
      'const box = { held: Promise.resolve() }; const { held } = box; await held;',
      'const box = { inner: { held: Promise.resolve() } }; await box.inner.held;',
      'const [first] = [Promise.resolve()]; await first;',
      'const box = { held: Promise.resolve() }; await (enabled ? box.held : Promise.resolve());',
      'const { held = Promise.resolve() } = {}; await held;',
    ].map((code) => ({
      name: `プロパティから取り出しても Promise.resolve() にしかならない await はエラーになる: ${code}`,
      filename,
      code,
      errors: [{ messageId: 'noBlindAsyncWaitInTests' as const }],
    })),
    {
      name: '後から Promise.resolve() だけを代入した変数の await もエラーになる',
      filename,
      code: 'let settled; settled = Promise.resolve(); await settled;',
      errors: [{ messageId: 'noBlindAsyncWaitInTests' }],
    },
    {
      name: '型検査を弱めた遅延 0 は 0 と認めない',
      filename,
      code: 'await new Promise((resolve) => setTimeout(resolve, 0 as number)); await new Promise((resolve) => setTimeout(resolve, 0 as const));',
      errors: [{ messageId: 'noBlindAsyncWaitInTests', column: 7 }],
    },
    {
      name: 'テストファイルなら .jsx も対象になる',
      filename: '/repo/apps/web/src/App.test.jsx',
      code: 'await Promise.resolve();',
      errors: [{ messageId: 'noBlindAsyncWaitInTests' }],
    },
    {
      name: '一部だけの偽タイマー・実時間で進む偽タイマー・間接的な復帰の後では免除されない',
      filename,
      code: "it('a', () => { vi.useFakeTimers({ toFake: ['Date'] }); return new Promise((resolve) => setTimeout(resolve, 50)); }); it('b', () => { vi.useFakeTimers({ shouldAdvanceTime: true }); return new Promise((resolve) => setTimeout(resolve, 50)); }); it('c', () => { vi.useFakeTimers(); vi.useRealTimers.call(vi); return new Promise((resolve) => setTimeout(resolve, 50)); });",
      errors: [
        { messageId: 'noBlindAsyncWaitInTests' },
        { messageId: 'noBlindAsyncWaitInTests' },
        { messageId: 'noBlindAsyncWaitInTests' },
      ],
    },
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
