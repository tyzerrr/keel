import {
  CanaryTokenSchema,
  type ErrorMessage,
  type FailedPreconditionError,
  type IDEMPOTENCY_KEY_HEADER,
  type IdempotencyKey,
  type InternalError,
  type InvalidArgumentError,
  SeedEntityCountsSchema,
  SeedEntityRefSchema,
  type SeedEpoch,
  SeedEpochSchema,
  SeedScenarioNameSchema,
  TenantIdSchema,
  type UnavailableError,
  UserIdSchema,
} from '@keel/runtime';
import type { QA_NOW_HEADER } from '@keel/runtime/qa-protocol';
import type {
  APIResponse,
  BrowserContext,
  Clock,
  ConsoleMessage,
  Page,
  PlaywrightTestArgs,
  PlaywrightTestConfig,
  PlaywrightTestOptions,
  PlaywrightWorkerArgs,
  PlaywrightWorkerOptions,
  Request,
  Response,
  Route,
  TestInfo,
  TestType,
  WebError,
} from '@playwright/test';
import type { ResultAsync } from 'neverthrow';
import { z } from 'zod';
import type {
  ExpectedHttpMethod,
  ExpectedResponseRule,
  ExpectedResponseRuleInput,
  RequestUrl,
} from './error-collector.type.ts';
import type {
  QaBaseUrl,
  QaCookie,
  QaIsoDateTime,
  QaSession,
  QaSessionHeaders,
} from './qa-session.type.ts';

const INVALID_QA_SCENARIO = 'シナリオ名が不正です';
const INVALID_QA_API_PATH = 'API パスが不正です';
const INVALID_QA_API_PATH_PREFIX = 'API パスは / または http(s):// で始めてください';
const INVALID_RESPONSE_BODY_BUFFER_SIZE = '応答本文の保持サイズは 1 以上の整数で指定してください';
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

type QaIsoDateTimeLiteral = `${number}-${number}-${number}T${string}`;

export type QaClockInput = QaIsoDateTime | SeedEpoch | QaIsoDateTimeLiteral;

export type QaHttpMethod = ExpectedHttpMethod;

const QaSeedTenantSchema = z
  .object(
    {
      tenantId: TenantIdSchema,
      canary: CanaryTokenSchema,
      users: z.record(UserIdSchema).readonly(),
    },
    { required_error: INVALID_QA_SEED_RESULT, invalid_type_error: INVALID_QA_SEED_RESULT },
  )
  .strict()
  .readonly();

const QaSeedTenantEntitiesSchema = z
  .record(z.string(), z.record(z.string(), SeedEntityRefSchema).readonly())
  .readonly();

const QaSeedTenantCountsSchema = z.record(z.string(), SeedEntityCountsSchema).readonly();

export const QaSeedResultSchema = z
  .object(
    {
      schemaVersion: z.literal(1, {
        required_error: INVALID_QA_SEED_RESULT,
        invalid_type_error: INVALID_QA_SEED_RESULT,
      }),
      scenario: SeedScenarioNameSchema,
      epoch: SeedEpochSchema,
      tenants: z
        .object(
          { 'tenant-a': QaSeedTenantSchema, 'tenant-b': QaSeedTenantSchema },
          { required_error: INVALID_QA_SEED_RESULT, invalid_type_error: INVALID_QA_SEED_RESULT },
        )
        .strict()
        .readonly(),
      entities: z
        .object(
          { 'tenant-a': QaSeedTenantEntitiesSchema, 'tenant-b': QaSeedTenantEntitiesSchema },
          { required_error: INVALID_QA_SEED_RESULT, invalid_type_error: INVALID_QA_SEED_RESULT },
        )
        .strict()
        .readonly(),
      counts: z
        .object(
          { 'tenant-a': QaSeedTenantCountsSchema, 'tenant-b': QaSeedTenantCountsSchema },
          { required_error: INVALID_QA_SEED_RESULT, invalid_type_error: INVALID_QA_SEED_RESULT },
        )
        .strict()
        .readonly(),
    },
    { invalid_type_error: INVALID_QA_SEED_RESULT },
  )
  .strict()
  .readonly();

export type QaSeedResult = z.infer<typeof QaSeedResultSchema>;

type QaIdempotencyHeaders = { readonly [IDEMPOTENCY_KEY_HEADER]: IdempotencyKey };

type QaNowHeaders = { readonly [QA_NOW_HEADER]: QaIsoDateTime };

type QaOptionalRequestHeaders = {
  readonly [IDEMPOTENCY_KEY_HEADER]?: IdempotencyKey;
  readonly [QA_NOW_HEADER]?: QaIsoDateTime;
};

