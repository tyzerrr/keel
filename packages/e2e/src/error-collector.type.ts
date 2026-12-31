import { HTTP_ERROR_MAPPING, type HttpErrorStatus, TenantIdSchema } from '@keel/runtime';
import { z } from 'zod';
import { type LeakDetectorContext, LeakFindingKindSchema } from './leak-detector.type.ts';
import { QaRoleSchema } from './qa-session.type.ts';

const INVALID_HTTP_STATUS = 'HTTP ステータスコードは100以上999以下の整数で指定してください';
const INVALID_REQUEST_METHOD = 'HTTP メソッドが不正です';
const INVALID_REQUEST_URL = 'リクエスト URL が不正です';
const INVALID_QA_HTTP_METHOD =
  'HTTP メソッドは GET/POST/PATCH/PUT/DELETE のいずれかで指定してください';
const INVALID_EXPECTABLE_STATUS =
  '期待レスポンスのステータスは 400/401/403/404/409 のいずれかで指定してください';
const INVALID_EXPECTABLE_ERROR_CODE =
  '期待レスポンスのエラーコードは 4xx 系コードのいずれかで指定してください';
const INVALID_EXPECTABLE_STATUS_CODE_PAIR =
  '期待レスポンスの status と code の組み合わせが runtime のエラー定義と一致していません';
const INVALID_OPENAPI_PATH_TEMPLATE =
  'ルートテンプレートは /api または /api/... 形式で指定してください（クエリ・末尾スラッシュ・空セグメントは不可）';
const INVALID_POSITIVE_INT = '件数は 1 以上の安全な整数で指定してください';
const INVALID_EXPECTED_COUNT =
  'count は { exactly: 1以上の整数 } または { atLeast: 1 } で指定してください';

export const ConsoleErrorMessageSchema = z.string().brand<'ConsoleErrorMessage'>();

export type ConsoleErrorMessage = z.infer<typeof ConsoleErrorMessageSchema>;

export const PageErrorMessageSchema = z.string().brand<'PageErrorMessage'>();

export type PageErrorMessage = z.infer<typeof PageErrorMessageSchema>;

export const ServerErrorMessageSchema = z.string().brand<'ServerErrorMessage'>();

export type ServerErrorMessage = z.infer<typeof ServerErrorMessageSchema>;

export const RuleViolationMessageSchema = z.string().min(1).brand<'RuleViolationMessage'>();

export type RuleViolationMessage = z.infer<typeof RuleViolationMessageSchema>;

export const HttpStatusCodeSchema = z
  .number({ invalid_type_error: INVALID_HTTP_STATUS })
  .int(INVALID_HTTP_STATUS)
  .min(100, INVALID_HTTP_STATUS)
  .max(999, INVALID_HTTP_STATUS)
  .brand<'HttpStatusCode'>();

export type HttpStatusCode = z.infer<typeof HttpStatusCodeSchema>;

export const RequestMethodSchema = z
  .string({ invalid_type_error: INVALID_REQUEST_METHOD })
  .min(1, INVALID_REQUEST_METHOD)
  .brand<'RequestMethod'>();

export type RequestMethod = z.infer<typeof RequestMethodSchema>;

export const RequestUrlSchema = z
  .string({ invalid_type_error: INVALID_REQUEST_URL })
  .min(1, INVALID_REQUEST_URL)
  .brand<'RequestUrl'>();

export type RequestUrl = z.infer<typeof RequestUrlSchema>;

export const QaRequestViaSchema = z.enum(['page', 'apiRequest']);

export type QaRequestVia = z.infer<typeof QaRequestViaSchema>;

export const QaObservationActorSchema = z
  .object({
    tenant: TenantIdSchema,
    role: QaRoleSchema,
  })
  .strict()
  .readonly();

export type QaObservationActor = z.infer<typeof QaObservationActorSchema>;

export const ObservedResponseSchema = z
  .object({
    status: HttpStatusCodeSchema,
    method: RequestMethodSchema,
    url: RequestUrlSchema,
    bodyText: z.string().default(''),
    via: QaRequestViaSchema.default('page'),
    actor: QaObservationActorSchema.nullable().default(null),
  })
  .strict()
  .readonly();

