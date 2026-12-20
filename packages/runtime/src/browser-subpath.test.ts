import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const specifierPattern =
  /(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]|import\s+['"]([^'"]+)['"]/g;

const serverOnlyPattern = /^(?:drizzle-orm(?:\/|$)|node:)/;

const readSpecifiers = (fileName: string): readonly string[] =>
  Array.from(
    readFileSync(new URL(`./${fileName}`, import.meta.url), 'utf8').matchAll(specifierPattern),
    (match) => match[1] ?? match[2] ?? '',
  );

const localFileName = (specifier: string): string =>
  specifier.replace(/^\.\//, '').replace(/\.js$/, '.ts');

const collectExternalSpecifiers = (
  fileName: string,
  visited: ReadonlySet<string> = new Set(),
): readonly string[] =>
  visited.has(fileName)
    ? []
    : readSpecifiers(fileName).flatMap((specifier) =>
        specifier.startsWith('./')
          ? collectExternalSpecifiers(localFileName(specifier), new Set([...visited, fileName]))
          : [specifier],
      );

describe('browser-safe subpath entries', () => {
  it('サーバー専用モジュールからは drizzle-orm への到達を検出できる', () => {
    expect(
      collectExternalSpecifiers('scoped-repo.ts').filter((specifier) =>
        serverOnlyPattern.test(specifier),
      ),
    ).not.toEqual([]);
  });

  it('QA シードモジュールからは node:crypto への到達を検出できる', () => {
    expect(collectExternalSpecifiers('qa-seed.ts')).toContain('node:crypto');
  });

  it('公開エントリは QA シード経由で node:crypto に到達するサーバー専用モジュールである', () => {
    expect(
      collectExternalSpecifiers('index.ts').filter((specifier) => specifier.startsWith('node:')),
    ).toContain('node:crypto');
  });

  it.each(['http-error.type.ts', 'pagination.browser.ts'])(
    '%s は推移的にも drizzle-orm や node: 組み込みモジュールを import しない',
    (fileName) => {
      expect(
        collectExternalSpecifiers(fileName).filter((specifier) =>
          serverOnlyPattern.test(specifier),
        ),
      ).toEqual([]);
    },
  );
});
