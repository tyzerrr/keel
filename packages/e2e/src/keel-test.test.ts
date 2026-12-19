import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  newFailedPreconditionError,
  newInternalError,
  newInvalidArgumentError,
  newUnavailableError,
} from '@keel/runtime';
import type { Expect } from '@playwright/test';
import { err, ok } from 'neverthrow';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { parseServerErrorAllowanceRule } from './error-collector.js';
import {
  DEFAULT_QA_API_URL,
  DEFAULT_QA_SCENARIO,
  createKeelTest,
  newQaFixture,
  parseQaApiPath,
  parseQaScenario,
} from './keel-test.js';
import type {
  KeelApiResponse,
  KeelConsoleMessage,
  KeelContext,
  KeelExpect,
  KeelFixtureArgs,
  KeelPageResponse,
  KeelRequest,
  KeelRequestFetchOptions,
  KeelRequestPostOptions,
  KeelWebError,
  PlaywrightBaseTest,
  PlaywrightKeelTest,
  QaAutoFixtureOption,
  QaHelper,
} from './keel-test.type.js';
import { parseQaSession } from './qa-session.js';
import type { QaSessionCookie } from './qa-session.type.js';

type RecordedAssertion = {
  readonly kind: 'toEqual';
  readonly actual: unknown;
  readonly expected: unknown;
  readonly message: string | undefined;
};

type FakeHarness = {
  readonly emitConsole: (type: ReturnType<KeelConsoleMessage['type']>, text: string) => void;
  readonly emitWebError: (error: Error) => void;
  readonly emitResponse: (status: number, method: string, url: string) => void;
  readonly addedCookies: readonly (readonly QaSessionCookie[])[];
  readonly postCalls: readonly { readonly url: string; readonly options?: KeelRequestPostOptions }[];
  readonly fetchCalls: readonly {
    readonly url: string;
    readonly options?: KeelRequestFetchOptions;
  }[];
  readonly assertions: readonly RecordedAssertion[];
  readonly fixtureOption: QaAutoFixtureOption;
  readonly fixtureSource: string;
  readonly runTest: (body: (qa: QaHelper<KeelApiResponse>) => Promise<void>) => Promise<void>;
};

const rejecting = (error: unknown): Promise<never> =>
  Promise.resolve().then(() => {
    throw error;
  });

const createFakeResponse = (params: {
  readonly ok: boolean;
  readonly status: number;
  readonly text?: string;
  readonly json?: () => Promise<unknown>;
}): KeelApiResponse => ({
  ok: () => params.ok,
  status: () => params.status,
  text: async () => params.text ?? '',
  json: params.json ?? (async () => ({})),
});

const createFakeHarness = (options?: {
  readonly baseURL?: unknown;
  readonly apiBaseUrl?: unknown;
  readonly addCookiesImpl?: (cookies: readonly QaSessionCookie[]) => Promise<void>;
  readonly postImpl?: (url: string, opts?: KeelRequestPostOptions) => Promise<KeelApiResponse>;
  readonly fetchImpl?: (url: string, opts?: KeelRequestFetchOptions) => Promise<KeelApiResponse>;
  readonly throwOnAssertionFailure?: boolean;
}): FakeHarness => {
  const emitter = new EventEmitter();
  const addedCookies: Array<readonly QaSessionCookie[]> = [];
  const postCalls: Array<{ readonly url: string; readonly options?: KeelRequestPostOptions }> = [];
  const fetchCalls: Array<{ readonly url: string; readonly options?: KeelRequestFetchOptions }> =
    [];
  const assertions: RecordedAssertion[] = [];

  const on = (
    event: 'console' | 'weberror' | 'response',
    listener: (payload: KeelConsoleMessage & KeelWebError & KeelPageResponse) => void,
  ): EventEmitter => emitter.on(event, listener);

  const context: KeelContext = {
    on,
    addCookies: (cookies) => {
      if (options?.addCookiesImpl) {
        return options.addCookiesImpl(cookies).then(() => {
          addedCookies.push(cookies);
        });
      }
      addedCookies.push(cookies);
      return Promise.resolve();
    },
  };

  const request: KeelRequest<KeelApiResponse> = {
    post: (url, postOptions) => {
      postCalls.push({ url, options: postOptions });
      if (options?.postImpl) {
        return options.postImpl(url, postOptions);
      }
      return Promise.resolve(
        createFakeResponse({
          ok: true,
          status: 200,
          json: async () => ({ seeded: true }),
        }),
      );
    },
    fetch: (url, fetchOptions) => {
      fetchCalls.push({ url, options: fetchOptions });
      if (options?.fetchImpl) {
        return options.fetchImpl(url, fetchOptions);
      }
      return Promise.resolve(
        createFakeResponse({
          ok: true,
          status: 200,
          json: async () => ({ ok: true }),
        }),
      );
    },
  };

  const fakeExpect: KeelExpect = (actual, message) => ({
    toEqual: (expected) => {
      assertions.push({ kind: 'toEqual', actual, expected, message });
      if (options?.throwOnAssertionFailure && JSON.stringify(actual) !== JSON.stringify(expected)) {
        throw new Error(message ?? 'toEqual failed');
      }
    },
  });

  const fixtureArgs: KeelFixtureArgs<KeelApiResponse> = {
    context,
    request,
    baseURL: options?.baseURL,
  };

  const [fixture, fixtureOption] = newQaFixture<KeelApiResponse>(fakeExpect, {
    apiBaseUrl: options?.apiBaseUrl,
  });

  return {
    emitConsole: (type, text) => {
      emitter.emit('console', { type: () => type, text: () => text });
    },
    emitWebError: (error) => {
      emitter.emit('weberror', { error: () => error });
    },
    emitResponse: (status, method, url) => {
      emitter.emit('response', {
        status: () => status,
        url: () => url,
        request: () => ({ method: () => method }),
      });
    },
    addedCookies,
    postCalls,
    fetchCalls,
    assertions,
    fixtureOption,
    fixtureSource: String(fixture),
    runTest: (body) => fixture(fixtureArgs, body),
  };
};

