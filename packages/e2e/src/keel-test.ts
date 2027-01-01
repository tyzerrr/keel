import {
  type ErrorMessage,
  ErrorMessageSchema,
  IDEMPOTENCY_KEY_HEADER,
  type IdempotencyKey,
  IdempotencyKeySchema,
  type InternalError,
  type InvalidArgumentError,
  newFailedPreconditionError,
  newInternalError,
  newInvalidArgumentError,
  newUnavailableError,
  validateZodSchema,
} from '@keel/runtime';
import { QA_NOW_HEADER } from '@keel/runtime/qa-protocol';
import type { APIResponse, BrowserContext, Page } from '@playwright/test';
import { err, errAsync, ok, okAsync, Result, ResultAsync } from 'neverthrow';
import {
  createErrorCollector,
  newConsoleErrorMessage,
  newRuleViolationMessage,
  parseObservedResponse,
  parseRequestUrl,
} from './error-collector.ts';
import {
  type ErrorCollector,
  type QaDisqualification,
  type QaObservationActor,
  type QaRequestVia,
  type RequestUrl,
  RequestUrlSchema,
} from './error-collector.type.ts';
import {
  type CreateKeelTest,
  type KeelApiResponse,
  type KeelContext,
  type KeelExpect,
  type KeelFixtureArgs,
  type KeelPage,
  type KeelQaPlaywrightConfig,
  type KeelQaPlaywrightConfigOptions,
  type KeelResponseBodyRetention,
  type KeelTestFixtures,
  type KeelTestInfo,
  type KeelTestOptions,
  type QaApiPath,
  QaApiPathSchema,
  type QaApiRequestError,
  type QaApiRequestOptions,
  type QaFixtureTuple,
  type QaHelper,
  type QaHttpMethod,
  type QaRequestHeaders,
  type QaScenario,
  QaScenarioSchema,
  QaSeedResultSchema,
  ResponseBodyBufferSizeSchema,
} from './keel-test.type.ts';
import { extractLeakDetectorTenantContext, isApiUrl } from './leak-detector.ts';
import {
  DEFAULT_QA_SESSION,
  newQaNowCookie,
  newQaSessionCookies,
  newQaSessionHeaders,
  parseQaBaseUrl,
  resolveQaActorFromHeaders,
} from './qa-session.ts';
import {
  type QaBaseUrl,
  QaBaseUrlSchema,
  type QaCookie,
  type QaIsoDateTime,
  QaIsoDateTimeSchema,
  type QaSession,
  type QaSessionHeaders,
} from './qa-session.type.ts';

export const DEFAULT_QA_API_URL: QaBaseUrl = QaBaseUrlSchema.parse('http://127.0.0.1:3101');

export const DEFAULT_QA_WEB_URL: QaBaseUrl = QaBaseUrlSchema.parse('http://127.0.0.1:4173');

export const DEFAULT_QA_SCENARIO: QaScenario = QaScenarioSchema.parse('default');

export const parseQaScenario = (value: unknown): Result<QaScenario, InvalidArgumentError> =>
  validateZodSchema(QaScenarioSchema, value);

export const parseQaApiPath = (value: unknown): Result<QaApiPath, InvalidArgumentError> =>
  validateZodSchema(QaApiPathSchema, value);

export const parseQaIsoDateTime = (value: unknown): Result<QaIsoDateTime, InvalidArgumentError> =>
  validateZodSchema(QaIsoDateTimeSchema, value);

const resolveApiBaseUrl = (
  options: KeelTestOptions,
  envApiUrl: string | undefined,
): Result<QaBaseUrl, InvalidArgumentError> => {
  if (options.apiBaseUrl !== undefined) {
    return ok(options.apiBaseUrl);
  }
  return envApiUrl !== undefined ? parseQaBaseUrl(envApiUrl) : ok(DEFAULT_QA_API_URL);
};

const resolveTargetBaseUrl = (
  baseURL: unknown,
  envWebUrl: string | undefined,
): Result<QaBaseUrl, InvalidArgumentError> => {
  if (baseURL !== undefined) {
    return parseQaBaseUrl(baseURL);
  }
  return envWebUrl !== undefined ? parseQaBaseUrl(envWebUrl) : ok(DEFAULT_QA_WEB_URL);
};

