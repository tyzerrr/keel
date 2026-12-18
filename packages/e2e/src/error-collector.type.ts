import { z } from 'zod';

const INVALID_HTTP_STATUS = 'HTTP ステータスコードは100以上999以下の整数で指定してください';
const INVALID_REQUEST_METHOD = 'HTTP メソッドが不正です';
const INVALID_REQUEST_URL = 'リクエスト URL が不正です';
const INVALID_ALLOWANCE = '許可するサーバーエラー件数は1以上5以下の整数で指定してください';
const INVALID_PATH_PREFIX =
  '5xx を許可するパスは / から始まるパスセグメントで指定してください（クエリ・末尾スラッシュ・ルートのみは不可）';
const INVALID_ALLOWANCE_METHOD = '5xx を許可する HTTP メソッドは大文字の標準メソッドで指定してください';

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

export const MAX_TOTAL_SERVER_ERROR_ALLOWANCE = 5;

export const ServerErrorPathPrefixSchema = z
  .string({ required_error: INVALID_PATH_PREFIX, invalid_type_error: INVALID_PATH_PREFIX })
  .regex(/^(\/[^/?#\s]+)+$/, INVALID_PATH_PREFIX)
  .brand<'ServerErrorPathPrefix'>();

export type ServerErrorPathPrefix = z.infer<typeof ServerErrorPathPrefixSchema>;

export const AllowanceRequestMethodSchema = z.enum(
  ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'],
  { errorMap: () => ({ message: INVALID_ALLOWANCE_METHOD }) },
);

export type AllowanceRequestMethod = z.infer<typeof AllowanceRequestMethodSchema>;

export const ServerErrorAllowanceRuleSchema = z
  .object({
    pathPrefix: ServerErrorPathPrefixSchema,
    method: AllowanceRequestMethodSchema.optional(),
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
  readonly allowanceOverflow: boolean;
  readonly disqualified: boolean;
};

export type ErrorCollector = {
  readonly recordConsoleError: (message: ConsoleErrorMessage) => void;
  readonly recordPageError: (error: unknown) => void;
  readonly recordResponse: (response: ObservedResponse) => void;
  readonly allowServerErrors: (rule: ServerErrorAllowanceRule) => void;
  readonly report: () => ErrorCollectorReport;
};
