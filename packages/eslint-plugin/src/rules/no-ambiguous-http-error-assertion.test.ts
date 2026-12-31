import { describe, expect, it } from 'vitest';
import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { noAmbiguousHttpErrorAssertionRule } from './no-ambiguous-http-error-assertion.ts';

const ruleTester = newRuleTester();

const apiTestFile = '/repo/apps/api/src/features/invoices/routes.test.ts';
const jsxLanguageOptions = { parserOptions: { ecmaFeatures: { jsx: true } } };
const vitestImport = "import { expect, it } from 'vitest';";

ruleTester.run('no-ambiguous-http-error-assertion', noAmbiguousHttpErrorAssertionRule, {
  valid: [
    ...newBypassSnippets({
      target: 'res.status',
      prelude: vitestImport,
      use: (x) =>
        `it('a', async () => { const res = await app.request('/api/a'); expect(${x}).toBe(200); });`,
      filename: apiTestFile,
      covers: ['wrapper', 'branch', 'await', 'alias', 'cycle', 'member', 'container'],
    }),
    ...newBypassSnippets({
      target: 'expect(res.status).not.toBe',
      args: '409',
      prelude: vitestImport,
      use: (call) => `it('a', async () => { const res = await app.request('/api/a'); ${call}; });`,
      filename: apiTestFile,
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
      target: 'invoice.totalAmount',
      prelude: vitestImport,
      use: (x) =>
        `it('a', async () => { const invoice = { totalAmount: 409 }; expect(${x}).toBe(409); });`,
      filename: apiTestFile,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container'],
    }),
    {
      name: 'res.json() を読み取り validateZodSchema(ApiErrorResponseSchema, ...) 経由で error.code を検証している場合は許可される',
      filename: apiTestFile,
      code: "import { describe, expect, it } from 'vitest'; describe('POST /api/invoices', () => { it('重複登録時は 409 ALREADY_EXISTS を返す', async () => { const res = await app.request('/api/invoices', { method: 'POST' }); expect(res.status).toBe(409); const body = validateZodSchema(ApiErrorResponseSchema, await res.json()); expect(body.error.code).toBe('ALREADY_EXISTS'); }); });",
    },
    {
      name: 'it.each / test.concurrent でも res.text() や res.json() と code の分割代入またはオブジェクト一致で検証していれば許可される',
      filename: '/repo/apps/api/src/adapter/presentation/routes/invoices.spec.mts',
      code: "import { expect, it, test } from 'vitest'; it.each(['ALREADY_EXISTS', 'ABORTED'])('code=%s', async (expectedCode) => { const res = await app.request('/api/invoices'); expect(res.status).toEqual(409); const { error: { code } } = validateZodSchema(ApiErrorResponseSchema, await res.json()); expect(code).toBe(expectedCode); }); test.concurrent('text parse', async () => { const res = await app.request('/api/invoices/1'); expect(res.status).toStrictEqual(409); const parsed = JSON.parse(await res.text()); expect(parsed).toMatchObject({ error: { code: 'ABORTED' } }); });",
    },
    {
      name: 'spec.tsx ファイルでも res.json() と error.code を検証していれば許可される',
      filename: '/repo/apps/api/src/adapter/presentation/routes/preview.spec.tsx',
      languageOptions: jsxLanguageOptions,
      code: "import { expect, test } from 'vitest'; test('409 with code', async () => { const res = await app.request('/api/preview'); expect(res.status).toBe(409); const body = await res.json(); expect(body.error['code']).toBe('ABORTED'); const view = <div />; expect(view).toBeDefined(); });",
    },
    {
      name: '409 以外の HTTP ステータス検証や .not.toBe(409)、status 以外の数値 409 の検証は許可される',
      filename: apiTestFile,
      code: "import { expect, it } from 'vitest'; it('non-409 assertions', async () => { const res = await app.request('/api/invoices'); expect(res.status).toBe(200); expect(res.status).not.toBe(409); const notFound = await app.request('/api/invoices/missing'); expect(notFound.status).toBe(404); const invoice = { totalAmount: 409 }; expect(invoice.totalAmount).toBe(409); });",
    },
    {
      name: 'apps/api/src 配下でもテスト以外の実装ファイルは対象外',
      filename: '/repo/apps/api/src/features/invoices/routes.ts',
      code: "it('ignored', async () => { const res = await app.request('/api/invoices'); expect(res.status).toBe(409); });",
    },
    {
      name: 'apps/web や packages 配下のテストファイルは対象外',
      filename: '/repo/apps/web/src/features/invoices/routes.test.ts',
      code: "import { expect, it } from 'vitest'; it('web test', async () => { const res = await fetch('/api/invoices'); expect(res.status).toBe(409); });",
    },
    {
      name: 'エラーコードが 1 つに決まる 401 / 403 / 404 のステータスのみの検証は許可される',
      filename: apiTestFile,
      code: "import { expect, it } from 'vitest'; it('401 only', async () => { const res = await app.request('/api/invoices'); expect(res.status).toBe(401); }); it('403 only', async () => { const res = await app.request('/api/invoices'); expect(res.status).toBe(403); }); it('404 only', async () => { const res = await app.request('/api/invoices/missing'); expect(res.status).toBe(404); });",
    },
    {
      name: 'ヘルパー関数内で res.json() を読み error.code まで検証していれば許可される',
      filename: apiTestFile,
      code: "import { expect, it } from 'vitest'; const expectConflict = async (res: Response) => { expect(res.status).toBe(409); const body = await res.json(); expect(body.error.code).toBe('ABORTED'); }; it('helper', async () => { await expectConflict(await app.request('/api/a')); });",
    },
    {
      name: '切り出したテストコールバックで res.json() を読み error.code まで検証していれば許可される',
      filename: apiTestFile,
      code: "import { expect, it } from 'vitest'; const body = async () => { const res = await app.request('/api/b'); expect(res.status).toBe(400); const parsed = await res.json(); expect(parsed.error.code).toBe('FAILED_PRECONDITION'); }; it('named callback', body);",
    },
    {
      name: 'テストコンテキストの ({ expect }) で res.json() と error.code を検証していれば許可される',
      filename: apiTestFile,
      code: "import { it } from 'vitest'; it.concurrent('a', async ({ expect }) => { const res = await app.request('/a'); expect(res.status).toBe(409); const body = await res.json(); expect(body.error.code).toBe('ABORTED'); });",
    },
    {
      name: 'テストコンテキストの ({ expect: e }) で res.json() と error.code を検証していれば許可される',
      filename: apiTestFile,
      code: "import { it } from 'vitest'; it.concurrent('a', async ({ expect: e }) => { const res = await app.request('/a'); e(res.status).toBe(409); const body = await res.json(); e(body.error.code).toBe('ABORTED'); });",
    },
    {
      name: 'it.skipIf(c).each(...) のコールバック内コールバックで res.json() と error.code を検証していれば許可される',
      filename: apiTestFile,
      code: "import { expect, it, vi } from 'vitest'; it.skipIf(c).each([1])('a', async () => { const res = await app.request('/a'); expect(res.status).toBe(409); await vi.waitFor(async () => { const body = await res.clone().json(); expect(body.error.code).toBe('ABORTED'); }); });",
    },
    {
      name: 'test.extend(...).concurrent(...) のコールバック内コールバックで res.json() と error.code を検証していれば許可される',
      filename: apiTestFile,
      code: "import { expect, test, vi } from 'vitest'; test.extend({}).concurrent('a', async () => { const res = await app.request('/a'); expect(res.status).toBe(409); await vi.waitFor(async () => { const body = await res.clone().json(); expect(body.error.code).toBe('ABORTED'); }); });",
    },
    {
      name: 'スプレッドの後ろで status を 400 / 409 以外に上書きしているオブジェクト検証は許可される',
      filename: apiTestFile,
      code: "import { expect, it } from 'vitest'; const conflict = { status: 409, ok: false }; it('a', async () => { expect(res).toMatchObject({ ...conflict, status: 404 }); expect(res).toEqual(expect.objectContaining({ ...conflict, status: 401 })); });",
    },
    {
      name: '自己参照の再代入を 10 回並べたテストコールバックでもタイムアウトせず終わる',
      filename: apiTestFile,
      code: [
        "import { it } from 'vitest';",
        "it('a', async () => {",
        '  let q = db.select();',
        ...Array.from({ length: 10 }, (_, i) => `  q = q.m${i}();`),
        '  q.forEach((r) => { check(r); });',
        '});',
      ].join('\n'),
    },
  ],
  invalid: [
    ...newBypassCases({
      target: 'res.status',
      prelude: vitestImport,
      use: (x) =>
        `it('a', async () => { const res = await app.request('/api/a'); expect(${x}).toBe(409); });`,
      filename: apiTestFile,
      covers: ['wrapper', 'branch', 'await', 'alias', 'cycle', 'member', 'container'],
      errors: [{ messageId: 'ambiguousHttpErrorAssertion' }],
    }),
    ...newBypassCases({
      target: '409',
      prelude: vitestImport,
      use: (x) =>
        `it('a', async () => { const res = await app.request('/api/a'); expect(res.status).toBe(${x}); });`,
      filename: apiTestFile,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container'],
      errors: [{ messageId: 'ambiguousHttpErrorAssertion' }],
    }),
    ...newBypassCases({
      target: 'expect',
      args: 'res.status',
      prelude: vitestImport,
      use: (call) =>
        `it('a', async () => { const res = await app.request('/api/a'); ${call}.toBe(409); });`,
      filename: apiTestFile,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container', 'invocation'],
      errors: [{ messageId: 'ambiguousHttpErrorAssertion' }],
    }),
    ...newBypassCases({
      target: 'expect(res.status).toBe',
      args: '409',
      prelude: vitestImport,
      use: (call) => `it('a', async () => { const res = await app.request('/api/a'); ${call}; });`,
      filename: apiTestFile,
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
      errors: [{ messageId: 'ambiguousHttpErrorAssertion' }],
    }),
    ...newBypassCases({
      target: '{ status: 400 }',
      prelude: vitestImport,
      use: (x) =>
        `it('a', async () => { const res = await app.request('/api/a'); expect(res).toMatchObject(${x}); });`,
      filename: apiTestFile,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container'],
      errors: [{ messageId: 'ambiguousHttpErrorAssertion' }],
    }),
    ...['js', 'jsx', 'mjs', 'cjs'].map((extension) => ({
      name: `.test.${extension} の API テストでも 409 のみの検証はエラーになる`,
      filename: `/repo/apps/api/src/features/invoices/routes.test.${extension}`,
      code: `${vitestImport} it('409 only', async () => { const res = await app.request('/api/invoices'); expect(res.status).toBe(409); });`,
      errors: [{ messageId: 'ambiguousHttpErrorAssertion' as const }],
    })),
    {
      name: '分岐や型表明で包んだボディ読み取りは正当な読み取りとみなされない',
      filename: apiTestFile,
      code: `${vitestImport} it('fake body read', async () => { const res = await app.request('/api/invoices'); expect(res.status).toBe(409); const body = await (cond ? res.json : fake)(); expect(body.error.code).toBe('ABORTED'); }); it('cast body read', async () => { const res = await app.request('/api/invoices'); expect(res.status).toBe(409); const body = await (res.json as typeof res.json)(); expect(body.error.code).toBe('ABORTED'); });`,
      errors: [
        { messageId: 'ambiguousHttpErrorAssertion' },
        { messageId: 'ambiguousHttpErrorAssertion' },
      ],
    },
    {
      name: 'res.status の 409 のみを toBe / toEqual / toStrictEqual で検証するとエラーになる',
      filename: apiTestFile,
      code: "import { expect, it, test } from 'vitest'; it('toBe 409 only', async () => { const res = await app.request('/api/invoices'); expect(res.status).toBe(409); }); test('toEqual 409 only', async () => { const res = await app.request('/api/invoices'); expect(res.status).toEqual(409); }); it.concurrent('toStrictEqual 409 only', async () => { expect((await app.request('/api/invoices')).status).toStrictEqual(409); });",
      errors: [
        { messageId: 'ambiguousHttpErrorAssertion' },
        { messageId: 'ambiguousHttpErrorAssertion' },
        { messageId: 'ambiguousHttpErrorAssertion' },
      ],
    },
    {
      name: 'res.status の 400 のみを検証するとエラーになる',
      filename: apiTestFile,
      code: "import { expect, it } from 'vitest'; it('締め済み請求書は更新できない', async () => { const res = await app.request('/api/invoices/1', { method: 'PATCH' }); expect(res.status).toBe(400); }); it('object matcher 400 only', async () => { const res = await app.request('/api/invoices/2', { method: 'PATCH' }); expect(res).toMatchObject({ status: 400 }); });",
      errors: [
        { messageId: 'ambiguousHttpErrorAssertion' },
        { messageId: 'ambiguousHttpErrorAssertion' },
      ],
    },
    {
      name: 'テストコールバック外のヘルパー関数で 409 のみを検証するとエラーになる',
      filename: apiTestFile,
      code: "import { expect, it } from 'vitest'; const expectConflict = (res: Response) => { expect(res.status).toBe(409); }; it('helper', async () => { expectConflict(await app.request('/api/a')); });",
      errors: [{ messageId: 'ambiguousHttpErrorAssertion' }],
    },
    {
      name: '変数に切り出したテストコールバックで 409 のみを検証するとエラーになる',
      filename: apiTestFile,
      code: "import { expect, it } from 'vitest'; const body = async () => { const res = await app.request('/api/b'); expect(res.status).toBe(409); }; it('named callback', body);",
      errors: [{ messageId: 'ambiguousHttpErrorAssertion' }],
    },
    {
      name: 'function 宣言のヘルパーやトップレベルで 400 / 409 のみを検証してもエラーになる',
      filename: apiTestFile,
      code: "import { expect } from 'vitest'; function expectBadRequest(res: Response) { expect(res.status).toBe(400); } const res = await app.request('/api/c'); expect(res.status).toBe(409);",
      errors: [
        { messageId: 'ambiguousHttpErrorAssertion' },
        { messageId: 'ambiguousHttpErrorAssertion' },
      ],
    },
    {
      name: 'res.json() を読んでいても error.code を検証していない場合はエラーになる',
      filename: '/repo/apps/api/src/features/invoices/routes.spec.cts',
      code: "import { expect, it } from 'vitest'; it('reads json without code assertion', async () => { const res = await app.request('/api/invoices'); expect(res.status).toBe(409); const body = await res.json(); expect(body.error.message).toBe('競合しました'); });",
      errors: [{ messageId: 'ambiguousHttpErrorAssertion' }],
    },
    {
      name: 'code プロパティを検証していても res.json() / res.text() を読んでいない場合はエラーになる',
      filename: apiTestFile,
      code: "import { expect, it } from 'vitest'; it('asserts fake code without reading response body', async () => { const res = await app.request('/api/invoices'); expect(res.status).toBe(409); const fakeError = { code: 'ABORTED' }; expect(fakeError.code).toBe('ABORTED'); });",
      errors: [{ messageId: 'ambiguousHttpErrorAssertion' }],
    },
    {
      name: '別の it ブロックで res.json() と error.code を検証していても当該 it ブロックに無ければエラーになる',
      filename: apiTestFile,
      code: "import { describe, expect, it } from 'vitest'; describe('suite', () => { it('proper test', async () => { const res = await app.request('/api/a'); expect(res.status).toBe(409); const body = await res.json(); expect(body.error.code).toBe('ABORTED'); }); it('ambiguous test', async () => { const res = await app.request('/api/b'); expect(res.status).toBe(409); }); });",
      errors: [{ messageId: 'ambiguousHttpErrorAssertion' }],
    },
    {
      name: 'Hono ハンドラの c.json({...}, 409) 呼び出しはレスポンス読み取りとみなされない',
      filename: apiTestFile,
      code: "import { expect, it } from 'vitest'; it('inline hono route setup', async () => { app.post('/items', (c) => c.json({ error: { code: 'ABORTED' } }, 409)); const res = await app.request('/items', { method: 'POST' }); expect(res.status).toBe(409); });",
      errors: [{ messageId: 'ambiguousHttpErrorAssertion' }],
    },
    {
      name: '別名 import・名前空間 import・ブラケット記法・分割代入・定数 409 によるバイパスも検出される',
      filename: apiTestFile,
      code: "import { it as apiIt, expect as apiExpect } from 'vitest'; import * as Vitest from 'vitest'; const CONFLICT = 409; apiIt('aliased', async () => { const { status } = await app.request('/api/a'); apiExpect(status)['toBe'](CONFLICT); }); Vitest['test'].each(['/api/b'])('namespace %s', async (url) => { const res = await app.request(url); Vitest.expect(res['status']).toBe(409); }); const { it: destructuredIt, expect: destructuredExpect } = Vitest; destructuredIt('object matcher', async () => { const res = await app.request('/api/c'); destructuredExpect(res).toMatchObject({ status: 409 }); });",
      errors: [
        { messageId: 'ambiguousHttpErrorAssertion' },
        { messageId: 'ambiguousHttpErrorAssertion' },
        { messageId: 'ambiguousHttpErrorAssertion' },
      ],
    },
    {
      name: 'テストコンテキストの ({ expect }) で 409 のみを検証するとエラーになる',
      filename: apiTestFile,
      code: "import { it } from 'vitest'; it.concurrent('a', async ({ expect }) => { const res = await app.request('/a'); expect(res.status).toBe(409); });",
      errors: [{ messageId: 'ambiguousHttpErrorAssertion' }],
    },
    {
      name: 'スプレッド単体またはスプレッドが後ろで 409 に上書きする場合はエラーになる',
      filename: apiTestFile,
      code: "import { expect, it } from 'vitest'; const conflict = { status: 409, ok: false }; it('a', async () => { expect(res).toMatchObject({ ...conflict }); }); it('b', async () => { expect(res).toMatchObject({ status: 404, ...conflict }); });",
      errors: [
        { messageId: 'ambiguousHttpErrorAssertion' },
        { messageId: 'ambiguousHttpErrorAssertion' },
      ],
    },
    {
      name: 'JSX のあるファイルで React から得た値を通しても見逃さない',
      filename: '/repo/apps/api/src/routes/invoices.test.tsx',
      code: "import React from 'react'; import { it } from 'vitest'; it('a', async () => { const t = React.useContext(TestContext); const res = await app.request('/api/a'); t.expect(res.status).toBe(409); }); export const View = () => <i />;",
      errors: [{ messageId: 'ambiguousHttpErrorAssertion' }],
    },
  ],
});

describe('no-ambiguous-http-error-assertion のメッセージ', () => {
  it('409 の案内に STATE_CONFLICT を含め、FAILED_PRECONDITION を keel の実行条件・読み取りの上限として説明する', () => {
    const message = noAmbiguousHttpErrorAssertionRule.meta.messages.ambiguousHttpErrorAssertion;

    expect(message).toContain("'STATE_CONFLICT'");
    expect(message).toContain("'FAILED_PRECONDITION'（keel の実行条件・読み取りの上限");
    expect(message).not.toContain('状態遷移の前提条件違反');
  });
});