const buildApiUrl = (
  path: QaApiPath,
  options: KeelTestOptions,
  envApiUrl: string | undefined,
): Result<RequestUrl, InvalidArgumentError> =>
  /^https?:\/\//i.test(path)
    ? validateZodSchema(RequestUrlSchema, path)
    : resolveApiBaseUrl(options, envApiUrl).andThen((apiBaseUrl) =>
        validateZodSchema(RequestUrlSchema, `${apiBaseUrl.replace(/\/+$/, '')}${path}`),
      );

const recordRawResponse = (
  collector: ErrorCollector,
  params: {
    readonly status: number;
    readonly method: string;
    readonly url: string;
    readonly bodyText: string;
    readonly via: QaRequestVia;
    readonly actor: QaObservationActor | null;
  },
): void => {
  parseObservedResponse(params).match(
    (observed) => {
      collector.recordResponse(observed);
    },
    () => {
      if (params.status >= 400) {
        collector.recordRuleViolation(
          newRuleViolationMessage(
            `解析できないエラーレスポンスを検出しました: ${String(params.status)} ${params.method} ${params.url}`,
          ),
        );
      }
    },
  );
};

const isBodylessResponse = (status: number, method: string): boolean =>
  status === 204 ||
  status === 205 ||
  (status >= 300 && status < 400) ||
  method.toUpperCase() === 'HEAD';

const readResponseBody = (
  collector: ErrorCollector,
  response: { readonly text: () => Promise<string> },
  params: { readonly status: number; readonly method: string; readonly url: string },
): Promise<string> =>
  isBodylessResponse(params.status, params.method)
    ? Promise.resolve('')
    : ResultAsync.fromPromise(response.text(), (cause) =>
        newRuleViolationMessage(
          `API レスポンス本文の読み取りに失敗しました: ${String(params.status)} ${params.method} ${params.url}: ${String(cause)}`,
        ),
      ).match(
        (bodyText) => bodyText,
        (violation) => {
          collector.recordRuleViolation(violation);
          return '';
        },
      );

const parseUrlSafe = Result.fromThrowable(
  (raw: string): URL => new URL(raw),
  () => newInvalidArgumentError('ベース URL が不正です'),
);

const requireSameHost = ({
  targetBaseUrl,
  apiBaseUrl,
}: {
  readonly targetBaseUrl: QaBaseUrl;
  readonly apiBaseUrl: QaBaseUrl;
}): Result<QaBaseUrl, InvalidArgumentError> =>
  Result.combine([parseUrlSafe(targetBaseUrl), parseUrlSafe(apiBaseUrl)]).andThen(
    ([targetUrl, apiUrl]) =>
      targetUrl.hostname === apiUrl.hostname
        ? ok(targetBaseUrl)
        : err(newInvalidArgumentError('baseURL と API のベース URL は同一ホストにしてください')),
  );

const newErrorMessage = (message: string): ErrorMessage => ErrorMessageSchema.parse(message);

const formatDisqualifications = (disqualifications: readonly QaDisqualification[]): string =>
  disqualifications.map((item) => `[${item.kind}] ${item.message}`).join('\n');

const HTTP_CACHE_OFF_PATTERN = /^keel-http-cache-off:/;

const disableHttpCache = <TPage extends KeelPage>(
  targetContext: KeelContext<TPage>,
): ResultAsync<void, InternalError> =>
  ResultAsync.fromPromise(
    targetContext.route(HTTP_CACHE_OFF_PATTERN, (route) => route.fallback()),
    newInternalError,
  ).map(() => undefined);

const RESPONSE_BODY_RETENTION: KeelResponseBodyRetention = {
  maxTotalBufferSize: ResponseBodyBufferSizeSchema.parse(67_108_864),
  maxResourceBufferSize: ResponseBodyBufferSizeSchema.parse(16_777_216),
};

const leaveUnretainedBodiesToReadFailure = (_error: InternalError): undefined => undefined;

const retainResponseBodiesAcrossNavigation = <TPage extends KeelPage>(
  targetContext: KeelContext<TPage>,
  page: TPage,
): Promise<void> =>
  ResultAsync.fromPromise(targetContext.newCDPSession(page), newInternalError)
    .andThen((session) =>
      ResultAsync.fromPromise(
        session.send('Network.configureDurableMessages', RESPONSE_BODY_RETENTION),
        newInternalError,
      ),
    )
    .match(() => undefined, leaveUnretainedBodiesToReadFailure);

