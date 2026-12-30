import { describe, expect, it } from 'vitest';
import {
  isComponentName,
  isComponentWrapperName,
  isElementFactoryName,
  isHookName,
} from './react-name.ts';

describe('isComponentName', () => {
  it.each([
    ['InvoiceList', true],
    ['A', true],
    ['invoiceList', false],
    ['_Invoice', false],
    ['', false],
    [null, false],
  ])('%j の判定は %s になる', (name, expected) => {
    expect(isComponentName(name)).toBe(expected);
  });
});

describe('isHookName', () => {
  it.each([
    ['useQuery', true],
    ['use2fa', true],
    ['use', false],
    ['user', false],
    ['reuseQuery', false],
    ['UseQuery', false],
    [null, false],
  ])('%j の判定は %s になる', (name, expected) => {
    expect(isHookName(name)).toBe(expected);
  });
});

describe('isComponentWrapperName', () => {
  it.each([
    ['memo', true],
    ['forwardRef', true],
    ['lazy', false],
    ['useMemo', false],
    [null, false],
  ])('%j の判定は %s になる', (name, expected) => {
    expect(isComponentWrapperName(name)).toBe(expected);
  });
});

describe('isElementFactoryName', () => {
  it.each([
    ['createElement', true],
    ['jsx', true],
    ['jsxs', true],
    ['jsxDEV', true],
    ['cloneElement', false],
    [null, false],
  ])('%j の判定は %s になる', (name, expected) => {
    expect(isElementFactoryName(name)).toBe(expected);
  });
});