export type QaRequestHeaders = QaOptionalRequestHeaders &
  (QaSessionHeaders | QaIdempotencyHeaders | QaNowHeaders);

export type QaApiRequestOptions = {
  readonly session?: QaSession | null;
  readonly data?: unknown;
  readonly idempotencyKey?: IdempotencyKey | null;
};

export type QaLoginError = InvalidArgumentError | InternalError;

export type QaResetError = InvalidArgumentError | FailedPreconditionError | UnavailableError;

export type QaApiRequestError = InvalidArgumentError | UnavailableError;

export type QaSetNowError = InvalidArgumentError | InternalError;

export type KeelConsoleMessage = Pick<ConsoleMessage, 'type' | 'text' | 'location'>;

export type KeelPageRequest = Pick<Request, 'method' | 'allHeaders'>;

export type KeelPageResponse = Pick<Response, 'status' | 'url' | 'text'> & {
  readonly request: () => KeelPageRequest;
};

export type KeelWebError = Pick<WebError, 'error'>;

export type KeelClock = Pick<Clock, 'setFixedTime'>;

export type KeelPage = {
  readonly clock: KeelClock;
};

export const ResponseBodyBufferSizeSchema = z
  .number({ invalid_type_error: INVALID_RESPONSE_BODY_BUFFER_SIZE })
  .int(INVALID_RESPONSE_BODY_BUFFER_SIZE)
  .positive(INVALID_RESPONSE_BODY_BUFFER_SIZE)
  .brand<'ResponseBodyBufferSize'>();

export type ResponseBodyBufferSize = z.infer<typeof ResponseBodyBufferSizeSchema>;

export type KeelResponseBodyRetention = {
  readonly maxTotalBufferSize: ResponseBodyBufferSize;
  readonly maxResourceBufferSize: ResponseBodyBufferSize;
};

export type KeelCdpSession = {
  readonly send: (
    method: 'Network.configureDurableMessages',
    params: KeelResponseBodyRetention,
  ) => Promise<unknown>;
};

export type KeelContext<TPage extends KeelPage = Page> = {
  readonly on: ((event: 'console', listener: (message: KeelConsoleMessage) => void) => unknown) &
    ((event: 'weberror', listener: (webError: KeelWebError) => void) => unknown) &
    ((event: 'response', listener: (response: KeelPageResponse) => void) => unknown) &
    ((event: 'page', listener: (page: TPage) => void) => unknown);
  readonly addCookies: (cookies: readonly QaCookie[]) => Promise<void>;
  readonly route: (
    url: RegExp,
    handler: (route: Pick<Route, 'fallback'>) => Promise<void>,
  ) => Promise<unknown>;
  readonly newPage: () => Promise<TPage>;
  readonly newCDPSession: (page: TPage) => Promise<KeelCdpSession>;
  readonly close: () => Promise<void>;
};

export type KeelNewContextOptions = {
  readonly baseURL?: QaBaseUrl;
  readonly locale?: 'ja-JP';
  readonly timezoneId?: 'Asia/Tokyo';
};

export type KeelBrowser<
  TPage extends KeelPage = Page,
  TContext extends KeelContext<TPage> = KeelContext<TPage>,
> = {
  readonly newContext: (options?: KeelNewContextOptions) => Promise<TContext>;
};

export type KeelApiResponse = Pick<APIResponse, 'ok' | 'status' | 'text' | 'json'>;

export type KeelRequestPostOptions = {
  readonly data?: unknown;
};

export type KeelRequestFetchOptions = {
  readonly method?: QaHttpMethod;
  readonly data?: unknown;
  readonly headers?: QaRequestHeaders;
};

export type KeelRequest<TResponse extends KeelApiResponse = APIResponse> = {
  readonly post: (url: RequestUrl, options?: KeelRequestPostOptions) => Promise<TResponse>;
  readonly fetch: (url: RequestUrl, options?: KeelRequestFetchOptions) => Promise<TResponse>;
};

export type KeelTestInfo = Pick<TestInfo, 'attach'>;

export type KeelFixtureArgs<
  TResponse extends KeelApiResponse = APIResponse,
  TPage extends KeelPage = Page,
  TContext extends KeelContext<TPage> = KeelContext<TPage>,
> = {
  readonly browser: KeelBrowser<TPage, TContext>;
  readonly context: TContext;
  readonly page: TPage;
  readonly request: KeelRequest<TResponse>;
  readonly baseURL?: unknown;
};

export type KeelExpectMatcher = {
  readonly toEqual: (expected: unknown) => void;
};