const treatUnparseableConsoleLocationAsUnsuppressible = (_error: InvalidArgumentError): undefined =>
  undefined;

export const resolveConsoleLocationUrl = (rawLocationUrl: string): RequestUrl | undefined =>
  parseRequestUrl(rawLocationUrl).match(
    (url) => url,
    treatUnparseableConsoleLocationAsUnsuppressible,
  );

const attachContextMonitoring = <TPage extends KeelPage>(
  targetContext: KeelContext<TPage>,
  collector: ErrorCollector,
  trackRead: (promise: Promise<void>) => void,
  ensurePageSetup: (targetContext: KeelContext<TPage>, page: TPage) => Promise<void>,
  roleSchema: KeelTestOptions['roleSchema'],
): void => {
  targetContext.on('page', (page) => {
    void ensurePageSetup(targetContext, page);
  });

  targetContext.on('console', (message) => {
    if (message.type() === 'error') {
      collector.recordConsoleError(
        newConsoleErrorMessage(message.text()),
        resolveConsoleLocationUrl(message.location().url),
      );
    }
  });

  targetContext.on('weberror', (webError) => {
    collector.recordPageError(webError.error());
  });

  targetContext.on('response', (response) => {
    const status = response.status();
    const request = response.request();
    const method = request.method();
    const url = response.url();

    if (isApiUrl(url)) {
      const headersTask = ResultAsync.fromPromise(request.allHeaders(), (cause) =>
        newRuleViolationMessage(
          `API リクエストヘッダーの読み取りに失敗し、操作者を特定できませんでした: ${String(status)} ${method} ${url}: ${String(cause)}`,
        ),
      );
      const bodyTask = readResponseBody(collector, response, { status, method, url });
      const readTask = Promise.all([headersTask, bodyTask]).then(([headersResult, bodyText]) => {
        headersResult.match(
          (headers) => {
            recordRawResponse(collector, {
              status,
              method,
              url,
              bodyText,
              via: 'page',
              actor: resolveQaActorFromHeaders({ headers, roleSchema }),
            });
          },
          (violation) => {
            collector.recordRuleViolation(violation);
          },
        );
      });
      trackRead(readTask);
      return;
    }

    if (status >= 500) {
      recordRawResponse(collector, {
        status,
        method,
        url,
        bodyText: '',
        via: 'page',
        actor: null,
      });
    }
  });
};

const drainPendingReads = async (pendingReads: Promise<void>[]): Promise<void> => {
  while (pendingReads.length > 0) {
    const batch = pendingReads.splice(0, pendingReads.length);
    await Promise.all(batch);
  }
};

const waitForPageSetups = async <TPage extends KeelPage>(
  pageSetups: ReadonlyMap<TPage, Promise<void>>,
): Promise<void> => {
  let settledCount = 0;
  while (settledCount < pageSetups.size) {
    settledCount = pageSetups.size;
    await Promise.all(pageSetups.values());
  }
};

const closeChildContexts = async <TPage extends KeelPage>(
  contexts: readonly KeelContext<TPage>[],
  collector: ErrorCollector,
): Promise<void> => {
  await Promise.all(
    contexts.map((childContext) =>
      ResultAsync.fromPromise(childContext.close(), (cause) =>
        newRuleViolationMessage(`子セッションのクローズに失敗しました: ${String(cause)}`),
      ).match(
        () => undefined,
        (violation) => {
          collector.recordRuleViolation(violation);
        },
      ),
    ),
  );
};

const WRITE_HTTP_METHODS: ReadonlySet<QaHttpMethod> = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const newGeneratedIdempotencyKey = (): IdempotencyKey =>
  IdempotencyKeySchema.parse(crypto.randomUUID());

const collectSentHeaders = (
  headers: QaRequestHeaders | undefined,
): Readonly<Record<string, string>> =>
  headers === undefined
    ? {}
    : Object.fromEntries(
        Object.entries(headers).flatMap(([key, value]) =>
          value === undefined ? [] : [[key, value]],
        ),
      );

