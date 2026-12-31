import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  newAbortedError,
  newAlreadyExistsError,
  newFailedPreconditionError,
  newInternalError,
  newInvalidArgumentError,
  newNotFoundError,
  newPermissionDeniedError,
  newStateConflictError,
  newUnauthenticatedError,
  newUnavailableError,
} from './errors.ts';
import { HTTP_ERROR_MAPPING, toHttpResponse } from './http-error.ts';
import { ApiErrorResponseSchema, ErrorCodeSchema } from './http-error.type.ts';

describe('toHttpResponse', () => {
  it('InvalidArgument は 400 と項目エラーを返し、リトライ不可とする', () => {
    const error = newInvalidArgumentError('入力内容を確認してください', [
      { field: 'name', message: '名前を入力してください' },
    ]);

    expect(toHttpResponse(error)).toEqual({
      status: 400,
      body: {
        error: {
          code: 'INVALID_ARGUMENT',
          message: '入力内容を確認してください',
          fieldErrors: [{ field: 'name', message: '名前を入力してください' }],
          retryable: false,
        },
      },
    });
  });

  it('FailedPrecondition は 400 を返し、リトライ不可とする', () => {
    expect(toHttpResponse(newFailedPreconditionError('締め済みです'))).toEqual({
      status: 400,
      body: {
        error: {
          code: 'FAILED_PRECONDITION',
          message: '締め済みです',
          fieldErrors: [],
          retryable: false,
        },
      },
    });
  });

  it('Unauthenticated は 401 を返し、リトライ不可とする', () => {
    expect(toHttpResponse(newUnauthenticatedError('ログインしてください'))).toEqual({
      status: 401,
      body: {
        error: {
          code: 'UNAUTHENTICATED',
          message: 'ログインしてください',
          fieldErrors: [],
          retryable: false,
        },
      },
    });
  });

  it('PermissionDenied は 403 を返し、リトライ不可とする', () => {
    expect(toHttpResponse(newPermissionDeniedError('権限がありません'))).toEqual({
      status: 403,
      body: {
        error: {
          code: 'PERMISSION_DENIED',
          message: '権限がありません',
          fieldErrors: [],
          retryable: false,
        },
      },
    });
  });

  it('NotFound は 404 を返し、リトライ不可とする', () => {
    expect(toHttpResponse(newNotFoundError('注文が見つかりません'))).toEqual({
      status: 404,
      body: {
        error: {
          code: 'NOT_FOUND',
          message: '注文が見つかりません',
          fieldErrors: [],
          retryable: false,
        },
      },
    });
  });

  it('AlreadyExists は 409 を返し、リトライ不可とする', () => {
    expect(toHttpResponse(newAlreadyExistsError('既に登録されています'))).toEqual({
      status: 409,
      body: {
        error: {
          code: 'ALREADY_EXISTS',
          message: '既に登録されています',
          fieldErrors: [],
          retryable: false,
        },
      },
    });
  });

  it('StateConflict は必須のメッセージを持ち 409 STATE_CONFLICT を返し、リトライ不可とする', () => {
    expectTypeOf<Parameters<typeof newStateConflictError>>().toEqualTypeOf<[message: string]>();
    const error = newStateConflictError('下書きの請求書だけ編集できます');
    expect(error).toEqual({
      kind: 'StateConflict',
      message: '下書きの請求書だけ編集できます',
    });

    const response = toHttpResponse(error);

    expect(response).toEqual({
      status: 409,
      body: {
        error: {
          code: 'STATE_CONFLICT',
          message: '下書きの請求書だけ編集できます',
          fieldErrors: [],
          retryable: false,
        },
      },
    });
    expect(ApiErrorResponseSchema.safeParse(response.body).success).toBe(true);
  });

  it('Aborted は 409 を返し、読み直してのリトライを許可する', () => {
    expect(toHttpResponse(newAbortedError('競合しました'))).toEqual({
      status: 409,
      body: {
        error: {
          code: 'ABORTED',
          message: '競合しました',
          fieldErrors: [],
          retryable: true,
        },
      },
    });
  });

  it('Internal は 500 を返し、原因の詳細をレスポンスに含めない', () => {
    const error = newInternalError(new Error('connection refused to 10.0.0.1:5432'));

    expect(toHttpResponse(error)).toEqual({
      status: 500,
      body: {
        error: {
          code: 'INTERNAL',
          message: 'サーバーエラーが発生しました',
          fieldErrors: [],
          retryable: false,
        },
      },
    });
  });

  it('Unavailable は 503 を返し、リトライ可能とする', () => {
    expect(toHttpResponse(newUnavailableError())).toEqual({
      status: 503,
      body: {
        error: {
          code: 'UNAVAILABLE',
          message: '一時的に利用できません。しばらくしてから再度お試しください',
          fieldErrors: [],
          retryable: true,
        },
      },
    });
  });

  it('Unavailable は指定したメッセージをそのまま返し、API エラー形式に適合する', () => {
    const response = toHttpResponse(newUnavailableError('メンテナンス中です'));

    expect(response.body.error.message).toBe('メンテナンス中です');
    expect(ApiErrorResponseSchema.safeParse(response.body).success).toBe(true);
  });

  it('HTTP_ERROR_MAPPING は ErrorCodeSchema の全コードを重複なく対応づける', () => {
    const mappedCodes = Object.values(HTTP_ERROR_MAPPING).map((entry) => entry.code);

    expect(mappedCodes.toSorted()).toEqual([...ErrorCodeSchema.options].toSorted());
    expect(HTTP_ERROR_MAPPING.InvalidArgument).toEqual({
      status: 400,
      code: 'INVALID_ARGUMENT',
      retryable: false,
    });
    expect(HTTP_ERROR_MAPPING.Aborted).toEqual({
      status: 409,
      code: 'ABORTED',
      retryable: true,
    });
  });
});
