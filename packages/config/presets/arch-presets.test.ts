import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import extractDepcruiseConfig from 'dependency-cruiser/config-utl/extract-depcruise-config';
import { ESLint } from 'eslint';
import { load as loadYaml } from 'js-yaml';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

const presetsDir = dirname(fileURLToPath(import.meta.url));
const packageDir = resolve(presetsDir, '..');
const requireFromPresets = createRequire(import.meta.url);

const collectRuleIds = (results: readonly ESLint.LintResult[]): ReadonlySet<string> =>
  new Set(
    results.flatMap((result) =>
      result.messages.flatMap((message) =>
        typeof message.ruleId === 'string' ? [message.ruleId] : [],
      ),
    ),
  );

const collectFatalMessages = (results: readonly ESLint.LintResult[]): readonly string[] =>
  results.flatMap((result) =>
    result.messages.flatMap((message) => (message.fatal === true ? [message.message] : [])),
  );

const PackageJsonSchema = z.object({
  exports: z.record(z.string(), z.unknown()),
  dependencies: z.record(z.string(), z.string()),
});

const DepcruiseConfigSchema = z.object({
  forbidden: z.array(z.object({ name: z.string() })),
  options: z.record(z.string(), z.unknown()),
});

const LsLintConfigSchema = z.object({
  ls: z.record(z.string(), z.record(z.string(), z.string())),
  ignore: z.array(z.string()),
});

