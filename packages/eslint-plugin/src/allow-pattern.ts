import { normalizeFilename } from './ast.ts';

const ALLOW_SEGMENT = '[A-Za-z0-9_-][A-Za-z0-9_.-]*';

const SOURCE_FILE_SEGMENT = `${ALLOW_SEGMENT}\\.[cm]?[jt]sx?`;

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const newSafeAllowPattern = (directoryNames: readonly string[]): string =>
  `^(?:${ALLOW_SEGMENT}/)+(?:${[
    SOURCE_FILE_SEGMENT,
    ...directoryNames.filter((name) => name !== '').map((name) => `${escapeRegExp(name)}/`),
  ].join('|')})$`;

export const SAFE_ALLOW_PATTERN = newSafeAllowPattern([]);

const matchesAllowPattern = (normalizedFilename: string, pattern: string): boolean =>
  pattern.endsWith('/')
    ? normalizedFilename.startsWith(pattern) || normalizedFilename.includes(`/${pattern}`)
    : normalizedFilename === pattern || normalizedFilename.endsWith(`/${pattern}`);

export const isAllowedFile = (
  filename: string,
  allowList: readonly string[] | undefined,
): boolean => {
  const normalizedFilename = normalizeFilename(filename);
  return (allowList ?? []).some((pattern) => matchesAllowPattern(normalizedFilename, pattern));
};
