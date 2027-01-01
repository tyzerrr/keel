const MAX_LISTED_NAMES = 20;

const MAX_NAME_LENGTH = 100;

const MAX_TEXT_LENGTH = 1_000;

const INVISIBLE_OR_CLOSING = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}`]/gu;

const quote = (text: string, maxLength: number): string => {
  const characters = [...text];
  const shown =
    characters.length > maxLength ? `${characters.slice(0, maxLength).join('')}…` : text;
  const visible = JSON.stringify(shown).replaceAll(
    INVISIBLE_OR_CLOSING,
    (character) => `\\u{${character.codePointAt(0)?.toString(16)}}`,
  );
  return `\`${visible}\``;
};

export const formatUntrustedText = (text: string): string => quote(text, MAX_TEXT_LENGTH);

export const formatUntrustedNames = (names: readonly string[]): string => {
  const listed = names
    .slice(0, MAX_LISTED_NAMES)
    .map((name) => quote(name, MAX_NAME_LENGTH))
    .join(', ');
  return names.length > MAX_LISTED_NAMES
    ? `${listed} ほか ${names.length - MAX_LISTED_NAMES} 件`
    : listed;
};