export type ObservedResponse = z.infer<typeof ObservedResponseSchema>;

export const ExpectedHttpMethodSchema = z.enum(['GET', 'POST', 'PATCH', 'PUT', 'DELETE'], {
  message: INVALID_QA_HTTP_METHOD,
});

export type ExpectedHttpMethod = z.infer<typeof ExpectedHttpMethodSchema>;

type RuntimeHttpErrorEntry = (typeof HTTP_ERROR_MAPPING)[keyof typeof HTTP_ERROR_MAPPING];

type ClientHttpErrorEntry = RuntimeHttpErrorEntry extends infer Entry
  ? Entry extends { readonly status: infer Status }
    ? Status extends HttpErrorStatus
      ? `${Status}` extends `4${string}`
        ? Entry
        : never
      : never
    : never
  : never;

type ServerHttpErrorEntry = RuntimeHttpErrorEntry extends infer Entry
  ? Entry extends { readonly status: infer Status }
    ? Status extends HttpErrorStatus
      ? `${Status}` extends `5${string}`
        ? Entry
        : never
      : never
    : never
  : never;

type ExpectedErrorPair = ClientHttpErrorEntry extends infer Entry
  ? Entry extends { readonly status: infer Status; readonly code: infer Code }
    ? { readonly status: Status; readonly code: Code }
    : never
  : never;

export type ExpectableStatus = ClientHttpErrorEntry['status'];

export type ApiErrorCode = ClientHttpErrorEntry['code'];

export type ServerErrorCode = ServerHttpErrorEntry['code'];

export const ExpectableStatusSchema = z
  .number({ message: INVALID_EXPECTABLE_STATUS })
  .transform((value, ctx): ExpectableStatus => {
    for (const entry of Object.values(HTTP_ERROR_MAPPING)) {
      switch (entry.status) {
        case 500:
        case 503:
          break;
        default:
          if (entry.status === value) {
            return entry.status;
          }
      }
    }
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: INVALID_EXPECTABLE_STATUS });
    return z.NEVER;
  });

export const ExpectableErrorCodeSchema = z
  .string({ message: INVALID_EXPECTABLE_ERROR_CODE })
  .transform((value, ctx): ApiErrorCode => {
    for (const entry of Object.values(HTTP_ERROR_MAPPING)) {
      switch (entry.status) {
        case 500:
        case 503:
          break;
        default:
          if (entry.code === value) {
            return entry.code;
          }
      }
    }
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: INVALID_EXPECTABLE_ERROR_CODE });
    return z.NEVER;
  });

export const OpenApiPathTemplateSchema = z
  .string({
    required_error: INVALID_OPENAPI_PATH_TEMPLATE,
    invalid_type_error: INVALID_OPENAPI_PATH_TEMPLATE,
  })
  .regex(
    /^\/api(?:\/(?:[A-Za-z0-9._~-]+|\{[A-Za-z_][A-Za-z0-9_-]*\}))*$/,
    INVALID_OPENAPI_PATH_TEMPLATE,
  )
  .brand<'OpenApiPathTemplate'>();

export type OpenApiPathTemplate = z.infer<typeof OpenApiPathTemplateSchema>;

export const PositiveIntSchema = z
  .number({ invalid_type_error: INVALID_POSITIVE_INT })
  .int(INVALID_POSITIVE_INT)
  .min(1, INVALID_POSITIVE_INT)
  .safe(INVALID_POSITIVE_INT);

export const ExpectedResponseCountSchema = z.union(
  [
    z.object({ exactly: PositiveIntSchema }).strict().readonly(),
    z
      .object({ atLeast: z.literal(1) })
      .strict()
      .readonly(),
  ],
  { message: INVALID_EXPECTED_COUNT },
);

export type ExpectedResponseCount = z.infer<typeof ExpectedResponseCountSchema>;

