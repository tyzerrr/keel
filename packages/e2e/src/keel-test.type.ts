import type {
  ErrorMessage,
  FailedPreconditionError,
  InternalError,
  InvalidArgumentError,
  UnavailableError,
} from '@keel/runtime';
import type {
  APIResponse,
  ConsoleMessage,
  PlaywrightTestArgs,
  PlaywrightTestOptions,
  PlaywrightWorkerArgs,
  PlaywrightWorkerOptions,
  Request,
  Response,
  TestType,
  WebError,
} from '@playwright/test';
import type { ResultAsync } from 'neverthrow';
import { z } from 'zod';
import type { RequestUrl, ServerErrorAllowance } from './error-collector.type.js';
import type { QaSession, QaSessionCookie, QaSessionHeaders } from './qa-session.type.js';

const INVALID_QA_SCENARIO = 'シナリオ名が不正です';
const INVALID_QA_API_PATH = 'API パスが不正です';
const INVALID_QA_API_PATH_PREFIX = 'API パスは / または http(s):// で始めてください';
const INVALID_QA_SEED_RESULT = 'QA リセットのレスポンス形式が不正です';

export const QaScenarioSchema = z
  .string({ invalid_type_error: INVALID_QA_SCENARIO })
  .min(1, INVALID_QA_SCENARIO)
  .brand<'QaScenario'>();

export type QaScenario = z.infer<typeof QaScenarioSchema>;

export const QaApiPathSchema = z
  .string({ invalid_type_error: INVALID_QA_API_PATH })
  .min(1, INVALID_QA_API_PATH)
  .refine(
    (value) => (value.startsWith('/') && !value.startsWith('//')) || /^https?:\/\//i.test(value),
    INVALID_QA_API_PATH_PREFIX,
  )
  .brand<'QaApiPath'>();

export type QaApiPath = z.infer<typeof QaApiPathSchema>;

export type QaHttpMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

export const QaSeedResultSchema = z
  .record(z.string(), z.unknown(), { invalid_type_error: INVALID_QA_SEED_RESULT })
  .readonly();

export type QaSeedResult = z.infer<typeof QaSeedResultSchema>;

export type QaApiRequestOptions = {
  readonly session?: QaSession;
  readonly data?: unknown;
};

export type QaLoginError = InvalidArgumentError | InternalError;

export type QaResetError = InvalidArgumentError | FailedPreconditionError | UnavailableError;

export type QaApiRequestError = InvalidArgumentError | UnavailableError;

export type KeelConsoleMessage = Pick<ConsoleMessage, 'type' | 'text'>;

export type KeelPageRequest = Pick<Request, 'method'>;

export type KeelPageResponse = Pick<Response, 'status' | 'url'> & {
  readonly request: () => KeelPageRequest;
};

export type KeelWebError = Pick<WebError, 'error'>;

export type KeelContext = {
  readonly on: ((event: 'console', listener: (message: KeelConsoleMessage) => void) => unknown) &
    ((event: 'weberror', listener: (webError: KeelWebError) => void) => unknown) &
    ((event: 'response', listener: (response: KeelPageResponse) => void) => unknown);
  readonly addCookies: (cookies: readonly QaSessionCookie[]) => Promise<void>;
};

export type KeelApiResponse = Pick<APIResponse, 'ok' | 'status' | 'text' | 'json'>;

export type KeelRequestPostOptions = {
  readonly data?: unknown;
};

export type KeelRequestFetchOptions = {
  readonly method?: QaHttpMethod;
  readonly data?: unknown;
  readonly headers?: QaSessionHeaders;
};

export type KeelRequest<TResponse extends KeelApiResponse = APIResponse> = {
  readonly post: (url: RequestUrl, options?: KeelRequestPostOptions) => Promise<TResponse>;
  readonly fetch: (url: RequestUrl, options?: KeelRequestFetchOptions) => Promise<TResponse>;
};

export type KeelFixtureArgs<TResponse extends KeelApiResponse = APIResponse> = {
  readonly context: KeelContext;
  readonly request: KeelRequest<TResponse>;
  readonly baseURL?: unknown;
};

export type KeelExpectMatcher = {
  readonly toEqual: (expected: unknown) => void;
  readonly toBeLessThanOrEqual: (expected: ServerErrorAllowance) => void;
};

export type KeelExpect = (actual: unknown, message?: ErrorMessage) => KeelExpectMatcher;

export type QaHelper<TResponse extends KeelApiResponse = APIResponse> = {
  readonly loginAs: (session: QaSession) => ResultAsync<void, QaLoginError>;
  readonly resetAndSeed: (scenario?: QaScenario) => ResultAsync<QaSeedResult, QaResetError>;
  readonly apiRequest: (
    method: QaHttpMethod,
    path: QaApiPath,
    options?: QaApiRequestOptions,
  ) => ResultAsync<TResponse, QaApiRequestError>;
  readonly allowServerErrors: (count?: ServerErrorAllowance) => void;
};

export type KeelTestFixtures<TResponse extends KeelApiResponse = APIResponse> = {
  readonly qa: QaHelper<TResponse>;
};

export type PlaywrightBaseTest = TestType<
  PlaywrightTestArgs & PlaywrightTestOptions,
  PlaywrightWorkerArgs & PlaywrightWorkerOptions
>;

export type PlaywrightKeelTest = TestType<
  PlaywrightTestArgs & PlaywrightTestOptions & KeelTestFixtures,
  PlaywrightWorkerArgs & PlaywrightWorkerOptions
>;

export type KeelTestOptions = {
  readonly apiBaseUrl?: unknown;
};

export type QaAutoFixtureOption = {
  readonly auto: true;
};

export type QaFixtureFunction<TResponse extends KeelApiResponse = APIResponse> = (
  args: KeelFixtureArgs<TResponse>,
  use: (fixture: QaHelper<TResponse>) => Promise<void>,
) => Promise<void>;

export type QaFixtureTuple<TResponse extends KeelApiResponse = APIResponse> = [
  QaFixtureFunction<TResponse>,
  QaAutoFixtureOption,
];

export type CreateKeelTest = (
  base: PlaywrightBaseTest,
  expect: KeelExpect,
  options?: KeelTestOptions,
) => PlaywrightKeelTest;
