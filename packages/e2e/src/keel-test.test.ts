import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  defineSeedScenarios,
  IDEMPOTENCY_KEY_HEADER,
  IdempotencyKeySchema,
  IdempotencyLeaseDurationMsSchema,
  KeelEnvSchema,
  KeelQaResetResponseSchema,
  newFailedPreconditionError,
  newInternalError,
  newInvalidArgumentError,
  newUnavailableError,
  parseCanaryToken,
  parseTenantId,
  qaId,
} from '@keel/runtime';
import { createMemoryIdempotencyStore, keelMutationRoute, keelRoute } from '@keel/runtime/http';
import { createKeelQaApp } from '@keel/runtime/qa';
import { QA_NOW_COOKIE, QA_NOW_HEADER } from '@keel/runtime/qa-protocol';
import { createFakeKeelDatabase, readTxNow } from '@keel/runtime/testing';
import {
  type BrowserContext,
  type CDPSession,
  type Expect,
  type Page,
  expect as playwrightExpect,
  type Route,
} from '@playwright/test';
import { err, ok } from 'neverthrow';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import {
  createKeelTest,
  DEFAULT_QA_API_URL,
  DEFAULT_QA_SCENARIO,
  DEFAULT_QA_WEB_URL,
  newKeelQaPlaywrightConfig,
  newQaFixture,
  parseQaApiPath,
  parseQaIsoDateTime,
  parseQaScenario,
  resolveConsoleLocationUrl,
} from './keel-test.ts';
import type {
  CreateKeelTest,
  KeelApiResponse,
  KeelBrowser,
  KeelCdpSession,
  KeelConsoleMessage,
  KeelContext,
  KeelExpect,
  KeelFixtureArgs,
  KeelNewContextOptions,
  KeelPage,
  KeelPageResponse,
  KeelRequest,
  KeelRequestFetchOptions,
  KeelRequestPostOptions,
  KeelTestInfo,
  KeelTestOptions,
  KeelWebError,
  PlaywrightBaseTest,
  PlaywrightKeelTest,
  QaAutoFixtureOption,
  QaHelper,
  QaRequestHeaders,
} from './keel-test.type.ts';
import { GENERIC_INTERNAL_ERROR_MESSAGE } from './leak-detector.ts';
import {
  DEFAULT_QA_SESSION,
  newQaSessionCookies,
  newQaSessionHeaders,
  parseQaBaseUrl,
  parseQaSession,
} from './qa-session.ts';
import type { QaBaseUrl, QaCookie } from './qa-session.type.ts';

type FakeAttachment = {
  readonly name: string;
  readonly contentType?: string;
  readonly body?: string | Buffer;
};

type FakeRouteRecord = {
  readonly url: RegExp;
  readonly handler: (route: Pick<Route, 'fallback'>) => Promise<void>;
};

type FakeChildContextRecord = {
  readonly options?: KeelNewContextOptions;
  readonly emitter: EventEmitter;
  readonly addedCookies: Array<readonly QaCookie[]>;
  readonly routes: FakeRouteRecord[];
  readonly callOrder: Array<'route' | 'addCookies'>;
  readonly cookieHeaders: () => Readonly<Record<string, string>>;
  readonly fixedTimes: Array<string | number | Date>;
  closed: boolean;
};

type FakeCdpCommand = {
  readonly page: KeelPage;
  readonly method: string;
  readonly params: unknown;
};

type FakeHarness = {
  readonly emitConsole: (
    type: ReturnType<KeelConsoleMessage['type']>,
    text: string,
    locationUrl?: string,
  ) => void;
  readonly emitWebError: (error: Error) => void;
  readonly emitResponse: (params: {
    readonly status: number;
    readonly method: string;
    readonly url: string;
    readonly bodyText?: string;
    readonly textDelayMs?: number;
    readonly textError?: Error;
    readonly headers?: Readonly<Record<string, string>>;
    readonly headersError?: Error;
    readonly navigatedAwayPage?: KeelPage;
    readonly source?: EventEmitter;
  }) => void;
  readonly emitPage: (page: KeelPage, source?: EventEmitter) => void;
  readonly primaryPage: KeelPage;
  readonly cdpCommands: readonly FakeCdpCommand[];
  readonly keepsBodies: (page: KeelPage) => boolean;
  readonly waitUntilBodiesKept: (page: KeelPage) => Promise<void>;
  readonly addedCookies: readonly (readonly QaCookie[])[];
  readonly primaryRoutes: readonly FakeRouteRecord[];
  readonly postCalls: readonly {
    readonly url: string;
    readonly options?: KeelRequestPostOptions;
  }[];
  readonly fetchCalls: readonly {
    readonly url: string;
    readonly options?: KeelRequestFetchOptions;
  }[];
  readonly primaryFixedTimes: readonly (string | number | Date)[];
  readonly childContexts: readonly FakeChildContextRecord[];
  readonly attachments: readonly FakeAttachment[];
  readonly fixtureOption: QaAutoFixtureOption;
  readonly fixtureSource: string;
  readonly runTest: (
    body: (qa: QaHelper<KeelApiResponse, KeelPage, KeelContext<KeelPage>>) => Promise<void>,
  ) => Promise<void>;
};

const rejecting = (error: unknown): Promise<never> =>
  Promise.resolve().then(() => {
    throw error;
  });

const apiErrorJson = (code: string, message = 'エラーが発生しました', retryable = false): string =>
  JSON.stringify({
    error: {
      code,
      message,
      fieldErrors: [],
      retryable,
    },
  });

const createFakePage = (): KeelPage => ({
  clock: { setFixedTime: () => Promise.resolve() },
});

type FakeSignal = {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
};

const createSignal = (): FakeSignal => {
  const resolvers: Array<() => void> = [];
  const promise = new Promise<void>((resolve) => {
    resolvers.push(resolve);
  });
  return { promise, resolve: () => resolvers.forEach((resolve) => resolve()) };
};

const resolveAfterAllMicrotasks = (): Promise<void> => {
  const { promise, resolve } = createSignal();
  setImmediate(resolve);
  return promise;
};

const newNavigatedAwayBodyError = (): Error =>
  new Error(
    'response.text: Protocol error (Network.getResponseBody): No resource with given identifier found\nResponse body is not available for a response that was navigated away from. Read response.body() before triggering any navigation.',
  );

const createFakeResponse = (params: {
  readonly ok: boolean;
  readonly status: number;
  readonly text?: string;
  readonly textError?: Error;
  readonly json?: () => Promise<unknown>;
}): KeelApiResponse => ({
  ok: () => params.ok,
  status: () => params.status,
  text: () =>
    params.textError === undefined
      ? Promise.resolve(params.text ?? '')
      : rejecting(params.textError),
  json: params.json ?? (async () => ({})),
});

const validSeedManifest = {
  schemaVersion: 1,
  scenario: 'default',
  epoch: '2026-01-01T00:00:00Z',
  tenants: {
    'tenant-a': { tenantId: 'tenant-a', canary: 'canaryaaaa1111', users: {} },
    'tenant-b': { tenantId: 'tenant-b', canary: 'canarybbbb2222', users: {} },
  },
  entities: {
    'tenant-a': { invoices: {} },
    'tenant-b': {
      invoices: {
        marker: {
          id: qaId('tenant-b', 'invoice', 1),
          state: 'active',
          version: 1,
          label: 'B社 canarybbbb2222',
        },
      },
    },
  },
  counts: {
    'tenant-a': { invoices: { active: 0, softDeleted: 0 } },
    'tenant-b': { invoices: { active: 1, softDeleted: 0 } },
  },
};

const DEFAULT_TEST_ROLE_SCHEMA = z.enum(['admin', 'accounting', 'viewer']);

