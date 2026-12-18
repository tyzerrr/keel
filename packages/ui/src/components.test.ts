import { describe, expect, it } from 'vitest';
import { ApiClientError, parseApiError } from './toast-and-mutation.js';

describe('@keel/ui parseApiError', () => {
  it('parses structured ApiErrorResponse with fieldErrors', async () => {
    const res = new Response(
      JSON.stringify({
        error: {
          code: 'VALIDATION_ERROR',
          message: '入力内容を確認してください',
          fieldErrors: [{ field: 'title', message: '必須です' }],
        },
      }),
      { status: 400, headers: { 'content-type': 'application/json' } },
    );

    const err = await parseApiError(res);
    expect(err).toBeInstanceOf(ApiClientError);
    expect(err.status).toBe(400);
    expect(err.message).toBe('入力内容を確認してください');
    expect(err.payload?.error.fieldErrors).toEqual([{ field: 'title', message: '必須です' }]);
  });

  it('falls back gracefully on non-JSON responses', async () => {
    const res = new Response('Bad Gateway', { status: 502 });
    const err = await parseApiError(res);
    expect(err.status).toBe(502);
    expect(err.payload).toBeNull();
  });
});
