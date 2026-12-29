import { describe, expect, it } from 'vitest';
import { isAllowedFile, newSafeAllowPattern, SAFE_ALLOW_PATTERN } from './allow-pattern.ts';

describe('SAFE_ALLOW_PATTERN', () => {
  it.each([
    ['src/main.ts'],
    ['apps/api/src/bin.mts'],
    ['src/virtual.d.ts'],
    ['src/virtual.d.cts'],
    ['src/View.tsx'],
    ['src/legacy.cjs'],
  ])('ディレクトリ付きの具体的なファイル %s を受け入れる', (value) => {
    expect(new RegExp(SAFE_ALLOW_PATTERN).test(value)).toBe(true);
  });

  it.each([
    [''],
    ['main.ts'],
    ['src/'],
    ['src/**/*.ts'],
    ['src/*.ts'],
    ['/src/main.ts'],
    ['../src/main.ts'],
    ['src/.ts'],
    ['src/main.json'],
    ['.ts'],
    ['db/'],
  ])('広すぎる指定やソース以外の指定 %j を拒否する', (value) => {
    expect(new RegExp(SAFE_ALLOW_PATTERN).test(value)).toBe(false);
  });
});

describe('newSafeAllowPattern', () => {
  it('名前を挙げたディレクトリだけを末尾に許す', () => {
    const pattern = new RegExp(newSafeAllowPattern(['db']));

    expect(pattern.test('packages/runtime/src/db/')).toBe(true);
    expect(pattern.test('src/db/client.ts')).toBe(true);
    expect(pattern.test('db/')).toBe(false);
    expect(pattern.test('src/')).toBe(false);
    expect(pattern.test('src/mydb/')).toBe(false);
  });

  it('ディレクトリ名のドットは文字どおりのドットだけに一致する', () => {
    const pattern = new RegExp(newSafeAllowPattern(['db.v1']), 'u');

    expect(pattern.test('src/db.v1/')).toBe(true);
    expect(pattern.test('src/dbXv1/')).toBe(false);
    expect(pattern.test('src/db-v1/')).toBe(false);
  });

  it.each([
    ['.*', 'src/anything/'],
    ['db|src/lib', 'src/db'],
    ['(', 'src/db/'],
    ['', 'src//'],
  ])('ディレクトリ名 %j を渡しても %s を許さない', (directoryName, value) => {
    expect(new RegExp(newSafeAllowPattern([directoryName]), 'u').test(value)).toBe(false);
  });
});

describe('isAllowedFile', () => {
  it.each([
    ['src/main.ts', ['src/main.ts']],
    ['/repo/src/main.ts', ['src/main.ts']],
    ['C:\\repo\\src\\main.ts', ['src/main.ts']],
    ['/repo/src/main.ts', ['src/other.ts', 'src/main.ts']],
    ['/repo/src/db/client.ts', ['src/db/']],
    ['src/db/nested/client.ts', ['src/db/']],
  ])('%s は %j で許可される', (filename, allowList) => {
    expect(isAllowedFile(filename, allowList)).toBe(true);
  });

  it.each([
    ['/repo/mysrc/main.ts', ['src/main.ts']],
    ['/repo/src/main.ts.bak', ['src/main.ts']],
    ['/repo/src/main.ts', ['src/main']],
    ['/repo/mysrc/db/client.ts', ['src/db/']],
    ['/repo/src/db.ts', ['src/db/']],
    ['/repo/src/main.ts', []],
    ['/repo/src/main.ts', undefined],
  ])('%s は %j で許可されない', (filename, allowList) => {
    expect(isAllowedFile(filename, allowList)).toBe(false);
  });
});
