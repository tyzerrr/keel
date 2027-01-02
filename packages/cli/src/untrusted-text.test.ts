import { describe, expect, it } from 'vitest';
import { formatUntrustedNames, formatUntrustedText } from './untrusted-text.ts';

const newNames = (count: number): readonly string[] =>
  Array.from({ length: count }, (_, index) => `n${index}`);

describe('formatUntrustedNames', () => {
  it('名前を 1 つずつ囲んで並べる', () => {
    expect(formatUntrustedNames(['a', '日本語 b'])).toBe('`"a"`, `"日本語 b"`');
  });

  it('20 件までは全部、21 件からは残りの数だけを出す', () => {
    expect(formatUntrustedNames(newNames(20))).not.toContain('ほか');
    expect(formatUntrustedNames(newNames(20))).toContain('"n19"');
    expect(formatUntrustedNames(newNames(23))).toContain('"n19"` ほか 3 件');
    expect(formatUntrustedNames(newNames(23))).not.toContain('n20');
  });

  it('1 つの名前は 100 文字までにし、文字の途中で切らない', () => {
    expect(formatUntrustedNames(['𠮷'.repeat(100)])).toBe(`\`"${'𠮷'.repeat(100)}"\``);
    expect(formatUntrustedNames(['𠮷'.repeat(101)])).toBe(`\`"${'𠮷'.repeat(100)}…"\``);
  });

  it.each([
    { name: '改行', text: 'a\nb', expected: '`"a\\nb"`' },
    { name: '囲みを閉じる記号', text: 'a`b', expected: '`"a\\u{60}b"`' },
    { name: '表の列を分ける記号', text: '|a|', expected: '`"\\u{7c}a\\u{7c}"`' },
    { name: '行を分ける文字', text: 'a\u2028b\u2029c', expected: '`"a\\u{2028}b\\u{2029}c"`' },
    { name: '並びを変える文字', text: 'a\u202eb', expected: '`"a\\u{202e}b"`' },
    { name: '制御文字', text: 'a\u0085\u001bb', expected: '`"a\\u{85}\\u001bb"`' },
  ])('$name を、見える形に直す', ({ text, expected }) => {
    expect(formatUntrustedNames([text])).toBe(expected);
  });
});

describe('formatUntrustedText', () => {
  it('長い文を 1,000 文字で切り、1 行の囲みにする', () => {
    expect(formatUntrustedText('a\n@b')).toBe('`"a\\n@b"`');
    expect(formatUntrustedText('a | b')).toBe('`"a \\u{7c} b"`');
    expect(formatUntrustedText('x'.repeat(1_000))).toBe(`\`"${'x'.repeat(1_000)}"\``);
    expect(formatUntrustedText('x'.repeat(1_001))).toBe(`\`"${'x'.repeat(1_000)}…"\``);
  });
});
