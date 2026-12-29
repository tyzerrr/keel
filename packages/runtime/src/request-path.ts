const NON_CANONICAL_PERCENT_PATTERN = /%(?!25)/;

const isControlCodePoint = (code: number): boolean => code <= 0x1f || code === 0x7f;

const hasControlCharacter = (path: string): boolean =>
  Array.from(path).some((char) => {
    const code = char.codePointAt(0);
    return code !== undefined && isControlCodePoint(code);
  });

export const isCanonicalRequestPath = (path: string): boolean =>
  !NON_CANONICAL_PERCENT_PATTERN.test(path) && !hasControlCharacter(path);
