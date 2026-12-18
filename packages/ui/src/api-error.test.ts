import { describe, expect, expectTypeOf, it } from 'vitest';
import { newFieldErrorMap, parseApiError } from './api-error.js';
import type { ApiErrorMessage, HttpStatusCode } from './api-error.type.js';

describe('parseApiError', () => {
  it('ApiErrorResponseSchema に一致するレスポンスを構造化された ApiError に変換する', async () => {
    const response = new Response(
      JSON.stringify({
        error: {
          code: 'INVALID_ARGUMENT',
          message: '入力内容を確認してください',
          fieldErrors: [
            { field: 'amount', message: '1円以上を入力してください' },
            { field: 'dueDate', message: '支払期限は必須です' },
          ],
          retryable: false,
        },
      }),
      { status: 400, headers: { 'content-type': 'application/json' } },
    );

    const parsed = await parseApiError(response);

    expect(parsed).toEqual({
      kind: 'ApiError',
      status: 400,
      code: 'INVALID_ARGUMENT',
      message: '入力内容を確認してください',
      fieldErrors: [
        { field: 'amount', message: '1円以上を入力してください' },
        { field: 'dueDate', message: '支払期限は必須です' },
      ],
      retryable: false,
    });
  });

  it('fieldErrors が省略されたレスポンスは空配列として解釈し retryable を保持する', async () => {
    const response = new Response(
      JSON.stringify({
        error: {
          code: 'UNAVAILABLE',
          message: '一時的に利用できません',
          retryable: true,
        },
      }),
      { status: 503, headers: { 'content-type': 'application/json' } },
    );

    const parsed = await parseApiError(response);

    expect(parsed).toEqual({
      kind: 'ApiError',
      status: 503,
      code: 'UNAVAILABLE',
      message: '一時的に利用できません',
      fieldErrors: [],
      retryable: true,
    });
  });

  it('JSON ではない 502 レスポンスは reject せず UnexpectedResponse を返す', async () => {
    const response = new Response('<html><body>Bad Gateway</body></html>', {
      status: 502,
      headers: { 'content-type': 'text/html' },
    });

    const parsed = await parseApiError(response);

    expect(parsed).toEqual({
      kind: 'UnexpectedResponse',
      status: 502,
    });
  });

  it('未知のエラーコードを含む JSON レスポンスは UnexpectedResponse を返す', async () => {
    const response = new Response(
      JSON.stringify({
        error: {
          code: 'UNKNOWN_CUSTOM_CODE',
          message: '未知のエラー',
          retryable: false,
        },
      }),
      { status: 500, headers: { 'content-type': 'application/json' } },
    );

    const parsed = await parseApiError(response);

    expect(parsed).toEqual({
      kind: 'UnexpectedResponse',
      status: 500,
    });
  });

  it('status と message はブランド型で素のプリミティブと区別される', () => {
    expectTypeOf<number>().not.toExtend<HttpStatusCode>();
    expectTypeOf<string>().not.toExtend<ApiErrorMessage>();
  });
});

describe('newFieldErrorMap', () => {
  it('ApiError の fieldErrors から読み取り専用のフィールドエラーマップを作る', async () => {
    const response = new Response(
      JSON.stringify({
        error: {
          code: 'INVALID_ARGUMENT',
          message: '入力エラー',
          fieldErrors: [
            { field: 'title', message: '件名は必須です' },
            { field: 'amount', message: '金額が不正です' },
          ],
          retryable: false,
        },
      }),
      { status: 400 },
    );

    const apiError = await parseApiError(response);
    const map = newFieldErrorMap(apiError);

    expect(map.size).toBe(2);
    expect(map.get('title')).toBe('件名は必須です');
    expect(map.get('amount')).toBe('金額が不正です');
    expect(map.get('note')).toBeUndefined();
  });

  it('UnexpectedResponse に対しては空のマップを返す', async () => {
    const response = new Response('Service Unavailable', { status: 503 });
    const apiError = await parseApiError(response);
    const map = newFieldErrorMap(apiError);

    expect(map.size).toBe(0);
  });
});
