import { z } from 'zod';

const INVALID_HTTP_STATUS = 'HTTP ステータスコードは100以上599以下の整数で指定してください';
const INVALID_REQUEST_METHOD = 'HTTP メソッドが不正です';
const INVALID_REQUEST_URL = 'リクエスト URL が不正です';
const INVALID_ALLOWANCE = '許可するサーバーエラー件数は0以上の整数で指定してください';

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
  .max(599, INVALID_HTTP_STATUS)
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
  .readonly();

export type ObservedResponse = z.infer<typeof ObservedResponseSchema>;

export const ServerErrorAllowanceSchema = z
  .number({ invalid_type_error: INVALID_ALLOWANCE })
  .int(INVALID_ALLOWANCE)
  .min(0, INVALID_ALLOWANCE)
  .safe(INVALID_ALLOWANCE)
  .brand<'ServerErrorAllowance'>();

export type ServerErrorAllowance = z.infer<typeof ServerErrorAllowanceSchema>;

export type ErrorCollectorReport = {
  readonly consoleErrors: readonly ConsoleErrorMessage[];
  readonly pageErrors: readonly PageErrorMessage[];
  readonly serverErrors: readonly ServerErrorMessage[];
  readonly allowedServerErrorCount: ServerErrorAllowance;
  readonly disqualified: boolean;
};

export type ErrorCollector = {
  readonly recordConsoleError: (message: ConsoleErrorMessage) => void;
  readonly recordPageError: (error: Error) => void;
  readonly recordResponse: (response: ObservedResponse) => void;
  readonly allowServerErrors: (count?: ServerErrorAllowance) => void;
  readonly report: () => ErrorCollectorReport;
};
