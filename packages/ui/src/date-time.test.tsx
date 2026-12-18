import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, expectTypeOf, it } from 'vitest';
import { DateTime, parseIsoDateTime } from './date-time.js';
import type { IsoDateTime } from './date-time.type.js';

afterEach(cleanup);

describe('parseIsoDateTime', () => {
  it('オフセット付きの ISO-8601 文字列を IsoDateTime に変換する', () => {
    const utcResult = parseIsoDateTime('2026-01-01T15:30:00Z');
    expect(utcResult.isOk()).toBe(true);
    expect(utcResult._unsafeUnwrap()).toBe('2026-01-01T15:30:00Z');

    const jstResult = parseIsoDateTime('2026-01-02T00:30:00+09:00');
    expect(jstResult.isOk()).toBe(true);
    expect(jstResult._unsafeUnwrap()).toBe('2026-01-02T00:30:00+09:00');
  });

  it('オフセットの無い日時や不正な文字列は InvalidIsoDateTime エラーを返す', () => {
    const noOffset = parseIsoDateTime('2026-01-01T15:30:00');
    expect(noOffset.isErr()).toBe(true);
    expect(noOffset._unsafeUnwrapErr().kind).toBe('InvalidIsoDateTime');

    const invalid = parseIsoDateTime('not-a-date');
    expect(invalid.isErr()).toBe(true);
    expect(invalid._unsafeUnwrapErr().kind).toBe('InvalidIsoDateTime');

    const invalidDate = parseIsoDateTime('2026-02-30T10:00:00Z');
    expect(invalidDate.isErr()).toBe(true);
    expect(invalidDate._unsafeUnwrapErr().kind).toBe('InvalidIsoDateTime');
  });

  it('IsoDateTime は素の文字列と取り違えられない', () => {
    expectTypeOf<string>().not.toExtend<IsoDateTime>();
  });
});

describe('DateTime', () => {
  it('UTC と JST で日付が変わる時刻を常に Asia/Tokyo の日時で描画する', () => {
    const iso = parseIsoDateTime('2026-01-01T15:30:00Z')._unsafeUnwrap();
    render(<DateTime testId="invoice.issued-at" value={iso} />);

    const time = screen.getByTestId('invoice.issued-at');
    expect(time.tagName).toBe('TIME');
    expect(time.textContent).toBe('2026/01/02 00:30');
    expect(time.getAttribute('dateTime')).toBe('2026-01-01T15:30:00.000Z');
  });

  it('format=date のとき年またぎの時刻も Asia/Tokyo の日付で描画する', () => {
    const date = new Date('2026-12-31T15:00:00Z');
    render(<DateTime testId="invoice.due-date" value={date} format="date" />);

    const time = screen.getByTestId('invoice.due-date');
    expect(time.tagName).toBe('TIME');
    expect(time.textContent).toBe('2027/01/01');
    expect(time.getAttribute('dateTime')).toBe('2026-12-31T15:00:00.000Z');
  });

  it('UTC と異なるオフセット付きの ISO-8601 文字列も Asia/Tokyo に変換して描画する', () => {
    const iso = parseIsoDateTime('2026-03-10T10:15:00-05:00')._unsafeUnwrap();
    render(<DateTime testId="invoice.updated-at" value={iso} />);

    const time = screen.getByTestId('invoice.updated-at');
    expect(time.textContent).toBe('2026/03/11 00:15');
  });

  it('null・undefined・無効な Date のときは既定または指定の fallback を描画する', () => {
    render(
      <>
        <DateTime testId="invoice.null-at" value={null} />
        <DateTime testId="invoice.undef-at" value={undefined} fallback="未設定" />
        <DateTime testId="invoice.invalid-at" value={new Date('invalid')} fallback="不明" />
      </>,
    );

    const nullEl = screen.getByTestId('invoice.null-at');
    expect(nullEl.tagName).toBe('SPAN');
    expect(nullEl.textContent).toBe('-');

    const undefEl = screen.getByTestId('invoice.undef-at');
    expect(undefEl.tagName).toBe('SPAN');
    expect(undefEl.textContent).toBe('未設定');

    const invalidEl = screen.getByTestId('invoice.invalid-at');
    expect(invalidEl.tagName).toBe('SPAN');
    expect(invalidEl.textContent).toBe('不明');
  });
});
