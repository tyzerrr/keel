import { newInvalidArgumentError } from '@keel/runtime';
import { err, ok } from 'neverthrow';
import { describe, expect, it } from 'vitest';
import {
  createErrorCollector,
  evaluateErrorCollectorReport,
  newConsoleErrorMessage,
  parseObservedResponse,
  parseServerErrorAllowanceRule,
} from './error-collector.js';

const observedResponse = (status: number, method = 'GET', url = 'http://127.0.0.1:3001/api/items') =>
  parseObservedResponse({ status, method, url })._unsafeUnwrap();

const allowanceRule = (input: unknown) => parseServerErrorAllowanceRule(input)._unsafeUnwrap();

describe('createErrorCollector', () => {
  it('初期状態ではエラーが空で disqualified が false になる', () => {
    const collector = createErrorCollector();

    expect(collector.report()).toEqual({
      consoleErrors: [],
      pageErrors: [],
      serverErrors: [],
      allowedServerErrors: [],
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
      allowedServerErrors: [],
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
      allowedServerErrors: [],
      disqualified: true,
    });
  });

  it('Error 以外の値が pageerror として渡されても落ちずに文字列化して記録し disqualified が true になる', () => {
    const collector = createErrorCollector();

    collector.recordPageError(null);
    collector.recordPageError(undefined);
    collector.recordPageError('boom');
    collector.recordPageError({ code: 500 });
    collector.recordPageError(10n);

    expect(collector.report()).toEqual({
      consoleErrors: [],
      pageErrors: ['null', 'undefined', 'boom', '{"code":500}', '10'],
      serverErrors: [],
      allowedServerErrors: [],
      disqualified: true,
    });
  });

  it('name が空のエラーは message のみを記録する', () => {
    const collector = createErrorCollector();

    collector.recordPageError({ name: '', message: 'validation failed' });

    expect(collector.report().pageErrors).toEqual(['validation failed']);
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
      allowedServerErrors: [],
      disqualified: false,
    });
  });

  it('500 以上の HTTP レスポンスは status method url 形式で記録し disqualified が true になる', () => {
    const collector = createErrorCollector();

    collector.recordResponse(observedResponse(500, 'POST', 'http://127.0.0.1:3001/api/invoices'));
    collector.recordResponse(observedResponse(503, 'GET', 'http://127.0.0.1:3001/api/health'));
    collector.recordResponse(observedResponse(600, 'GET', 'http://127.0.0.1:3001/api/proxy'));

    expect(collector.report()).toEqual({
      consoleErrors: [],
      pageErrors: [],
      serverErrors: [
        '500 POST http://127.0.0.1:3001/api/invoices',
        '503 GET http://127.0.0.1:3001/api/health',
        '600 GET http://127.0.0.1:3001/api/proxy',
      ],
      allowedServerErrors: [],
      disqualified: true,
    });
  });

  it('許可ルールに一致する 5xx は件数以内なら allowedServerErrors に入り disqualified が false になる', () => {
    const collector = createErrorCollector();

    collector.allowServerErrors(allowanceRule({ urlIncludes: '/api/external-sync', method: 'POST' }));
    collector.recordResponse(
      observedResponse(502, 'POST', 'http://127.0.0.1:3001/api/external-sync'),
    );

    expect(collector.report()).toEqual({
      consoleErrors: [],
      pageErrors: [],
      serverErrors: [],
      allowedServerErrors: ['502 POST http://127.0.0.1:3001/api/external-sync'],
      disqualified: false,
    });
  });

  it('許可ルールに一致しない別エンドポイントの 5xx は disqualified が true になる', () => {
    const collector = createErrorCollector();

    collector.allowServerErrors(allowanceRule({ urlIncludes: '/api/external-sync' }));
    collector.recordResponse(observedResponse(500, 'GET', 'http://127.0.0.1:3001/api/invoices'));

    expect(collector.report()).toEqual({
      consoleErrors: [],
      pageErrors: [],
      serverErrors: ['500 GET http://127.0.0.1:3001/api/invoices'],
      allowedServerErrors: [],
      disqualified: true,
    });
  });

  it('許可ルールのメソッドが異なる 5xx は許可されない', () => {
    const collector = createErrorCollector();

    collector.allowServerErrors(allowanceRule({ urlIncludes: '/api/external-sync', method: 'POST' }));
    collector.recordResponse(
      observedResponse(500, 'GET', 'http://127.0.0.1:3001/api/external-sync'),
    );

    expect(collector.report().serverErrors).toEqual([
      '500 GET http://127.0.0.1:3001/api/external-sync',
    ]);
    expect(collector.report().disqualified).toBe(true);
  });

  it('許可件数を超えた一致 5xx は disqualified が true になる', () => {
    const collector = createErrorCollector();

    collector.allowServerErrors(allowanceRule({ urlIncludes: '/api/items', count: 2 }));
    collector.recordResponse(observedResponse(500));
    collector.recordResponse(observedResponse(502));

    expect(collector.report().disqualified).toBe(false);

    collector.recordResponse(observedResponse(503));

    expect(collector.report()).toEqual({
      consoleErrors: [],
      pageErrors: [],
      serverErrors: ['503 GET http://127.0.0.1:3001/api/items'],
      allowedServerErrors: [
        '500 GET http://127.0.0.1:3001/api/items',
        '502 GET http://127.0.0.1:3001/api/items',
      ],
      disqualified: true,
    });
  });

  it('5xx の記録後に許可ルールを追加しても判定に反映される', () => {
    const collector = createErrorCollector();

    collector.recordResponse(observedResponse(500));
    collector.allowServerErrors(allowanceRule({ urlIncludes: '/api/items' }));

    expect(collector.report().disqualified).toBe(false);
  });

  it('サーバーエラーを許可していても console エラーがあれば disqualified が true になる', () => {
    const collector = createErrorCollector();

    collector.allowServerErrors(allowanceRule({ urlIncludes: '/api/items', count: 5 }));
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

describe('evaluateErrorCollectorReport', () => {
  it('収集状態から許可ルールを先頭から消費して判定し、同じ状態には同じ結果を返す', () => {
    const state = {
      consoleErrors: [],
      pageErrors: [],
      serverResponses: [
        observedResponse(500, 'GET', 'http://127.0.0.1:3001/api/a'),
        observedResponse(500, 'GET', 'http://127.0.0.1:3001/api/b'),
      ],
      allowanceRules: [allowanceRule({ urlIncludes: '/api/a' })],
    };

    const first = evaluateErrorCollectorReport(state);

    expect(first).toEqual({
      consoleErrors: [],
      pageErrors: [],
      serverErrors: ['500 GET http://127.0.0.1:3001/api/b'],
      allowedServerErrors: ['500 GET http://127.0.0.1:3001/api/a'],
      disqualified: true,
    });
    expect(evaluateErrorCollectorReport(state)).toEqual(first);
  });
});

describe('parseServerErrorAllowanceRule', () => {
  it('件数を省略すると 1 件として受け入れる', () => {
    expect(parseServerErrorAllowanceRule({ urlIncludes: '/api/items' })).toEqual(
      ok({ urlIncludes: '/api/items', count: 1 }),
    );
  });

  it('メソッドと上限 5 件までの件数を受け入れる', () => {
    expect(
      parseServerErrorAllowanceRule({ urlIncludes: '/api/items', method: 'POST', count: 5 }),
    ).toEqual(ok({ urlIncludes: '/api/items', method: 'POST', count: 5 }));
  });

  it('0 件・6 件以上・小数の件数は拒否する', () => {
    const invalidAllowance = err(
      newInvalidArgumentError('許可するサーバーエラー件数は1以上5以下の整数で指定してください'),
    );

    expect(parseServerErrorAllowanceRule({ urlIncludes: '/api/items', count: 0 })).toEqual(
      invalidAllowance,
    );
    expect(parseServerErrorAllowanceRule({ urlIncludes: '/api/items', count: 6 })).toEqual(
      invalidAllowance,
    );
    expect(parseServerErrorAllowanceRule({ urlIncludes: '/api/items', count: 1.5 })).toEqual(
      invalidAllowance,
    );
  });

  it('対象 URL の指定がない、または空文字なら拒否する', () => {
    const invalidUrlFragment = err(
      newInvalidArgumentError('5xx を許可する URL の部分文字列を指定してください'),
    );

    expect(parseServerErrorAllowanceRule({ count: 1 })).toEqual(invalidUrlFragment);
    expect(parseServerErrorAllowanceRule({ urlIncludes: '' })).toEqual(invalidUrlFragment);
  });

  it('未知のプロパティを含む入力は拒否する', () => {
    expect(
      parseServerErrorAllowanceRule({ urlIncludes: '/api/items', path: '/api' }).isErr(),
    ).toBe(true);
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

  it('600 以上の非標準ステータスも受け入れる', () => {
    expect(
      parseObservedResponse({ status: 999, method: 'GET', url: 'http://127.0.0.1:3001/api/x' }),
    ).toEqual(ok({ status: 999, method: 'GET', url: 'http://127.0.0.1:3001/api/x' }));
  });

  it('範囲外のステータスコードは拒否する', () => {
    const invalidStatus = err(
      newInvalidArgumentError('HTTP ステータスコードは100以上999以下の整数で指定してください'),
    );

    expect(
      parseObservedResponse({ status: 99, method: 'GET', url: 'http://127.0.0.1:3001/api/items' }),
    ).toEqual(invalidStatus);
    expect(
      parseObservedResponse({ status: 1000, method: 'GET', url: 'http://127.0.0.1:3001/api/items' }),
    ).toEqual(invalidStatus);
  });

  it('未知のプロパティを含む入力は拒否する', () => {
    expect(
      parseObservedResponse({
        status: 500,
        method: 'GET',
        url: 'http://127.0.0.1:3001/api/items',
        headers: {},
      }).isErr(),
    ).toBe(true);
  });
});
