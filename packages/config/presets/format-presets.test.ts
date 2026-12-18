import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const presetsDir = dirname(fileURLToPath(import.meta.url));
const packageDir = resolve(presetsDir, '..');

const readJsonFile = (filePath: string): unknown => JSON.parse(readFileSync(filePath, 'utf8'));

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

describe('フォーマット・型設定プリセット', () => {
  it('package.json が 8a グループの 3 つのプリセットを exports で公開している', () => {
    const pkg = readJsonFile(join(packageDir, 'package.json'));
    expect(isRecord(pkg)).toBe(true);
    if (!isRecord(pkg)) {
      return;
    }

    expect(pkg.name).toBe('@keel/config');
    expect(pkg.type).toBe('module');
    expect(isRecord(pkg.exports)).toBe(true);
    if (!isRecord(pkg.exports)) {
      return;
    }

    const expectedExports: readonly [string, string][] = [
      ['./biome.json', './presets/biome.json'],
      ['./oxlint.json', './presets/oxlint.json'],
      ['./tsconfig.base.json', './presets/tsconfig.base.json'],
    ];

    for (const [subpath, target] of expectedExports) {
      expect(pkg.exports[subpath]).toBe(target);
      expect(existsSync(resolve(packageDir, target))).toBe(true);
    }
  });

  it('biome.json が Biome v2 形式でフォーマット設定と除外パターンを定義している', () => {
    const config = readJsonFile(join(presetsDir, 'biome.json'));
    expect(isRecord(config)).toBe(true);
    if (!isRecord(config)) {
      return;
    }

    expect(config.$schema).toBe('https://biomejs.dev/schemas/2.6.11/schema.json');
    expect(config.formatter).toEqual({
      enabled: true,
      indentStyle: 'space',
      indentWidth: 2,
      lineWidth: 100,
    });
    expect(config.linter).toEqual({ enabled: false });
    expect(config.javascript).toEqual({
      formatter: {
        quoteStyle: 'single',
        semicolons: 'always',
        trailingCommas: 'all',
      },
    });

    expect(isRecord(config.files)).toBe(true);
    if (!isRecord(config.files)) {
      return;
    }

    expect(config.files.ignore).toBeUndefined();
    expect(Array.isArray(config.files.includes)).toBe(true);
    expect(config.files.includes).toEqual(
      expect.arrayContaining([
        '**',
        '!**/node_modules',
        '!**/dist',
        '!**/routeTree.gen.ts',
        '!**/playwright-report',
        '!**/test-results',
        '!**/docs',
      ]),
    );
  });

  it('oxlint.json がカテゴリ・ルール・除外パターンを定義している', () => {
    const config = readJsonFile(join(presetsDir, 'oxlint.json'));
    expect(isRecord(config)).toBe(true);
    if (!isRecord(config)) {
      return;
    }

    expect(config.categories).toEqual({
      correctness: 'error',
      suspicious: 'error',
    });
    expect(config.rules).toEqual({
      'typescript/no-explicit-any': 'error',
      'no-console': 'off',
    });
    expect(Array.isArray(config.ignorePatterns)).toBe(true);
    expect(config.ignorePatterns).toEqual(
      expect.arrayContaining([
        '**/dist/**',
        '**/node_modules/**',
        '**/routeTree.gen.ts',
        '**/playwright-report/**',
        '**/test-results/**',
      ]),
    );
  });

  it('tsconfig.base.json を TypeScript API がエラーなく読み込める', () => {
    const tsconfigPath = join(presetsDir, 'tsconfig.base.json');
    const readResult = ts.readConfigFile(tsconfigPath, (filePath) => ts.sys.readFile(filePath));

    expect(readResult.error).toBeUndefined();
    expect(isRecord(readResult.config)).toBe(true);

    const parseHost: ts.ParseConfigHost = {
      useCaseSensitiveFileNames: ts.sys.useCaseSensitiveFileNames,
      readDirectory: () => [join(presetsDir, 'sample.ts')],
      fileExists: (filePath) => ts.sys.fileExists(filePath),
      readFile: (filePath) => ts.sys.readFile(filePath),
    };

    const parsed = ts.parseJsonConfigFileContent(
      readResult.config,
      parseHost,
      presetsDir,
      undefined,
      tsconfigPath,
    );

    expect(parsed.errors).toEqual([]);
    expect(parsed.options.target).toBe(ts.ScriptTarget.ES2024);
    expect(parsed.options.module).toBe(ts.ModuleKind.ESNext);
    expect(parsed.options.moduleResolution).toBe(ts.ModuleResolutionKind.Bundler);
    expect(parsed.options.strict).toBe(true);
    expect(parsed.options.noUncheckedIndexedAccess).toBe(true);
    expect(parsed.options.noImplicitOverride).toBe(true);
    expect(parsed.options.skipLibCheck).toBe(true);
    expect(parsed.options.esModuleInterop).toBe(true);
    expect(parsed.options.resolveJsonModule).toBe(true);
    expect(parsed.options.isolatedModules).toBe(true);
  });
});