describe('parseQaScenario', () => {
  it('空でないシナリオ名を受け入れる', () => {
    expect(DEFAULT_QA_SCENARIO).toBe('default');
    expect(parseQaScenario('empty')).toEqual(ok('empty'));
  });

  it('空文字は拒否する', () => {
    expect(parseQaScenario('')).toEqual(err(newInvalidArgumentError('シナリオ名が不正です')));
  });
});

describe('parseQaApiPath', () => {
  it('スラッシュ始まりまたは http(s) URL を受け入れる', () => {
    expect(parseQaApiPath('/api/invoices')).toEqual(ok('/api/invoices'));
    expect(parseQaApiPath('https://api.example.com/v1/items')).toEqual(
      ok('https://api.example.com/v1/items'),
    );
  });

  it('相対パスや空文字は拒否する', () => {
    expect(parseQaApiPath('')).toEqual(err(newInvalidArgumentError('API パスが不正です')));
    expect(parseQaApiPath('api/invoices')).toEqual(
      err(newInvalidArgumentError('API パスは / または http(s):// で始めてください')),
    );
  });

  it('// で始まるプロトコル相対パスは拒否する', () => {
    expect(parseQaApiPath('//evil.example.com/path')).toEqual(
      err(newInvalidArgumentError('API パスは / または http(s):// で始めてください')),
    );
  });
});

describe('createKeelTest 型互換性', () => {
  it('Playwright 本体の test と expect をそのまま渡せて qa フィクスチャ付き TestType を返す', () => {
    const check = (base: PlaywrightBaseTest, pwExpect: Expect) => createKeelTest(base, pwExpect);
    expectTypeOf(check).returns.toEqualTypeOf<PlaywrightKeelTest>();
  });
});

