import {
  ErrorMessageSchema,
  newFailedPreconditionError,
  newInternalError,
  newInvalidArgumentError,
  newUnavailableError,
  validate,
  type ErrorMessage,
  type InvalidArgumentError,
} from '@keel/runtime';
import type { APIResponse } from '@playwright/test';
import { ResultAsync, err, errAsync, ok, okAsync, type Result } from 'neverthrow';
import {
  createErrorCollector,
  newConsoleErrorMessage,
  parseObservedResponse,
} from './error-collector.js';
import {
  MAX_TOTAL_SERVER_ERROR_ALLOWANCE,
  RequestUrlSchema,
  type ErrorCollector,
  type RequestUrl,
} from './error-collector.type.js';
import {
  QaApiPathSchema,
  QaScenarioSchema,
  QaSeedResultSchema,
  type CreateKeelTest,
  type KeelApiResponse,
  type KeelExpect,
  type KeelFixtureArgs,
  type KeelTestFixtures,
  type KeelTestOptions,
  type QaApiPath,
  type QaFixtureTuple,
  type QaHelper,
  type QaScenario,
} from './keel-test.type.js';
import {
  DEFAULT_QA_BASE_URL,
  DEFAULT_QA_SESSION,
  newQaSessionCookies,
  newQaSessionHeaders,
  parseQaBaseUrl,
} from './qa-session.js';
import {
  QaBaseUrlSchema,
  type QaBaseUrl,
  type QaSession,
  type QaSessionCookie,
} from './qa-session.type.js';

export const DEFAULT_QA_API_URL: QaBaseUrl = QaBaseUrlSchema.parse('http://127.0.0.1:3001');

export const DEFAULT_QA_SCENARIO: QaScenario = QaScenarioSchema.parse('default');

export const parseQaScenario = (value: unknown): Result<QaScenario, InvalidArgumentError> =>
  validate(QaScenarioSchema, value);

export const parseQaApiPath = (value: unknown): Result<QaApiPath, InvalidArgumentError> =>
  validate(QaApiPathSchema, value);

const resolveApiBaseUrl = (
  options: KeelTestOptions,
  envApiUrl: string | undefined,
): Result<QaBaseUrl, InvalidArgumentError> => {
  if (options.apiBaseUrl !== undefined) {
    return ok(options.apiBaseUrl);
  }
  return envApiUrl !== undefined ? parseQaBaseUrl(envApiUrl) : ok(DEFAULT_QA_API_URL);
};

const resolveTargetBaseUrl = (baseURL: unknown): Result<QaBaseUrl, InvalidArgumentError> =>
  baseURL !== undefined ? parseQaBaseUrl(baseURL) : ok(DEFAULT_QA_BASE_URL);

const buildApiUrl = (
  path: QaApiPath,
  options: KeelTestOptions,
  envApiUrl: string | undefined,
): Result<RequestUrl, InvalidArgumentError> =>
  /^https?:\/\//i.test(path)
    ? validate(RequestUrlSchema, path)
    : resolveApiBaseUrl(options, envApiUrl).andThen((apiBaseUrl) =>
        validate(RequestUrlSchema, `${apiBaseUrl.replace(/\/+$/, '')}${path}`),
      );

const recordRawResponse = (
  collector: ErrorCollector,
  status: number,
  method: string,
  url: string,
): void => {
  parseObservedResponse({ status, method, url }).match(
    (observed) => {
      collector.recordResponse(observed);
    },
    () => {
      if (status >= 500) {
        collector.recordConsoleError(
          newConsoleErrorMessage(
            `解析できない 5xx レスポンスを検出しました: ${String(status)} ${method} ${url}`,
          ),
        );
      }
    },
  );
};

const newLoginCookies = (
  session: QaSession,
  targetBaseUrl: QaBaseUrl,
  apiBaseUrl: QaBaseUrl,
): Result<readonly QaSessionCookie[], InvalidArgumentError> =>
  new URL(targetBaseUrl).hostname === new URL(apiBaseUrl).hostname
    ? ok(newQaSessionCookies(session, targetBaseUrl))
    : err(newInvalidArgumentError('baseURL と API のベース URL は同一ホストにしてください'));

const newErrorMessage = (message: string): ErrorMessage => ErrorMessageSchema.parse(message);

