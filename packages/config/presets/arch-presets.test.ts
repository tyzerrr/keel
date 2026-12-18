import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import extractDepcruiseConfig from 'dependency-cruiser/config-utl/extract-depcruise-config';
import { ESLint } from 'eslint';
import { load as loadYaml } from 'js-yaml';
import { describe, expect, it } from 'vitest';

const presetsDir = dirname(fileURLToPath(import.meta.url));
const packageDir = resolve(presetsDir, '..');
const requireFromPresets = createRequire(import.meta.url);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const collectRuleIds = (results: readonly ESLint.LintResult[]): ReadonlySet<string> =>
  new Set(
    results.flatMap((result) =>
      result.messages
        .map((message) => message.ruleId)
        .filter((ruleId): ruleId is string => typeof ruleId === 'string'),
    ),
  );

describe('アーキテクチャ・Lint プリセット', () => {
  it('package.json が 9a グループの 3 つのプリセットと @keel/eslint-plugin 依存を公開している', () => {
    const pkg: unknown = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'));
    expect(isRecord(pkg)).toBe(true);
    if (!isRecord(pkg)) {
      return;
    }

    expect(isRecord(pkg.exports)).toBe(true);
    if (!isRecord(pkg.exports)) {
      return;
    }

    const expectedExports: readonly [string, string][] = [
      ['./eslint', './presets/eslint.config.mjs'],
      ['./depcruise', './presets/dependency-cruiser.cjs'],
      ['./ls-lint.yaml', './presets/ls-lint.yaml'],
    ];

    for (const [subpath, target] of expectedExports) {
      expect(pkg.exports[subpath]).toBe(target);
      expect(existsSync(resolve(packageDir, target))).toBe(true);
    }

    expect(isRecord(pkg.dependencies)).toBe(true);
    if (!isRecord(pkg.dependencies)) {
      return;
    }

    expect(pkg.dependencies['@keel/eslint-plugin']).toBe('workspace:*');
  });

  it('eslint.config.mjs が @keel ルールと関数型ガードレールの違反を検出し正常コードを通す', async () => {
    const mod = await import('./eslint.config.mjs');
    const presetConfig = mod.default;

    expect(Array.isArray(presetConfig)).toBe(true);
    expect(typeof mod.newKeelEslintConfig).toBe('function');

    const eslint = new ESLint({
      cwd: '/repo',
      overrideConfigFile: true,
      overrideConfig: presetConfig,
    });

    const badTsCode = [
      '// stale comment',
      "import { safeTry } from 'neverthrow';",
      "import { db } from '../../db/client.js';",
      'db.delete(invoices);',
      "const col = timestamp('created_at');",
      'class BadService {',
      '  run() {',
      '    try {',
      '      return this;',
      '    } catch {',
      '      throw new Error("boom");',
      '    }',
      '  }',
      '}',
      'const rejected = Promise.reject("ng");',
      'const casted = col as string;',
      'function* gen() { yield 1; }',
      'const unwrapped = safeTry._unsafeUnwrap();',
      'export { BadService, rejected, casted, gen, unwrapped };',
    ].join('\n');

    const badTsResults = await eslint.lintText(badTsCode, {
      filePath: '/repo/apps/api/src/features/invoice/service.ts',
    });
    const badTsRules = collectRuleIds(badTsResults);

    expect(badTsRules.has('@keel/no-comments')).toBe(true);
    expect(badTsRules.has('@keel/no-raw-db')).toBe(true);
    expect(badTsRules.has('@keel/no-physical-delete')).toBe(true);
    expect(badTsRules.has('@keel/no-naive-timestamp')).toBe(true);
    expect(badTsRules.has('functional/no-classes')).toBe(true);
    expect(badTsRules.has('functional/no-this-expressions')).toBe(true);
    expect(badTsRules.has('functional/no-throw-statements')).toBe(true);
    expect(badTsRules.has('functional/no-try-statements')).toBe(true);
    expect(badTsRules.has('functional/no-promise-reject')).toBe(true);
    expect(badTsRules.has('@typescript-eslint/consistent-type-assertions')).toBe(true);
    expect(badTsRules.has('no-restricted-syntax')).toBe(true);
    expect(badTsRules.has('no-restricted-imports')).toBe(true);
    expect(badTsRules.has('no-restricted-properties')).toBe(true);

    const badTsxCode =
      'export const View = ({ d }: { readonly d: Date }) => <button>{d.toLocaleDateString()}</button>;\n';
    const badTsxResults = await eslint.lintText(badTsxCode, {
      filePath: '/repo/apps/web/src/features/invoice/invoice-view.tsx',
    });
    const badTsxRules = collectRuleIds(badTsxResults);

    expect(badTsxRules.has('@keel/no-raw-form-elements')).toBe(true);
    expect(badTsxRules.has('@keel/no-raw-date-format')).toBe(true);

    const badTypeCode = 'export type Invoice = { readonly title: string };\n';
    const badTypeResults = await eslint.lintText(badTypeCode, {
      filePath: '/repo/apps/api/src/features/invoice/invoice.type.ts',
    });
    expect(collectRuleIds(badTypeResults).has('no-restricted-syntax')).toBe(true);

    const testFileCode = [
      'export const assertResult = (res: { readonly _unsafeUnwrap: () => unknown }) => {',
      '  const value = res._unsafeUnwrap();',
      '  if (!value) {',
      '    throw new Error("missing");',
      '  }',
      '  return value;',
      '};',
    ].join('\n');
    const testFileResults = await eslint.lintText(testFileCode, {
      filePath: '/repo/apps/api/src/features/invoice/service.test.ts',
    });
    expect(testFileResults.flatMap((result) => result.messages)).toEqual([]);

    const goodTsCode = 'export const identity = <T>(value: T): T => value;\n';
    const goodTsResults = await eslint.lintText(goodTsCode, {
      filePath: '/repo/apps/api/src/features/invoice/service.ts',
    });
    expect(goodTsResults.flatMap((result) => result.messages)).toEqual([]);

    const goodTsxCode =
      'export const InvoiceBadge = ({ label }: { readonly label: unknown }) => <span data-testid="invoice-badge">{String(label)}</span>;\n';
    const goodTsxResults = await eslint.lintText(goodTsxCode, {
      filePath: '/repo/apps/web/src/features/invoice/invoice-badge.tsx',
    });
    expect(goodTsxResults.flatMap((result) => result.messages)).toEqual([]);

    const customEslint = new ESLint({
      cwd: '/repo',
      overrideConfigFile: true,
      overrideConfig: mod.newKeelEslintConfig(['**/generated/**']),
    });
    expect(
      await customEslint.isPathIgnored('/repo/apps/web/src/generated/client.ts'),
    ).toBe(true);
  });

  it('dependency-cruiser.cjs を require と dependency-cruiser 本体の両方で読み込める', async () => {
    const configPath = join(presetsDir, 'dependency-cruiser.cjs');
    const loaded: unknown = requireFromPresets(configPath);

    expect(isRecord(loaded)).toBe(true);
    if (!isRecord(loaded)) {
      return;
    }

    expect(Array.isArray(loaded.forbidden)).toBe(true);
    if (!Array.isArray(loaded.forbidden)) {
      return;
    }

    const ruleNames = loaded.forbidden
      .filter(isRecord)
      .map((rule) => rule.name)
      .filter((name): name is string => typeof name === 'string');

    expect(ruleNames).toEqual([
      'no-circular',
      'api-routes-no-direct-repository',
      'api-no-cross-feature-repository',
      'web-no-cross-feature-imports',
      'shared-must-not-import-apps',
    ]);

    expect(isRecord(loaded.options)).toBe(true);

    const extracted = await extractDepcruiseConfig(configPath);
    expect(extracted.forbidden?.map((rule) => rule.name)).toEqual(ruleNames);
  });

  it('ls-lint.yaml が YAML として解析でき kebab-case とリポジトリの命名規約を許可している', () => {
    const raw = readFileSync(join(presetsDir, 'ls-lint.yaml'), 'utf8');
    const parsed: unknown = loadYaml(raw);

    expect(isRecord(parsed)).toBe(true);
    if (!isRecord(parsed)) {
      return;
    }

    expect(isRecord(parsed.ls)).toBe(true);
    if (!isRecord(parsed.ls)) {
      return;
    }

    expect(parsed.ls['apps/api/src']).toEqual({
      '.dir': 'kebab-case',
      '.ts': 'kebab-case',
      '.type.ts': 'kebab-case',
      '.test.ts': 'kebab-case',
    });
    expect(parsed.ls['apps/web/src/features']).toEqual({
      '.dir': 'kebab-case',
      '.ts': 'kebab-case',
      '.type.ts': 'kebab-case',
      '.test.ts': 'kebab-case',
      '.tsx': 'kebab-case',
      '.test.tsx': 'kebab-case',
    });
    expect(parsed.ls['packages/shared/src']).toEqual({
      '.dir': 'kebab-case',
      '.ts': 'kebab-case',
      '.type.ts': 'kebab-case',
      '.test.ts': 'kebab-case',
      '.tsx': 'kebab-case',
      '.test.tsx': 'kebab-case',
    });

    expect(Array.isArray(parsed.ignore)).toBe(true);
    expect(parsed.ignore).toEqual(
      expect.arrayContaining([
        'node_modules',
        'dist',
        '.git',
        'apps/web/src/routes',
        'apps/web/src/routeTree.gen.ts',
      ]),
    );
  });
});