describe('アーキテクチャ・Lint プリセット', () => {
  it('package.json が 9a グループの 3 つのプリセットと @keel/eslint-plugin 依存を公開している', () => {
    const pkg = PackageJsonSchema.parse(
      JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')),
    );

    const expectedExports: readonly [string, unknown][] = [
      [
        './eslint',
        { types: './presets/eslint.config.d.mts', import: './presets/eslint.config.mjs' },
      ],
      ['./depcruise', './presets/dependency-cruiser.cjs'],
      ['./ls-lint.yaml', './presets/ls-lint.yaml'],
    ];

    for (const [subpath, target] of expectedExports) {
      expect(pkg.exports[subpath]).toEqual(target);
    }

    const exportedFiles = [
      './presets/eslint.config.d.mts',
      './presets/eslint.config.mjs',
      './presets/dependency-cruiser.cjs',
      './presets/ls-lint.yaml',
    ];
    for (const target of exportedFiles) {
      expect(existsSync(resolve(packageDir, target))).toBe(true);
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
      filePath: '/repo/apps/api/src/usecase/interactors/invoice.test.ts',
    });
    expect(testFileResults.flatMap((result) => result.messages)).toEqual([]);

    const goodTsCode = 'export const identity = <T>(value: T): T => value;\n';
    const goodTsResults = await eslint.lintText(goodTsCode, {
      filePath: '/repo/apps/api/src/usecase/interactors/invoice.ts',
    });
    expect(goodTsResults.flatMap((result) => result.messages)).toEqual([]);

    const goodTsxCode =
      'export const InvoiceBadge = ({ label }: { readonly label: unknown }) => <span data-testid="invoice-badge">{String(label)}</span>;\n';
    const goodTsxResults = await eslint.lintText(goodTsxCode, {
      filePath: '/repo/apps/web/src/features/invoice/components/invoice-badge.tsx',
    });
    expect(goodTsxResults.flatMap((result) => result.messages)).toEqual([]);

    const looseTypeCode = [
      'export type Unbranded = { readonly title: string };',
      'export const toDto = (value: Unbranded): Unbranded => value;',
    ].join('\n');
    const looseTypeResults = await eslint.lintText(looseTypeCode, {
      filePath: '/repo/apps/api/src/features/invoice/service.ts',
    });
    const looseTypeRules = collectRuleIds(looseTypeResults);
    expect(looseTypeRules.has('@keel/types-in-type-files')).toBe(true);
    expect(looseTypeRules.has('@keel/no-to-prefix-functions')).toBe(true);

    const functionInTypeFileResults = await eslint.lintText(
      'export const newInvoice = (): number => 1;\n',
      { filePath: '/repo/apps/api/src/features/invoice/invoice.type.ts' },
    );
    expect(collectRuleIds(functionInTypeFileResults).has('@keel/no-functions-in-type-files')).toBe(
      true,
    );

    expect(
      await eslint.isPathIgnored('/repo/apps/api/src/features/billing/billing.config.ts'),
    ).toBe(false);
    expect(await eslint.isPathIgnored('/repo/eslint.config.js')).toBe(true);
    expect(await eslint.isPathIgnored('/repo/apps/web/vite.config.ts')).toBe(true);
    expect(await eslint.isPathIgnored('/repo/packages/shared/vitest.config.ts')).toBe(true);

    const badModuleCases: readonly [string, string][] = [
      ['mts', 'export const limit: number = 1;\nexport class BadModule {}\n'],
      ['cts', 'export const limit: number = 1;\nexport class BadModule {}\n'],
      ['js', 'export class BadModule {}\n'],
      ['mjs', 'export class BadModule {}\n'],
      ['cjs', 'export class BadModule {}\n'],
    ];
    for (const [extension, code] of badModuleCases) {
      const moduleResults = await eslint.lintText(code, {
        filePath: `/repo/apps/api/src/features/invoice/helper.${extension}`,
      });
      expect(collectFatalMessages(moduleResults)).toEqual([]);
      expect(collectRuleIds(moduleResults).has('functional/no-classes')).toBe(true);
    }

    const typeAliasCode =
      'export type InvoiceTitle = string & { readonly __brand: "InvoiceTitle" };\n';
    const testWithTypeCode = [
      'type Row = { readonly id: unknown };',
      'export const fail = (row: Row): never => {',
      '  throw new Error(String(row.id));',
      '};',
    ].join('\n');
    for (const extension of ['ts', 'tsx', 'mts', 'cts']) {
      const typeAliasRules = collectRuleIds(
        await eslint.lintText(typeAliasCode, {
          filePath: `/repo/apps/web/src/features/invoice/invoice.type.${extension}`,
        }),
      );
      const pluginTreatsAsTypeFile = !typeAliasRules.has('@keel/types-in-type-files');
      const brandedRules = collectRuleIds(
        await eslint.lintText(badTypeCode, {
          filePath: `/repo/apps/web/src/features/invoice/invoice.type.${extension}`,
        }),
      );
      expect([extension, brandedRules.has('no-restricted-syntax')]).toEqual([
        extension,
        pluginTreatsAsTypeFile,
      ]);

      for (const testKind of ['test', 'spec']) {
        const testRules = collectRuleIds(
          await eslint.lintText(testWithTypeCode, {
            filePath: `/repo/apps/web/src/features/invoice/service.${testKind}.${extension}`,
          }),
        );
        expect([testKind, extension, testRules.has('functional/no-throw-statements')]).toEqual([
          testKind,
          extension,
          testRules.has('@keel/types-in-type-files'),
        ]);
      }
    }

    for (const extension of ['ts', 'tsx', 'mts', 'cts']) {
      const typeAliasResults = await eslint.lintText(typeAliasCode, {
        filePath: `/repo/apps/web/src/shared/invoice.type.${extension}`,
      });
      expect(typeAliasResults.flatMap((result) => result.messages)).toEqual([]);
      const brandedRules = collectRuleIds(
        await eslint.lintText(badTypeCode, {
          filePath: `/repo/apps/web/src/shared/invoice.type.${extension}`,
        }),
      );
      expect([extension, brandedRules.has('no-restricted-syntax')]).toEqual([extension, true]);
      const testResults = await eslint.lintText(testWithTypeCode, {
        filePath: `/repo/apps/web/src/shared/service.test.${extension}`,
      });
      expect(testResults.flatMap((result) => result.messages)).toEqual([]);
    }

    const customEslint = new ESLint({
      cwd: '/repo',
      overrideConfigFile: true,
      overrideConfig: mod.newKeelEslintConfig(['**/generated/**']),
    });
    expect(await customEslint.isPathIgnored('/repo/apps/web/src/generated/client.ts')).toBe(true);
  });

  it('eslint.config.mjs が標準の型安全ルールと追加の @keel ルールの違反を検出する', async () => {
    const mod = await import('./eslint.config.mjs');
    const eslint = new ESLint({
      cwd: '/repo',
      overrideConfigFile: true,
      overrideConfig: mod.default,
    });
    const listMissingRules = (
      results: readonly ESLint.LintResult[],
      expectedRules: readonly string[],
    ): readonly string[] => {
      const ruleIds = collectRuleIds(results);
      return expectedRules.filter((rule) => !ruleIds.has(rule));
    };
    const collectRestrictedSyntaxMessages = (
      results: readonly ESLint.LintResult[],
    ): readonly string[] =>
      results.flatMap((result) =>
        result.messages.flatMap((message) =>
          message.ruleId === 'no-restricted-syntax' ? [message.message] : [],
        ),
      );

    const unsafeTypeResults = await eslint.lintText(
      [
        'export const first = (xs: readonly number[]) => xs[0]!;',
        'export type Handler = { run(input: unknown): void };',
        'export type Empty = {};',
        'export type Boxed = { readonly label: String };',
        'export type Callback = { readonly fn: Function };',
        'let counter = 1;',
        'export const total = counter;',
        "export enum Role { Admin = 'admin' }",
        'export namespace Legacy { export const value = 1; }',
        'declare global { var leaked: unknown; }',
      ].join('\n'),
      { filePath: '/repo/apps/api/src/features/invoice/service.ts' },
    );
    expect(collectFatalMessages(unsafeTypeResults)).toEqual([]);
    expect(
      listMissingRules(unsafeTypeResults, [
        '@typescript-eslint/no-non-null-assertion',
        '@typescript-eslint/method-signature-style',
        '@typescript-eslint/no-empty-object-type',
        '@typescript-eslint/no-wrapper-object-types',
        '@typescript-eslint/no-unsafe-function-type',
        'prefer-const',
      ]),
    ).toEqual([]);
    const restrictedSyntaxMessages = collectRestrictedSyntaxMessages(unsafeTypeResults);
    expect(restrictedSyntaxMessages).toHaveLength(3);
    expect(restrictedSyntaxMessages.filter((message) => message.startsWith('enum '))).toHaveLength(
      1,
    );
    expect(
      restrictedSyntaxMessages.filter((message) => message.startsWith('namespace ')),
    ).toHaveLength(2);

    const typeFileResults = await eslint.lintText(
      "export enum Role { Admin = 'admin' }\nexport namespace Types { export type Id = unknown; }\n",
      { filePath: '/repo/apps/api/src/features/invoice/invoice.type.ts' },
    );
    const typeFileRestrictedSyntax = collectRestrictedSyntaxMessages(typeFileResults);
    expect(typeFileRestrictedSyntax).toHaveLength(2);
    expect(typeFileRestrictedSyntax.filter((message) => message.startsWith('enum '))).toHaveLength(
      1,
    );
    expect(
      typeFileRestrictedSyntax.filter((message) => message.startsWith('namespace ')),
    ).toHaveLength(1);

    const keelRuleResults = await eslint.lintText(
      [
        "export * from './internal.js';",
        "export const isInvoice = (x: unknown): x is object => typeof x === 'object';",
        'export const readInvoice = (raw: unknown) => InvoiceSchema.parse(raw);',
        'export const port = (raw: { readonly unwrapOr: (n: number) => number }) => raw.unwrapOr(3000);',
        "export const listRoute = createRoute({ method: 'get', path: apiPath });",
        'export const parseInvoiceId = (raw: string) => raw;',
        'export const closeInvoice = (dryRun: boolean) => dryRun;',
        'export const stampInvoice = () => Date.now();',
      ].join('\n'),
      { filePath: '/repo/apps/api/src/features/invoice/service.ts' },
    );
    expect(
      listMissingRules(keelRuleResults, [
        '@keel/no-export-all',
        '@keel/no-handwritten-type-guards',
        '@keel/no-zod-parse',
        '@keel/no-swallowed-result',
        '@keel/static-api-route',
        '@keel/parse-returns-result',
        '@keel/no-boolean-positional-params',
        '@keel/no-ambient-inputs',
      ]),
    ).toEqual([]);

    const weakAssertionResults = await eslint.lintText(
      "it('a', () => { expect(value).toBeTruthy(); expect(parseInvoice(raw).isErr()).toBe(true); });\n",
      { filePath: '/repo/apps/api/src/usecase/interactors/service.test.ts' },
    );
    expect(
      weakAssertionResults
        .flatMap((result) => result.messages)
        .filter((message) => message.ruleId === '@keel/no-weak-result-assertion'),
    ).toHaveLength(2);

    const apiStructureResults = await eslint.lintText('export const x = 1;\n', {
      filePath: '/repo/apps/api/src/features/invoice/service.ts',
    });
    expect(collectRuleIds(apiStructureResults).has('@keel/api-directory-structure')).toBe(true);

    const webStructureResults = await eslint.lintText('export const x = 1;\n', {
      filePath: '/repo/apps/web/src/components/Button.tsx',
    });
    expect(collectRuleIds(webStructureResults).has('@keel/web-directory-structure')).toBe(true);

    const ormRepoResults = await eslint.lintText(
      'export const createDrizzleClientRepository = () => ({});\n',
      {
        filePath:
          '/repo/apps/api/src/adapter/infrastructure/db/repositories/drizzle-client-repository.ts',
      },
    );
    expect(
      ormRepoResults
        .flatMap((result) => result.messages)
        .filter((message) => message.ruleId === '@keel/no-orm-name-in-db-repository'),
    ).toHaveLength(2);
  });

  it('dependency-cruiser.cjs を require と dependency-cruiser 本体の両方で読み込める', async () => {
    const configPath = join(presetsDir, 'dependency-cruiser.cjs');
    const loaded = DepcruiseConfigSchema.safeParse(requireFromPresets(configPath));

    expect(loaded.success).toBe(true);
    const ruleNames = loaded.data?.forbidden.map((rule) => rule.name);

    expect(ruleNames).toEqual([
      'no-circular',
      'api-domain-no-outer-layers',
      'api-core-no-framework-or-orm',
      'api-usecase-interfaces-only-domain',
      'api-usecase-interactors-only-domain-and-interfaces',
      'api-usecase-services-no-adapter-or-interactors',
      'api-usecase-repositories-no-adapter-or-upper',
      'api-presentation-no-infrastructure-or-di',
      'api-infrastructure-no-presentation-di-or-interactors',
      'api-di-no-presentation-or-qa',
      'api-qa-top-level-only',
      'web-no-cross-feature-imports',
      'web-features-no-routes',
      'web-shared-no-features-or-routes',
      'web-routes-no-direct-api-client',
      'shared-must-not-import-apps',
      'no-cross-app-imports',
    ]);

    const extracted = await extractDepcruiseConfig(configPath);
    expect(extracted.forbidden?.map((rule) => rule.name)).toEqual(ruleNames);
  });

  it('ls-lint.yaml が YAML として解析でき kebab-case とリポジトリの命名規約を許可している', () => {
    const raw = readFileSync(join(presetsDir, 'ls-lint.yaml'), 'utf8');
    const parsed = LsLintConfigSchema.safeParse(loadYaml(raw));

    expect(parsed.success).toBe(true);

    const tsKeys = ['.ts', '.type.ts', '.test.ts', '.*.ts', '.*.*.ts', '.mts', '.*.mts', '.cts', '.*.cts'];
    const tsxKeys = ['.tsx', '.type.tsx', '.test.tsx', '.*.tsx', '.*.*.tsx'];
    const sectionRules = (dir: string, tsxRule: string): Readonly<Record<string, string>> =>
      Object.fromEntries([
        ['.dir', dir],
        ...tsKeys.map((key) => [key, 'kebab-case']),
        ...tsxKeys.map((key) => [key, tsxRule]),
      ]);

    expect(parsed.data?.ls['apps/api/src']).toEqual(
      sectionRules('kebab-case | regex:__qa', 'kebab-case'),
    );
    expect(parsed.data?.ls['apps/web/src/features']).toEqual(
      sectionRules('kebab-case', 'PascalCase | kebab-case'),
    );
    expect(parsed.data?.ls['apps/web/src/shared']).toEqual(
      sectionRules('kebab-case', 'PascalCase | kebab-case'),
    );
    expect(parsed.data?.ls['packages/shared/src']).toEqual(
      sectionRules('kebab-case', 'kebab-case'),
    );
    expect(Object.keys(parsed.data?.ls ?? {}).sort()).toEqual([
      'apps/api/src',
      'apps/web/src/features',
      'apps/web/src/shared',
      'packages/shared/src',
    ]);

    expect(parsed.data?.ignore).toEqual(
      expect.arrayContaining([
        'node_modules',
        'dist',
        '.git',
        'apps/web/src/routes',
        'apps/web/src/routeTree.gen.ts',
      ]),
    );
  });
  describe('ls-lint 実バイナリ', () => {
    const lsLintBin = join(packageDir, 'node_modules', '.bin', 'ls-lint');
    const createdDirs: string[] = [];

    afterEach(() => {
      createdDirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
    });

    const runLsLintOn = (files: readonly string[]) => {
      const dir = mkdtempSync(join(tmpdir(), 'keel-lslint-'));
      createdDirs.push(dir);
      writeFileSync(
        join(dir, '.ls-lint.yml'),
        readFileSync(join(presetsDir, 'ls-lint.yaml'), 'utf8'),
      );
      files.forEach((file) => {
        mkdirSync(dirname(join(dir, file)), { recursive: true });
        writeFileSync(join(dir, file), 'export const x = 1;\n');
      });
      return spawnSync(lsLintBin, ['--config', '.ls-lint.yml'], { cwd: dir, encoding: 'utf8' });
    };

    it('Clean Architecture と Feature-based 構成のファイルを違反なしで通す', () => {
      const result = runLsLintOn([
        'apps/api/src/domain/invoice/invoice.type.ts',
        'apps/api/src/usecase/interfaces/repositories/invoice-repository.ts',
        'apps/api/src/usecase/interactors/invoice-interactor.ts',
        'apps/api/src/usecase/interactors/invoice-interactor.test.ts',
        'apps/api/src/adapter/infrastructure/db/repositories/invoice-repository.ts',
        'apps/api/src/adapter/presentation/routes/invoices.ts',
        'apps/api/src/adapter/di/container.ts',
        'apps/api/src/__qa/reset.ts',
        'apps/api/src/app.ts',
        'apps/web/src/shared/date-time.tsx',
        'apps/web/src/shared/components/DateTime.tsx',
        'apps/web/src/features/invoice-list/InvoiceListPage.tsx',
        'apps/web/src/features/invoice-list/invoice-list.test.tsx',
        'apps/web/src/features/invoice-list/api.ts',
        'packages/shared/src/money.ts',
        'packages/shared/src/money.schema.ts',
        'apps/web/src/routes/InvoiceDetail.tsx',
      ]);

      expect(result.error).toBeUndefined();
      expect(result.status).toBe(0);
    });

    it('apps/web/src/shared 配下の命名違反を非ゼロ終了コードで検出する', () => {
      const result = runLsLintOn(['apps/web/src/shared/Bad_CamelCase.tsx']);

      expect(result.error).toBeUndefined();
      expect(result.status).not.toBe(0);
      expect(`${result.stdout}${result.stderr}`).toContain('Bad_CamelCase');
    });

    it('apps/api/src 配下のディレクトリ命名違反を非ゼロ終了コードで検出する', () => {
      const result = runLsLintOn(['apps/api/src/adapter/InvoiceAdapter/routes.ts']);

      expect(result.error).toBeUndefined();
      expect(result.status).not.toBe(0);
    });

    it('apps/api/src 配下の PascalCase な .tsx を非ゼロ終了コードで検出する', () => {
      const result = runLsLintOn(['apps/api/src/adapter/presentation/InvoiceView.tsx']);

      expect(result.error).toBeUndefined();
      expect(result.status).not.toBe(0);
      expect(`${result.stdout}${result.stderr}`).toContain('InvoiceView');
    });

    it('apps/api/src 直下以外でも __qa 以外の非 kebab-case ディレクトリを検出する', () => {
      const result = runLsLintOn(['apps/api/src/__fixtures/reset.ts']);

      expect(result.error).toBeUndefined();
      expect(result.status).not.toBe(0);
    });
  });
});
