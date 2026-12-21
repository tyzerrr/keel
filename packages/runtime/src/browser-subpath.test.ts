import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import * as tableSubpath from './table.ts';

const BROWSER_SUBPATH_KEYS = ['./auth-context', './http-error', './pagination'];

const ExportConditionsSchema = z.object({
  types: z.string().optional(),
  import: z.string().optional(),
  default: z.string().optional(),
});

const PackageExportsSchema = z.object({
  exports: z.record(z.string(), z.union([z.string(), ExportConditionsSchema])),
});

const readPackageExports = (): z.infer<typeof PackageExportsSchema>['exports'] => {
  const parsed = PackageExportsSchema.safeParse(
    JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')),
  );
  if (!parsed.success) {
    throw new Error(`Invalid runtime package.json: ${parsed.error.message}`);
  }
  return parsed.data.exports;
};

const packageExports = readPackageExports();

const readBrowserSubpathFiles = (): readonly string[] =>
  Object.entries(packageExports)
    .filter(([key]) => BROWSER_SUBPATH_KEYS.includes(key))
    .map(([, entry]) => (typeof entry === 'string' ? entry : (entry.import ?? '')))
    .filter((target) => target.startsWith('./dist/'))
    .map((target) => target.replace(/^\.\/dist\//, '').replace(/\.js$/, '.ts'))
    .sort();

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

  it('package.json の exports から明示したブラウザ安全サブパス一覧を導出できる', () => {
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

  it('./table と今後の ./http はブラウザ安全サブパスとして扱わない', () => {
    expect(BROWSER_SUBPATH_KEYS).not.toContain('./table');
    expect(BROWSER_SUBPATH_KEYS).not.toContain('./http');
    expect(browserSubpathFiles).not.toContain('table.ts');
  });

  it('サーバー専用の table サブパスは drizzle-orm に到達する', () => {
    expect(
      collectExternalSpecifiers('table.ts').filter((specifier) =>
        serverOnlyPattern.test(specifier),
      ),
    ).not.toEqual([]);
  });
});

describe('server-only table subpath', () => {
  it('package.json の exports に default 条件付きで ./table を宣言する', () => {
    expect(packageExports['./table']).toEqual({
      types: './dist/table.d.ts',
      import: './dist/table.js',
      default: './dist/table.js',
    });
  });

  it.each(Object.entries(packageExports))(
    '%s は import と同じ default 条件を持つ',
    (_key, entry) => {
      expect(entry).toEqual(
        expect.objectContaining({ import: expect.stringMatching(/^\.\/dist\//) }),
      );
      expect(typeof entry === 'string' ? entry : entry.default).toBe(
        typeof entry === 'string' ? entry : entry.import,
      );
    },
  );

  it('table サブパスは keelBaseColumns と escapeLikePattern を公開する', () => {
    expect(tableSubpath.keelBaseColumns).toBeTypeOf('function');
    expect(tableSubpath.escapeLikePattern).toBeTypeOf('function');
    expect(tableSubpath.escapeLikePattern('a%b')).toBe('a\\%b');
  });
});