export type KeelExpect = (actual: unknown, message?: ErrorMessage) => KeelExpectMatcher;

export type QaChildSession<
  TResponse extends KeelApiResponse = APIResponse,
  TPage extends KeelPage = Page,
  TContext extends KeelContext<TPage> = KeelContext<TPage>,
> = {
  readonly context: TContext;
  readonly page: TPage;
  readonly session: QaSession;
  readonly apiRequest: (
    method: QaHttpMethod,
    path: QaApiPath,
    options?: QaApiRequestOptions,
  ) => ResultAsync<TResponse, QaApiRequestError>;
};

export type QaHelper<
  TResponse extends KeelApiResponse = APIResponse,
  TPage extends KeelPage = Page,
  TContext extends KeelContext<TPage> = KeelContext<TPage>,
> = {
  readonly loginAs: (session: QaSession) => ResultAsync<void, QaLoginError>;
  readonly resetAndSeed: (scenario?: QaScenario) => ResultAsync<QaSeedResult, QaResetError>;
  readonly apiRequest: (
    method: QaHttpMethod,
    path: QaApiPath,
    options?: QaApiRequestOptions,
  ) => ResultAsync<TResponse, QaApiRequestError>;
  readonly newIdempotencyKey: () => IdempotencyKey;
  readonly expectResponse: (rule: ExpectedResponseRuleInput | ExpectedResponseRule) => void;
  readonly newSession: (
    session: QaSession,
  ) => ResultAsync<QaChildSession<TResponse, TPage, TContext>, QaLoginError>;
  readonly setNow: (iso: QaClockInput) => ResultAsync<void, QaSetNowError>;
};

export type KeelTestFixtures<
  TResponse extends KeelApiResponse = APIResponse,
  TPage extends KeelPage = Page,
  TContext extends KeelContext<TPage> = KeelContext<TPage>,
> = {
  readonly qa: QaHelper<TResponse, TPage, TContext>;
};

export type PlaywrightBaseTest = TestType<
  PlaywrightTestArgs & PlaywrightTestOptions,
  PlaywrightWorkerArgs & PlaywrightWorkerOptions
>;

export type PlaywrightKeelTest = TestType<
  PlaywrightTestArgs & PlaywrightTestOptions & KeelTestFixtures<APIResponse, Page, BrowserContext>,
  PlaywrightWorkerArgs & PlaywrightWorkerOptions
>;

export type KeelTestOptions<TRole extends string = string> = {
  readonly roleSchema: z.ZodType<TRole, z.ZodTypeDef, unknown>;
  readonly apiBaseUrl?: QaBaseUrl | undefined;
};

export type QaAutoFixtureOption = {
  readonly auto: true;
};

export type QaFixtureFunction<
  TResponse extends KeelApiResponse = APIResponse,
  TPage extends KeelPage = Page,
  TContext extends KeelContext<TPage> = KeelContext<TPage>,
> = (
  args: KeelFixtureArgs<TResponse, TPage, TContext>,
  use: (fixture: QaHelper<TResponse, TPage, TContext>) => Promise<void>,
  testInfo?: KeelTestInfo,
) => Promise<void>;

export type QaFixtureTuple<
  TResponse extends KeelApiResponse = APIResponse,
  TPage extends KeelPage = Page,
  TContext extends KeelContext<TPage> = KeelContext<TPage>,
> = [QaFixtureFunction<TResponse, TPage, TContext>, QaAutoFixtureOption];

export type CreateKeelTest = (
  base: PlaywrightBaseTest,
  expect: KeelExpect,
  options: KeelTestOptions,
) => PlaywrightKeelTest;

export type KeelQaPlaywrightConfigOptions = {
  readonly baseUrl?: QaBaseUrl;
  readonly testDir?: PlaywrightTestConfig['testDir'];
  readonly outputDir?: PlaywrightTestConfig['outputDir'];
  readonly timeout?: PlaywrightTestConfig['timeout'];
  readonly reporter?: PlaywrightTestConfig['reporter'];
  readonly webServer?: PlaywrightTestConfig['webServer'];
};

export type KeelQaPlaywrightConfig = PlaywrightTestConfig & {
  readonly workers: 1;
  readonly retries: 0;
  readonly forbidOnly: true;
  readonly use: {
    readonly baseURL: QaBaseUrl;
    readonly locale: 'ja-JP';
    readonly timezoneId: 'Asia/Tokyo';
    readonly trace: 'retain-on-failure';
    readonly screenshot: 'only-on-failure';
  };
  readonly projects: readonly [
    {
      readonly name: 'chromium';
      readonly use: {
        readonly browserName: 'chromium';
      };
    },
  ];
};