const buildQaRequestHeaders = (
  sessionHeaders: QaSessionHeaders | undefined,
  idempotencyKey: IdempotencyKey | undefined,
  now: QaIsoDateTime | undefined,
): QaRequestHeaders | undefined => {
  const nowHeaders = now === undefined ? undefined : { [QA_NOW_HEADER]: now };
  const idempotencyHeaders =
    idempotencyKey === undefined ? undefined : { [IDEMPOTENCY_KEY_HEADER]: idempotencyKey };
  if (sessionHeaders !== undefined) {
    return { ...sessionHeaders, ...nowHeaders, ...idempotencyHeaders };
  }
  return nowHeaders === undefined ? idempotencyHeaders : { ...nowHeaders, ...idempotencyHeaders };
};

const runQaFixture = async <
  TResponse extends KeelApiResponse,
  TPage extends KeelPage,
  TContext extends KeelContext<TPage>,
>(
  args: KeelFixtureArgs<TResponse, TPage, TContext>,
  use: (qa: QaHelper<TResponse, TPage, TContext>) => Promise<void>,
  testInfo: KeelTestInfo | undefined,
  expect: KeelExpect,
  options: KeelTestOptions,
  envApiUrl: string | undefined,
  envWebUrl: string | undefined,
): Promise<void> => {
  const collector = createErrorCollector();
  const pendingReads: Promise<void>[] = [];
  const pageSetups = new Map<TPage, Promise<void>>();
  const childContexts: TContext[] = [];
  const childPages: TPage[] = [];
  let currentSession: QaSession = DEFAULT_QA_SESSION;
  let frozenNowIso: QaIsoDateTime | undefined;

  const trackRead = (promise: Promise<void>): void => {
    pendingReads.push(promise);
  };

  const ensurePageSetup = (targetContext: KeelContext<TPage>, page: TPage): Promise<void> => {
    const setup = pageSetups.get(page) ?? retainResponseBodiesAcrossNavigation(targetContext, page);
    pageSetups.set(page, setup);
    return setup;
  };

  attachContextMonitoring(args.context, collector, trackRead, ensurePageSetup, options.roleSchema);
  await ensurePageSetup(args.context, args.page);

  await disableHttpCache(args.context).match(
    () => undefined,
    (error) => {
      collector.recordRuleViolation(
        newRuleViolationMessage(`HTTP キャッシュを無効化できませんでした: ${String(error.cause)}`),
      );
    },
  );

  const resolveCookieBaseUrl = (): Result<QaBaseUrl, InvalidArgumentError> =>
    resolveTargetBaseUrl(args.baseURL, envWebUrl).andThen((targetBaseUrl) =>
      resolveApiBaseUrl(options, envApiUrl).andThen((apiBaseUrl) =>
        requireSameHost({ targetBaseUrl, apiBaseUrl }),
      ),
    );

  const newContextCookies = (session: QaSession, baseUrl: QaBaseUrl): readonly QaCookie[] => [
    ...newQaSessionCookies(session, baseUrl),
    ...(frozenNowIso === undefined ? [] : [newQaNowCookie(frozenNowIso, baseUrl)]),
  ];

  const executeApiRequest = (
    method: QaHttpMethod,
    path: QaApiPath,
    requestOptions: QaApiRequestOptions | undefined,
    fallbackSession: QaSession,
  ): ResultAsync<TResponse, QaApiRequestError> => {
    const effectiveSession =
      requestOptions?.session === undefined ? fallbackSession : requestOptions.session;
    const sessionHeaders =
      effectiveSession === null ? undefined : newQaSessionHeaders(effectiveSession);
    const idempotencyKey =
      requestOptions?.idempotencyKey === null
        ? undefined
        : requestOptions?.idempotencyKey !== undefined
          ? requestOptions.idempotencyKey
          : WRITE_HTTP_METHODS.has(method)
            ? newGeneratedIdempotencyKey()
            : undefined;
    const headers = buildQaRequestHeaders(sessionHeaders, idempotencyKey, frozenNowIso);
    const actor = resolveQaActorFromHeaders({
      headers: collectSentHeaders(headers),
      roleSchema: options.roleSchema,
    });

    return buildApiUrl(path, options, envApiUrl).asyncAndThen((url) =>
      ResultAsync.fromPromise(
        args.request.fetch(url, {
          method,
          data: requestOptions?.data,
          ...(headers !== undefined ? { headers } : {}),
        }),
        () => newUnavailableError('QA API へのリクエストに失敗しました'),
      ).andThen((response) =>
        ResultAsync.fromSafePromise(
          readResponseBody(collector, response, { status: response.status(), method, url }),
        ).map((bodyText) => {
          recordRawResponse(collector, {
            status: response.status(),
            method,
            url,
            bodyText,
            via: 'apiRequest',
            actor,
          });
          return response;
        }),
      ),
    );
  };

  const qa: QaHelper<TResponse, TPage, TContext> = {
    loginAs: (session) =>
      resolveCookieBaseUrl().asyncAndThen((baseUrl) =>
        ResultAsync.fromPromise(
          args.context.addCookies(newQaSessionCookies(session, baseUrl)),
          newInternalError,
        ).map(() => {
          currentSession = session;
        }),
      ),

    resetAndSeed: (scenario = DEFAULT_QA_SCENARIO) =>
      resolveApiBaseUrl(options, envApiUrl)
        .andThen((apiBaseUrl) =>
          validateZodSchema(RequestUrlSchema, `${apiBaseUrl.replace(/\/+$/, '')}/__qa/reset`),
        )
        .asyncAndThen((resetUrl) =>
          ResultAsync.fromPromise(args.request.post(resetUrl, { data: { scenario } }), () =>
            newUnavailableError('QA リセット API への接続に失敗しました'),
          ).andThen((response) => {
            if (!response.ok()) {
              return ResultAsync.fromPromise(response.text(), (cause) =>
                newFailedPreconditionError(
                  `QA リセットに失敗しました (${response.status()}): レスポンス本文を読み取れませんでした: ${String(cause)}`,
                ),
              ).andThen((bodyText) =>
                errAsync(
                  newFailedPreconditionError(
                    `QA リセットに失敗しました (${response.status()}): ${bodyText}`,
                  ),
                ),
              );
            }
            return ResultAsync.fromPromise(response.json(), () =>
              newInvalidArgumentError('QA リセットのレスポンス JSON の解析に失敗しました'),
            )
              .andThen((body) => validateZodSchema(QaSeedResultSchema, body))
              .andThen((seedResult) => {
                const leakContext = extractLeakDetectorTenantContext(seedResult);
                if (leakContext === undefined) {
                  return err(
                    newInvalidArgumentError(
                      'QA リセットのレスポンスからテナント情報を取得できませんでした',
                    ),
                  );
                }
                collector.setLeakTenantContext(leakContext);
                return ok(seedResult);
              })
              .mapErr((error) => {
                collector.recordRuleViolation(
                  newRuleViolationMessage(
                    `QA リセットのレスポンスを SeedManifest として検証できませんでした: ${error.message}`,
                  ),
                );
                return error;
              });
          }),
        ),

    apiRequest: (method, path, requestOptions) =>
      executeApiRequest(method, path, requestOptions, currentSession),

    newIdempotencyKey: newGeneratedIdempotencyKey,

    expectResponse: (rule) => {
      collector.expectResponse(rule);
    },

    newSession: (session) =>
      resolveCookieBaseUrl().asyncAndThen((targetBaseUrl) =>
        ResultAsync.fromPromise(
          args.browser.newContext({
            baseURL: targetBaseUrl,
            locale: 'ja-JP',
            timezoneId: 'Asia/Tokyo',
          }),
          newInternalError,
        ).andThen((childContext) => {
          childContexts.push(childContext);
          attachContextMonitoring(
            childContext,
            collector,
            trackRead,
            ensurePageSetup,
            options.roleSchema,
          );
          return disableHttpCache(childContext)
            .andThen(() =>
              ResultAsync.fromPromise(
                childContext.addCookies(newContextCookies(session, targetBaseUrl)),
                newInternalError,
              ),
            )
            .andThen(() => ResultAsync.fromPromise(childContext.newPage(), newInternalError))
            .andThen((childPage) =>
              ResultAsync.fromSafePromise(ensurePageSetup(childContext, childPage)).map(
                () => childPage,
              ),
            )
            .andThen((childPage) => {
              childPages.push(childPage);
              const syncClock =
                frozenNowIso === undefined
                  ? okAsync(undefined)
                  : ResultAsync.fromPromise(
                      childPage.clock.setFixedTime(frozenNowIso),
                      newInternalError,
                    );
              return syncClock.map(() => ({
                context: childContext,
                page: childPage,
                session,
                apiRequest: (
                  method: QaHttpMethod,
                  path: QaApiPath,
                  requestOptions?: QaApiRequestOptions,
                ) => executeApiRequest(method, path, requestOptions, session),
              }));
            });
        }),
      ),

    setNow: (iso) =>
      parseQaIsoDateTime(iso)
        .andThen((parsedIso) =>
          resolveCookieBaseUrl().map((baseUrl) => ({
            parsedIso,
            nowCookie: newQaNowCookie(parsedIso, baseUrl),
          })),
        )
        .asyncAndThen(({ parsedIso, nowCookie }) =>
          ResultAsync.fromPromise(
            Promise.all(
              [args.context, ...childContexts].map((context) => context.addCookies([nowCookie])),
            ),
            newInternalError,
          )
            .andThen(() =>
              ResultAsync.fromPromise(
                Promise.all(
                  [args.page, ...childPages].map((targetPage) =>
                    targetPage.clock.setFixedTime(parsedIso),
                  ),
                ),
                newInternalError,
              ),
            )
            .map(() => {
              frozenNowIso = parsedIso;
            }),
        ),
  };

  await use(qa).finally(async () => {
    await waitForPageSetups(pageSetups);
    await drainPendingReads(pendingReads);
    await closeChildContexts(childContexts, collector);
    await waitForPageSetups(pageSetups);
    await drainPendingReads(pendingReads);
  });

  const report = collector.report();

  if (testInfo !== undefined) {
    await testInfo.attach('keel-api-observations', {
      contentType: 'application/json',
      body: Buffer.from(JSON.stringify(report.observations), 'utf8'),
    });

    if (report.disqualified) {
      await testInfo.attach('keel-disqualified', {
        contentType: 'application/json',
        body: Buffer.from(JSON.stringify(report.disqualifications), 'utf8'),
      });
    }
  }

  expect(
    report.disqualifications,
    newErrorMessage(
      `QA ハーネスによる自動失格を検出しました:\n${formatDisqualifications(report.disqualifications)}`,
    ),
  ).toEqual([]);
};