export const ExpectedResponseRuleSchema = z
  .object({
    method: ExpectedHttpMethodSchema,
    route: OpenApiPathTemplateSchema,
    status: ExpectableStatusSchema,
    code: ExpectableErrorCodeSchema,
    count: ExpectedResponseCountSchema.default({ exactly: 1 }),
  })
  .strict()
  .readonly()
  .refine(
    (rule) =>
      Object.values(HTTP_ERROR_MAPPING).some(
        (entry) => entry.status === rule.status && entry.code === rule.code,
      ),
    { message: INVALID_EXPECTABLE_STATUS_CODE_PAIR },
  )
  .brand<'ExpectedResponseRule'>();

export type ExpectedResponseRule = z.infer<typeof ExpectedResponseRuleSchema>;

type ApiRouteTemplateInput = OpenApiPathTemplate | '/api' | `/api/${string}`;

export type ExpectedResponseRuleInput = {
  readonly method: ExpectedHttpMethod;
  readonly route: ApiRouteTemplateInput;
  readonly count?: ExpectedResponseCount;
} & ExpectedErrorPair;

export const ErrorLikeSchema = z.object({
  name: z.string(),
  message: z.string(),
});

export type ConsoleErrorRecord = {
  readonly text: ConsoleErrorMessage;
  readonly locationUrl?: RequestUrl;
};

export const QaDisqualificationKindSchema = z.enum([
  'console_error',
  'page_error',
  'server_error',
  'undeclared_client_error',
  'unconsumed_expectation',
  'expectation_overflow',
  'retry_storm',
  'leak_detected',
  'rule_violation',
]);

export type QaDisqualificationKind = z.infer<typeof QaDisqualificationKindSchema>;

export const QaDisqualificationSchema = z
  .object({
    kind: QaDisqualificationKindSchema,
    message: z.string().min(1),
    method: z.string().optional(),
    url: z.string().optional(),
    path: z.string().optional(),
    status: z.number().int().min(100).max(999).optional(),
    leakKind: LeakFindingKindSchema.optional(),
  })
  .strict()
  .readonly();

export type QaDisqualification = z.infer<typeof QaDisqualificationSchema>;

export const QaResponseIdSchema = z.string().min(1).brand<'QaResponseId'>();

export type QaResponseId = z.infer<typeof QaResponseIdSchema>;

export const QaApiObservationSchema = z
  .object({
    method: RequestMethodSchema,
    path: z.string().min(1),
    status: HttpStatusCodeSchema,
    via: QaRequestViaSchema,
    actor: QaObservationActorSchema.nullable(),
    declared: z.boolean(),
    responseIds: z.array(QaResponseIdSchema).readonly().optional(),
  })
  .strict()
  .readonly();

export type QaApiObservation = z.infer<typeof QaApiObservationSchema>;

export type ErrorCollectorState = {
  readonly consoleErrors: readonly ConsoleErrorRecord[];
  readonly pageErrors: readonly PageErrorMessage[];
  readonly responses: readonly ObservedResponse[];
  readonly expectedRules: readonly ExpectedResponseRule[];
  readonly ruleViolations: readonly RuleViolationMessage[];
  readonly leakContext: LeakDetectorContext;
};

export type ErrorCollectorOptions = {
  readonly leakContext?: LeakDetectorContext;
};

export type ErrorCollectorReport = {
  readonly consoleErrors: readonly ConsoleErrorMessage[];
  readonly pageErrors: readonly PageErrorMessage[];
  readonly serverErrors: readonly ServerErrorMessage[];
  readonly disqualifications: readonly QaDisqualification[];
  readonly observations: readonly QaApiObservation[];
  readonly disqualified: boolean;
};

export type ErrorCollector = {
  readonly recordConsoleError: (message: ConsoleErrorMessage, locationUrl?: RequestUrl) => void;
  readonly recordPageError: (error: unknown) => void;
  readonly recordResponse: (response: ObservedResponse) => void;
  readonly expectResponse: (rule: ExpectedResponseRuleInput | ExpectedResponseRule) => void;
  readonly recordRuleViolation: (message: RuleViolationMessage) => void;
  readonly setLeakTenantContext: (context: LeakDetectorContext) => void;
  readonly report: () => ErrorCollectorReport;
};
