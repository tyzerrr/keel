import { newInvalidArgumentError } from '@keel/runtime';
import { err, ok } from 'neverthrow';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SERVER_ERROR_ALLOWANCE,
  createErrorCollector,
  newConsoleErrorMessage,
  parseObservedResponse,
  parseServerErrorAllowance,
} from './error-collector.js';

const observedResponse = (status: number, method = 'GET', url = 'http://127.0.0.1:3001/api/items') =>
  parseObservedResponse({ status, method, url })._unsafeUnwrap();

describe('createErrorCollector', () => {
  it('初期状態ではエラーが空で disqualified が false になる', () => {
    const collector = createErrorCollector();

    expect(collector.report()).toEqual({
      consoleErrors: [],
      pageErrors: [],
      serverErrors: [],
      allowedServerErrorCount: 0,
      disqualified: false,
    });
  });

  it('console エラーを 1 件でも記録すると disqualified が true になる', () => {
    const collector = createErrorCollector();

    collector.recordConsoleError(newConsoleErrorMessage('Failed to load resource'));

    expect(collector.report()).toEqual({
      consoleErrors: ['Failed to load resource'],
      pageErrors: [],
      serverErrors: [],
      allowedServerErrorCount: 0,
      disqualified: true,
    });
  });

  it('pageerror を記録すると name: message 形式で保持し disqualified が true になる', () => {
    const collector = createErrorCollector();

    collector.recordPageError(new TypeError('cannot read properties of undefined'));

    expect(collector.report()).toEqual({
      consoleErrors: [],
      pageErrors: ['TypeError: cannot read properties of undefined'],
      serverErrors: [],
      allowedServerErrorCount: 0,
      disqualified: true,
    });
  });

  it('500 未満の HTTP レスポンスはサーバーエラーとして記録しない', () => {
    const collector = createErrorCollector();

    collector.recordResponse(observedResponse(200));
    collector.recordResponse(observedResponse(302));
    collector.recordResponse(observedResponse(404));
    collector.recordResponse(observedResponse(499));

    expect(collector.report()).toEqual({
      consoleErrors: [],
      pageErrors: [],
      serverErrors: [],
      allowedServerErrorCount: 0,
      disqualified: false,
    });
  });

  it('500 以上の HTTP レスポンスは status method url 形式で記録し disqualified が true になる', () => {
    const collector = createErrorCollector();

    collector.recordResponse(observedResponse(500, 'POST', 'http://127.0.0.1:3001/api/invoices'));
    collector.recordResponse(observedResponse(503, 'GET', 'http://127.0.0.1:3001/api/health'));

    expect(collector.report()).toEqual({
      consoleErrors: [],
      pageErrors: [],
      serverErrors: [
        '500 POST http://127.0.0.1:3001/api/invoices',
        '503 GET http://127.0.0.1:3001/api/health',
      ],
      allowedServerErrorCount: 0,
      disqualified: true,
    });
  });

  it('allowServerErrors の既定値は 1 で、許可件数以内の 5xx なら disqualified が false になる', () => {
    const collector = createErrorCollector();

    expect(DEFAULT_SERVER_ERROR_ALLOWANCE).toBe(1);
    collector.allowServerErrors();
    collector.recordResponse(observedResponse(500));

    expect(collector.report()).toEqual({
      consoleErrors: [],
      pageErrors: [],
      serverErrors: ['500 GET http://127.0.0.1:3001/api/items'],
      allowedServerErrorCount: 1,
      disqualified: false,
    });
  });

  it('allowServerErrors は複数回呼び出すと加算され、上限を超えると disqualified が true になる', () => {
    const collector = createErrorCollector();

    collector.allowServerErrors();
    collector.allowServerErrors(parseServerErrorAllowance(2)._unsafeUnwrap());
    collector.recordResponse(observedResponse(500));
    collector.recordResponse(observedResponse(502));
    collector.recordResponse(observedResponse(503));

    expect(collector.report().allowedServerErrorCount).toBe(3);
    expect(collector.report().disqualified).toBe(false);

    collector.recordResponse(observedResponse(504));

    expect(collector.report().serverErrors).toHaveLength(4);
    expect(collector.report().disqualified).toBe(true);
  });

  it('サーバーエラーを許可していても console エラーまたは pageerror があれば disqualified が true になる', () => {
    const collector = createErrorCollector();

    collector.allowServerErrors(parseServerErrorAllowance(5)._unsafeUnwrap());
    collector.recordConsoleError(newConsoleErrorMessage('unexpected console error'));

    expect(collector.report().disqualified).toBe(true);
  });

  it('report が返す配列はスナップショットであり後続の記録で変化しない', () => {
    const collector = createErrorCollector();
    const before = collector.report();

    collector.recordConsoleError(newConsoleErrorMessage('later error'));

    expect(before.consoleErrors).toEqual([]);
    expect(before.disqualified).toBe(false);
    expect(collector.report().consoleErrors).toEqual(['later error']);
  });
});

describe('parseServerErrorAllowance', () => {
  it('0 以上の安全な整数を受け入れる', () => {
    expect(parseServerErrorAllowance(0)).toEqual(ok(0));
    expect(parseServerErrorAllowance(3)).toEqual(ok(3));
  });

  it('負数や小数は拒否する', () => {
    expect(parseServerErrorAllowance(-1)).toEqual(
      err(newInvalidArgumentError('許可するサーバーエラー件数は0以上の整数で指定してください')),
    );
    expect(parseServerErrorAllowance(1.5)).toEqual(
      err(newInvalidArgumentError('許可するサーバーエラー件数は0以上の整数で指定してください')),
    );
  });
});

describe('parseObservedResponse', () => {
  it('有効なステータス・メソッド・URL を受け入れる', () => {
    expect(
      parseObservedResponse({
        status: 500,
        method: 'POST',
        url: 'http://127.0.0.1:3001/api/invoices',
      }),
    ).toEqual(
      ok({
        status: 500,
        method: 'POST',
        url: 'http://127.0.0.1:3001/api/invoices',
      }),
    );
  });

  it('範囲外のステータスコードは拒否する', () => {
    expect(
      parseObservedResponse({
        status: 99,
        method: 'GET',
        url: 'http://127.0.0.1:3001/api/items',
      }),
    ).toEqual(
      err(newInvalidArgumentError('HTTP ステータスコードは100以上599以下の整数で指定してください')),
    );
  });
});
