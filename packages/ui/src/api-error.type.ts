import { type ErrorCode, ErrorCodeSchema } from '@keel/runtime/http-error';
import { z } from 'zod';

export const HttpStatusCodeSchema = z
  .number()
  .int('HTTP ステータスコードは整数で指定してください')
  .min(100, 'HTTP ステータスコードは 100 以上 599 以下で指定してください')
  .max(599, 'HTTP ステータスコードは 100 以上 599 以下で指定してください')
  .brand<'HttpStatusCode'>();

export type HttpStatusCode = z.infer<typeof HttpStatusCodeSchema>;

export const ApiErrorMessageSchema = z
  .string()
  .regex(/\S/, 'エラーメッセージは空にできません')
  .brand<'ApiErrorMessage'>();

export type ApiErrorMessage = z.infer<typeof ApiErrorMessageSchema>;

export const ApiFieldPathSchema = z.string().brand<'ApiFieldPath'>();

export type ApiFieldPath = z.infer<typeof ApiFieldPathSchema>;

export type ApiFieldError = {
  readonly field: ApiFieldPath;
  readonly message: ApiErrorMessage;
};

export type StructuredApiError = {
  readonly kind: 'ApiError';
  readonly status: HttpStatusCode;
  readonly code: ErrorCode;
  readonly message: ApiErrorMessage;
  readonly fieldErrors: readonly ApiFieldError[];
  readonly retryable: boolean;
};

export type UnexpectedResponseError = {
  readonly kind: 'UnexpectedResponse';
  readonly status: HttpStatusCode;
};

export type NetworkApiError = {
  readonly kind: 'NetworkError';
};

export type NotSentReason = 'RequestInFlight' | 'InvalidRequest';

export type NotSentApiError = {
  readonly kind: 'NotSent';
  readonly reason: NotSentReason;
};

export type ApiError =
  StructuredApiError | UnexpectedResponseError | NetworkApiError | NotSentApiError;

export const ParsedApiErrorPayloadSchema = z
  .object({
    error: z
      .object({
        code: ErrorCodeSchema,
        message: ApiErrorMessageSchema,
        fieldErrors: z
          .array(z.object({ field: ApiFieldPathSchema, message: ApiErrorMessageSchema }).readonly())
          .readonly()
          .default([]),
        retryable: z.boolean(),
      })
      .readonly(),
  })
  .readonly();

export type FieldErrorMap = ReadonlyMap<string, ApiErrorMessage>;
