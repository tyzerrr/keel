import { z } from 'zod';

const INVALID_HTTP_STATUS = 'HTTP ステータスコードは100以上999以下の整数で指定してください';
const INVALID_REQUEST_METHOD = 'HTTP メソッドが不正です';
const INVALID_REQUEST_URL = 'リクエスト URL が不正です';
const INVALID_ALLOWANCE = '許可するサーバーエラー件数は1以上5以下の整数で指定してください';
const INVALID_URL_FRAGMENT = '5xx を許可する URL の部分文字列を指定してください';

export const ConsoleErrorMessageSchema = z.string().brand<'ConsoleErrorMessage'>();

export type ConsoleErrorMessage = z.infer<typeof ConsoleErrorMessageSchema>;

export const PageErrorMessageSchema = z.string().brand<'PageErrorMessage'>();

export type PageErrorMessage = z.infer<typeof PageErrorMessageSchema>;

export const ServerErrorMessageSchema = z.string().brand<'ServerErrorMessage'>();

export type ServerErrorMessage = z.infer<typeof ServerErrorMessageSchema>;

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

export const ObservedResponseSchema = z
  .object({
    status: HttpStatusCodeSchema,
    method: RequestMethodSchema,
    url: RequestUrlSchema,
  })
  .strict()
  .readonly();

export type ObservedResponse = z.infer<typeof ObservedResponseSchema>;

export const ServerErrorAllowanceSchema = z
  .number({ invalid_type_error: INVALID_ALLOWANCE })
  .int(INVALID_ALLOWANCE)
  .min(1, INVALID_ALLOWANCE)
  .max(5, INVALID_ALLOWANCE)
  .brand<'ServerErrorAllowance'>();

export type ServerErrorAllowance = z.infer<typeof ServerErrorAllowanceSchema>;

export const ServerErrorUrlFragmentSchema = z
  .string({ required_error: INVALID_URL_FRAGMENT, invalid_type_error: INVALID_URL_FRAGMENT })
  .min(1, INVALID_URL_FRAGMENT)
  .brand<'ServerErrorUrlFragment'>();

export type ServerErrorUrlFragment = z.infer<typeof ServerErrorUrlFragmentSchema>;

export const ServerErrorAllowanceRuleSchema = z
  .object({
    urlIncludes: ServerErrorUrlFragmentSchema,
    method: RequestMethodSchema.optional(),
    count: ServerErrorAllowanceSchema.default(1),
  })
  .strict()
  .readonly();

export type ServerErrorAllowanceRule = z.infer<typeof ServerErrorAllowanceRuleSchema>;

export const ErrorLikeSchema = z.object({
  name: z.string(),
  message: z.string(),
});

export type ErrorCollectorState = {
  readonly consoleErrors: readonly ConsoleErrorMessage[];
  readonly pageErrors: readonly PageErrorMessage[];
  readonly serverResponses: readonly ObservedResponse[];
  readonly allowanceRules: readonly ServerErrorAllowanceRule[];
};

export type ServerErrorClassification = {
  readonly remainingAllowances: readonly ServerErrorAllowanceRule[];
  readonly allowedServerErrors: readonly ServerErrorMessage[];
  readonly serverErrors: readonly ServerErrorMessage[];
};

export type ErrorCollectorReport = {
  readonly consoleErrors: readonly ConsoleErrorMessage[];
  readonly pageErrors: readonly PageErrorMessage[];
  readonly serverErrors: readonly ServerErrorMessage[];
  readonly allowedServerErrors: readonly ServerErrorMessage[];
  readonly disqualified: boolean;
};

export type ErrorCollector = {
  readonly recordConsoleError: (message: ConsoleErrorMessage) => void;
  readonly recordPageError: (error: unknown) => void;
  readonly recordResponse: (response: ObservedResponse) => void;
  readonly allowServerErrors: (rule: ServerErrorAllowanceRule) => void;
  readonly report: () => ErrorCollectorReport;
};