export const newQaFixture = <
  TResponse extends KeelApiResponse = APIResponse,
  TPage extends KeelPage = Page,
  TContext extends KeelContext<TPage> = KeelContext<TPage>,
>({
  expect,
  options,
  envApiUrl,
  envWebUrl = undefined,
}: {
  readonly expect: KeelExpect;
  readonly options: KeelTestOptions;
  readonly envApiUrl: string | undefined;
  readonly envWebUrl?: string | undefined;
}): QaFixtureTuple<TResponse, TPage, TContext> => [
  async ({ browser, context, page, request, baseURL }, use, testInfo) => {
    await runQaFixture(
      { browser, context, page, request, baseURL },
      use,
      testInfo,
      expect,
      options,
      envApiUrl,
      envWebUrl,
    );
  },
  { auto: true },
];

export const createKeelTest: CreateKeelTest = (base, expect, options) =>
  base.extend<KeelTestFixtures<APIResponse, Page, BrowserContext>>({
    qa: newQaFixture<APIResponse, Page, BrowserContext>({
      expect,
      options,
      envApiUrl: process.env.KEEL_API_URL,
      envWebUrl: process.env.KEEL_WEB_URL,
    }),
  });

const resolveConfigBaseUrl = (
  baseUrl: QaBaseUrl | undefined,
  envWebUrl: string | undefined,
): QaBaseUrl => {
  if (baseUrl !== undefined) {
    return baseUrl;
  }
  if (envWebUrl !== undefined) {
    const parsed = QaBaseUrlSchema.safeParse(envWebUrl);
    if (parsed.success) {
      return parsed.data;
    }
  }
  return DEFAULT_QA_WEB_URL;
};

export const newKeelQaPlaywrightConfig = (
  options: KeelQaPlaywrightConfigOptions = {},
): KeelQaPlaywrightConfig => {
  const baseURL = resolveConfigBaseUrl(options.baseUrl, process.env.KEEL_WEB_URL);
  return {
    ...(options.testDir !== undefined ? { testDir: options.testDir } : {}),
    ...(options.outputDir !== undefined ? { outputDir: options.outputDir } : {}),
    ...(options.timeout !== undefined ? { timeout: options.timeout } : {}),
    ...(options.reporter !== undefined ? { reporter: options.reporter } : {}),
    ...(options.webServer !== undefined ? { webServer: options.webServer } : {}),
    workers: 1,
    retries: 0,
    forbidOnly: true,
    use: {
      baseURL,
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
  };
};
