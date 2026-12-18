import {
  ErrorMessageSchema,
  newFailedPreconditionError,
  newInternalError,
  newInvalidArgumentError,
  newUnavailableError,
  validate,
  type InvalidArgumentError,
} from '@keel/runtime';
import type { APIResponse } from '@playwright/test';
import { ResultAsync, errAsync, ok, okAsync, type Result } from 'neverthrow';
import {
  createErrorCollector,
  newConsoleErrorMessage,
  parseObservedResponse,
} from './error-collector.js';
import { RequestUrlSchema, type RequestUrl } from './error-collector.type.js';
import {
  QaApiPathSchema,
  QaScenarioSchema,
  QaSeedResultSchema,
  type CreateKeelTest,
  type KeelApiResponse,
  type KeelExpect,
  type KeelFixtureArgs,
  type KeelTestBase,
  type QaApiPath,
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
import { QaBaseUrlSchema, type QaBaseUrl, type QaSession } from './qa-session.type.js';

export const DEFAULT_QA_API_URL: QaBaseUrl = QaBaseUrlSchema.parse('http://127.0.0.1:3001');

export const DEFAULT_QA_SCENARIO: QaScenario = QaScenarioSchema.parse('default');

export const parseQaScenario = (value: unknown): Result<QaScenario, InvalidArgumentError> =>
  validate(QaScenarioSchema, value);

export const parseQaApiPath = (value: unknown): Result<QaApiPath, InvalidArgumentError> =>
  validate(QaApiPathSchema, value);

const resolveApiBaseUrl = (): Result<QaBaseUrl, InvalidArgumentError> =>
  process.env.KEEL_API_URL !== undefined
    ? parseQaBaseUrl(process.env.KEEL_API_URL)
    : ok(DEFAULT_QA_API_URL);

const resolveTargetBaseUrl = (baseURL: unknown): Result<QaBaseUrl, InvalidArgumentError> =>
  baseURL !== undefined ? parseQaBaseUrl(baseURL) : ok(DEFAULT_QA_BASE_URL);

const buildApiUrl = (path: QaApiPath): Result<RequestUrl, InvalidArgumentError> =>
  /^https?:\/\//i.test(path)
    ? ok(RequestUrlSchema.parse(path))
    : resolveApiBaseUrl().map((apiBaseUrl) =>
        RequestUrlSchema.parse(`${apiBaseUrl.replace(/\/+$/, '')}${path}`),
      );

const runQaFixture = async <TResponse extends KeelApiResponse>(
  args: KeelFixtureArgs<TResponse>,
  use: (qa: QaHelper<TResponse>) => Promise<void>,
  expect: KeelExpect,
): Promise<void> => {
  const collector = createErrorCollector();

  args.page.on('console', (message) => {
    if (message.type() === 'error') {
      collector.recordConsoleError(newConsoleErrorMessage(message.text()));
    }
  });

  args.page.on('pageerror', (error) => {
    collector.recordPageError(error);
  });

  args.page.on('response', (response) => {
    parseObservedResponse({
      status: response.status(),
      method: response.request().method(),
      url: response.url(),
    }).map((observed) => {
      collector.recordResponse(observed);
    });
  });

  let currentSession: QaSession = DEFAULT_QA_SESSION;

  const qa: QaHelper<TResponse> = {
    loginAs: (session) =>
      resolveTargetBaseUrl(args.baseURL).asyncAndThen((baseUrl) =>
        ResultAsync.fromPromise(
          args.context.addCookies(newQaSessionCookies(session, baseUrl)),
          newInternalError,
        ).map(() => {
          currentSession = session;
        }),
      ),

    resetAndSeed: (scenario = DEFAULT_QA_SCENARIO) =>
      resolveApiBaseUrl().asyncAndThen((apiBaseUrl) => {
        const resetUrl = RequestUrlSchema.parse(`${apiBaseUrl.replace(/\/+$/, '')}/__qa/reset`);
        return ResultAsync.fromPromise(
          args.request.post(resetUrl, { data: { scenario } }),
          () => newUnavailableError('QA リセット API への接続に失敗しました'),
        ).andThen((response) => {
          if (!response.ok()) {
            return ResultAsync.fromPromise(response.text(), () => '')
              .orElse(() => okAsync(''))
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
        });
      }),

    apiRequest: (method, path, options) => {
      const session = options?.session ?? currentSession;
      return buildApiUrl(path).asyncAndThen((url) =>
        ResultAsync.fromPromise(
          args.request.fetch(url, {
            method,
            data: options?.data,
            headers: newQaSessionHeaders(session),
          }),
          () => newUnavailableError('QA API へのリクエストに失敗しました'),
        ),
      );
    },

    allowServerErrors: (count) => {
      collector.allowServerErrors(count);
    },
  };

  await use(qa);

  const report = collector.report();

  expect(
    report.pageErrors,
    ErrorMessageSchema.parse(
      `未処理のページエラーを検出しました:\n${report.pageErrors.join('\n')}`,
    ),
  ).toEqual([]);

  expect(
    report.consoleErrors,
    ErrorMessageSchema.parse(
      `コンソールエラーを検出しました:\n${report.consoleErrors.join('\n')}`,
    ),
  ).toEqual([]);

  expect(
    report.serverErrors.length,
    ErrorMessageSchema.parse(
      `予期しない 5xx API レスポンスを検出しました:\n${report.serverErrors.join('\n')}`,
    ),
  ).toBeLessThanOrEqual(report.allowedServerErrorCount);
};

export const createKeelTest: CreateKeelTest = <
  TExtended,
  TResponse extends KeelApiResponse = APIResponse,
>(
  base: KeelTestBase<TExtended, TResponse>,
  expect: KeelExpect,
): TExtended =>
  base.extend({
    qa: async (args, use) => {
      await runQaFixture(args, use, expect);
    },
  });
