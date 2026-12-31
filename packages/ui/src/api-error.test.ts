import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import {
  newFieldErrorMap,
  newNetworkError,
  parseApiError,
  parseApiResponse,
  parseNoContentResponse,
} from './api-error.ts';
import type { ApiErrorMessage, HttpStatusCode } from './api-error.type.ts';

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

  it('409 STATE_CONFLICT のレスポンスを構造化された ApiError に変換する', async () => {
    const response = new Response(
      JSON.stringify({
        error: {
          code: 'STATE_CONFLICT',
          message: '下書きの請求書だけ編集できます',
          fieldErrors: [],
          retryable: false,
        },
      }),
      { status: 409, headers: { 'content-type': 'application/json' } },
    );

    const parsed = await parseApiError(response);

    expect(parsed).toEqual({
      kind: 'ApiError',
      status: 409,
      code: 'STATE_CONFLICT',
      message: '下書きの請求書だけ編集できます',
      fieldErrors: [],
      retryable: false,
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

  it('Response.error() のような status 0 の通信失敗は HTTP ステータスを捏造せず NetworkError を返す', async () => {
    const parsed = await parseApiError(Response.error());

    expect(parsed).toEqual({ kind: 'NetworkError' });
  });

  it('空ボディのレスポンスは reject せず UnexpectedResponse を返す', async () => {
    const response = new Response(null, { status: 500 });

    const parsed = await parseApiError(response);

    expect(parsed).toEqual({ kind: 'UnexpectedResponse', status: 500 });
  });

  it.each([
    { label: '空文字のメッセージ', message: '', fieldErrors: [] },
    { label: '空白のみのメッセージ', message: '   ', fieldErrors: [] },
    {
      label: '空文字のフィールドメッセージ',
      message: '入力エラー',
      fieldErrors: [{ field: 'title', message: '' }],
    },
  ])(
    '$label を含むレスポンスは reject せず UnexpectedResponse を返す',
    async ({ message, fieldErrors }) => {
      const response = new Response(
        JSON.stringify({
          error: { code: 'INVALID_ARGUMENT', message, fieldErrors, retryable: false },
        }),
        { status: 400 },
      );

      const parsed = await parseApiError(response);

      expect(parsed).toEqual({ kind: 'UnexpectedResponse', status: 400 });
    },
  );

  it('相関チェックなどルートレベルのエラーは空のフィールドパスでもフォーム全体のエラーとして保持する', async () => {
    const response = new Response(
      JSON.stringify({
        error: {
          code: 'INVALID_ARGUMENT',
          message: '入力内容を確認してください',
          fieldErrors: [
            { field: '', message: '終了日は開始日より後にしてください' },
            { field: 'amount', message: '金額は必須です' },
          ],
          retryable: false,
        },
      }),
      { status: 400 },
    );

    const parsed = await parseApiError(response);

    expect(parsed).toEqual({
      kind: 'ApiError',
      status: 400,
      code: 'INVALID_ARGUMENT',
      message: '入力内容を確認してください',
      fieldErrors: [
        { field: '', message: '終了日は開始日より後にしてください' },
        { field: 'amount', message: '金額は必須です' },
      ],
      retryable: false,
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

  it('同一フィールドに複数のエラーがあるときは先頭のメッセージを保持する', async () => {
    const response = new Response(
      JSON.stringify({
        error: {
          code: 'INVALID_ARGUMENT',
          message: '入力エラー',
          fieldErrors: [
            { field: 'title', message: '件名は必須です' },
            { field: 'title', message: '件名の形式が不正です' },
          ],
          retryable: false,
        },
      }),
      { status: 400 },
    );

    const map = newFieldErrorMap(await parseApiError(response));

    expect(map.size).toBe(1);
    expect(map.get('title')).toBe('件名は必須です');
  });

  it('NetworkError に対しては空のマップを返す', async () => {
    const map = newFieldErrorMap(await parseApiError(Response.error()));

    expect(map.size).toBe(0);
  });

  it('UnexpectedResponse に対しては空のマップを返す', async () => {
    const response = new Response('Service Unavailable', { status: 503 });
    const apiError = await parseApiError(response);
    const map = newFieldErrorMap(apiError);

    expect(map.size).toBe(0);
  });
});

describe('parseApiResponse', () => {
  const PayloadSchema = z.object({ ok: z.literal(true), name: z.string().min(1) }).strict();

  it('2xx レスポンスがスキーマに一致する場合は Ok を返す', async () => {
    const response = new Response(JSON.stringify({ ok: true, name: 'alice' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });

    const result = await parseApiResponse(response, PayloadSchema);

    expect(result._unsafeUnwrap()).toEqual({ ok: true, name: 'alice' });
  });

  it('2xx レスポンスの JSON が壊れている場合は NetworkError ではなく UnexpectedResponse を返す', async () => {
    const response = new Response('not-json', { status: 200 });

    const result = await parseApiResponse(response, PayloadSchema);

    expect(result._unsafeUnwrapErr()).toEqual({ kind: 'UnexpectedResponse', status: 200 });
  });

  it('2xx レスポンスがスキーマに一致しない場合は UnexpectedResponse を返す', async () => {
    const response = new Response(JSON.stringify({ ok: true, name: '' }), { status: 200 });

    const result = await parseApiResponse(response, PayloadSchema);

    expect(result._unsafeUnwrapErr()).toEqual({ kind: 'UnexpectedResponse', status: 200 });
  });

  it('非 2xx レスポンスは parseApiError を通じて構造化 ApiError を返す', async () => {
    const response = new Response(
      JSON.stringify({
        error: {
          code: 'UNAUTHENTICATED',
          message: '認証が必要です',
          fieldErrors: [],
          retryable: false,
        },
      }),
      { status: 401, headers: { 'content-type': 'application/json' } },
    );

    const result = await parseApiResponse(response, PayloadSchema);

    expect(result._unsafeUnwrapErr()).toEqual({
      kind: 'ApiError',
      status: 401,
      code: 'UNAUTHENTICATED',
      message: '認証が必要です',
      fieldErrors: [],
      retryable: false,
    });
  });

  it('newNetworkError で明示的に NetworkError を組み立てられる', () => {
    expect(newNetworkError()).toEqual({ kind: 'NetworkError' });
  });

  it.each([
    {
      name: 'transform の中の new URL が例外を投げる',
      schema: z.object({ value: z.string().transform((value) => new URL(value).href) }),
    },
    {
      name: 'refine の中の BigInt が例外を投げる',
      schema: z.object({ value: z.string().refine((value) => BigInt(value) > 0n) }),
    },
    {
      name: 'refine が非同期で同期の検証では扱えない',
      schema: z.object({ value: z.string().refine(() => Promise.resolve(true)) }),
    },
    {
      name: 'transform が非同期で同期の検証では扱えない',
      schema: z.object({ value: z.string().transform((value) => Promise.resolve(value)) }),
    },
  ])(
    '$name スキーマでも reject せず応答のステータスを保った UnexpectedResponse を返す',
    async ({ schema }) => {
      const response = new Response(JSON.stringify({ value: 'keel' }), { status: 201 });

      const result = await parseApiResponse<unknown>(response, schema);

      expect(result._unsafeUnwrapErr()).toEqual({ kind: 'UnexpectedResponse', status: 201 });
    },
  );
});

describe('parseNoContentResponse', () => {
  it('204 を値のない成功にする', async () => {
    const parsed = await parseNoContentResponse(new Response(null, { status: 204 }));

    expect(parsed.isOk()).toBe(true);
    expect(parsed._unsafeUnwrap()).toBeUndefined();
  });

  it.each([
    ['本文のある 200', () => new Response('{"id":"c-1"}', { status: 200 }), 200],
    ['本文が空の 200', () => new Response(null, { status: 200 }), 200],
  ])('%s は、宣言と食い違うので UnexpectedResponse にする', async (_label, respond, status) => {
    const parsed = await parseNoContentResponse(respond());

    expect(parsed._unsafeUnwrapErr()).toEqual({ kind: 'UnexpectedResponse', status });
  });

  it('API のエラー応答を ApiError にする', async () => {
    const error = {
      code: 'NOT_FOUND',
      message: '見つかりません',
      fieldErrors: [],
      retryable: false,
    };

    const parsed = await parseNoContentResponse(
      new Response(JSON.stringify({ error }), { status: 404 }),
    );

    expect(parsed._unsafeUnwrapErr()).toEqual({ kind: 'ApiError', status: 404, ...error });
  });
});