describe('newQaFixture', () => {
  it('qa を引数に取らないテストでも自動失格が働くよう auto フィクスチャとして登録する', () => {
    const harness = createFakeHarness();

    expect(harness.fixtureOption).toEqual({ auto: true });
  });

  it('Playwright が依存フィクスチャを解決できるよう第 1 引数を分割代入で受け取る', () => {
    const harness = createFakeHarness();

    expect(harness.fixtureSource).toMatch(/^async\s*\(\s*\{\s*context,\s*request,\s*baseURL\s*\}/);
  });
});

describe('createKeelTest Playwright ローダー', () => {
  it('createKeelTest で作った test を使う spec を Playwright が読み込みエラーなく列挙できる', () => {
    const packageDir = dirname(dirname(fileURLToPath(import.meta.url)));
    const workRoot = join(packageDir, 'test-results');
    mkdirSync(workRoot, { recursive: true });
    const specDir = mkdtempSync(join(workRoot, 'keel-test-loader-'));
    const keelTestPath = join(packageDir, 'src', 'keel-test.ts');
    writeFileSync(
      join(specDir, 'loader.spec.ts'),
      [
        "import { expect, test as base } from '@playwright/test';",
        `import { createKeelTest } from ${JSON.stringify(keelTestPath)};`,
        'const test = createKeelTest(base, expect);',
        "test('qa を要求しないテスト', async ({ page }) => { await page.close(); });",
        '',
      ].join('\n'),
    );
    const cliPath = createRequire(import.meta.url).resolve('@playwright/test/cli');

    const result = spawnSync(process.execPath, [cliPath, 'test', '--list', specDir], {
      cwd: specDir,
      encoding: 'utf8',
    });
    rmSync(specDir, { recursive: true, force: true });

    expect(`${result.stdout}${result.stderr}`).not.toMatch(/destructuring pattern/);
    expect(result.stdout).toContain('qa を要求しないテスト');
    expect(result.status).toBe(0);
  }, 60_000);
});

describe('createKeelTest エラー収集と自動失格', () => {
  it('エラーが発生しないテストでは空配列と許可件数超過なしを検証して正常終了する', async () => {
    const harness = createFakeHarness({ throwOnAssertionFailure: true });

    await harness.runTest(async () => {
      harness.emitConsole('log', 'normal log');
      harness.emitConsole('warning', 'non-error warning');
      harness.emitResponse(200, 'GET', 'http://127.0.0.1:3001/api/invoices');
      harness.emitResponse(404, 'GET', 'http://127.0.0.1:3001/api/missing');
    });

    expect(harness.assertions).toHaveLength(4);
    expect(harness.assertions[0]).toMatchObject({ kind: 'toEqual', actual: [], expected: [] });
    expect(harness.assertions[1]).toMatchObject({ kind: 'toEqual', actual: [], expected: [] });
    expect(harness.assertions[2]).toMatchObject({ kind: 'toEqual', actual: [], expected: [] });
    expect(harness.assertions[3]).toMatchObject({
      kind: 'toEqual',
      actual: false,
      expected: false,
    });
  });

  it('console.error を検出するとテスト終了後のアサーションで失敗させる', async () => {
    const harness = createFakeHarness({ throwOnAssertionFailure: true });

    await expect(
      harness.runTest(async () => {
        harness.emitConsole('error', 'React hydration mismatch');
      }),
    ).rejects.toThrow('コンソールエラーを検出しました:\nReact hydration mismatch');
  });

  it('コンテキスト配下のいずれかのタブで未処理エラーが起きるとテスト終了後のアサーションで失敗させる', async () => {
    const harness = createFakeHarness({ throwOnAssertionFailure: true });

    await expect(
      harness.runTest(async () => {
        harness.emitWebError(new ReferenceError('foo is not defined'));
      }),
    ).rejects.toThrow('未処理のページエラーを検出しました:\nReferenceError: foo is not defined');
  });

  it('予期しない 5xx レスポンスを検出するとテスト終了後のアサーションで失敗させる', async () => {
    const harness = createFakeHarness({ throwOnAssertionFailure: true });

    await expect(
      harness.runTest(async () => {
        harness.emitResponse(500, 'POST', 'http://127.0.0.1:3001/api/invoices');
      }),
    ).rejects.toThrow(
      '予期しない 5xx API レスポンスを検出しました:\n500 POST http://127.0.0.1:3001/api/invoices',
    );
  });

  it('ステータスが範囲外で解析できない 5xx 相当のレスポンスも取りこぼさず失敗させる', async () => {
    const harness = createFakeHarness({ throwOnAssertionFailure: true });

    await expect(
      harness.runTest(async () => {
        harness.emitResponse(600, '', 'http://127.0.0.1:3001/api/broken');
      }),
    ).rejects.toThrow(
      'コンソールエラーを検出しました:\n解析できない 5xx レスポンスを検出しました: 600  http://127.0.0.1:3001/api/broken',
    );
  });

  it('allowServerErrors で許可したパスと件数以内の 5xx ならテストを通過させる', async () => {
    const harness = createFakeHarness({ throwOnAssertionFailure: true });

    await harness.runTest(async (qa) => {
      qa.allowServerErrors(parseServerErrorAllowanceRule({ pathPrefix: '/api' })._unsafeUnwrap());
      qa.allowServerErrors(
        parseServerErrorAllowanceRule({ pathPrefix: '/api', method: 'GET', count: 1 })._unsafeUnwrap(),
      );
      harness.emitResponse(500, 'GET', 'http://127.0.0.1:3001/api/fault-1');
      harness.emitResponse(503, 'GET', 'http://127.0.0.1:3001/api/fault-2');
    });

    expect(harness.assertions[2]).toMatchObject({ kind: 'toEqual', actual: [], expected: [] });
  });

  it('allowServerErrors の許可件数を超える 5xx が発生すると失敗させる', async () => {
    const harness = createFakeHarness({ throwOnAssertionFailure: true });

    await expect(
      harness.runTest(async (qa) => {
        qa.allowServerErrors(parseServerErrorAllowanceRule({ pathPrefix: '/api' })._unsafeUnwrap());
        harness.emitResponse(500, 'GET', 'http://127.0.0.1:3001/api/fault-1');
        harness.emitResponse(502, 'GET', 'http://127.0.0.1:3001/api/fault-2');
      }),
    ).rejects.toThrow(
      '予期しない 5xx API レスポンスを検出しました:\n502 GET http://127.0.0.1:3001/api/fault-2',
    );
  });

  it('allowServerErrors で許可したパス以外の 5xx は許可件数内でも失敗させる', async () => {
    const harness = createFakeHarness({ throwOnAssertionFailure: true });

    await expect(
      harness.runTest(async (qa) => {
        qa.allowServerErrors(
          parseServerErrorAllowanceRule({ pathPrefix: '/api/invoices' })._unsafeUnwrap(),
        );
        harness.emitResponse(500, 'GET', 'http://127.0.0.1:3001/api/customers');
      }),
    ).rejects.toThrow(
      '予期しない 5xx API レスポンスを検出しました:\n500 GET http://127.0.0.1:3001/api/customers',
    );
  });

  it('allowServerErrors の許可件数の合計が上限を超えると 5xx が無くても失敗させる', async () => {
    const harness = createFakeHarness({ throwOnAssertionFailure: true });

    await expect(
      harness.runTest(async (qa) => {
        qa.allowServerErrors(
          parseServerErrorAllowanceRule({ pathPrefix: '/api', count: 5 })._unsafeUnwrap(),
        );
        qa.allowServerErrors(parseServerErrorAllowanceRule({ pathPrefix: '/api' })._unsafeUnwrap());
      }),
    ).rejects.toThrow('5xx の許可件数の合計が上限 5 件を超えています');
  });
});

describe('createKeelTest qa.loginAs', () => {
  it('baseURL と API が同一ホストなら Cookie を 1 組だけ設定し後続の apiRequest の既定セッションも切り替える', async () => {
    const harness = createFakeHarness({
      baseURL: 'https://qa.example.com:8443/app',
      apiBaseUrl: 'https://qa.example.com:9443',
    });
    const session = parseQaSession({ tenantId: 'tenant-b', role: 'viewer' })._unsafeUnwrap();
    const path = parseQaApiPath('/api/invoices')._unsafeUnwrap();

    await harness.runTest(async (qa) => {
      const loginResult = await qa.loginAs(session);
      expect(loginResult).toEqual(ok(undefined));

      const apiResult = await qa.apiRequest('GET', path);
      expect(apiResult.map((response) => response.status())).toEqual(ok(200));
    });

    expect(harness.addedCookies).toEqual([
      [
        {
          name: 'keel_qa_tenant',
          value: 'tenant-b',
          domain: 'qa.example.com',
          path: '/',
          secure: true,
        },
        {
          name: 'keel_qa_role',
          value: 'viewer',
          domain: 'qa.example.com',
          path: '/',
          secure: true,
        },
        {
          name: 'keel_qa_user',
          value: 'user-viewer-tenant-b',
          domain: 'qa.example.com',
          path: '/',
          secure: true,
        },
      ],
    ]);
    expect(harness.fetchCalls).toEqual([
      {
        url: 'https://qa.example.com:9443/api/invoices',
        options: {
          method: 'GET',
          data: undefined,
          headers: {
            'x-keel-tenant-id': 'tenant-b',
            'x-keel-role': 'viewer',
            'x-keel-user-id': 'user-viewer-tenant-b',
          },
        },
      },
    ]);
  });

  it('baseURL と API のホストが異なる場合はブラウザから API へ Cookie が届かないため InvalidArgumentError を返し Cookie を設定しない', async () => {
    const harness = createFakeHarness({
      baseURL: 'http://localhost:5173',
      apiBaseUrl: 'http://127.0.0.1:3001',
    });
    const session = parseQaSession({ tenantId: 'tenant-b', role: 'viewer' })._unsafeUnwrap();
    const path = parseQaApiPath('/api/invoices')._unsafeUnwrap();

    await harness.runTest(async (qa) => {
      expect(await qa.loginAs(session)).toEqual(
        err(newInvalidArgumentError('baseURL と API のベース URL は同一ホストにしてください')),
      );
      await qa.apiRequest('GET', path);
    });

    expect(harness.addedCookies).toEqual([]);
    expect(harness.fetchCalls.map((call) => call.options?.headers?.['x-keel-tenant-id'])).toEqual([
      'tenant-a',
    ]);
  });

  it('API ベース URL が不正な場合は loginAs も InvalidArgumentError を返し Cookie を設定しない', async () => {
    const harness = createFakeHarness({ apiBaseUrl: 'not-a-valid-url' });
    const session = parseQaSession({ tenantId: 'tenant-b', role: 'viewer' })._unsafeUnwrap();

    await harness.runTest(async (qa) => {
      expect(await qa.loginAs(session)).toEqual(
        err(newInvalidArgumentError('ベース URL が不正です')),
      );
    });

    expect(harness.addedCookies).toEqual([]);
  });

  it('baseURL が不正な場合は InvalidArgumentError を返し Cookie を設定しない', async () => {
    const harness = createFakeHarness({ baseURL: 'not-a-valid-url' });
    const session = parseQaSession({ tenantId: 'tenant-b', role: 'viewer' })._unsafeUnwrap();

    await harness.runTest(async (qa) => {
      const result = await qa.loginAs(session);
      expect(result).toEqual(err(newInvalidArgumentError('ベース URL が不正です')));
    });

    expect(harness.addedCookies).toEqual([]);
  });

  it('addCookies が失敗した場合は InternalError を返し既定セッションを変更しない', async () => {
    const failure = new Error('context closed');
    const harness = createFakeHarness({
      addCookiesImpl: () => rejecting(failure),
    });
    const session = parseQaSession({ tenantId: 'tenant-b', role: 'viewer' })._unsafeUnwrap();
    const path = parseQaApiPath('/api/check')._unsafeUnwrap();

    await harness.runTest(async (qa) => {
      const loginResult = await qa.loginAs(session);
      expect(loginResult).toEqual(err(newInternalError(failure)));

      await qa.apiRequest('GET', path);
    });

    expect(harness.fetchCalls[0]?.options?.headers).toEqual({
      'x-keel-tenant-id': 'tenant-a',
      'x-keel-role': 'admin',
      'x-keel-user-id': 'user-admin-tenant-a',
    });
  });
});

describe('createKeelTest qa.resetAndSeed', () => {
  it('既定シナリオ default で /__qa/reset を呼び検証済み JSON オブジェクトを返す', async () => {
    const harness = createFakeHarness({
      postImpl: async () =>
        createFakeResponse({
          ok: true,
          status: 200,
          json: async () => ({ scenario: 'default', invoiceCount: 3 }),
        }),
    });

    await harness.runTest(async (qa) => {
      const result = await qa.resetAndSeed();
      expect(result).toEqual(ok({ scenario: 'default', invoiceCount: 3 }));
    });

    expect(harness.postCalls).toEqual([
      {
        url: `${DEFAULT_QA_API_URL}/__qa/reset`,
        options: { data: { scenario: 'default' } },
      },
    ]);
  });

  it('API ベース URL が指定されていればその URL に指定シナリオで POST する', async () => {
    const harness = createFakeHarness({ apiBaseUrl: 'http://127.0.0.1:4100/' });
    const scenario = parseQaScenario('multi-tenant')._unsafeUnwrap();

    await harness.runTest(async (qa) => {
      const result = await qa.resetAndSeed(scenario);
      expect(result).toEqual(ok({ seeded: true }));
    });

    expect(harness.postCalls).toEqual([
      {
        url: 'http://127.0.0.1:4100/__qa/reset',
        options: { data: { scenario: 'multi-tenant' } },
      },
    ]);
  });

  it('レスポンスが非 OK ステータスの場合は FailedPreconditionError を返す', async () => {
    const harness = createFakeHarness({
      postImpl: async () =>
        createFakeResponse({
          ok: false,
          status: 500,
          text: 'database reset failed',
        }),
    });

    await harness.runTest(async (qa) => {
      const result = await qa.resetAndSeed();
      expect(result).toEqual(
        err(newFailedPreconditionError('QA リセットに失敗しました (500): database reset failed')),
      );
    });
  });

  it('レスポンスボディが JSON オブジェクトでない場合は InvalidArgumentError を返す', async () => {
    const harness = createFakeHarness({
      postImpl: async () =>
        createFakeResponse({
          ok: true,
          status: 200,
          json: async () => ['not', 'an', 'object'],
        }),
    });

    await harness.runTest(async (qa) => {
      const result = await qa.resetAndSeed();
      expect(result).toEqual(
        err(newInvalidArgumentError('QA リセットのレスポンス形式が不正です')),
      );
    });
  });

  it('JSON 解析に失敗した場合は InvalidArgumentError を返す', async () => {
    const harness = createFakeHarness({
      postImpl: async () =>
        createFakeResponse({
          ok: true,
          status: 200,
          json: () => rejecting(new SyntaxError('Unexpected token')),
        }),
    });

    await harness.runTest(async (qa) => {
      const result = await qa.resetAndSeed();
      expect(result).toEqual(
        err(newInvalidArgumentError('QA リセットのレスポンス JSON の解析に失敗しました')),
      );
    });
  });

  it('リセット API への接続に失敗した場合は UnavailableError を返す', async () => {
    const harness = createFakeHarness({
      postImpl: () => rejecting(new Error('ECONNREFUSED')),
    });

    await harness.runTest(async (qa) => {
      const result = await qa.resetAndSeed();
      expect(result).toEqual(err(newUnavailableError('QA リセット API への接続に失敗しました')));
    });
  });

  it('API ベース URL が不正な場合は InvalidArgumentError を返しリクエストを送信しない', async () => {
    const harness = createFakeHarness({ apiBaseUrl: 'not-a-valid-url' });

    await harness.runTest(async (qa) => {
      const result = await qa.resetAndSeed();
      expect(result).toEqual(err(newInvalidArgumentError('ベース URL が不正です')));
    });

    expect(harness.postCalls).toEqual([]);
  });

  it('非 OK レスポンスで text 取得が失敗しても FailedPreconditionError を返す', async () => {
    const harness = createFakeHarness({
      postImpl: async () => ({
        ok: () => false,
        status: () => 502,
        text: () => rejecting(new Error('stream closed')),
        json: async () => ({}),
      }),
    });

    await harness.runTest(async (qa) => {
      const result = await qa.resetAndSeed();
      expect(result).toEqual(err(newFailedPreconditionError('QA リセットに失敗しました (502): ')));
    });
  });
});

describe('createKeelTest qa.apiRequest', () => {
  it('明示セッションとリクエストボディおよび絶対 URL をそのまま送信する', async () => {
    const harness = createFakeHarness();
    const overrideSession = parseQaSession({
      tenantId: 'tenant-z',
      role: 'auditor',
      userId: 'user-audit-1',
    })._unsafeUnwrap();
    const absoluteUrl = parseQaApiPath('https://api.example.com/v1/invoices')._unsafeUnwrap();

    await harness.runTest(async (qa) => {
      const result = await qa.apiRequest('POST', absoluteUrl, {
        session: overrideSession,
        data: { amount: 1000 },
      });
      expect(result.map((response) => response.status())).toEqual(ok(200));
    });

    expect(harness.fetchCalls).toEqual([
      {
        url: 'https://api.example.com/v1/invoices',
        options: {
          method: 'POST',
          data: { amount: 1000 },
          headers: {
            'x-keel-tenant-id': 'tenant-z',
            'x-keel-role': 'auditor',
            'x-keel-user-id': 'user-audit-1',
          },
        },
      },
    ]);
  });

  it('API が 5xx を返した場合もテスト終了後のアサーションで失敗させる', async () => {
    const harness = createFakeHarness({
      throwOnAssertionFailure: true,
      fetchImpl: async () => createFakeResponse({ ok: false, status: 500 }),
    });
    const path = parseQaApiPath('/api/invoices')._unsafeUnwrap();

    await expect(
      harness.runTest(async (qa) => {
        await qa.apiRequest('POST', path);
      }),
    ).rejects.toThrow(
      `予期しない 5xx API レスポンスを検出しました:\n500 POST ${DEFAULT_QA_API_URL}/api/invoices`,
    );
  });

  it('fetch が失敗した場合は UnavailableError を返す', async () => {
    const harness = createFakeHarness({
      fetchImpl: () => rejecting(new Error('socket hang up')),
    });
    const path = parseQaApiPath('/api/invoices')._unsafeUnwrap();

    await harness.runTest(async (qa) => {
      const result = await qa.apiRequest('DELETE', path);
      expect(result).toEqual(err(newUnavailableError('QA API へのリクエストに失敗しました')));
    });
  });
});