const createFakeHarness = (options?: {
  readonly roleSchema?: KeelTestOptions['roleSchema'];
  readonly baseURL?: unknown;
  readonly apiBaseUrl?: QaBaseUrl;
  readonly envApiUrl?: string;
  readonly envWebUrl?: string;
  readonly addCookiesImpl?: (cookies: readonly QaCookie[]) => Promise<void>;
  readonly routeImpl?: (
    url: RegExp,
    handler: (route: Pick<Route, 'fallback'>) => Promise<void>,
  ) => Promise<unknown>;
  readonly childRouteImpl?: (
    url: RegExp,
    handler: (route: Pick<Route, 'fallback'>) => Promise<void>,
  ) => Promise<unknown>;
  readonly postImpl?: (url: string, opts?: KeelRequestPostOptions) => Promise<KeelApiResponse>;
  readonly fetchImpl?: (url: string, opts?: KeelRequestFetchOptions) => Promise<KeelApiResponse>;
  readonly setFixedTimeImpl?: (time: string | number | Date) => Promise<void>;
  readonly newContextImpl?: (
    contextOptions?: KeelNewContextOptions,
  ) => Promise<KeelContext<KeelPage>>;
  readonly newCDPSessionImpl?: () => Promise<void>;
  readonly configureDurableMessagesImpl?: (page: KeelPage) => Promise<void>;
  readonly childPageEvent?: 'before_new_page_resolves' | 'after_new_page_resolves' | 'never';
  readonly childCloseImpl?: () => Promise<void>;
}): FakeHarness => {
  const emitter = new EventEmitter();
  const addedCookies: Array<readonly QaCookie[]> = [];
  const primaryRoutes: FakeRouteRecord[] = [];
  const primaryCookies = new Map<string, string>();
  const postCalls: Array<{ readonly url: string; readonly options?: KeelRequestPostOptions }> = [];
  const fetchCalls: Array<{ readonly url: string; readonly options?: KeelRequestFetchOptions }> =
    [];
  const primaryFixedTimes: Array<string | number | Date> = [];
  const childContexts: FakeChildContextRecord[] = [];
  const attachments: FakeAttachment[] = [];
  const cdpCommands: FakeCdpCommand[] = [];
  const pagesKeepingBodies = new Set<KeelPage>();
  const bodiesKeptSignals = new Map<KeelPage, FakeSignal>();

  const bodiesKeptSignalOf = (page: KeelPage): FakeSignal => {
    const signal = bodiesKeptSignals.get(page) ?? createSignal();
    bodiesKeptSignals.set(page, signal);
    return signal;
  };

  const newCDPSession: KeelContext<KeelPage>['newCDPSession'] = async (page) => {
    await options?.newCDPSessionImpl?.();
    return {
      send: async (method, params) => {
        cdpCommands.push({ page, method, params });
        await options?.configureDurableMessagesImpl?.(page);
        pagesKeepingBodies.add(page);
        bodiesKeptSignalOf(page).resolve();
      },
    };
  };

  const formatCookieHeaders = (
    cookies: ReadonlyMap<string, string>,
  ): Readonly<Record<string, string>> =>
    cookies.size === 0
      ? {}
      : {
          cookie: [...cookies.entries()].map(([name, value]) => `${name}=${value}`).join('; '),
        };

  const applyCookies = (target: Map<string, string>, cookies: readonly QaCookie[]): void => {
    for (const cookie of cookies) {
      target.set(cookie.name, cookie.value);
    }
  };

  const createOn =
    (targetEmitter: EventEmitter): KeelContext<KeelPage>['on'] =>
    (
      event: 'console' | 'weberror' | 'response' | 'page',
      listener: (payload: KeelConsoleMessage & KeelWebError & KeelPageResponse & KeelPage) => void,
    ): EventEmitter =>
      targetEmitter.on(event, listener);

  const primaryPage: KeelPage = {
    clock: {
      setFixedTime: (time) => {
        if (options?.setFixedTimeImpl) {
          return options.setFixedTimeImpl(time).then(() => {
            primaryFixedTimes.push(time);
          });
        }
        primaryFixedTimes.push(time);
        return Promise.resolve();
      },
    },
  };

  const context: KeelContext<KeelPage> = {
    on: createOn(emitter),
    addCookies: (cookies) => {
      if (options?.addCookiesImpl) {
        return options.addCookiesImpl(cookies).then(() => {
          addedCookies.push(cookies);
          applyCookies(primaryCookies, cookies);
        });
      }
      addedCookies.push(cookies);
      applyCookies(primaryCookies, cookies);
      return Promise.resolve();
    },
    route: (url, handler) => {
      if (options?.routeImpl) {
        return options.routeImpl(url, handler).then((result) => {
          primaryRoutes.push({ url, handler });
          return result;
        });
      }
      primaryRoutes.push({ url, handler });
      return Promise.resolve();
    },
    newPage: async () => primaryPage,
    newCDPSession,
    close: async () => {},
  };

  const browser: KeelBrowser<KeelPage, KeelContext<KeelPage>> = {
    newContext: (contextOptions) => {
      if (options?.newContextImpl) {
        return options.newContextImpl(contextOptions);
      }
      const childEmitter = new EventEmitter();
      const childCookies = new Map<string, string>();
      const childRecord: FakeChildContextRecord = {
        options: contextOptions,
        emitter: childEmitter,
        addedCookies: [],
        routes: [],
        callOrder: [],
        cookieHeaders: () => formatCookieHeaders(childCookies),
        fixedTimes: [],
        closed: false,
      };
      childContexts.push(childRecord);

      const childPage: KeelPage = {
        clock: {
          setFixedTime: async (time) => {
            childRecord.fixedTimes.push(time);
          },
        },
      };

      const childContext: KeelContext<KeelPage> = {
        on: createOn(childEmitter),
        addCookies: async (cookies) => {
          childRecord.callOrder.push('addCookies');
          childRecord.addedCookies.push(cookies);
          applyCookies(childCookies, cookies);
        },
        route: (url, handler) => {
          childRecord.callOrder.push('route');
          if (options?.childRouteImpl) {
            return options.childRouteImpl(url, handler).then((result) => {
              childRecord.routes.push({ url, handler });
              return result;
            });
          }
          childRecord.routes.push({ url, handler });
          return Promise.resolve();
        },
        newPage: async () => {
          if (options?.childPageEvent === 'after_new_page_resolves') {
            setImmediate(() => childEmitter.emit('page', childPage));
          } else if (options?.childPageEvent !== 'never') {
            childEmitter.emit('page', childPage);
          }
          return childPage;
        },
        newCDPSession,
        close: async () => {
          await options?.childCloseImpl?.();
          childRecord.closed = true;
        },
      };
      return Promise.resolve(childContext);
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
          json: async () => validSeedManifest,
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
          text: JSON.stringify({ ok: true }),
          json: async () => ({ ok: true }),
        }),
      );
    },
  };

  const testInfo: KeelTestInfo = {
    attach: async (name, attachmentOptions) => {
      attachments.push({
        name,
        contentType: attachmentOptions?.contentType,
        body: attachmentOptions?.body,
      });
    },
  };

  const fixtureArgs: KeelFixtureArgs<KeelApiResponse, KeelPage, KeelContext<KeelPage>> = {
    browser,
    context,
    page: primaryPage,
    request,
    baseURL: options?.baseURL,
  };

  const [fixture, fixtureOption] = newQaFixture<KeelApiResponse, KeelPage, KeelContext<KeelPage>>({
    expect: playwrightExpect,
    options: {
      roleSchema: options?.roleSchema ?? DEFAULT_TEST_ROLE_SCHEMA,
      apiBaseUrl: options?.apiBaseUrl,
    },
    envApiUrl: options?.envApiUrl,
    envWebUrl: options?.envWebUrl,
  });

  return {
    emitConsole: (type, text, locationUrl = '') => {
      emitter.emit('console', {
        type: () => type,
        text: () => text,
        location: () => ({ url: locationUrl, lineNumber: 0, columnNumber: 0 }),
      });
    },
    emitWebError: (error) => {
      emitter.emit('weberror', { error: () => error });
    },
    emitResponse: ({
      status,
      method,
      url,
      bodyText = '',
      textDelayMs = 0,
      textError,
      headers,
      headersError,
      navigatedAwayPage,
      source = emitter,
    }) => {
      const resolvedHeaders = headers ?? formatCookieHeaders(primaryCookies);
      source.emit('response', {
        status: () => status,
        url: () => url,
        request: () => ({
          method: () => method,
          allHeaders: () =>
            headersError === undefined
              ? Promise.resolve({ ...resolvedHeaders })
              : rejecting(headersError),
        }),
        text: () => {
          if (textError !== undefined) {
            return rejecting(textError);
          }
          if (navigatedAwayPage !== undefined && !pagesKeepingBodies.has(navigatedAwayPage)) {
            return rejecting(newNavigatedAwayBodyError());
          }
          return textDelayMs > 0
            ? new Promise<string>((resolve) => {
                setTimeout(() => resolve(bodyText), textDelayMs);
              })
            : Promise.resolve(bodyText);
        },
      });
    },
    emitPage: (page, source = emitter) => {
      source.emit('page', page);
    },
    primaryPage,
    cdpCommands,
    keepsBodies: (page) => pagesKeepingBodies.has(page),
    waitUntilBodiesKept: (page) => bodiesKeptSignalOf(page).promise,
    addedCookies,
    primaryRoutes,
    postCalls,
    fetchCalls,
    primaryFixedTimes,
    childContexts,
    attachments,
    fixtureOption,
    fixtureSource: String(fixture),
    runTest: (body) => fixture(fixtureArgs, body, testInfo),
  };
};

describe('デフォルト URL とパーサー', () => {
  it('既定 API URL が 3101、既定 Web URL が 4173 になっている', () => {
    expect(DEFAULT_QA_API_URL).toBe('http://127.0.0.1:3101');
    expect(DEFAULT_QA_WEB_URL).toBe('http://127.0.0.1:4173');
    expect(DEFAULT_QA_SCENARIO).toBe('default');
  });

  it('parseQaScenario・parseQaApiPath・parseQaIsoDateTime が正しく検証する', () => {
    expect(parseQaScenario('empty')).toEqual(ok('empty'));
    expect(parseQaScenario('')).toEqual(err(newInvalidArgumentError('シナリオ名が不正です')));

    expect(parseQaApiPath('/api/invoices')).toEqual(ok('/api/invoices'));
    expect(parseQaApiPath('//evil.example.com/path')).toEqual(
      err(newInvalidArgumentError('API パスは / または http(s):// で始めてください')),
    );

    expect(parseQaIsoDateTime('2026-04-01T09:00:00+09:00')).toEqual(
      ok('2026-04-01T09:00:00+09:00'),
    );
    expect(parseQaIsoDateTime('2026-04-01T09:00:00Z')).toEqual(ok('2026-04-01T09:00:00Z'));
    expect(parseQaIsoDateTime('2026-04-01T09:00:00')).toEqual(
      err(newInvalidArgumentError('固定時刻はタイムゾーン付きの ISO 8601 形式で指定してください')),
    );
  });
});

