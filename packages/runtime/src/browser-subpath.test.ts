import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

const PackageExportsSchema = z.object({
  exports: z.record(z.string(), z.union([z.string(), z.object({ import: z.string().optional() })])),
});

const readBrowserSubpathFiles = (): readonly string[] => {
  const parsed = PackageExportsSchema.safeParse(
    JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')),
  );
  if (!parsed.success) {
    throw new Error(`Invalid runtime package.json: ${parsed.error.message}`);
  }
  return Object.entries(parsed.data.exports)
    .filter(([key]) => key !== '.')
    .map(([, entry]) => (typeof entry === 'string' ? entry : (entry.import ?? '')))
    .filter((target) => target.startsWith('./dist/'))
    .map((target) => target.replace(/^\.\/dist\//, '').replace(/\.js$/, '.ts'))
    .sort();
};

const browserSubpathFiles = readBrowserSubpathFiles();

const specifierPattern =
  /(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]|import\s+['"]([^'"]+)['"]/g;

const serverOnlyPattern = /^(?:drizzle-orm(?:\/|$)|node:)/;

const readSpecifiers = (fileName: string): readonly string[] =>
  Array.from(
    readFileSync(new URL(`./${fileName}`, import.meta.url), 'utf8').matchAll(specifierPattern),
    (match) => match[1] ?? match[2] ?? '',
  );

const localFileName = (specifier: string): string =>
  specifier.replace(/^\.\//, '').replace(/\.(?:js|ts)$/, '.ts');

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

  it('package.json の非ルート exports からブラウザ安全サブパス一覧を導出できる', () => {
    expect(browserSubpathFiles).toEqual([
      'auth-context.type.ts',
      'http-error.type.ts',
      'pagination.browser.ts',
    ]);
  });

  it.each(browserSubpathFiles)(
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
