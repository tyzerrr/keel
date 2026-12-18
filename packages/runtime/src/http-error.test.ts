import { describe, expect, it } from 'vitest';
import {
  abortedError,
  alreadyExistsError,
  failedPreconditionError,
  internalError,
  invalidArgumentError,
  notFoundError,
  permissionDeniedError,
  unauthenticatedError,
} from './errors.js';
import { toHttpResponse } from './http-error.js';

describe('toHttpResponse', () => {
  it('InvalidArgument は 400 と項目エラーを返し、リトライ不可とする', () => {
    const error = invalidArgumentError('入力内容を確認してください', [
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
    expect(toHttpResponse(failedPreconditionError('締め済みです'))).toEqual({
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
    expect(toHttpResponse(unauthenticatedError('ログインしてください'))).toEqual({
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
    expect(toHttpResponse(permissionDeniedError('権限がありません'))).toEqual({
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
    expect(toHttpResponse(notFoundError('注文が見つかりません'))).toEqual({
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
    expect(toHttpResponse(alreadyExistsError('既に登録されています'))).toEqual({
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

  it('Aborted は 409 を返し、読み直してのリトライを許可する', () => {
    expect(toHttpResponse(abortedError('競合しました'))).toEqual({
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
    const error = internalError(new Error('connection refused to 10.0.0.1:5432'));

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
});