describe('createKeelTest 型互換性と Playwright ローダー', () => {
  it('Playwright 本体の test・expect と必須の roleSchema を渡せて qa フィクスチャ付き TestType を返す', () => {
    const roleSchema = z.enum(['admin', 'accounting', 'viewer']);
    const check = (base: PlaywrightBaseTest, pwExpect: Expect) =>
      createKeelTest(base, pwExpect, { roleSchema });
    expectTypeOf(check).returns.toEqualTypeOf<PlaywrightKeelTest>();
    expectTypeOf<Parameters<CreateKeelTest>>().toEqualTypeOf<
      [PlaywrightBaseTest, KeelExpect, KeelTestOptions]
    >();
    expectTypeOf<[PlaywrightBaseTest, Expect]>().not.toExtend<Parameters<CreateKeelTest>>();
    expectTypeOf<{
      readonly roleSchema: typeof roleSchema;
      readonly apiBaseUrl: QaBaseUrl;
    }>().toExtend<KeelTestOptions>();
    expectTypeOf<{ readonly apiBaseUrl: QaBaseUrl }>().not.toExtend<KeelTestOptions>();
    expectTypeOf<Record<string, never>>().not.toExtend<KeelTestOptions>();
    expectTypeOf<{
      readonly roleSchema: typeof roleSchema;
      readonly apiBaseUrl: string;
    }>().not.toExtend<KeelTestOptions>();
  });

  it('CDP セッションの引数の型を、利用側に入っている版の Playwright の型定義から導く', () => {
    expectTypeOf<Parameters<KeelCdpSession['send']>>().toEqualTypeOf<
      Parameters<CDPSession['send']>
    >();
    expectTypeOf<BrowserContext>().toExtend<KeelContext<Page>>();
  });

  it('auto: true かつ第 1 引数が { browser, context, page, request, baseURL } の分割代入である', () => {
    const harness = createFakeHarness();

    expect(harness.fixtureOption).toEqual({ auto: true });
    expect(harness.fixtureSource).toMatch(
      /^async\s*\(\s*\{\s*browser,\s*context,\s*page,\s*request,\s*baseURL\s*\}/,
    );
  });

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
        "import { z } from 'zod';",
        `import { createKeelTest } from ${JSON.stringify(keelTestPath)};`,
        "const test = createKeelTest(base, expect, { roleSchema: z.enum(['admin', 'viewer']) });",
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

describe('createKeelTest 自動監視・expectResponse・添付ファイル', () => {
  it('正常な API 呼び出しでは keel-api-observations のみを添付して通過し、keel-disqualified は添付しない', async () => {
    const harness = createFakeHarness();

    await expect(
      harness.runTest(async () => {
        harness.emitConsole('log', 'normal log');
        harness.emitResponse({
          status: 200,
          method: 'GET',
          url: `${DEFAULT_QA_API_URL}/api/invoices`,
          bodyText: JSON.stringify({ items: [] }),
          textDelayMs: 5,
        });
      }),
    ).resolves.toBeUndefined();

    expect(harness.attachments.map((a) => a.name)).toEqual(['keel-api-observations']);
    const obsBody = harness.attachments[0]?.body;
    expect(JSON.parse(String(obsBody))).toEqual([
      {
        method: 'GET',
        path: '/api/invoices',
        status: 200,
        via: 'page',
        actor: null,
        declared: false,
      },
    ]);
  });

  it('ページと apiRequest の両方で、2xx の JSON 本文の id を responseIds として添付し、応答は呼び出し側がそのまま読める', async () => {
    const body = { id: 'att-1', fileName: '見積書.pdf' };
    const harness = createFakeHarness({
      fetchImpl: () =>
        Promise.resolve(
          createFakeResponse({
            ok: true,
            status: 201,
            text: JSON.stringify(body),
            json: () => Promise.resolve(body),
          }),
        ),
    });

    await harness.runTest(async (qa) => {
      harness.emitResponse({
        status: 200,
        method: 'GET',
        url: `${DEFAULT_QA_API_URL}/api/invoices/inv-1`,
        bodyText: JSON.stringify({ id: 'inv-1', attachments: [{ id: 'att-0' }] }),
      });
      const response = (
        await qa.apiRequest(
          'POST',
          parseQaApiPath('/api/invoices/inv-1/attachments')._unsafeUnwrap(),
        )
      )._unsafeUnwrap();
      expect(await response.json()).toEqual(body);
    });

    const observations: readonly {
      readonly via: string;
      readonly responseIds?: readonly string[];
    }[] = JSON.parse(String(harness.attachments[0]?.body));
    expect(
      Object.fromEntries(observations.map(({ via, responseIds }) => [via, responseIds])),
    ).toEqual({ page: ['inv-1', 'att-0'], apiRequest: ['att-1'] });
  });

  it('ページ由来の観測 actor はログイン前は null、loginAs 後はそのセッション、Cookie 変更後は変更後の値になる', async () => {
    const harness = createFakeHarness();
    const sessionA = parseQaSession({ tenantId: 'tenant-a', role: 'admin' })._unsafeUnwrap();

    await expect(
      harness.runTest(async (qa) => {
        harness.emitResponse({
          status: 200,
          method: 'GET',
          url: `${DEFAULT_QA_API_URL}/api/me`,
          bodyText: JSON.stringify({ user: null }),
        });

        expect(await qa.loginAs(sessionA)).toEqual(ok(undefined));
        harness.emitResponse({
          status: 200,
          method: 'GET',
          url: `${DEFAULT_QA_API_URL}/api/me`,
          bodyText: JSON.stringify({ user: 'admin' }),
        });

        harness.emitResponse({
          status: 200,
          method: 'GET',
          url: `${DEFAULT_QA_API_URL}/api/me`,
          bodyText: JSON.stringify({ user: 'viewer' }),
          headers: { cookie: 'keel_qa_tenant=tenant-b; keel_qa_role=viewer' },
        });
      }),
    ).resolves.toBeUndefined();

    const obsBody = JSON.parse(String(harness.attachments[0]?.body));
    expect(obsBody).toEqual([
      {
        method: 'GET',
        path: '/api/me',
        status: 200,
        via: 'page',
        actor: null,
        declared: false,
      },
      {
        method: 'GET',
        path: '/api/me',
        status: 200,
        via: 'page',
        actor: { tenant: 'tenant-a', role: 'admin' },
        declared: false,
      },
      {
        method: 'GET',
        path: '/api/me',
        status: 200,
        via: 'page',
        actor: { tenant: 'tenant-b', role: 'viewer' },
        declared: false,
      },
    ]);
  });

  it('ページ由来の観測 actor は x-keel-* ヘッダーから解決でき、ヘッダーと Cookie が矛盾する場合はサーバーと同様に null になる', async () => {
    const harness = createFakeHarness();

    await expect(
      harness.runTest(async () => {
        harness.emitResponse({
          status: 200,
          method: 'GET',
          url: `${DEFAULT_QA_API_URL}/api/clients`,
          bodyText: JSON.stringify({ items: [] }),
          headers: {
            'x-keel-tenant-id': 'tenant-b',
            'x-keel-role': 'viewer',
            cookie: 'keel_qa_tenant=%20; keel_qa_role=%20',
          },
        });

        harness.emitResponse({
          status: 200,
          method: 'GET',
          url: `${DEFAULT_QA_API_URL}/api/clients`,
          bodyText: JSON.stringify({ items: [] }),
          headers: {
            'x-keel-tenant-id': 'tenant-b',
            'x-keel-role': 'viewer',
            cookie: 'keel_qa_tenant=tenant-a; keel_qa_role=admin',
          },
        });
      }),
    ).resolves.toBeUndefined();

    const obsBody = JSON.parse(String(harness.attachments[0]?.body));
    expect(obsBody).toEqual([
      {
        method: 'GET',
        path: '/api/clients',
        status: 200,
        via: 'page',
        actor: { tenant: 'tenant-b', role: 'viewer' },
        declared: false,
      },
      {
        method: 'GET',
        path: '/api/clients',
        status: 200,
        via: 'page',
        actor: null,
        declared: false,
      },
    ]);
  });

  it('request.allHeaders() が失敗した場合は actor を推測せず rule_violation で失格にする', async () => {
    const harness = createFakeHarness();
    const sessionA = parseQaSession({ tenantId: 'tenant-a', role: 'admin' })._unsafeUnwrap();

    await expect(
      harness.runTest(async (qa) => {
        expect(await qa.loginAs(sessionA)).toEqual(ok(undefined));
        harness.emitResponse({
          status: 200,
          method: 'GET',
          url: `${DEFAULT_QA_API_URL}/api/invoices`,
          bodyText: JSON.stringify({ items: [] }),
          headersError: new Error('request context disposed'),
        });
      }),
    ).rejects.toThrow('操作者を特定できませんでした');

    expect(harness.attachments.map((a) => a.name)).toEqual([
      'keel-api-observations',
      'keel-disqualified',
    ]);
    expect(JSON.parse(String(harness.attachments[0]?.body))).toEqual([]);
    const disqBody = JSON.parse(String(harness.attachments[1]?.body));
    expect(disqBody.map((d: { readonly kind: string }) => d.kind)).toEqual(['rule_violation']);
  });

  it('expectResponse で宣言した 4xx と対応する Chromium console.error は通過する', async () => {
    const harness = createFakeHarness();
    const url = `${DEFAULT_QA_API_URL}/api/invoices/missing`;

    await expect(
      harness.runTest(async (qa) => {
        qa.expectResponse({
          method: 'GET',
          route: '/api/invoices/{id}',
          status: 404,
          code: 'NOT_FOUND',
        });
        harness.emitConsole(
          'error',
          'Failed to load resource: the server responded with a status of 404 (Not Found)',
          url,
        );
        harness.emitResponse({
          status: 404,
          method: 'GET',
          url,
          bodyText: apiErrorJson('NOT_FOUND', '請求書が見つかりません'),
        });
      }),
    ).resolves.toBeUndefined();

    expect(harness.attachments.map((a) => a.name)).toEqual(['keel-api-observations']);
  });

  it('resolveConsoleLocationUrl は解析可能な URL を返し、空文字など解析不能な URL は抑制不能な undefined を返す', () => {
    expect(resolveConsoleLocationUrl('http://127.0.0.1:3101/api/invoices/missing')).toBe(
      'http://127.0.0.1:3101/api/invoices/missing',
    );
    expect(resolveConsoleLocationUrl('')).toBeUndefined();
  });

  it('console.error の発生元 URL が解析できない場合は expectResponse で抑制せず console_error として失格にする', async () => {
    const harness = createFakeHarness();
    const url = `${DEFAULT_QA_API_URL}/api/invoices/missing`;

    await expect(
      harness.runTest(async (qa) => {
        qa.expectResponse({
          method: 'GET',
          route: '/api/invoices/{id}',
          status: 404,
          code: 'NOT_FOUND',
        });
        harness.emitConsole(
          'error',
          'Failed to load resource: the server responded with a status of 404 (Not Found)',
          '',
        );
        harness.emitResponse({
          status: 404,
          method: 'GET',
          url,
          bodyText: apiErrorJson('NOT_FOUND', '請求書が見つかりません'),
        });
      }),
    ).rejects.toThrow('Failed to load resource: the server responded with a status of 404');

    const disqBody = JSON.parse(String(harness.attachments[1]?.body));
    expect(disqBody.map((d: { readonly kind: string }) => d.kind)).toEqual(['console_error']);
  });

  it('未宣言 4xx・5xx・console.error・pageerror で keel-disqualified を添付し失敗させる', async () => {
    const harness = createFakeHarness();

    await expect(
      harness.runTest(async () => {
        harness.emitConsole('error', 'React hydration mismatch');
        harness.emitWebError(new ReferenceError('foo is not defined'));
        harness.emitResponse({
          status: 500,
          method: 'POST',
          url: `${DEFAULT_QA_API_URL}/api/invoices`,
          bodyText: apiErrorJson('INTERNAL', GENERIC_INTERNAL_ERROR_MESSAGE),
        });
      }),
    ).rejects.toThrow('QA ハーネスによる自動失格を検出しました');

    expect(harness.attachments.map((a) => a.name)).toEqual([
      'keel-api-observations',
      'keel-disqualified',
    ]);
    const disqBody = JSON.parse(String(harness.attachments[1]?.body));
    expect(disqBody.map((d: { readonly kind: string }) => d.kind)).toEqual([
      'server_error',
      'page_error',
      'console_error',
    ]);
  });

  it('200 の /api レスポンスで response.text() が失敗したら rule_violation で失格にする', async () => {
    const harness = createFakeHarness();

    await expect(
      harness.runTest(async () => {
        harness.emitResponse({
          status: 200,
          method: 'GET',
          url: `${DEFAULT_QA_API_URL}/api/invoices`,
          textError: new Error('body stream closed'),
        });
      }),
    ).rejects.toThrow('API レスポンス本文の読み取りに失敗しました');

    expect(harness.attachments.map((a) => a.name)).toEqual([
      'keel-api-observations',
      'keel-disqualified',
    ]);
    const disqBody = JSON.parse(String(harness.attachments[1]?.body));
    expect(disqBody.map((d: { readonly kind: string }) => d.kind)).toEqual(['rule_violation']);
  });

  it('応答の直後にページが遷移しても、本文を読めて失格にせず responseIds も観測に残す', async () => {
    const harness = createFakeHarness();

    await expect(
      harness.runTest(async () => {
        harness.emitResponse({
          status: 200,
          method: 'GET',
          url: `${DEFAULT_QA_API_URL}/api/me`,
          bodyText: JSON.stringify({ id: 'user-1' }),
          navigatedAwayPage: harness.primaryPage,
        });
      }),
    ).resolves.toBeUndefined();

    expect(harness.attachments.map((a) => a.name)).toEqual(['keel-api-observations']);
    expect(JSON.parse(String(harness.attachments[0]?.body))).toMatchObject([
      { path: '/api/me', status: 200, responseIds: ['user-1'] },
    ]);
  });

  it('応答の直後にページが遷移しても、別テナントのカナリアの漏洩を検知する', async () => {
    const harness = createFakeHarness();

    await expect(
      harness.runTest(async (qa) => {
        expect((await qa.resetAndSeed())._unsafeUnwrap().scenario).toBe('default');
        harness.emitResponse({
          status: 200,
          method: 'GET',
          url: `${DEFAULT_QA_API_URL}/api/me`,
          bodyText: JSON.stringify({ name: 'canarybbbb2222' }),
          navigatedAwayPage: harness.primaryPage,
        });
      }),
    ).rejects.toThrow('[leak_detected]');
  });

  it('テスト中に開いたページの応答も、直後の遷移で本文を失わない', async () => {
    const harness = createFakeHarness();
    const popup = createFakePage();

    await expect(
      harness.runTest(async () => {
        harness.emitPage(popup);
        await harness.waitUntilBodiesKept(popup);
        harness.emitResponse({
          status: 200,
          method: 'GET',
          url: `${DEFAULT_QA_API_URL}/api/me`,
          navigatedAwayPage: popup,
        });
      }),
    ).resolves.toBeUndefined();
  });

  it('newSession は子ページの本文の保持が済むまで返さず、直後の遷移で応答の本文を失わない', async () => {
    const harness = createFakeHarness({
      configureDurableMessagesImpl: resolveAfterAllMicrotasks,
    });
    const session = parseQaSession({ tenantId: 'tenant-b', role: 'viewer' })._unsafeUnwrap();

    await expect(
      harness.runTest(async (qa) => {
        const child = (await qa.newSession(session))._unsafeUnwrap();
        harness.emitResponse({
          status: 200,
          method: 'GET',
          url: `${DEFAULT_QA_API_URL}/api/me`,
          navigatedAwayPage: child.page,
          source: harness.childContexts[0]?.emitter,
        });
      }),
    ).resolves.toBeUndefined();
  });

  it('newSession を並行して呼んでも、それぞれ自分の子ページの本文の保持が済むまで返さない', async () => {
    const harness = createFakeHarness({
      configureDurableMessagesImpl: resolveAfterAllMicrotasks,
    });
    const session = parseQaSession({ tenantId: 'tenant-b', role: 'viewer' })._unsafeUnwrap();

    await harness.runTest(async (qa) => {
      const keptWhenReturned = await Promise.all(
        [qa.newSession(session), qa.newSession(session)].map(async (opening) =>
          harness.keepsBodies((await opening)._unsafeUnwrap().page),
        ),
      );
      expect(keptWhenReturned).toEqual([true, true]);
    });
  });

  it('newSession を呼ばないテストでも、開いたページの本文の保持の設定を待ってから終わる', async () => {
    const harness = createFakeHarness({
      configureDurableMessagesImpl: resolveAfterAllMicrotasks,
    });
    const popup = createFakePage();

    await harness.runTest(async () => {
      harness.emitPage(popup);
    });

    expect(harness.keepsBodies(popup)).toBe(true);
  });

  it('子コンテキストは、そこで開いたページの本文の保持の設定が済んでから閉じる', async () => {
    const popup = createFakePage();
    const closedWhenPopupConfigured: Array<boolean | undefined> = [];
    const harness: FakeHarness = createFakeHarness({
      configureDurableMessagesImpl: async (page) => {
        await resolveAfterAllMicrotasks();
        if (page === popup) {
          closedWhenPopupConfigured.push(harness.childContexts[0]?.closed);
        }
      },
    });
    const session = parseQaSession({ tenantId: 'tenant-b', role: 'viewer' })._unsafeUnwrap();

    await harness.runTest(async (qa) => {
      (await qa.newSession(session))._unsafeUnwrap();
      harness.emitPage(popup, harness.childContexts[0]?.emitter);
    });

    expect(closedWhenPopupConfigured).toEqual([false]);
    expect(harness.childContexts[0]?.closed).toBe(true);
  });

  it('子コンテキストを閉じている間に開いたページも、本文の保持の設定を待ってから終わる', async () => {
    const popup = createFakePage();
    const harness: FakeHarness = createFakeHarness({
      configureDurableMessagesImpl: resolveAfterAllMicrotasks,
      childCloseImpl: async () => {
        harness.emitPage(popup);
      },
    });
    const session = parseQaSession({ tenantId: 'tenant-b', role: 'viewer' })._unsafeUnwrap();

    await harness.runTest(async (qa) => {
      (await qa.newSession(session))._unsafeUnwrap();
    });

    expect(harness.keepsBodies(popup)).toBe(true);
  });

  it('page イベントが newPage() の解決より後に届いても、newSession は本文の保持を待ち、設定は 1 ページに 1 回だけにする', async () => {
    const harness = createFakeHarness({
      childPageEvent: 'after_new_page_resolves',
      configureDurableMessagesImpl: resolveAfterAllMicrotasks,
    });
    const session = parseQaSession({ tenantId: 'tenant-b', role: 'viewer' })._unsafeUnwrap();

    await harness.runTest(async (qa) => {
      const child = (await qa.newSession(session))._unsafeUnwrap();
      expect(harness.keepsBodies(child.page)).toBe(true);
      await resolveAfterAllMicrotasks();
      expect(harness.cdpCommands.filter(({ page }) => page === child.page)).toHaveLength(1);
    });
  });

  it('最初のページの本文の保持が済んでから、テストの本体を始める', async () => {
    const harness = createFakeHarness({
      configureDurableMessagesImpl: resolveAfterAllMicrotasks,
    });

    await harness.runTest(async () => {
      expect(harness.keepsBodies(harness.primaryPage)).toBe(true);
    });
  });

  it('page イベントが届かなくても、newSession は子ページの本文の保持を 1 回だけ設定し、済んでから返す', async () => {
    const harness = createFakeHarness({
      childPageEvent: 'never',
      configureDurableMessagesImpl: resolveAfterAllMicrotasks,
    });
    const session = parseQaSession({ tenantId: 'tenant-b', role: 'viewer' })._unsafeUnwrap();

    await harness.runTest(async (qa) => {
      const child = (await qa.newSession(session))._unsafeUnwrap();
      expect(harness.keepsBodies(child.page)).toBe(true);
      expect(harness.cdpCommands.filter(({ page }) => page === child.page)).toHaveLength(1);
    });
  });

  it('子コンテキストを閉じている間に届いた応答も、読み終えてから観測に残す', async () => {
    const harness: FakeHarness = createFakeHarness({
      childCloseImpl: async () => {
        harness.emitResponse({
          status: 200,
          method: 'GET',
          url: `${DEFAULT_QA_API_URL}/api/me`,
          bodyText: JSON.stringify({ id: 'user-1' }),
          textDelayMs: 5,
        });
      },
    });
    const session = parseQaSession({ tenantId: 'tenant-b', role: 'viewer' })._unsafeUnwrap();

    await harness.runTest(async (qa) => {
      (await qa.newSession(session))._unsafeUnwrap();
    });

    expect(JSON.parse(String(harness.attachments[0]?.body))).toMatchObject([
      { path: '/api/me', status: 200, responseIds: ['user-1'] },
    ]);
  });

  it('本文の保持の設定が後から拒否されても、子コンテキストを閉じ、読めない本文は rule_violation で失格にする', async () => {
    const popup = createFakePage();
    const harness = createFakeHarness({
      configureDurableMessagesImpl: async () => {
        await resolveAfterAllMicrotasks();
        await rejecting(new Error('Target page, context or browser has been closed'));
      },
    });
    const session = parseQaSession({ tenantId: 'tenant-b', role: 'viewer' })._unsafeUnwrap();

    await expect(
      harness.runTest(async (qa) => {
        (await qa.newSession(session))._unsafeUnwrap();
        harness.emitPage(popup);
        harness.emitResponse({
          status: 200,
          method: 'GET',
          url: `${DEFAULT_QA_API_URL}/api/me`,
          navigatedAwayPage: popup,
        });
      }),
    ).rejects.toThrow('[rule_violation] API レスポンス本文の読み取りに失敗しました');

    expect(harness.childContexts[0]?.closed).toBe(true);
  });

  it('監視するすべてのページに、合計 64 MiB・1 応答 16 MiB を上限とする本文の保持を設定する', async () => {
    const harness = createFakeHarness();
    const popup = createFakePage();
    const session = parseQaSession({ tenantId: 'tenant-b', role: 'viewer' })._unsafeUnwrap();
    const childPages: KeelPage[] = [];

    await harness.runTest(async (qa) => {
      harness.emitPage(popup);
      childPages.push((await qa.newSession(session))._unsafeUnwrap().page);
    });

    const monitoredPages = [harness.primaryPage, popup, ...childPages];
    expect(harness.cdpCommands.map(({ page }) => monitoredPages.indexOf(page))).toEqual([0, 1, 2]);
    expect(harness.cdpCommands.map(({ method, params }) => ({ method, params }))).toEqual(
      monitoredPages.map(() => ({
        method: 'Network.configureDurableMessages',
        params: { maxTotalBufferSize: 67_108_864, maxResourceBufferSize: 16_777_216 },
      })),
    );
  });

  it('CDP セッションを作れないブラウザでも、テストは続き、応答が無ければ失格にしない', async () => {
    const harness = createFakeHarness({
      newCDPSessionImpl: () => rejecting(new Error('CDP session is only available in Chromium')),
    });
    const bodyRuns: string[] = [];

    await expect(
      harness.runTest(async () => {
        bodyRuns.push('本体');
      }),
    ).resolves.toBeUndefined();

    expect(bodyRuns).toEqual(['本体']);
    expect(harness.cdpCommands).toEqual([]);
  });

  it('CDP セッションを作れないブラウザでは、遷移で読めなかった本文を rule_violation で失格にする', async () => {
    const harness = createFakeHarness({
      newCDPSessionImpl: () => rejecting(new Error('CDP session is only available in Chromium')),
    });

    await expect(
      harness.runTest(async () => {
        harness.emitResponse({
          status: 200,
          method: 'GET',
          url: `${DEFAULT_QA_API_URL}/api/me`,
          navigatedAwayPage: harness.primaryPage,
        });
      }),
    ).rejects.toThrow('[rule_violation] API レスポンス本文の読み取りに失敗しました');
  });

  it('ブラウザが本文の保持に対応していなければ、遷移で読めなかった本文を黙って通さず rule_violation で失格にする', async () => {
    const harness = createFakeHarness({
      configureDurableMessagesImpl: () =>
        rejecting(new Error("'Network.configureDurableMessages' wasn't found")),
    });

    await expect(
      harness.runTest(async () => {
        harness.emitResponse({
          status: 200,
          method: 'GET',
          url: `${DEFAULT_QA_API_URL}/api/me`,
          navigatedAwayPage: harness.primaryPage,
        });
      }),
    ).rejects.toThrow('[rule_violation] API レスポンス本文の読み取りに失敗しました');
  });

  it('302 リダイレクトの /api レスポンスは response.text() を読まず失格にしない', async () => {
    const harness = createFakeHarness();

    await expect(
      harness.runTest(async () => {
        harness.emitResponse({
          status: 302,
          method: 'GET',
          url: `${DEFAULT_QA_API_URL}/api/session`,
          textError: new Error('redirect body unavailable'),
        });
      }),
    ).resolves.toBeUndefined();

    expect(harness.attachments.map((a) => a.name)).toEqual(['keel-api-observations']);
  });

  it('主コンテキストにどの URL にも一致しない経路を 1 つ登録し、ハンドラは route.fallback() に流す', async () => {
    const harness = createFakeHarness();

    await expect(harness.runTest(async () => {})).resolves.toBeUndefined();

    expect(harness.primaryRoutes).toHaveLength(1);
    const registered = harness.primaryRoutes[0];
    expect(registered).toBeDefined();
    if (registered !== undefined) {
      expect(registered.url.test('http://127.0.0.1:4173/')).toBe(false);
      expect(registered.url.test('http://127.0.0.1:3101/api/invoices')).toBe(false);
      expect(registered.url.test('https://example.com/api/clients')).toBe(false);
      expect(registered.url.test('about:blank')).toBe(false);

      const fallbackCalls: number[] = [];
      await registered.handler({
        fallback: async () => {
          fallbackCalls.push(1);
        },
      });
      expect(fallbackCalls).toEqual([1]);
    }
  });

  it('主コンテキストで HTTP キャッシュ無効化の経路登録に失敗したら rule_violation で失格にする', async () => {
    const harness = createFakeHarness({
      routeImpl: () => rejecting(new Error('route registration failed')),
    });

    await expect(harness.runTest(async () => {})).rejects.toThrow(
      'HTTP キャッシュを無効化できませんでした: Error: route registration failed',
    );

    expect(harness.attachments.map((a) => a.name)).toEqual([
      'keel-api-observations',
      'keel-disqualified',
    ]);
    const disqBody = JSON.parse(String(harness.attachments[1]?.body));
    expect(disqBody).toEqual([
      {
        kind: 'rule_violation',
        message: 'HTTP キャッシュを無効化できませんでした: Error: route registration failed',
      },
    ]);
  });
});

describe('createKeelTest resetAndSeed と Leak Detector 自動連携', () => {
  it('resetAndSeed が SeedManifest を返すと別テナントのカナリア・ID 漏洩を自動検知する', async () => {
    const tenantA = parseTenantId('tenant-a')._unsafeUnwrap();
    const tenantB = parseTenantId('tenant-b')._unsafeUnwrap();
    const canaryA = parseCanaryToken('canaryaaaa1111')._unsafeUnwrap();
    const canaryB = parseCanaryToken('canarybbbb2222')._unsafeUnwrap();
    const invoiceB1 = qaId('tenant-b', 'invoice', 1);

    const harness = createFakeHarness({
      postImpl: async () =>
        createFakeResponse({
          ok: true,
          status: 200,
          json: async () => ({
            schemaVersion: 1,
            scenario: 'default',
            epoch: '2026-01-01T00:00:00Z',
            tenants: {
              'tenant-a': { tenantId: tenantA, canary: canaryA, users: {} },
              'tenant-b': { tenantId: tenantB, canary: canaryB, users: {} },
            },
            entities: {
              'tenant-a': { invoices: {} },
              'tenant-b': {
                invoices: {
                  secret: { id: invoiceB1, state: 'active', version: 1, label: canaryB },
                },
              },
            },
            counts: {
              'tenant-a': { invoices: { active: 0, softDeleted: 0 } },
              'tenant-b': { invoices: { active: 1, softDeleted: 0 } },
            },
          }),
        }),
    });

    await expect(
      harness.runTest(async (qa) => {
        const seedRes = await qa.resetAndSeed();
        expect(seedRes.isOk()).toBe(true);
        if (seedRes.isOk()) {
          expect(seedRes.value.scenario).toBe('default');
        }
        harness.emitResponse({
          status: 200,
          method: 'GET',
          url: `${DEFAULT_QA_API_URL}/api/invoices`,
          bodyText: JSON.stringify({ leak: canaryB, leakedId: invoiceB1 }),
        });
      }),
    ).rejects.toThrow('foreign_canary');

    const disqBody = JSON.parse(String(harness.attachments[1]?.body));
    expect(
      disqBody.map((d: { readonly kind: string; readonly leakKind?: string }) => ({
        kind: d.kind,
        leakKind: d.leakKind,
      })),
    ).toEqual([
      { kind: 'leak_detected', leakKind: 'foreign_canary' },
      { kind: 'leak_detected', leakKind: 'foreign_entity_id' },
    ]);
  });

  it('loginAs 前の未認証ページ応答に tenant-a のカナリアが含まれた場合も漏洩として検知する', async () => {
    const harness = createFakeHarness();

    await expect(
      harness.runTest(async (qa) => {
        expect((await qa.resetAndSeed())._unsafeUnwrap().scenario).toBe('default');
        harness.emitResponse({
          status: 200,
          method: 'GET',
          url: `${DEFAULT_QA_API_URL}/api/invoices`,
          bodyText: JSON.stringify({ leak: 'canaryaaaa1111' }),
        });
      }),
    ).rejects.toThrow('foreign_canary');

    const obsBody = JSON.parse(String(harness.attachments[0]?.body));
    expect(obsBody).toEqual([
      {
        method: 'GET',
        path: '/api/invoices',
        status: 200,
        via: 'page',
        actor: null,
        declared: false,
      },
    ]);
    const disqBody = JSON.parse(String(harness.attachments[1]?.body));
    expect(
      disqBody.map((d: { readonly kind: string; readonly leakKind?: string }) => ({
        kind: d.kind,
        leakKind: d.leakKind,
      })),
    ).toEqual([{ kind: 'leak_detected', leakKind: 'foreign_canary' }]);
  });

  it('ページ由来の応答で Cookie のロールが roleSchema に無い場合、tenant-a のカナリアが含まれたら foreign_canary で失格にする', async () => {
    const harness = createFakeHarness({
      roleSchema: z.enum(['admin', 'accounting', 'viewer']),
    });
    const unknownRoleSession = parseQaSession({
      tenantId: 'tenant-a',
      role: 'superuser',
    })._unsafeUnwrap();

    await expect(
      harness.runTest(async (qa) => {
        expect((await qa.resetAndSeed())._unsafeUnwrap().scenario).toBe('default');
        expect(await qa.loginAs(unknownRoleSession)).toEqual(ok(undefined));
        harness.emitResponse({
          status: 200,
          method: 'GET',
          url: `${DEFAULT_QA_API_URL}/api/invoices`,
          bodyText: JSON.stringify({ leak: 'canaryaaaa1111' }),
        });
      }),
    ).rejects.toThrow('foreign_canary');

    const obsBody = JSON.parse(String(harness.attachments[0]?.body));
    expect(obsBody).toEqual([
      {
        method: 'GET',
        path: '/api/invoices',
        status: 200,
        via: 'page',
        actor: null,
        declared: false,
      },
    ]);
    const disqBody = JSON.parse(String(harness.attachments[1]?.body));
    expect(
      disqBody.map((d: { readonly kind: string; readonly leakKind?: string }) => ({
        kind: d.kind,
        leakKind: d.leakKind,
      })),
    ).toEqual([{ kind: 'leak_detected', leakKind: 'foreign_canary' }]);
  });

  it('qa.apiRequest でセッションのロールが roleSchema に無い場合、tenant-a のカナリアが含まれたら foreign_canary で失格にする', async () => {
    const harness = createFakeHarness({
      roleSchema: z.enum(['admin', 'accounting', 'viewer']),
      fetchImpl: async () =>
        createFakeResponse({
          ok: true,
          status: 200,
          text: JSON.stringify({ leak: 'canaryaaaa1111' }),
        }),
    });
    const unknownRoleSession = parseQaSession({
      tenantId: 'tenant-a',
      role: 'superuser',
    })._unsafeUnwrap();
    const path = parseQaApiPath('/api/invoices')._unsafeUnwrap();

    await expect(
      harness.runTest(async (qa) => {
        expect((await qa.resetAndSeed())._unsafeUnwrap().scenario).toBe('default');
        const res = await qa.apiRequest('GET', path, { session: unknownRoleSession });
        expect(res.map((r) => r.status())).toEqual(ok(200));
      }),
    ).rejects.toThrow('foreign_canary');

    expect(harness.fetchCalls[0]?.options?.headers).toEqual(
      newQaSessionHeaders(unknownRoleSession),
    );
    const obsBody = JSON.parse(String(harness.attachments[0]?.body));
    expect(obsBody).toEqual([
      {
        method: 'GET',
        path: '/api/invoices',
        status: 200,
        via: 'apiRequest',
        actor: null,
        declared: false,
      },
    ]);
    const disqBody = JSON.parse(String(harness.attachments[1]?.body));
    expect(
      disqBody.map((d: { readonly kind: string; readonly leakKind?: string }) => ({
        kind: d.kind,
        leakKind: d.leakKind,
      })),
    ).toEqual([{ kind: 'leak_detected', leakKind: 'foreign_canary' }]);
  });

  it('qa.apiRequest で roleSchema に含まれる有効なセッションの応答では自テナントのカナリアで失格にならない', async () => {
    const harness = createFakeHarness({
      roleSchema: z.enum(['admin', 'accounting', 'viewer']),
      fetchImpl: async () =>
        createFakeResponse({
          ok: true,
          status: 200,
          text: JSON.stringify({ own: 'canaryaaaa1111' }),
        }),
    });
    const validSession = parseQaSession({
      tenantId: 'tenant-a',
      role: 'admin',
    })._unsafeUnwrap();
    const path = parseQaApiPath('/api/invoices')._unsafeUnwrap();

    await expect(
      harness.runTest(async (qa) => {
        expect((await qa.resetAndSeed())._unsafeUnwrap().scenario).toBe('default');
        const res = await qa.apiRequest('GET', path, { session: validSession });
        expect(res.map((r) => r.status())).toEqual(ok(200));
      }),
    ).resolves.toBeUndefined();

    expect(harness.attachments.map((a) => a.name)).toEqual(['keel-api-observations']);
    const obsBody = JSON.parse(String(harness.attachments[0]?.body));
    expect(obsBody).toEqual([
      {
        method: 'GET',
        path: '/api/invoices',
        status: 200,
        via: 'apiRequest',
        actor: { tenant: 'tenant-a', role: 'admin' },
        declared: false,
      },
    ]);
  });

  it('resetAndSeed が失敗した場合は適切な Result エラーを返す', async () => {
    const harness = createFakeHarness({
      postImpl: async () =>
        createFakeResponse({
          ok: false,
          status: 500,
          text: 'database reset failed',
        }),
    });

    await harness.runTest(async (qa) => {
      expect(await qa.resetAndSeed()).toEqual(
        err(newFailedPreconditionError('QA リセットに失敗しました (500): database reset failed')),
      );
    });
  });

  it('resetAndSeed が SeedManifest でない応答を受けたら InvalidArgument を返し rule_violation で失格にする', async () => {
    const harness = createFakeHarness({
      postImpl: async () =>
        createFakeResponse({
          ok: true,
          status: 200,
          json: async () => ({ seeded: true }),
        }),
    });

    await expect(
      harness.runTest(async (qa) => {
        const seedRes = await qa.resetAndSeed();
        expect(seedRes.isErr()).toBe(true);
        if (seedRes.isErr()) {
          expect(seedRes.error.kind).toBe('InvalidArgument');
        }
      }),
    ).rejects.toThrow('QA リセットのレスポンスを SeedManifest として検証できませんでした');

    const disqBody = JSON.parse(String(harness.attachments[1]?.body));
    expect(disqBody.map((d: { readonly kind: string }) => d.kind)).toEqual(['rule_violation']);
  });

  it.each([
    ['トップレベルの未知キー', { ...validSeedManifest, unexpected: true }],
    [
      'テナント内の未知キー',
      {
        ...validSeedManifest,
        tenants: {
          ...validSeedManifest.tenants,
          'tenant-a': { ...validSeedManifest.tenants['tenant-a'], extra: 1 },
        },
      },
    ],
  ])(
    'resetAndSeed が %s を含む応答を受けたら InvalidArgument で拒否し rule_violation で失格にする',
    async (_label, payload) => {
      const harness = createFakeHarness({
        postImpl: async () =>
          createFakeResponse({
            ok: true,
            status: 200,
            json: async () => payload,
          }),
      });

      await expect(
        harness.runTest(async (qa) => {
          const seedRes = await qa.resetAndSeed();
          expect(seedRes.isErr()).toBe(true);
          if (seedRes.isErr()) {
            expect(seedRes.error.kind).toBe('InvalidArgument');
          }
        }),
      ).rejects.toThrow('QA リセットのレスポンスを SeedManifest として検証できませんでした');

      const disqBody = JSON.parse(String(harness.attachments[1]?.body));
      expect(disqBody.map((d: { readonly kind: string }) => d.kind)).toEqual(['rule_violation']);
    },
  );
});

describe('createKeelTest qa.apiRequest / qa.loginAs', () => {
  it('session: null を渡すと x-keel-* ヘッダーを付与せず未認証リクエストを送れる', async () => {
    const harness = createFakeHarness({
      fetchImpl: async () =>
        createFakeResponse({
          ok: false,
          status: 401,
          text: apiErrorJson('UNAUTHENTICATED', '認証が必要です'),
        }),
    });
    const path = parseQaApiPath('/api/invoices')._unsafeUnwrap();

    await expect(
      harness.runTest(async (qa) => {
        qa.expectResponse({
          method: 'GET',
          route: '/api/invoices',
          status: 401,
          code: 'UNAUTHENTICATED',
        });
        const res = await qa.apiRequest('GET', path, { session: null });
        expect(res.map((r) => r.status())).toEqual(ok(401));
      }),
    ).resolves.toBeUndefined();

    expect(harness.fetchCalls[0]?.options?.headers).toBeUndefined();
    const obsBody = JSON.parse(String(harness.attachments[0]?.body));
    expect(obsBody).toEqual([
      {
        method: 'GET',
        path: '/api/invoices',
        status: 401,
        via: 'apiRequest',
        actor: null,
        declared: true,
      },
    ]);
  });

  it('loginAs は baseURL 未指定時に envWebUrl または既定 Web URL を使い、ホスト一致なら Cookie を設定する', async () => {
    const harness = createFakeHarness({
      envWebUrl: 'http://127.0.0.1:4174',
    });
    const session = parseQaSession({ tenantId: 'tenant-b', role: 'viewer' })._unsafeUnwrap();

    await harness.runTest(async (qa) => {
      expect(await qa.loginAs(session)).toEqual(ok(undefined));
    });

    expect(harness.addedCookies[0]?.[0]?.domain).toBe('127.0.0.1');
  });

  it('loginAs は実行時に不正な apiBaseUrl が渡されても例外を投げず InvalidArgumentError を返す', async () => {
    const invalidApiBaseUrl = z
      .custom<QaBaseUrl>((value) => typeof value === 'string')
      .parse('not-a-valid-url');
    const harness = createFakeHarness({
      apiBaseUrl: invalidApiBaseUrl,
    });
    const session = parseQaSession({ tenantId: 'tenant-b', role: 'viewer' })._unsafeUnwrap();

    await harness.runTest(async (qa) => {
      expect(await qa.loginAs(session)).toEqual(
        err(newInvalidArgumentError('ベース URL が不正です')),
      );
    });

    expect(harness.addedCookies).toEqual([]);
  });

  it('qa.apiRequest で response.text() が失敗したら rule_violation で失格にする', async () => {
    const harness = createFakeHarness({
      fetchImpl: async () =>
        createFakeResponse({
          ok: true,
          status: 200,
          textError: new Error('body stream closed'),
        }),
    });
    const path = parseQaApiPath('/api/invoices')._unsafeUnwrap();

    await expect(
      harness.runTest(async (qa) => {
        const res = await qa.apiRequest('GET', path);
        expect(res.map((r) => r.status())).toEqual(ok(200));
      }),
    ).rejects.toThrow('API レスポンス本文の読み取りに失敗しました');

    expect(harness.attachments.map((a) => a.name)).toEqual([
      'keel-api-observations',
      'keel-disqualified',
    ]);
    const disqBody = JSON.parse(String(harness.attachments[1]?.body));
    expect(disqBody.map((d: { readonly kind: string }) => d.kind)).toEqual(['rule_violation']);
  });

  it('fetch が失敗した場合は UnavailableError を返す', async () => {
    const harness = createFakeHarness({
      fetchImpl: () => rejecting(new Error('socket hang up')),
    });
    const path = parseQaApiPath('/api/invoices')._unsafeUnwrap();

    await harness.runTest(async (qa) => {
      expect(await qa.apiRequest('DELETE', path)).toEqual(
        err(newUnavailableError('QA API へのリクエストに失敗しました')),
      );
    });
  });
});

describe('createKeelTest qa.newSession', () => {
  it('子コンテキストを監視・Cookie 設定し、テスト失敗時も含めて終了時に必ず close する', async () => {
    const harness = createFakeHarness({
      baseURL: 'http://127.0.0.1:4174',
    });
    const sessionB = parseQaSession({ tenantId: 'tenant-b', role: 'viewer' })._unsafeUnwrap();

    await expect(
      harness.runTest(async (qa) => {
        const childRes = await qa.newSession(sessionB);
        expect(childRes.isOk()).toBe(true);
        if (childRes.isOk()) {
          expect(childRes.value.session).toEqual(sessionB);
        }
        const childRecord = harness.childContexts[0];
        childRecord?.emitter.emit('response', {
          status: () => 200,
          url: () => `${DEFAULT_QA_API_URL}/api/invoices`,
          request: () => ({
            method: () => 'GET',
            allHeaders: async () => ({ ...childRecord.cookieHeaders() }),
          }),
          text: async () => JSON.stringify({ items: [] }),
        });
        childRecord?.emitter.emit('response', {
          status: () => 200,
          url: () => `${DEFAULT_QA_API_URL}/api/clients`,
          request: () => ({
            method: () => 'GET',
            allHeaders: async () => ({
              cookie: 'keel_qa_tenant=tenant-a; keel_qa_role=admin',
            }),
          }),
          text: async () => JSON.stringify({ items: [] }),
        });
      }),
    ).resolves.toBeUndefined();

    expect(harness.childContexts).toHaveLength(1);
    expect(harness.childContexts[0]?.options).toEqual({
      baseURL: 'http://127.0.0.1:4174',
      locale: 'ja-JP',
      timezoneId: 'Asia/Tokyo',
    });
    expect(harness.childContexts[0]?.addedCookies[0]?.[0]?.value).toBe('tenant-b');
    expect(harness.childContexts[0]?.closed).toBe(true);

    const obsBody = JSON.parse(String(harness.attachments[0]?.body));
    expect(obsBody).toEqual([
      {
        method: 'GET',
        path: '/api/invoices',
        status: 200,
        via: 'page',
        actor: { tenant: 'tenant-b', role: 'viewer' },
        declared: false,
      },
      {
        method: 'GET',
        path: '/api/clients',
        status: 200,
        via: 'page',
        actor: { tenant: 'tenant-a', role: 'admin' },
        declared: false,
      },
    ]);
  });

  it('テスト本体が例外を投げても子コンテキストは必ず close される', async () => {
    const harness = createFakeHarness({
      baseURL: 'http://127.0.0.1:4174',
    });
    const sessionB = parseQaSession({ tenantId: 'tenant-b', role: 'viewer' })._unsafeUnwrap();

    await expect(
      harness.runTest(async (qa) => {
        const childRes = await qa.newSession(sessionB);
        expect(childRes.isOk()).toBe(true);
        if (childRes.isOk()) {
          expect(childRes.value.session.tenantId).toBe('tenant-b');
        }
        return rejecting(new Error('test body failed'));
      }),
    ).rejects.toThrow('test body failed');

    expect(harness.childContexts[0]?.closed).toBe(true);
  });

  it('子コンテキスト上の console.error も同一コレクターで失格にする', async () => {
    const harness = createFakeHarness({
      baseURL: 'http://127.0.0.1:4174',
    });
    const sessionB = parseQaSession({ tenantId: 'tenant-b', role: 'viewer' })._unsafeUnwrap();

    await expect(
      harness.runTest(async (qa) => {
        const childRes = await qa.newSession(sessionB);
        expect(childRes.isOk()).toBe(true);
        if (childRes.isOk()) {
          expect(childRes.value.session.tenantId).toBe('tenant-b');
        }
        harness.childContexts[0]?.emitter.emit('console', {
          type: () => 'error',
          text: () => 'child tab console boom',
          location: () => ({ url: '', lineNumber: 0, columnNumber: 0 }),
        });
      }),
    ).rejects.toThrow('child tab console boom');

    expect(harness.childContexts[0]?.closed).toBe(true);
  });

  it('子コンテキストでも Cookie 投入より前に HTTP キャッシュ無効化の経路を登録する', async () => {
    const harness = createFakeHarness({
      baseURL: 'http://127.0.0.1:4174',
    });
    const sessionB = parseQaSession({ tenantId: 'tenant-b', role: 'viewer' })._unsafeUnwrap();

    await expect(
      harness.runTest(async (qa) => {
        const childRes = await qa.newSession(sessionB);
        expect(childRes._unsafeUnwrap().session).toEqual(sessionB);
      }),
    ).resolves.toBeUndefined();

    expect(harness.childContexts).toHaveLength(1);
    const childRecord = harness.childContexts[0];
    expect(childRecord?.routes).toHaveLength(1);
    expect(childRecord?.callOrder).toEqual(['route', 'addCookies']);
    expect(childRecord?.routes[0]?.url.test('http://127.0.0.1:3101/api/invoices')).toBe(false);
  });

  it('子コンテキストで経路登録に失敗したら err を返し、子コンテキストを閉じる', async () => {
    const routeFailure = new Error('child route registration failed');
    const harness = createFakeHarness({
      baseURL: 'http://127.0.0.1:4174',
      childRouteImpl: () => rejecting(routeFailure),
    });
    const sessionB = parseQaSession({ tenantId: 'tenant-b', role: 'viewer' })._unsafeUnwrap();

    await expect(
      harness.runTest(async (qa) => {
        const childRes = await qa.newSession(sessionB);
        expect(childRes).toEqual(err(newInternalError(routeFailure)));
      }),
    ).resolves.toBeUndefined();

    expect(harness.childContexts).toHaveLength(1);
    expect(harness.childContexts[0]?.addedCookies).toEqual([]);
    expect(harness.childContexts[0]?.closed).toBe(true);
  });
});

describe('createKeelTest qa.setNow', () => {
  it('既定では時計を固定せず、明示呼び出し時のみ primary page と子セッションの clock.setFixedTime を呼ぶ', async () => {
    const harness = createFakeHarness({
      baseURL: 'http://127.0.0.1:4174',
    });
    const sessionB = parseQaSession({ tenantId: 'tenant-b', role: 'viewer' })._unsafeUnwrap();

    await harness.runTest(async (qa) => {
      expect(harness.primaryFixedTimes).toEqual([]);

      const badRes = await qa.setNow('2026-04-01T09:00:00');
      expect(badRes).toEqual(
        err(
          newInvalidArgumentError('固定時刻はタイムゾーン付きの ISO 8601 形式で指定してください'),
        ),
      );
      expect(harness.primaryFixedTimes).toEqual([]);

      const okRes = await qa.setNow('2026-04-01T09:00:00+09:00');
      expect(okRes).toEqual(ok(undefined));
      expect(harness.primaryFixedTimes).toEqual(['2026-04-01T09:00:00+09:00']);

      const childRes = await qa.newSession(sessionB);
      expect(childRes.isOk()).toBe(true);
      if (childRes.isOk()) {
        expect(childRes.value.session.tenantId).toBe('tenant-b');
      }
      expect(harness.childContexts[0]?.fixedTimes).toEqual(['2026-04-01T09:00:00+09:00']);
    });
  });

  const FROZEN_NOW = '2026-04-01T09:00:00+09:00';
  const sessionB = parseQaSession({ tenantId: 'tenant-b', role: 'viewer' })._unsafeUnwrap();
  const nowCookie = {
    name: QA_NOW_COOKIE,
    value: FROZEN_NOW,
    domain: '127.0.0.1',
    path: '/',
    secure: false,
  };

  it('主コンテキストと、作成済み・これから作る子コンテキストのすべてに時刻の Cookie を設定する', async () => {
    const harness = createFakeHarness();

    await harness.runTest(async (qa) => {
      (await qa.newSession(sessionB))._unsafeUnwrap();
      (await qa.setNow(FROZEN_NOW))._unsafeUnwrap();
      (await qa.newSession(sessionB))._unsafeUnwrap();
    });

    expect(harness.addedCookies).toEqual([[nowCookie]]);
    expect(harness.childContexts.map(({ addedCookies }) => addedCookies.flat())).toEqual([
      [...newQaSessionCookies(sessionB), nowCookie],
      [...newQaSessionCookies(sessionB), nowCookie],
    ]);
  });

  it('呼ぶ前は時刻を送らず、呼んだ後は apiRequest のヘッダーに付け、resetAndSeed には付けない', async () => {
    const harness = createFakeHarness();

    await harness.runTest(async (qa) => {
      const child = (await qa.newSession(sessionB))._unsafeUnwrap();
      const path = parseQaApiPath('/api/clock')._unsafeUnwrap();
      await qa.apiRequest('GET', path);
      (await qa.setNow(FROZEN_NOW))._unsafeUnwrap();
      await qa.apiRequest('GET', path);
      await qa.apiRequest('GET', path, { session: null });
      await qa.apiRequest('POST', path, { session: null });
      await qa.apiRequest('POST', path);
      await child.apiRequest('GET', path);
      (await qa.resetAndSeed())._unsafeUnwrap();
    });

    const admin = newQaSessionHeaders(DEFAULT_QA_SESSION);
    const now = { [QA_NOW_HEADER]: FROZEN_NOW };
    const key = { [IDEMPOTENCY_KEY_HEADER]: expect.any(String) };
    expect(harness.fetchCalls.map(({ options }) => options?.headers)).toEqual([
      admin,
      { ...admin, ...now },
      now,
      { ...now, ...key },
      { ...admin, ...now, ...key },
      { ...newQaSessionHeaders(sessionB), ...now },
    ]);
    expect(harness.postCalls).toEqual([
      { url: `${DEFAULT_QA_API_URL}/__qa/reset`, options: { data: { scenario: 'default' } } },
    ]);
  });

  it('呼び直すと、Cookie とヘッダーの両方が新しい時刻に変わる', async () => {
    const harness = createFakeHarness();

    await harness.runTest(async (qa) => {
      (await qa.setNow(FROZEN_NOW))._unsafeUnwrap();
      (await qa.setNow('2026-05-01T00:00:00Z'))._unsafeUnwrap();
      await qa.apiRequest('GET', parseQaApiPath('/api/clock')._unsafeUnwrap());
    });

    expect(harness.addedCookies.flat().map(({ value }) => value)).toEqual([
      FROZEN_NOW,
      '2026-05-01T00:00:00Z',
    ]);
    expect(harness.fetchCalls[0]?.options?.headers).toMatchObject({
      [QA_NOW_HEADER]: '2026-05-01T00:00:00Z',
    });
  });

  it('画面と API のホストが違えば Cookie が届かないので、何も固定せず InvalidArgument を返す', async () => {
    const harness = createFakeHarness({ baseURL: 'http://localhost:4173' });

    await harness.runTest(async (qa) => {
      expect(await qa.setNow(FROZEN_NOW)).toEqual(
        err(newInvalidArgumentError('baseURL と API のベース URL は同一ホストにしてください')),
      );
      await qa.apiRequest('GET', parseQaApiPath('/api/clock')._unsafeUnwrap());
    });

    expect(harness.addedCookies).toEqual([]);
    expect(harness.primaryFixedTimes).toEqual([]);
    expect(harness.fetchCalls[0]?.options?.headers).toEqual(
      newQaSessionHeaders(DEFAULT_QA_SESSION),
    );
  });

  it('Cookie を設定できなければ InternalError を返し、画面の時計も API の時刻も変えない', async () => {
    const failure = new Error('context closed');
    const harness = createFakeHarness({ addCookiesImpl: () => rejecting(failure) });

    await harness.runTest(async (qa) => {
      expect(await qa.setNow(FROZEN_NOW)).toEqual(err(newInternalError(failure)));
      await qa.apiRequest('GET', parseQaApiPath('/api/clock')._unsafeUnwrap());
    });

    expect(harness.primaryFixedTimes).toEqual([]);
    expect(harness.fetchCalls[0]?.options?.headers).toEqual(
      newQaSessionHeaders(DEFAULT_QA_SESSION),
    );
  });

  describe('createKeelQaApp との往復', () => {
    const REAL_NOW = '2026-01-01T00:00:00.000Z';
    const FROZEN_INSTANT = '2026-04-01T00:00:00.000Z';
    const ClockSchema = z.object({ now: z.string(), tenant: z.string() }).strict();

    const newClockServer = () => {
      const db = createFakeKeelDatabase({ now: () => new Date(REAL_NOW) });
      const app = createKeelQaApp<'admin' | 'viewer'>({
        keelEnv: KeelEnvSchema.parse('qa'),
        roleSchema: z.enum(['admin', 'viewer']),
        db,
        idempotencyStore: createMemoryIdempotencyStore({
          leaseDurationMs: IdempotencyLeaseDurationMsSchema.parse(600_000),
        }),
        reportInternalError: () => undefined,
        seed: {
          registry: defineSeedScenarios({
            empty: {
              epoch: '2026-01-01T00:00:00Z',
              run: () =>
                KeelQaResetResponseSchema.parse({
                  ...validSeedManifest,
                  scenario: 'empty',
                  entities: { 'tenant-a': { invoices: {} }, 'tenant-b': { invoices: {} } },
                  counts: {
                    'tenant-a': { invoices: { active: 0, softDeleted: 0 } },
                    'tenant-b': { invoices: { active: 0, softDeleted: 0 } },
                  },
                }),
            },
          }),
          manifestSchema: KeelQaResetResponseSchema,
        },
        routes: [
          keelRoute({
            method: 'get',
            path: '/api/clock',
            access: ['admin', 'viewer'],
            request: {},
            response: { status: 200, description: 'clock', schema: ClockSchema },
            handler: ({ ctx }) =>
              db.readOnlyTransaction(ctx, (tx) =>
                readTxNow(tx).asyncMap(async (now) => ({
                  now: now.toISOString(),
                  tenant: tx.tenantId,
                })),
              ),
          }),
          keelMutationRoute({
            method: 'post',
            path: '/api/clock',
            access: ['admin', 'viewer'],
            request: {},
            response: { status: 200, description: 'clock', schema: ClockSchema },
            handler: ({ tx }) =>
              readTxNow(tx).asyncMap(async (now) => ({
                now: now.toISOString(),
                tenant: tx.tenantId,
              })),
          }),
        ],
      })._unsafeUnwrap();
      return async (url: string, init: RequestInit): Promise<KeelApiResponse> => {
        const response = await app.fetch(new Request(url, init));
        const text = await response.text();
        return createFakeResponse({
          ok: response.ok,
          status: response.status,
          text,
          json: async () => JSON.parse(text),
        });
      };
    };

    const newServerHarness = () => {
      const send = newClockServer();
      const harness = createFakeHarness({
        fetchImpl: (url, options) =>
          send(url, { method: options?.method, headers: new Headers({ ...options?.headers }) }),
        postImpl: (url, options) =>
          send(url, { method: 'POST', body: JSON.stringify(options?.data) }),
      });
      const readPageClock = async (cookies: readonly (readonly QaCookie[])[]) =>
        (
          await send(`${DEFAULT_QA_API_URL}/api/clock`, {
            headers: {
              cookie: [...new Map(cookies.flat().map(({ name, value }) => [name, value]))]
                .map(([name, value]) => `${name}=${value}`)
                .join('; '),
            },
          })
        ).json();
      return { harness, readPageClock };
    };

    it('画面の Cookie と apiRequest のヘッダーのどちらでも、トランザクションの now() が固定される', async () => {
      const { harness, readPageClock } = newServerHarness();
      const path = parseQaApiPath('/api/clock')._unsafeUnwrap();

      await harness.runTest(async (qa) => {
        const readClock = async (method: 'GET' | 'POST') =>
          (await qa.apiRequest(method, path))._unsafeUnwrap().json();
        (await qa.loginAs(DEFAULT_QA_SESSION))._unsafeUnwrap();
        const child = (await qa.newSession(sessionB))._unsafeUnwrap();
        const readChildClock = async () =>
          (await child.apiRequest('GET', path))._unsafeUnwrap().json();
        const readChildPage = () => readPageClock(harness.childContexts[0]?.addedCookies ?? []);

        const real = { now: REAL_NOW, tenant: 'tenant-a' };
        expect(await readClock('GET')).toEqual(real);
        expect(await readPageClock(harness.addedCookies)).toEqual(real);

        (await qa.setNow(FROZEN_NOW))._unsafeUnwrap();
        const frozen = { now: FROZEN_INSTANT, tenant: 'tenant-a' };
        expect(await readClock('GET')).toEqual(frozen);
        expect(await readClock('POST')).toEqual(frozen);
        expect(await readPageClock(harness.addedCookies)).toEqual(frozen);

        const frozenChild = { now: FROZEN_INSTANT, tenant: 'tenant-b' };
        expect(await readChildClock()).toEqual(frozenChild);
        expect(await readChildPage()).toEqual(frozenChild);
      });
    });

    it('時刻を固定した後でも、resetAndSeed は成功する', async () => {
      const { harness } = newServerHarness();

      await harness.runTest(async (qa) => {
        (await qa.setNow(FROZEN_NOW))._unsafeUnwrap();
        expect(
          (await qa.resetAndSeed(parseQaScenario('empty')._unsafeUnwrap())).map(
            ({ epoch }) => epoch,
          ),
        ).toEqual(ok('2026-01-01T00:00:00Z'));
      });
    });
  });

  it('clock.setFixedTime が失敗した場合は InternalError を返す', async () => {
    const failure = new Error('clock unavailable');
    const harness = createFakeHarness({
      setFixedTimeImpl: () => rejecting(failure),
    });

    await harness.runTest(async (qa) => {
      expect(await qa.setNow('2026-04-01T09:00:00Z')).toEqual(err(newInternalError(failure)));
    });
  });
});

describe('newKeelQaPlaywrightConfig', () => {
  it('既定で workers=1, retries=0, forbidOnly=true, ja-JP/Asia/Tokyo, chromium を強制する', () => {
    const config = newKeelQaPlaywrightConfig();

    expect(config).toEqual({
      workers: 1,
      retries: 0,
      forbidOnly: true,
      use: {
        baseURL: DEFAULT_QA_WEB_URL,
        locale: 'ja-JP',
        timezoneId: 'Asia/Tokyo',
        trace: 'retain-on-failure',
        screenshot: 'only-on-failure',
      },
      projects: [
        {
          name: 'chromium',
          use: {
            browserName: 'chromium',
          },
        },
      ],
    });
  });

  it('明示的な baseUrl とオプションを反映しつつ決定的設定を維持する', () => {
    const customUrl = parseQaBaseUrl('http://127.0.0.1:4175')._unsafeUnwrap();
    const config = newKeelQaPlaywrightConfig({
      baseUrl: customUrl,
      testDir: './e2e',
      timeout: 30_000,
    });

    expect(config.workers).toBe(1);
    expect(config.retries).toBe(0);
    expect(config.forbidOnly).toBe(true);
    expect(config.use.baseURL).toBe(customUrl);
    expect(config.testDir).toBe('./e2e');
    expect(config.timeout).toBe(30_000);
  });
});

describe('apiRequest Idempotency-Key', () => {
  it('POST / PUT / PATCH / DELETE では自動生成、明示値指定、null 省略を反映し GET では付与しない', async () => {
    const harness = createFakeHarness();
    const explicitKey = IdempotencyKeySchema.parse('explicit-idem-key');
    const expectedSessionHeaders = newQaSessionHeaders(DEFAULT_QA_SESSION);
    const uuidV4Pattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

    expectTypeOf<Record<string, never>>().not.toExtend<QaRequestHeaders>();
    expectTypeOf<{ readonly 'x-keel-tenant-id': string }>().not.toExtend<QaRequestHeaders>();

    await harness.runTest(async (qa) => {
      await qa.apiRequest('GET', parseQaApiPath('/api/clients')._unsafeUnwrap());
      await qa.apiRequest('POST', parseQaApiPath('/api/clients')._unsafeUnwrap(), {
        data: { companyName: 'Acme' },
      });
      await qa.apiRequest('PATCH', parseQaApiPath('/api/clients/1')._unsafeUnwrap(), {
        idempotencyKey: explicitKey,
        data: { companyName: 'Acme 2' },
      });
      await qa.apiRequest('DELETE', parseQaApiPath('/api/clients/1')._unsafeUnwrap(), {
        idempotencyKey: null,
      });
      await qa.apiRequest('PUT', parseQaApiPath('/api/clients/1')._unsafeUnwrap(), {
        session: null,
        data: { companyName: 'NoSession' },
      });
      await qa.apiRequest('DELETE', parseQaApiPath('/api/clients/1')._unsafeUnwrap(), {
        session: null,
        idempotencyKey: null,
      });
    });

    expect(harness.fetchCalls).toHaveLength(6);
    const postKey = harness.fetchCalls[1]?.options?.headers?.[IDEMPOTENCY_KEY_HEADER];
    const putKey = harness.fetchCalls[4]?.options?.headers?.[IDEMPOTENCY_KEY_HEADER];
    expect(postKey).toMatch(uuidV4Pattern);
    expect(putKey).toMatch(uuidV4Pattern);
    expect(postKey).not.toBe(putKey);
    expect(harness.fetchCalls[0]?.options?.headers).toEqual(expectedSessionHeaders);
    expect(harness.fetchCalls[1]?.options?.headers).toEqual({
      ...expectedSessionHeaders,
      [IDEMPOTENCY_KEY_HEADER]: postKey,
    });
    expect(harness.fetchCalls[2]?.options?.headers).toEqual({
      ...expectedSessionHeaders,
      [IDEMPOTENCY_KEY_HEADER]: explicitKey,
    });
    expect(harness.fetchCalls[3]?.options?.headers).toEqual(expectedSessionHeaders);
    expect(harness.fetchCalls[4]?.options?.headers).toEqual({
      [IDEMPOTENCY_KEY_HEADER]: putKey,
    });
    expect(harness.fetchCalls[5]?.options?.headers).toBeUndefined();
  });

  it('qa.newIdempotencyKey は IdempotencyKeySchema を満たす一意なキーを毎回返す', async () => {
    const harness = createFakeHarness();

    await harness.runTest(async (qa) => {
      const firstKey = qa.newIdempotencyKey();
      const secondKey = qa.newIdempotencyKey();

      expect(IdempotencyKeySchema.safeParse(firstKey)).toEqual({ success: true, data: firstKey });
      expect(IdempotencyKeySchema.safeParse(secondKey)).toEqual({ success: true, data: secondKey });
      expect(firstKey).not.toBe(secondKey);
    });
  });

  it('qa.newIdempotencyKey で得た同じキーを 2 回の apiRequest に渡すと同一の Idempotency-Key ヘッダーを送り、後続の自動付与や null 省略にも影響しない', async () => {
    const harness = createFakeHarness();
    const expectedSessionHeaders = newQaSessionHeaders(DEFAULT_QA_SESSION);
    const path = parseQaApiPath('/api/clients')._unsafeUnwrap();

    await harness.runTest(async (qa) => {
      const replayKey = qa.newIdempotencyKey();

      const firstRes = await qa.apiRequest('POST', path, {
        data: { companyName: 'Acme' },
        idempotencyKey: replayKey,
      });
      const secondRes = await qa.apiRequest('POST', path, {
        data: { companyName: 'Acme' },
        idempotencyKey: replayKey,
      });
      const autoFirstRes = await qa.apiRequest('POST', path, {
        data: { companyName: 'Auto 1' },
      });
      const autoSecondRes = await qa.apiRequest('POST', path, {
        data: { companyName: 'Auto 2' },
      });
      const omittedRes = await qa.apiRequest('POST', path, {
        data: { companyName: 'Omitted' },
        idempotencyKey: null,
      });

      expect(firstRes.map((r) => r.status())).toEqual(ok(200));
      expect(secondRes.map((r) => r.status())).toEqual(ok(200));
      expect(autoFirstRes.map((r) => r.status())).toEqual(ok(200));
      expect(autoSecondRes.map((r) => r.status())).toEqual(ok(200));
      expect(omittedRes.map((r) => r.status())).toEqual(ok(200));

      expect(harness.fetchCalls).toHaveLength(5);
      expect(harness.fetchCalls[0]?.options?.headers).toEqual({
        ...expectedSessionHeaders,
        [IDEMPOTENCY_KEY_HEADER]: replayKey,
      });
      expect(harness.fetchCalls[1]?.options?.headers).toEqual({
        ...expectedSessionHeaders,
        [IDEMPOTENCY_KEY_HEADER]: replayKey,
      });

      const autoFirstKey = harness.fetchCalls[2]?.options?.headers?.[IDEMPOTENCY_KEY_HEADER];
      const autoSecondKey = harness.fetchCalls[3]?.options?.headers?.[IDEMPOTENCY_KEY_HEADER];
      expect(IdempotencyKeySchema.safeParse(autoFirstKey).success).toBe(true);
      expect(IdempotencyKeySchema.safeParse(autoSecondKey).success).toBe(true);
      expect(autoFirstKey).not.toBe(replayKey);
      expect(autoSecondKey).not.toBe(replayKey);
      expect(autoFirstKey).not.toBe(autoSecondKey);

      expect(harness.fetchCalls[4]?.options?.headers).toEqual(expectedSessionHeaders);
    });
  });

  it('別テナントの子セッションと session 指定でも、渡した同じキーをそのまま送る', async () => {
    const harness = createFakeHarness({ baseURL: 'http://127.0.0.1:4174' });
    const sessionB = parseQaSession({ tenantId: 'tenant-b', role: 'admin' })._unsafeUnwrap();
    const path = parseQaApiPath('/api/clients')._unsafeUnwrap();
    const data = { companyName: 'Acme' };

    await harness.runTest(async (qa) => {
      const replayKey = qa.newIdempotencyKey();
      const child = (await qa.newSession(sessionB))._unsafeUnwrap();

      await qa.apiRequest('POST', path, { data, idempotencyKey: replayKey });
      await child.apiRequest('POST', path, { data, idempotencyKey: replayKey });
      await qa.apiRequest('POST', path, { data, idempotencyKey: replayKey, session: sessionB });

      expect(harness.fetchCalls.map((call) => call.options?.headers)).toEqual([
        { ...newQaSessionHeaders(DEFAULT_QA_SESSION), [IDEMPOTENCY_KEY_HEADER]: replayKey },
        { ...newQaSessionHeaders(sessionB), [IDEMPOTENCY_KEY_HEADER]: replayKey },
        { ...newQaSessionHeaders(sessionB), [IDEMPOTENCY_KEY_HEADER]: replayKey },
      ]);
    });
  });
});
