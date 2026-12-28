import { describe, expect, it } from 'vitest';
import { isCanonicalRequestPath } from './request-path.ts';

describe('isCanonicalRequestPath', () => {
  it.each([
    '/api/items/1',
    '/api/items/a:b',
    '/api/items/a@b',
    '/api/items/a+b',
    '/api/items/a,b',
    '/api/items/a=b',
    '/api/items/a$b',
    '/api/items/a&b',
    '/api/items/a;b',
    '/api/items/%25',
    '/api/items/%2525',
    '/api/items/%252F',
    '/api/items/%25%25',
    '/api/items/%252',
    '/api/items/あ',
    '/api/items/a b',
    '/api/items/a~b',
    '/',
  ] as const)('正規表記のパス %s を許可する', (path) => {
    expect(isCanonicalRequestPath(path)).toBe(true);
  });

  it.each([
    '/api/items/a%3Ab',
    '/api/items/a%3ab',
    '/api/items/1%2F2',
    '/api/items/1%2f2',
    '/api/items/%',
    '/api/items/%2',
    '/api/items/%zz',
    '/api/items/%E3%81',
    '/api/items/%25%2F',
    '/api/items/%25%',
    '/api/items/%%25',
  ] as const)('%25 以外の % を含むパス %s を拒否する', (path) => {
    expect(isCanonicalRequestPath(path)).toBe(false);
  });

  it('U+0000 から U+001F および U+007F のすべての制御文字を拒否する', () => {
    const controlCodePoints = [...Array.from({ length: 0x20 }, (_, index) => index), 0x7f];

    for (const codePoint of controlCodePoints) {
      expect(isCanonicalRequestPath(`/api/items/a${String.fromCodePoint(codePoint)}b`)).toBe(false);
    }
  });

  it('制御文字に隣接する印字可能文字 U+0020・U+007E・U+0080 は許可する', () => {
    expect(isCanonicalRequestPath(`/api/items/a${String.fromCodePoint(0x20)}b`)).toBe(true);
    expect(isCanonicalRequestPath(`/api/items/a${String.fromCodePoint(0x7e)}b`)).toBe(true);
    expect(isCanonicalRequestPath(`/api/items/a${String.fromCodePoint(0x80)}b`)).toBe(true);
  });
});