const runQaFixture = async <TResponse extends KeelApiResponse>(
  args: KeelFixtureArgs<TResponse>,
  use: (qa: QaHelper<TResponse>) => Promise<void>,
  expect: KeelExpect,
  options: KeelTestOptions,
  envApiUrl: string | undefined,
): Promise<void> => {
  const collector = createErrorCollector();

  args.context.on('console', (message) => {
    if (message.type() === 'error') {
      collector.recordConsoleError(newConsoleErrorMessage(message.text()));
    }
  });

  args.context.on('weberror', (webError) => {
    collector.recordPageError(webError.error());
  });

  args.context.on('response', (response) => {
    recordRawResponse(collector, response.status(), response.request().method(), response.url());
  });

  let currentSession: QaSession = DEFAULT_QA_SESSION;

  const qa: QaHelper<TResponse> = {
    loginAs: (session) =>
      resolveTargetBaseUrl(args.baseURL)
        .andThen((targetBaseUrl) =>
          resolveApiBaseUrl(options, envApiUrl).andThen((apiBaseUrl) =>
            newLoginCookies(session, targetBaseUrl, apiBaseUrl),
          ),
        )
        .asyncAndThen((cookies) =>
          ResultAsync.fromPromise(args.context.addCookies(cookies), newInternalError).map(() => {
            currentSession = session;
          }),
        ),

    resetAndSeed: (scenario = DEFAULT_QA_SCENARIO) =>
      resolveApiBaseUrl(options, envApiUrl)
        .andThen((apiBaseUrl) =>
          validate(RequestUrlSchema, `${apiBaseUrl.replace(/\/+$/, '')}/__qa/reset`),
        )
        .asyncAndThen((resetUrl) =>
          ResultAsync.fromPromise(args.request.post(resetUrl, { data: { scenario } }), () =>
            newUnavailableError('QA リセット API への接続に失敗しました'),
          ).andThen((response) => {
            if (!response.ok()) {
              return ResultAsync.fromPromise(response.text(), () => '')
                .orElse((fallbackText) => okAsync(fallbackText))
                .andThen((bodyText) =>
                  errAsync(
                    newFailedPreconditionError(
                      `QA リセットに失敗しました (${response.status()}): ${bodyText}`,
                    ),
                  ),
                );
            }
            return ResultAsync.fromPromise(response.json(), () =>
              newInvalidArgumentError('QA リセットのレスポンス JSON の解析に失敗しました'),
            ).andThen((body) => validate(QaSeedResultSchema, body));
          }),
        ),

    apiRequest: (method, path, requestOptions) => {
      const session = requestOptions?.session ?? currentSession;
      return buildApiUrl(path, options, envApiUrl).asyncAndThen((url) =>
        ResultAsync.fromPromise(
          args.request.fetch(url, {
            method,
            data: requestOptions?.data,
            headers: newQaSessionHeaders(session),
          }),
          () => newUnavailableError('QA API へのリクエストに失敗しました'),
        ).map((response) => {
          recordRawResponse(collector, response.status(), method, url);
          return response;
        }),
      );
    },

    allowServerErrors: (rule) => {
      collector.allowServerErrors(rule);
    },
  };

  await use(qa);

  const report = collector.report();

  expect(
    report.pageErrors,
    newErrorMessage(`未処理のページエラーを検出しました:\n${report.pageErrors.join('\n')}`),
  ).toEqual([]);

  expect(
    report.consoleErrors,
    newErrorMessage(`コンソールエラーを検出しました:\n${report.consoleErrors.join('\n')}`),
  ).toEqual([]);

  expect(
    report.serverErrors,
    newErrorMessage(
      `予期しない 5xx API レスポンスを検出しました:\n${report.serverErrors.join('\n')}`,
    ),
  ).toEqual([]);

  expect(
    report.allowanceOverflow,
    newErrorMessage(
      `5xx の許可件数の合計が上限 ${MAX_TOTAL_SERVER_ERROR_ALLOWANCE} 件を超えています`,
    ),
  ).toEqual(false);
};

export const newQaFixture = <TResponse extends KeelApiResponse = APIResponse>(
  expect: KeelExpect,
  options: KeelTestOptions,
  envApiUrl: string | undefined,
): QaFixtureTuple<TResponse> => [
  async ({ context, request, baseURL }, use) => {
    await runQaFixture({ context, request, baseURL }, use, expect, options, envApiUrl);
  },
  { auto: true },
];

export const createKeelTest: CreateKeelTest = (base, expect, options = {}) =>
  base.extend<KeelTestFixtures>({
    qa: newQaFixture(expect, options, process.env.KEEL_API_URL),
  });
