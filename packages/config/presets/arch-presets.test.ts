import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
    expect(pkg.dependencies['eslint-plugin-playwright']).toBe('^2.12.3');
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
      "import { db } from '../../db/client.ts';",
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
      'export const InvoiceBadge = ({ label }: { readonly label: unknown }) => <span data-testid="invoice.badge">{String(label)}</span>;\n';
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
        "export * from './internal.ts';",
        "export const isInvoice = (x: unknown): x is object => typeof x === 'object';",
        'export const readInvoice = (raw: unknown) => InvoiceSchema.parse(raw);',
        'export const port = (raw: { readonly unwrapOr: (n: number) => number }) => raw.unwrapOr(3000);',
        "export const listRoute = keelRoute({ method: 'get', path: apiPath, access: ['admin'] });",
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
    const requireResult = spawnSync(
      process.execPath,
      ['-e', 'process.stdout.write(JSON.stringify(require(process.argv[1])))', configPath],
      { encoding: 'utf8' },
    );
    expect(requireResult.status).toBe(0);
    const loaded = DepcruiseConfigSchema.safeParse(JSON.parse(requireResult.stdout));

    expect(loaded.success).toBe(true);
    const ruleNames = loaded.data?.forbidden.map((rule) => rule.name);

    expect(ruleNames).toEqual([
      'no-circular',
      'api-domain-no-outer-layers',
      'api-core-no-framework-or-orm',
      'api-usecase-interfaces-only-domain',
      'api-usecase-interactors-only-domain-and-interfaces',
      'api-usecase-interactor-tests-only-own-subject',
      'api-usecase-services-no-adapter-or-interactors',
      'api-usecase-repositories-no-adapter-or-upper',
      'api-presentation-no-infrastructure-or-di',
      'api-infrastructure-no-presentation-di-or-interactors',
      'api-di-no-presentation-or-qa',
      'api-main-no-qa-imports',
      'no-runtime-qa-outside-api-qa',
      'no-runtime-archive-outside-archive-repositories',
      'api-archive-repositories-only-from-di',
      'api-repository-tests-no-fake-database',
      'api-qa-top-level-only',
      'api-runtime-no-dev-deps',
      'api-runtime-no-static-pglite-driver',
      'api-no-direct-hono-import',
      'api-no-raw-db-driver-import',
      'web-no-cross-feature-imports',
      'web-features-no-routes',
      'web-shared-no-features-or-routes',
      'web-no-node-builtins',
      'web-no-server-runtime-or-packages',
      'shared-must-not-import-apps',
      'no-cross-app-imports',
      'no-production-to-test-imports',
      'packages-only-shared-from',
      'packages-only-shared-orphan',
      'packages-only-shared-to',
      'packages-must-not-import-apps',
      'e2e-must-not-import-apps',
      'shared-no-node-builtins',
      'shared-no-server-runtime-or-packages',
      'shared-runtime-no-qa-protocol',
      'shared-runtime-no-dev-deps',
      'src-imports-only-allowed-places',
      'src-imports-must-resolve',
      'e2e-imports-only-allowed-places',
      'e2e-imports-must-resolve',
      'no-unchecked-file-name-imports',
      'web-packages-allowlist',
      'web-packages-allowlist-unresolved',
      'web-packages-allowlist-test-only',
      'api-packages-allowlist',
      'api-packages-allowlist-unresolved',
      'api-packages-allowlist-test-only',
      'shared-packages-allowlist',
      'shared-packages-allowlist-unresolved',
      'shared-packages-allowlist-test-only',
      'e2e-packages-allowlist',
      'e2e-packages-allowlist-unresolved',
      'config-packages-allowlist',
      'config-packages-allowlist-unresolved',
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

  describe('e2e / apps のアンチチートルール', () => {
    const newPresetEslint = async (): Promise<ESLint> => {
      const mod = await import('./eslint.config.mjs');
      return new ESLint({ cwd: '/repo', overrideConfigFile: true, overrideConfig: mod.default });
    };

    const lintAt = async (code: string, filePath: string) => {
      const eslint = await newPresetEslint();
      const results = await eslint.lintText(code, { filePath: `/repo/${filePath}` });
      expect(collectFatalMessages(results)).toEqual([]);
      return results.flatMap((result) => result.messages);
    };

    const ruleIdsAt = async (code: string, filePath: string): Promise<readonly string[]> =>
      [...new Set((await lintAt(code, filePath)).flatMap((m) => (m.ruleId ? [m.ruleId] : [])))].sort();

    const countRuleAt = async (code: string, filePath: string, ruleId: string): Promise<number> =>
      (await lintAt(code, filePath)).filter((m) => m.ruleId === ruleId).length;

    const SPEC = 'e2e/qa/invoice.qa.spec.ts';
    const FIXTURES_IMPORT = "import { expect, test } from '../fixtures.ts';\n";
    const inTest = (body: string): string =>
      `${FIXTURES_IMPORT}test('[QA-invoice-H01][A1] 請求書', async ({ page, qa, context, browser }, testInfo) => {\n${body}\n});\n`;
    const STATIC_RULE =
      "{ method: 'GET', route: '/api/invoices/{id}', status: 404, code: 'NOT_FOUND', count: { exactly: 1 } }";

    it('静的な expectResponse と web-first アサーションだけの spec は違反なしで通す', async () => {
      const code = inTest(
        [
          '  await qa.resetAndSeed(scenario);',
          `  qa.expectResponse(${STATIC_RULE});`,
          "  await page.goto('/invoices');",
          "  await expect(page.getByTestId('invoice.list')).toBeVisible();",
        ].join('\n'),
      );

      expect(await lintAt(code, SPEC)).toEqual([]);
    });

    it('ブラケット記法でも静的な expectResponse は許可する', async () => {
      const code = inTest(
        `  qa['expectResponse'](${STATIC_RULE});\n  await expect(page).toHaveURL('/');`,
      );

      expect(await countRuleAt(code, SPEC, 'no-restricted-syntax')).toBe(0);
    });

    it('qa.expectResponse だけを検証する test は expect-expect を満たす', async () => {
      const code = inTest(
        `  await qa.resetAndSeed(scenario);\n  qa.expectResponse(${STATIC_RULE});\n  await page.goto('/invoices');`,
      );

      expect(await ruleIdsAt(code, SPEC)).toEqual([]);
    });

    it.each([
      [
        'playwright/no-skipped-test',
        `${FIXTURES_IMPORT}test.skip('x', async ({ page }) => { await expect(page).toHaveURL('/'); });\n`,
      ],
      [
        'playwright/no-focused-test',
        `${FIXTURES_IMPORT}test.only('x', async ({ page }) => { await expect(page).toHaveURL('/'); });\n`,
      ],
      [
        'playwright/no-conditional-expect',
        inTest("  if (testInfo.retry > 0) { await expect(page).toHaveURL('/'); }"),
      ],
      [
        'playwright/no-conditional-in-test',
        inTest("  if (testInfo.retry > 0) { await page.goto('/'); }\n  await expect(page).toHaveURL('/');"),
      ],
      ['playwright/expect-expect', inTest("  await page.goto('/invoices');")],
      [
        'playwright/no-wait-for-timeout',
        inTest("  await page.waitForTimeout(1000);\n  await expect(page).toHaveURL('/');"),
      ],
      [
        'playwright/no-force-option',
        inTest(
          "  await page.getByTestId('save').click({ force: true });\n  await expect(page).toHaveURL('/');",
        ),
      ],
      ['playwright/valid-expect', inTest('  expect(page);')],
      [
        'playwright/prefer-web-first-assertions',
        inTest("  expect(await page.getByTestId('save').isVisible()).toBe(true);"),
      ],
      [
        'playwright/missing-playwright-await',
        inTest("  expect(page.getByTestId('save')).toBeVisible();"),
      ],
      [
        'playwright/no-networkidle',
        inTest("  await page.waitForLoadState('networkidle');\n  await expect(page).toHaveURL('/');"),
      ],
      ['playwright/no-page-pause', inTest("  await page.pause();\n  await expect(page).toHaveURL('/');")],
    ])('e2e spec で %s を検出する', async (ruleId, code) => {
      expect(await ruleIdsAt(code, SPEC)).toContain(ruleId);
    });

    it('e2e では @playwright/test の直接 import を禁止し e2e/fixtures.ts だけ許可する', async () => {
      const code = "import { test } from '@playwright/test';\nexport const base = test;\n";

      expect(await ruleIdsAt(code, SPEC)).toContain('no-restricted-imports');
      expect(await ruleIdsAt(code, 'e2e/support/helpers.ts')).toContain('no-restricted-imports');
      expect(await ruleIdsAt(code, 'e2e/fixtures.ts')).not.toContain('no-restricted-imports');
      expect(
        await ruleIdsAt("import { safeTry } from 'neverthrow';\nexport const s = safeTry;\n", 'e2e/fixtures.ts'),
      ).toContain('no-restricted-imports');
    });

    it.each([
      ["  test.fail();\n  await expect(page).toHaveURL('/');"],
      ["  test.fixme();\n  await expect(page).toHaveURL('/');"],
      ["  await expect.soft(page).toHaveURL('/');"],
      ["  await page.route('**/api/**', (route) => route.abort());\n  await expect(page).toHaveURL('/');"],
      ["  await context.route('**/api/**', (route) => route.abort());\n  await expect(page).toHaveURL('/');"],
      ["  const other = await browser.newContext();\n  await expect(other.newPage()).resolves.toBeDefined();"],
      ["  testInfo.skip();\n  await expect(page).toHaveURL('/');"],
      ["  testInfo.fail();\n  await expect(page).toHaveURL('/');"],
      ["  test.skip();\n  await expect(page).toHaveURL('/');"],
    ])('spec ファイルでも抜け道 API を禁止する: %s', async (body) => {
      expect(await countRuleAt(inTest(body), SPEC, 'no-restricted-properties')).toBeGreaterThan(0);
    });

    it.each([
      ["  test['fail']();\n  await expect(page).toHaveURL('/');"],
      ["  test['fixme']();\n  await expect(page).toHaveURL('/');"],
      ["  await expect['soft'](page).toHaveURL('/');"],
      ["  await page['route']('**/api/**', (route) => route.abort());\n  await expect(page).toHaveURL('/');"],
      ["  await context['route']('**', (route) => route.abort());\n  await expect(page).toHaveURL('/');"],
      ["  const other = await browser['newContext']();\n  await expect(other.newPage()).resolves.toBeDefined();"],
      ["  testInfo['skip']();\n  await expect(page).toHaveURL('/');"],
      ["  testInfo['fail']();\n  await expect(page).toHaveURL('/');"],
      ["  test['skip']();\n  await expect(page).toHaveURL('/');"],
    ])('ブラケット記法による抜け道 API も禁止する: %s', async (body) => {
      expect(await countRuleAt(inTest(body), SPEC, 'no-restricted-syntax')).toBeGreaterThan(0);
    });

    it.each([
      ["  const { fail } = test;\n  fail();\n  await expect(page).toHaveURL('/');"],
      ["  const { fixme } = test;\n  fixme();\n  await expect(page).toHaveURL('/');"],
      ["  const { skip } = test;\n  skip();\n  await expect(page).toHaveURL('/');"],
      ["  const { 'soft': soft } = expect;\n  await soft(page).toHaveURL('/');"],
      ["  const { route } = page;\n  await route('**', (r) => r.abort());\n  await expect(page).toHaveURL('/');"],
      ["  const { route } = context;\n  await route('**', (r) => r.abort());\n  await expect(page).toHaveURL('/');"],
      ["  const { newContext } = browser;\n  await expect(newContext()).resolves.toBeDefined();"],
      ["  const { skip } = testInfo;\n  skip();\n  await expect(page).toHaveURL('/');"],
      ["  const { fail: f } = testInfo;\n  f();\n  await expect(page).toHaveURL('/');"],
    ])('分割代入による抜け道 API も禁止する: %s', async (body) => {
      expect(await countRuleAt(inTest(body), SPEC, 'no-restricted-syntax')).toBeGreaterThan(0);
    });

    it('抜け道 API 以外の分割代入は許可する', async () => {
      const code = inTest("  const { goto } = page;\n  await goto('/');\n  await expect(page).toHaveURL('/');");

      expect(await countRuleAt(code, SPEC, 'no-restricted-syntax')).toBe(0);
    });

    it.each([
      ['qa.expectResponse(rule);'],
      ['qa.expectResponse();'],
      ['expectResponse(rule);'],
      [`qa.expectResponse({ ...base, method: 'GET' });`],
      ["qa.expectResponse({ method: method, route: '/api/x', status: 404, code: 'NOT_FOUND' });"],
      ["qa.expectResponse({ method: 'GET', route: `/api/${id}`, status: 404, code: 'NOT_FOUND' });"],
      ["qa.expectResponse({ method: 'GET', route: '/api/x', status: STATUS, code: 'NOT_FOUND' });"],
      ["qa.expectResponse({ method: 'GET', route: '/api/x', status: 404, code: codes.notFound });"],
      ["qa.expectResponse({ method: 'GET', route: '/api/x', status: 404, code: 'NOT_FOUND', count: n });"],
      [
        "qa.expectResponse({ method: 'GET', route: '/api/x', status: 404, code: 'NOT_FOUND', count: { exactly: n } });",
      ],
      [
        "qa.expectResponse({ method: 'GET', route: '/api/x', status: 404, code: 'NOT_FOUND', count: { ...c } });",
      ],
      ["qa['expectResponse'](dynamicRule);"],
      ["qa['expectResponse']({ method: m, route: '/api/x', status: 404, code: 'NOT_FOUND' });"],
      ["qa['expectResponse']({ ...base });"],
    ])('expectResponse の動的な指定を禁止する: %s', async (statement) => {
      const code = inTest(`  ${statement}\n  await expect(page).toHaveURL('/');`);

      expect(await countRuleAt(code, SPEC, 'no-restricted-syntax')).toBeGreaterThan(0);
    });

    it.each([
      ["  await page.goto('http://127.0.0.1:4173/invoices');\n  await expect(page).toHaveURL('/');"],
      ["  await page.goto(`http://localhost:4173/${path}`);\n  await expect(page).toHaveURL('/');"],
      ["  await page.goto('http://LOCALHOST:8080/');\n  await expect(page).toHaveURL('/');"],
    ])('e2e でハードコードしたホストとポートを禁止する: %s', async (body) => {
      expect(await countRuleAt(inTest(body), SPEC, 'no-restricted-syntax')).toBeGreaterThan(0);
    });

    it('e2e の非テストファイルでは _unsafeUnwrap を禁止し spec では許可する', async () => {
      const code = 'export const pick = (r: { readonly _unsafeUnwrap: () => unknown }) => r._unsafeUnwrap();\n';

      expect(await ruleIdsAt(code, 'e2e/support/helpers.ts')).toContain('no-restricted-properties');
      expect(await ruleIdsAt(code, 'e2e/support/helpers.spec.ts')).not.toContain(
        'no-restricted-properties',
      );
    });

    it('e2e の型ファイルでもブランド化されていないプリミティブ型プロパティを禁止する', async () => {
      const code = 'export type Row = { readonly id: string };\n';

      expect(await ruleIdsAt(code, 'e2e/support/row.type.ts')).toContain('no-restricted-syntax');
    });

    const WEB = 'apps/web/src/features/invoice/use-invoice.ts';
    const API = 'apps/api/src/usecase/interactors/invoice-interactor.ts';

    it.each([
      ["import { QueryClient } from '@tanstack/react-query';\nexport const c = new QueryClient();\n"],
      ["import { QueryClient as Client } from '@tanstack/react-query';\nexport const c = new Client();\n"],
      ["import { QueryClient } from '@tanstack/query-core';\nexport const c = new QueryClient();\n"],
      ["import { QueryClient as Core } from '@tanstack/query-core';\nexport const c = new Core();\n"],
      ["import * as rq from '@tanstack/react-query';\nexport const c = new rq.QueryClient();\n"],
      ["import * as core from '@tanstack/query-core';\nexport const c = new core.QueryClient();\n"],
    ])('apps で QueryClient の直接 import を禁止する: %s', async (code) => {
      expect(await ruleIdsAt(code, WEB)).toContain('no-restricted-imports');
    });

    it.each([
      ["export const q = useQuery({ queryKey: ['x'], queryFn: load, retry: 5 });\n"],
      ["export const q = useQuery({ queryKey: ['x'], queryFn: load, 'retry': false });\n"],
      ['export const m = useMutation({ mutationFn: save, retry: 3 });\n'],
      ["export const q = useSuspenseQuery({ queryKey: ['x'], queryFn: load, retry: () => true });\n"],
      ["export const q = rq.useQuery({ queryKey: ['x'], queryFn: load, retry: 5 });\n"],
      ["export const q = rq['useQuery']({ queryKey: ['x'], queryFn: load, retry: 5 });\n"],
      ["export const m = rq['useMutation']({ mutationFn: save, 'retry': 1 });\n"],
      ["export const o = queryOptions({ queryKey: ['x'], queryFn: load, retry: 5 });\n"],
    ])('apps で useQuery / useMutation の retry 上書きを禁止する: %s', async (code) => {
      expect(await ruleIdsAt(code, WEB)).toContain('no-restricted-syntax');
    });

    it.each([
      ["export const q = useQuery({ queryKey: ['x'], queryFn: load });\n"],
      ['export const m = useMutation({ mutationFn: save });\n'],
      ["export const q = useSuspenseQuery({ queryKey: ['x'], queryFn: load });\n"],
      ["export const q = useQuery({ queryKey: ['x'], queryFn: () => fetchJson({ retry: 2 }) });\n"],
      ['export const policy = { retry: 3 };\n'],
      ['export const r = schedule({ retry: 3 });\n'],
    ])('apps で retry を含まない useQuery や無関係なオブジェクトは許可する: %s', async (code) => {
      expect(await ruleIdsAt(code, WEB)).not.toContain('no-restricted-syntax');
    });

    it('apps で QueryClient 以外の @tanstack/react-query の import は許可する', async () => {
      const code = "import { useQuery } from '@tanstack/react-query';\nexport const q = useQuery;\n";

      expect(await ruleIdsAt(code, WEB)).not.toContain('no-restricted-imports');
    });

    it.each([
      ['export const env = process.env.KEEL_ENV;\n'],
      ['export const bot = navigator.webdriver;\n'],
    ])('apps で QA 判定に使える環境プロパティの参照を禁止する: %s', async (code) => {
      expect(await ruleIdsAt(code, WEB)).toContain('no-restricted-properties');
      expect(await ruleIdsAt(code, 'apps/web/src/features/invoice/use-invoice.test.ts')).toContain(
        'no-restricted-properties',
      );
    });

    it.each([
      ['const { KEEL_ENV } = process.env;\nexport const env = KEEL_ENV;\n'],
      ["export const env = process.env['KEEL_ENV'];\n"],
      ["export const bot = navigator['webdriver'];\n"],
      ['export const bot = window.navigator.webdriver;\n'],
    ])('apps で分割代入やブラケット記法による環境プロパティの参照を禁止する: %s', async (code) => {
      expect(await ruleIdsAt(code, API)).toContain('no-restricted-syntax');
    });

    it.each([
      ['console.error = () => undefined;\n'],
      ["console['warn'] = () => undefined;\n"],
      ['window.console.error = () => undefined;\n'],
      ['window.onerror = null;\n'],
      ['globalThis.onerror = null;\n'],
      ["self['onerror'] = null;\n"],
    ])('apps でエラー検知の握りつぶしを禁止する: %s', async (code) => {
      expect(await ruleIdsAt(code, WEB)).toContain('no-restricted-syntax');
    });

    it.each([
      ['export const s = z.any();\n'],
      ['export const s = z.object({}).passthrough();\n'],
      ["export const s = z.object({})['passthrough']();\n"],
    ])('apps で zod の型検証を無効化する API を禁止する: %s', async (code) => {
      expect(await ruleIdsAt(code, API)).toContain('no-restricted-syntax');
    });

    it('apps で z.coerce も禁止する', async () => {
      expect(await ruleIdsAt('export const s = z.coerce.number();\n', API)).toContain(
        'no-restricted-syntax',
      );
    });

    it.each([
      ["app.get('/x', (c) => c.json({}));\n"],
      ["api.post('/x', (c) => c.json({}));\n"],
      ["router.delete('/x', (c) => c.json({}));\n"],
      ["app['put']('/x', (c) => c.json({}));\n"],
    ])('apps で OpenAPI を経由しない生の Hono ルート登録を禁止する: %s', async (code) => {
      expect(await ruleIdsAt(code, 'apps/api/src/adapter/presentation/routes/invoices.ts')).toContain(
        'no-restricted-syntax',
      );
    });

    it('apps で Map や URLSearchParams の get は許可する', async () => {
      const code = "export const v = (params: URLSearchParams) => params.get('x');\n";

      expect(await ruleIdsAt(code, API)).not.toContain('no-restricted-syntax');
    });

    const QA_TENANT_LITERAL_CODES = [
      "export const t = 'tenant-a';\n",
      'export const u = (id: unknown) => `/api/tenant-b/${String(id)}`;\n',
    ];

    const QA_LITERAL_CODES = [
      "export const h = 'x-keel-tenant-id';\n",
      "export const c = 'keel_qa_role';\n",
      ...QA_TENANT_LITERAL_CODES,
    ];

    it.each(QA_LITERAL_CODES.map((code) => [code]))(
      'apps の通常コードで QA 用ヘッダ・Cookie・テナント固定値を禁止する: %s',
      async (code) => {
        expect(await ruleIdsAt(code, API)).toContain('no-restricted-syntax');
        expect(await ruleIdsAt(code, WEB)).toContain('no-restricted-syntax');
        expect(await ruleIdsAt(code, 'apps/api/src/domain/invoice/invoice.type.ts')).toContain(
          'no-restricted-syntax',
        );
      },
    );

    it.each(
      QA_TENANT_LITERAL_CODES.flatMap((code) =>
        [
          'apps/api/src/__qa/seed.ts',
          'apps/api/src/adapter/infrastructure/auth/qa-auth-adapter.ts',
          'apps/api/src/qa-main.ts',
          'apps/web/src/shared/qa-auth/session.ts',
        ].map((filePath) => [filePath, code]),
      ),
    )('%s では QA 用のテナント固定値を許可する: %s', async (filePath, code) => {
      expect(await ruleIdsAt(code, filePath)).not.toContain('no-restricted-syntax');
    });

    it('QA 用ファイルでも型ファイルのブランド化と環境プロパティの禁止は維持する', async () => {
      expect(
        await ruleIdsAt(
          'export type Row = { readonly id: string };\n',
          'apps/api/src/__qa/seed.type.ts',
        ),
      ).toContain('no-restricted-syntax');
      expect(
        await ruleIdsAt('export const env = process.env.KEEL_ENV;\n', 'apps/api/src/__qa/seed.ts'),
      ).toContain('no-restricted-properties');
      expect(
        await ruleIdsAt('console.error = () => undefined;\n', 'apps/api/src/__qa/seed.ts'),
      ).toContain('no-restricted-syntax');
    });

    it('apps の通常コードで tenant-select や tenant-id のような一般識別子は誤検知しない', async () => {
      const code = [
        "export const testId = 'shell.tenant-select';",
        "export const field = 'tenant-id';",
        "export const route = '/api/tenant-settings';",
        '',
      ].join('\n');

      expect(await ruleIdsAt(code, WEB)).not.toContain('no-restricted-syntax');
      expect(await ruleIdsAt(code, API)).not.toContain('no-restricted-syntax');
    });

    it('@keel/no-raw-db は db/client.ts と __qa/** のみ許可し他レイヤーでは禁止を維持する', async () => {
      const drizzleBootstrap =
        "import { drizzle } from 'drizzle-orm/node-postgres';\nexport const make = (pool: never) => drizzle(pool);\n";
      const rawExec = 'export const reset = (db: { execute: (q: string) => unknown }) => db.execute("TRUNCATE");\n';

      expect(
        await ruleIdsAt(drizzleBootstrap, 'apps/api/src/adapter/infrastructure/db/client.ts'),
      ).not.toContain('@keel/no-raw-db');
      expect(await ruleIdsAt(rawExec, 'apps/api/src/__qa/seed.ts')).not.toContain(
        '@keel/no-raw-db',
      );
      expect(
        await ruleIdsAt(
          rawExec,
          'apps/api/src/adapter/infrastructure/db/repositories/invoice-repository.ts',
        ),
      ).toContain('@keel/no-raw-db');
      expect(await ruleIdsAt(drizzleBootstrap, API)).toContain('@keel/no-raw-db');
    });

    it('apps のテストファイルでは _unsafeUnwrap を許可しつつ KEEL_ENV を禁止する', async () => {
      const unwrap =
        'export const pick = (r: { readonly _unsafeUnwrap: () => unknown }) => r._unsafeUnwrap();\n';
      const testPath = 'apps/api/src/usecase/interactors/invoice-interactor.test.ts';

      expect(await ruleIdsAt(unwrap, testPath)).not.toContain('no-restricted-properties');
      expect(await ruleIdsAt(unwrap, API)).toContain('no-restricted-properties');
      expect(await ruleIdsAt('export const e = process.env.KEEL_ENV;\n', testPath)).toContain(
        'no-restricted-properties',
      );
    });

    it('本番の auth.ts や auth/・dev-qa-auth.ts は QA 用固定値を禁止し、qa-auth* / qa-auth/** のみ許可する', async () => {
      const code = "export const tenant = 'tenant-a';\n";

      expect(
        await ruleIdsAt(code, 'apps/api/src/adapter/presentation/middleware/auth.ts'),
      ).toContain('no-restricted-syntax');
      expect(
        await ruleIdsAt(code, 'apps/api/src/adapter/presentation/middleware/auth.type.ts'),
      ).toContain('no-restricted-syntax');
      expect(
        await ruleIdsAt(code, 'apps/api/src/adapter/infrastructure/auth/auth.ts'),
      ).toContain('no-restricted-syntax');
      expect(await ruleIdsAt(code, 'apps/web/src/shared/auth/session.ts')).toContain(
        'no-restricted-syntax',
      );
      expect(
        await ruleIdsAt(code, 'apps/api/src/adapter/presentation/middleware/dev-qa-auth.ts'),
      ).toContain('no-restricted-syntax');
      expect(
        await ruleIdsAt(code, 'apps/api/src/adapter/presentation/middleware/qa-auth.ts'),
      ).not.toContain('no-restricted-syntax');
      expect(await ruleIdsAt(code, 'apps/web/src/shared/qa-auth.ts')).not.toContain(
        'no-restricted-syntax',
      );
      expect(await ruleIdsAt(code, 'apps/web/src/shared/qa-auth/session.ts')).not.toContain(
        'no-restricted-syntax',
      );
    });

    const WEB_TSX = 'apps/web/src/features/invoice/components/InvoiceView.tsx';
    const WEB_API_CLIENT = 'apps/web/src/shared/api-client.ts';
    const WEB_API_CLIENT_TEST = 'apps/web/src/shared/api-client.test.ts';
    const WEB_FEATURE_TEST = 'apps/web/src/features/invoice/api.test.ts';
    const WEB_TYPE = 'apps/web/src/features/invoice/invoice.type.ts';
    const WEB_QA_AUTH = 'apps/web/src/shared/qa-auth.ts';
    const WEB_QA_AUTH_TYPE = 'apps/web/src/shared/qa-auth.type.ts';

    it.each([
      ["import { useMutation } from '@tanstack/react-query';\nexport const m = useMutation;\n"],
      ["import { mutationOptions } from '@tanstack/react-query';\nexport const m = mutationOptions;\n"],
      ["import * as rq from '@tanstack/react-query';\nexport const m = rq.useMutation;\n"],
      ["import { MutationObserver } from '@tanstack/query-core';\nexport const m = MutationObserver;\n"],
      ["import { createScopedRepo } from '@keel/runtime';\nexport const r = createScopedRepo;\n"],
      ["import { newNetworkError } from '@keel/ui';\nexport const e = newNetworkError;\n"],
      ["import { parseApiError } from '@keel/ui';\nexport const e = parseApiError;\n"],
      ["import { parseApiResponse } from '@keel/ui';\nexport const e = parseApiResponse;\n"],
      ["import { readFileSync } from 'node:fs';\nexport const r = readFileSync;\n"],
      ["import { sql } from 'drizzle-orm';\nexport const q = sql;\n"],
      ["import { drizzle } from 'drizzle-orm/node-postgres';\nexport const q = drizzle;\n"],
      ["import { Pool } from 'pg';\nexport const p = Pool;\n"],
      ["import { Hono } from 'hono';\nexport const h = Hono;\n"],
      ["import { cors } from 'hono/cors';\nexport const h = cors;\n"],
      ["import { zValidator } from '@hono/zod-validator';\nexport const h = zValidator;\n"],
    ])('apps/web でブラウザ境界を越える import を禁止する: %s', async (code) => {
      expect(await ruleIdsAt(code, WEB)).toContain('no-restricted-imports');
    });

    it.each([
      ["import axios from 'axios';\nexport const load = axios.get;\n"],
      ["import ky from 'ky';\nexport const load = ky;\n"],
      ["import { ofetch } from 'ofetch';\nexport const load = ofetch;\n"],
      ["import { fetch } from 'undici';\nexport const load = fetch;\n"],
      ["import request from 'graphql-request/build/entrypoints/main';\nexport const load = request;\n"],
      ["import { io } from 'socket.io-client';\nexport const socket = io;\n"],
    ])('apps/web で HTTP クライアントのライブラリの import を禁止する: %s', async (code) => {
      for (const filePath of [WEB, WEB_API_CLIENT, WEB_FEATURE_TEST]) {
        const messages = await lintAt(code, filePath);
        expect(
          messages.filter(
            ({ ruleId, message }) =>
              ruleId === 'no-restricted-imports' && message.includes('apiGet'),
          ),
        ).toHaveLength(1);
      }
    });

    it.each([
      ["import { sky } from './ky';\nexport const s = sky;\n"],
      ["import { useSky } from 'ky-theme';\nexport const s = useSky;\n"],
    ])('apps/web で HTTP クライアントに似た名前の import は許可する: %s', async (code) => {
      expect(await ruleIdsAt(code, WEB)).not.toContain('no-restricted-imports');
    });

    it.each([
      [
        "import { useQuery } from '@tanstack/react-query';\nimport { useAppMutation, useToast } from '@keel/ui';\nexport const hooks = [useQuery, useAppMutation, useToast];\n",
      ],
      [
        "import type { AuthContext } from '@keel/runtime/auth-context';\nexport type Ctx = AuthContext;\n",
      ],
      ["import type { HttpError } from '@keel/runtime/http-error';\nexport type E = HttpError;\n"],
      ["import { paginate } from '@keel/runtime/pagination';\nexport const p = paginate;\n"],
      ["import { join } from '../../shared/path';\nexport const j = join;\n"],
      ["import { pool } from './pg';\nexport const p = pool;\n"],
      ["import { client } from '../../shared/hono';\nexport const c = client;\n"],
      ["import { orm } from '../drizzle-orm/client';\nexport const o = orm;\n"],
    ])('apps/web でブラウザ向けの import は許可する: %s', async (code) => {
      expect(await ruleIdsAt(code, WEB)).not.toContain('no-restricted-imports');
    });

    it('apps/api では Node.js 組み込みや @keel/runtime のルート import を禁止しない', async () => {
      const code =
        "import { readFileSync } from 'node:fs';\nimport { createScopedRepo } from '@keel/runtime';\nexport const ok = [readFileSync, createScopedRepo];\n";

      expect(await ruleIdsAt(code, API)).not.toContain('no-restricted-imports');
    });

    it.each([
      ["export const load = () => fetch('/api/invoices');\n", 'no-restricted-globals'],
      ['export const xhr = () => new XMLHttpRequest();\n', 'no-restricted-globals'],
      ["export const load = () => window.fetch('/api/invoices');\n", 'no-restricted-properties'],
      ["export const load = () => globalThis.fetch('/api/invoices');\n", 'no-restricted-properties'],
      ["export const load = () => self.fetch('/api/invoices');\n", 'no-restricted-properties'],
      ["export const beacon = () => navigator.sendBeacon('/api/log');\n", 'no-restricted-properties'],
      ['export const xhr = () => new window.XMLHttpRequest();\n', 'no-restricted-properties'],
      ['export const xhr = () => new globalThis.XMLHttpRequest();\n', 'no-restricted-properties'],
    ])('apps/web/src で API 通信の直接呼び出しを禁止する: %s', async (code, ruleId) => {
      expect(await ruleIdsAt(code, WEB)).toContain(ruleId);
      expect(await ruleIdsAt(code, WEB_API_CLIENT)).toContain(ruleId);
      expect(await ruleIdsAt(code, WEB_TYPE)).toContain(ruleId);
      expect(await ruleIdsAt(code, WEB_QA_AUTH)).toContain(ruleId);
    });

    it.each([
      ["export const load = () => fetch('/api/invoices');\n"],
      ["export const load = () => window.fetch('/api/invoices');\n"],
      ["export const beacon = () => navigator.sendBeacon('/api/log');\n"],
      ["import { parseApiResponse } from '@keel/ui';\nexport const p = parseApiResponse;\n"],
      ["export const e = { kind: 'NetworkError' };\n"],
    ])('apps/web の通信の禁止は、廃止する api-client.ts ではなく apiGet を案内する: %s', async (code) => {
      const messages = (await lintAt(code, WEB)).filter(({ ruleId }) =>
        ruleId?.includes('no-restricted-'),
      );

      expect(messages.map(({ message }) => message.includes('apiGet'))).toEqual([true]);
      expect(messages.map(({ message }) => message.includes('api-client'))).toEqual([false]);
    });

    it('apps/web で fetch という名前の引数は誤検知しない', async () => {
      const code = 'export const run = (fetch: () => void) => fetch();\n';

      expect(await ruleIdsAt(code, WEB)).not.toContain('no-restricted-globals');
      expect(await ruleIdsAt(code, WEB)).not.toContain('no-restricted-properties');
    });

    it.each(['newNetworkError', 'parseApiError', 'parseApiResponse'])(
      'shared/api-client.ts でも @keel/ui の %s の import を禁止する',
      async (name) => {
        const code = `import { ${name} } from '@keel/ui';\nexport const helper = ${name};\n`;

        expect(await ruleIdsAt(code, WEB_API_CLIENT)).toContain(
          'no-restricted-imports',
        );
      },
    );

    it.each([WEB_API_CLIENT_TEST, WEB_FEATURE_TEST])(
      '%s では fetch と API レスポンスの組み立てを許可する',
      async (filePath) => {
        const code = [
          "import { newNetworkError, parseApiError, parseApiResponse } from '@keel/ui';",
          "export const a = () => fetch('/api/invoices');",
          "export const b = () => globalThis.fetch('/api/invoices');",
          "export const c = () => window.fetch('/api/invoices');",
          'export const d = () => new window.XMLHttpRequest();',
          'export const helpers = [newNetworkError, parseApiError, parseApiResponse];',
          '',
        ].join('\n');
        const ruleIds = await ruleIdsAt(code, filePath);

        expect(ruleIds).not.toContain('no-restricted-globals');
        expect(ruleIds).not.toContain('no-restricted-properties');
        expect(ruleIds).not.toContain('no-restricted-imports');
      },
    );

    it('テストファイルでは vi.spyOn(globalThis, "fetch") を許可する', async () => {
      const code = [
        "import { vi } from 'vitest';",
        "export const spy = () => vi.spyOn(globalThis, 'fetch');",
        '',
      ].join('\n');

      expect(await ruleIdsAt(code, WEB_API_CLIENT_TEST)).toEqual([]);
    });

    it.each([WEB_API_CLIENT, WEB_API_CLIENT_TEST, WEB_FEATURE_TEST])(
      '%s でもサーバー専用 import・useMutation・KEEL_ENV の禁止は維持する',
      async (filePath) => {
        expect(
          await ruleIdsAt(
            "import { createScopedRepo } from '@keel/runtime';\nexport const r = createScopedRepo;\n",
            filePath,
          ),
        ).toContain('no-restricted-imports');
        expect(
          await ruleIdsAt(
            "import { useMutation } from '@tanstack/react-query';\nexport const m = useMutation;\n",
            filePath,
          ),
        ).toContain('no-restricted-imports');
        expect(
          await ruleIdsAt("import { Pool } from 'pg';\nexport const p = Pool;\n", filePath),
        ).toContain('no-restricted-imports');
        expect(await ruleIdsAt('export const env = process.env.KEEL_ENV;\n', filePath)).toContain(
          'no-restricted-properties',
        );
        expect(await ruleIdsAt("export const h = 'x-keel-tenant-id';\n", filePath)).toContain(
          'no-restricted-syntax',
        );
      },
    );

    it('api-client.ts では _unsafeUnwrap の禁止を維持し、テストファイルでは許可する', async () => {
      const unwrap =
        'export const pick = (r: { readonly _unsafeUnwrap: () => unknown }) => r._unsafeUnwrap();\n';

      expect(await ruleIdsAt(unwrap, WEB_API_CLIENT)).toContain('no-restricted-properties');
      expect(await ruleIdsAt(unwrap, WEB)).toContain('no-restricted-properties');
      expect(await ruleIdsAt(unwrap, WEB_API_CLIENT_TEST)).not.toContain(
        'no-restricted-properties',
      );
    });

    it('apps/web の型ファイル・qa-auth でもブランド化・QA 固定値・KEEL_ENV の既存ルールを維持する', async () => {
      const unbranded = 'export type Row = { readonly id: string };\n';
      const qaLiteral = "export const tenant = 'tenant-a';\n";
      const keelEnv = 'export const env = process.env.KEEL_ENV;\n';

      expect(await ruleIdsAt(unbranded, WEB_TYPE)).toContain('no-restricted-syntax');
      expect(await ruleIdsAt(qaLiteral, WEB_TYPE)).toContain('no-restricted-syntax');
      expect(await ruleIdsAt(keelEnv, WEB_TYPE)).toContain('no-restricted-properties');
      expect(await ruleIdsAt(unbranded, WEB_QA_AUTH_TYPE)).toContain('no-restricted-syntax');
      expect(await ruleIdsAt(qaLiteral, WEB_QA_AUTH_TYPE)).not.toContain('no-restricted-syntax');
      expect(await ruleIdsAt(qaLiteral, WEB_QA_AUTH)).not.toContain('no-restricted-syntax');
      expect(await ruleIdsAt(keelEnv, WEB_QA_AUTH)).toContain('no-restricted-properties');
      expect(await ruleIdsAt(keelEnv, WEB_QA_AUTH_TYPE)).toContain('no-restricted-properties');
      expect(await ruleIdsAt('console.error = () => undefined;\n', WEB_QA_AUTH)).toContain(
        'no-restricted-syntax',
      );
    });

    it.each([
      [WEB_TSX, 'export const View = ({ html }: { readonly html: string }) => <div dangerouslySetInnerHTML={{ __html: html }} />;\n'],
      [WEB_TSX, "export const View = ({ html }: { readonly html: string }) => createElement('div', { dangerouslySetInnerHTML: { __html: html } });\n"],
      [WEB_TSX, "export const View = ({ html }: { readonly html: string }) => createElement('div', { 'dangerouslySetInnerHTML': { __html: html } });\n"],
      [WEB, 'export const set = (el: HTMLElement, html: string) => { el.innerHTML = html; };\n'],
      [WEB, "export const set = (el: HTMLElement, html: string) => { el['outerHTML'] = html; };\n"],
      [WEB, "export const add = (el: HTMLElement, html: string) => el.insertAdjacentHTML('beforeend', html);\n"],
      [WEB, "export const add = (el: HTMLElement, html: string) => el['insertAdjacentHTML']('beforeend', html);\n"],
      [WEB, 'export const w = (html: string) => document.write(html);\n'],
      [WEB, "export const w = (html: string) => document['writeln'](html);\n"],
      [WEB, 'export const w = (html: string) => window.document.write(html);\n'],
      [WEB, 'export const w = (html: string) => globalThis.document.writeln(html);\n'],
      [WEB, 'export const w = (el: HTMLElement, html: string) => el.ownerDocument.write(html);\n'],
      [WEB, "export const add = (el: HTMLElement, html: string) => el.insertAdjacentHTML.call(el, 'beforeend', html);\n"],
      [WEB, 'export const bind = (el: HTMLElement) => el.insertAdjacentHTML.bind(el);\n'],
      [WEB, 'export const set = (el: HTMLElement, html: string) => Object.assign(el, { innerHTML: html });\n'],
      [WEB_TSX, 'export const Link = () => <a href="javascript:void(0)">x</a>;\n'],
      [WEB, "export const href = ' JavaScript:alert(1)';\n"],
      [WEB, "export const href = '\\tjavascript:alert(1)';\n"],
      [WEB, 'export const href = (code: string) => `javascript:${code}`;\n'],
      [WEB_QA_AUTH, 'export const set = (el: HTMLElement, html: string) => { el.innerHTML = html; };\n'],
      [WEB_API_CLIENT_TEST, 'export const set = (el: HTMLElement, html: string) => { el.innerHTML = html; };\n'],
      [WEB_TYPE, "export const href = 'javascript:alert(1)';\n"],
    ])('%s で DOM XSS シンクを禁止する: %s', async (filePath, code) => {
      expect(await ruleIdsAt(code, filePath)).toContain('no-restricted-syntax');
    });

    it.each([
      [
        WEB_API_CLIENT_TEST,
        'export const set = (el: HTMLElement, text: string) => { el.textContent = text; };\n',
      ],
      [WEB, 'export const read = (el: HTMLElement) => el.innerHTML;\n'],
      [WEB, "export const lang = 'javascript';\n"],
      [WEB, "export const doc = 'see javascript: the good parts';\n"],
      [WEB_TSX, 'export const Link = () => <a href="/invoices">x</a>;\n'],
      [WEB, 'export const write = (stream: { readonly write: (s: string) => void }) => stream.write("x");\n'],
    ])('%s で DOM XSS シンクではないコードは許可する: %s', async (filePath, code) => {
      expect(await ruleIdsAt(code, filePath)).not.toContain('no-restricted-syntax');
    });

    const TEST_ID_MESSAGE = 'data-testid は Feature Map と E2E の静的解析のため';
    const API_ERROR_MESSAGE = '画面側で ApiError を手組みしないでください';
    const WEB_API_CLIENT_TSX = 'apps/web/src/shared/api-client.tsx';
    const WEB_QA_AUTH_TSX = 'apps/web/src/shared/qa-auth.tsx';
    const WEB_TSX_TEST = 'apps/web/src/features/invoice/components/InvoiceView.test.tsx';

    const countSyntaxMessageAt = async (
      code: string,
      filePath: string,
      messagePrefix: string,
    ): Promise<number> =>
      (await lintAt(code, filePath)).filter(
        (m) => m.ruleId === 'no-restricted-syntax' && m.message.startsWith(messagePrefix),
      ).length;

    it.each([
      'export const View = ({ id }: { readonly id: string }) => <div data-testid={id} />;\n',
      "export const View = () => <div data-testid={'shell.nav-home'} />;\n",
      'export const View = ({ name }: { readonly name: string }) => <div data-testid={`shell.${name}`} />;\n',
      'export const View = () => <div data-testid="shellnav" />;\n',
      'export const View = () => <div data-testid="shell. nav" />;\n',
      'export const View = () => <div data-testid=".shell" />;\n',
      'export const View = () => <div data-testid="shell." />;\n',
      'export const View = () => <div data-testid="" />;\n',
      'export const View = () => <div data-testid />;\n',
      'export const View = ({ id }: { readonly id: string }) => <div data-testId={id} />;\n',
      "export const View = ({ id }: { readonly id: string }) => <div {...{ 'data-testid': id }} />;\n",
      "export const View = ({ id }: { readonly id: string }) => <div {...({ 'data-testid': id } satisfies Record<string, string>)} />;\n",
      "export const View = ({ id }: { readonly id: string }) => <div {...({ 'data-testid': id } as const)} />;\n",
      "export const View = ({ id }: { readonly id: string }) => <div {...{ ...{ 'data-testid': id } }} />;\n",
      "export const View = ({ id }: { readonly id: string }) => <div {...{ ...({ 'data-testid': id } satisfies Record<string, string>) }} />;\n",
      "export const View = ({ id }: { readonly id: string }) => <div {...{ ...{ ...{ 'data-testid': id } } }} />;\n",
    ])('apps/web/src で静的なドット区切り以外の data-testid を禁止する: %s', async (code) => {
      expect(await countSyntaxMessageAt(code, WEB_TSX, TEST_ID_MESSAGE)).toBe(1);
      expect(await countSyntaxMessageAt(code, WEB_API_CLIENT_TSX, TEST_ID_MESSAGE)).toBe(1);
      expect(await countSyntaxMessageAt(code, WEB_QA_AUTH_TSX, TEST_ID_MESSAGE)).toBe(1);
    });

    it.each([
      [WEB_TSX, 'export const View = () => <div data-testid="shell.nav-home" />;\n'],
      [WEB_TSX, 'export const View = () => <div data-testid="invoice.list.row-1" />;\n'],
      [WEB_TSX, "export const attrs = (id: string) => ({ 'data-testid': id });\n"],
      [WEB_TSX, 'export const View = (props: Readonly<Record<string, unknown>>) => <div {...props} />;\n'],
      [WEB_TSX, "export const View = ({ id }: { readonly id: string }) => <div {...{ child: { 'data-testid': id } }} />;\n"],
      [WEB_TSX_TEST, 'export const View = ({ id }: { readonly id: string }) => <div data-testid={id} />;\n'],
    ])('%s で許可された data-testid は通す: %s', async (filePath, code) => {
      expect(await countSyntaxMessageAt(code, filePath, TEST_ID_MESSAGE)).toBe(0);
    });

    it.each([
      "export const e = { kind: 'NetworkError' };\n",
      "export const e = { kind: 'NetworkError' as const };\n",
      "export const e = { kind: 'NetworkError' satisfies string };\n",
      "export const e = { 'kind': 'NetworkError' };\n",
      "export const e = { ['kind']: 'NetworkError' };\n",
      'export const e = { kind: `NetworkError` };\n',
      "export const e = { kind: `NetworkError` satisfies 'NetworkError' };\n",
      'export const e = { kind: `NetworkError` as const };\n',
      "export const e = (status: number) => ({ kind: 'UnexpectedResponse', status });\n",
      "export const e = (cause: unknown) => ({ kind: 'UnexpectedResponse' as const, cause });\n",
      "export const e = (code: string, message: string) => ({ kind: 'ApiError', status: 400, code, message, fieldErrors: [], retryable: false });\n",
      "export const e = (message: string) => ({ 'kind': 'ApiError', 'message': message });\n",
      "export const e = (message: string) => ({ kind: 'ApiError', ['message']: message });\n",
      "export const e = (base: object) => ({ kind: 'ApiError', ...base });\n",
    ])('apps/web/src の画面コードで ApiError の手組みを禁止する: %s', async (code) => {
      expect(await countSyntaxMessageAt(code, WEB, API_ERROR_MESSAGE)).toBe(1);
      expect(await countSyntaxMessageAt(code, WEB_API_CLIENT, API_ERROR_MESSAGE)).toBe(1);
      expect(await countSyntaxMessageAt(code, WEB_TYPE, API_ERROR_MESSAGE)).toBe(1);
      expect(await countSyntaxMessageAt(code, WEB_QA_AUTH, API_ERROR_MESSAGE)).toBe(1);
      expect(await countSyntaxMessageAt(`${code}export const View = () => <div />;\n`, WEB_TSX, API_ERROR_MESSAGE)).toBe(1);
    });

    it.each([WEB_API_CLIENT_TEST, WEB_FEATURE_TEST])(
      '%s では ApiError の組み立てを許可する',
      async (filePath) => {
        const code = [
          "export const a = { kind: 'NetworkError' };",
          "export const b = (status: number) => ({ kind: 'UnexpectedResponse', status });",
          "export const c = (message: string) => ({ kind: 'ApiError', status: 400, message });",
          '',
        ].join('\n');

        expect(await countSyntaxMessageAt(code, filePath, API_ERROR_MESSAGE)).toBe(0);
      },
    );

    it.each([
      "export const e = { kind: 'ApiError' };\n",
      "export const e = { kind: 'invoice', status: 'draft' };\n",
      "export const e = (message: string) => ({ type: 'NetworkError', message });\n",
      "const kind = 'type';\nexport const e = { [kind]: 'NetworkError' };\n",
      "const message = 'label';\nexport const e = { kind: 'ApiError', [message]: 'hello' };\n",
      'export const e = (suffix: string) => ({ kind: `NetworkError${suffix}Event` });\n',
      "export const isNetwork = (error: { readonly kind: string }) => error.kind === 'NetworkError';\n",
    ])('apps/web/src で ApiError を組み立てていないオブジェクトは許可する: %s', async (code) => {
      expect(await countSyntaxMessageAt(code, WEB, API_ERROR_MESSAGE)).toBe(0);
    });

    it('apps/web/src の新ルール追加後も既存の no-restricted-syntax を維持する', async () => {
      const qaLiteral = "export const tenant = 'tenant-a';\n";
      const unbranded = 'export type Row = { readonly id: string };\n';
      const javascriptUrl = "export const href = 'javascript:alert(1)';\n";
      const generator = 'export function* gen() { yield 1; }\n';

      expect(await ruleIdsAt(qaLiteral, WEB)).toContain('no-restricted-syntax');
      expect(await ruleIdsAt(qaLiteral, WEB_API_CLIENT)).toContain('no-restricted-syntax');
      expect(await ruleIdsAt(qaLiteral, WEB_QA_AUTH)).not.toContain('no-restricted-syntax');
      expect(await ruleIdsAt(qaLiteral, WEB_QA_AUTH_TYPE)).not.toContain('no-restricted-syntax');
      expect(await ruleIdsAt(unbranded, WEB_TYPE)).toContain('no-restricted-syntax');
      expect(await ruleIdsAt(unbranded, WEB_QA_AUTH_TYPE)).toContain('no-restricted-syntax');
      expect(await ruleIdsAt(javascriptUrl, WEB_API_CLIENT)).toContain('no-restricted-syntax');
      expect(await ruleIdsAt(javascriptUrl, WEB_QA_AUTH)).toContain('no-restricted-syntax');
      expect(await ruleIdsAt(generator, WEB)).toContain('no-restricted-syntax');
      expect(await ruleIdsAt(generator, WEB_API_CLIENT)).toContain('no-restricted-syntax');
    });

    it('packages/shared 配下の型ファイル・通常ファイル双方で z.any() と .passthrough() を禁止する', async () => {
      const anyCode = 'export const s = z.any();\n';
      const passthroughCode = 'export const s = z.object({}).passthrough();\n';

      expect(await ruleIdsAt(anyCode, 'packages/shared/src/index.type.ts')).toContain(
        'no-restricted-syntax',
      );
      expect(await ruleIdsAt(passthroughCode, 'packages/shared/src/index.type.ts')).toContain(
        'no-restricted-syntax',
      );
      expect(await ruleIdsAt(anyCode, 'packages/shared/src/schema.ts')).toContain(
        'no-restricted-syntax',
      );
      expect(await ruleIdsAt(passthroughCode, 'packages/shared/src/schema.ts')).toContain(
        'no-restricted-syntax',
      );
    });

    describe('apps/api の Hono 直接依存・ルート型ファイルの z.coerce・web のサーバーサブパス', () => {
      const API_ROUTE = 'apps/api/src/adapter/presentation/routes/invoice/invoice.route.ts';
      const API_ROUTE_TYPE = 'apps/api/src/adapter/presentation/routes/invoice/invoice.type.ts';
      const API_ROUTE_QA_AUTH_TYPE =
        'apps/api/src/adapter/presentation/routes/invoice/qa-auth.type.ts';
      const API_NON_ROUTE_TYPE = 'apps/api/src/usecase/interactors/invoice.type.ts';
      const API_QA = 'apps/api/src/__qa/reset.ts';
      const API_MAIN = 'apps/api/src/main.ts';
      const API_TEST = 'apps/api/src/usecase/interactors/invoice-interactor.test.ts';
      const API_FILES = [API_ROUTE, API_ROUTE_TYPE, API_QA, API_MAIN, API_TEST];
      const HONO_MESSAGE = 'apps/api では hono を直接 import せず';
      const OPENAPI_HONO_MESSAGE = 'OpenAPIHono を直接生成せず';
      const COERCE_MESSAGE = 'z.coerce は空文字や null を黙って 0 に変換する';
      const WEB_RUNTIME_MESSAGE = '@keel/runtime のルート・/http・/table はサーバー専用';

      const countImportMessageAt = async (
        code: string,
        filePath: string,
        messagePrefix: string,
      ): Promise<number> =>
        (await lintAt(code, filePath)).filter(
          (m) => m.ruleId === 'no-restricted-imports' && m.message.includes(messagePrefix),
        ).length;

      it.each([
        ["import { Hono } from 'hono';\nexport const h = Hono;\n"],
        ["import type { Context } from 'hono';\nexport type C = Context;\n"],
        ["import { cors } from 'hono/cors';\nexport const h = cors;\n"],
        ["import { HTTPException } from 'hono/http-exception';\nexport const h = HTTPException;\n"],
        ["import type { MiddlewareHandler } from 'hono/types';\nexport type M = MiddlewareHandler;\n"],
        ["export { Hono } from 'hono';\n"],
      ])('apps/api/src 配下では hono と hono/* の直接 import を禁止する: %s', async (code) => {
        for (const filePath of API_FILES) {
          expect([filePath, await countImportMessageAt(code, filePath, HONO_MESSAGE)]).toEqual([
            filePath,
            1,
          ]);
        }
      });

      it.each([
        ["import { OpenAPIHono } from '@hono/zod-openapi';\nexport const a = OpenAPIHono;\n"],
        [
          "import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi';\nexport const a = [OpenAPIHono, createRoute, z];\n",
        ],
        ["import type { OpenAPIHono } from '@hono/zod-openapi';\nexport type A = OpenAPIHono;\n"],
      ])('apps/api/src 配下では OpenAPIHono の直接 import を禁止する: %s', async (code) => {
        for (const filePath of API_FILES) {
          expect([filePath, await countImportMessageAt(code, filePath, OPENAPI_HONO_MESSAGE)]).toEqual([
            filePath,
            1,
          ]);
        }
      });

      it.each([
        ["import { z } from '@hono/zod-openapi';\nexport const r = z;\n"],
        [
          "import { createKeelApp, requireRole, publicRoute } from '@keel/runtime/http';\nexport const a = [createKeelApp, requireRole, publicRoute];\n",
        ],
        [
          "import { createQaAuthMiddleware, mountKeelQaResetRoute } from '@keel/runtime/http';\nexport const q = [createQaAuthMiddleware, mountKeelQaResetRoute];\n",
        ],
        ["import { client } from './hono';\nexport const c = client;\n"],
        ["import { honoLike } from '../hono-like/client';\nexport const c = honoLike;\n"],
        ["import { zValidator } from '@hono/zod-validator';\nexport const v = zValidator;\n"],
      ])('apps/api/src 配下で Hono 以外の import は許可する: %s', async (code) => {
        for (const filePath of API_FILES) {
          expect([filePath, await ruleIdsAt(code, filePath)]).toEqual([
            filePath,
            (await ruleIdsAt(code, filePath)).filter((id) => id !== 'no-restricted-imports'),
          ]);
        }
      });

      it('apps/api/src でも neverthrow の safeTry と QueryClient の禁止を維持する', async () => {
        const codes = [
          "import { safeTry } from 'neverthrow';\nexport const s = () => safeTry;\n",
          "import { QueryClient } from '@tanstack/react-query';\nexport const q = () => QueryClient;\n",
          "import { QueryClient } from '@tanstack/query-core';\nexport const q = () => QueryClient;\n",
        ];

        for (const filePath of [API_ROUTE, API_QA, API_MAIN, API_TEST]) {
          for (const code of codes) {
            expect([filePath, await ruleIdsAt(code, filePath)]).toEqual([
              filePath,
              ['no-restricted-imports'],
            ]);
          }
        }
      });

      it('apps/web の Hono 禁止は apps/api 向けメッセージではなく web 向けのまま維持する', async () => {
        const code = "import { Hono } from 'hono';\nexport const h = Hono;\n";

        expect(await countImportMessageAt(code, WEB, HONO_MESSAGE)).toBe(0);
        expect(await ruleIdsAt(code, WEB)).toContain('no-restricted-imports');
      });

      it.each([
        ['z.coerce.number()', 'export const Query = z.object({ page: z.coerce.number() });\n'],
        ['z["coerce"]', "export const Query = z.object({ page: z['coerce'].number() });\n"],
        ['名前空間経由の z.coerce', 'export const Query = zod.z.coerce.number();\n'],
        [
          'z の別名の coerce',
          "import { z as zod } from 'zod';\nexport const Query = zod.coerce.number();\n",
        ],
        ['coerce の分割代入', 'const { coerce } = z;\nexport const Query = coerce.number();\n'],
        [
          'coerce の分割代入 (リネーム)',
          'const { coerce: c } = z;\nexport const Query = c.number();\n',
        ],
        [
          'zod からの coerce import',
          "import { coerce } from 'zod';\nexport const Query = coerce.number();\n",
        ],
      ])('ルートの型ファイルでは %s を禁止する', async (_label, code) => {
        expect(await countSyntaxMessageAt(code, API_ROUTE_TYPE, COERCE_MESSAGE)).toBeGreaterThan(0);
        expect(
          await countSyntaxMessageAt(code, API_ROUTE_QA_AUTH_TYPE, COERCE_MESSAGE),
        ).toBeGreaterThan(0);
      });

      it('z.coerce を 1 か所使うと 1 件だけ報告し、newIntegerQueryParamSchema を案内する', async () => {
        const code = 'export const Query = z.object({ page: z.coerce.number() });\n';
        const messages = (await lintAt(code, API_ROUTE_TYPE)).filter(
          (m) => m.ruleId === 'no-restricted-syntax' && m.message.startsWith(COERCE_MESSAGE),
        );

        expect(messages).toHaveLength(1);
        expect(messages[0]?.message).toContain('newIntegerQueryParamSchema');
      });

      it.each([
        [
          "import { newIntegerQueryParamSchema } from '@keel/runtime';\nexport const Query = newIntegerQueryParamSchema;\n",
        ],
        ['export const Query = z.object({ page: z.number().int() });\n'],
        ['export const Query = z.object({ name: z.string().min(1) });\n'],
        ['export const coerce = 1;\n'],
      ])('ルートの型ファイルで z.coerce を使わないコードは許可する: %s', async (code) => {
        expect(await countSyntaxMessageAt(code, API_ROUTE_TYPE, COERCE_MESSAGE)).toBe(0);
      });

      it.each([
        API_ROUTE,
        API_NON_ROUTE_TYPE,
        API_TEST,
        'apps/web/src/features/invoice/query.type.ts',
      ])('ルートの型ファイル以外 (%s) でも z.coerce を禁止する', async (filePath) => {
        const code = 'export const Query = z.object({ page: z.coerce.number() });\n';

        expect(await countSyntaxMessageAt(code, filePath, COERCE_MESSAGE)).toBe(1);
      });

      it('ルートの型ファイルでも既存の no-restricted-syntax の禁止を維持する', async () => {
        const unbranded = 'export type Row = { readonly id: string };\n';
        const qaLiteral = "export const tenant = 'tenant-a';\n";
        const zAny = 'export const s = z.any();\n';
        const generator = 'export function* gen() { yield 1; }\n';
        const retry = 'export const q = useQuery({ retry: 3 });\n';

        for (const code of [unbranded, qaLiteral, zAny, generator, retry]) {
          expect(await ruleIdsAt(code, API_ROUTE_TYPE)).toContain('no-restricted-syntax');
        }
        expect(await ruleIdsAt(unbranded, API_ROUTE_QA_AUTH_TYPE)).toContain(
          'no-restricted-syntax',
        );
        expect(await ruleIdsAt(qaLiteral, API_ROUTE_QA_AUTH_TYPE)).not.toContain(
          'no-restricted-syntax',
        );
      });

      it.each([
        ["import { createKeelApp } from '@keel/runtime/http';\nexport const r = createKeelApp;\n"],
        ["import { newTable } from '@keel/runtime/table';\nexport const t = newTable;\n"],
        ["import type { KeelApp } from '@keel/runtime/http';\nexport type A = KeelApp;\n"],
      ])('apps/web では @keel/runtime のサーバーサブパスを禁止する: %s', async (code) => {
        for (const filePath of [WEB, WEB_API_CLIENT, WEB_API_CLIENT_TEST, WEB_FEATURE_TEST, WEB_TSX]) {
          expect([filePath, await countImportMessageAt(code, filePath, WEB_RUNTIME_MESSAGE)]).toEqual([
            filePath,
            1,
          ]);
        }
      });

      it('apps/web のサーバー専用メッセージはブラウザで安全な 3 つのサブパスだけを案内する', async () => {
        const messages = (
          await lintAt("import { x } from '@keel/runtime/http';\nexport const y = x;\n", WEB)
        ).filter((m) => m.ruleId === 'no-restricted-imports');

        expect(messages).toHaveLength(1);
        expect(messages[0]?.message).toContain('@keel/runtime/auth-context');
        expect(messages[0]?.message).toContain('@keel/runtime/http-error');
        expect(messages[0]?.message).toContain('@keel/runtime/pagination');
      });

      it.each([
        [
          "import type { AuthContext } from '@keel/runtime/auth-context';\nexport type C = AuthContext;\n",
        ],
        ["import type { HttpError } from '@keel/runtime/http-error';\nexport type E = HttpError;\n"],
        ["import { paginate } from '@keel/runtime/pagination';\nexport const p = paginate;\n"],
        ["import { client } from '../../shared/http';\nexport const c = client;\n"],
        ["import { tableView } from './table';\nexport const t = tableView;\n"],
      ])('apps/web でブラウザで安全な import は許可する: %s', async (code) => {
        expect(await ruleIdsAt(code, WEB)).not.toContain('no-restricted-imports');
      });

      it('apps/api では @keel/runtime/http と @keel/runtime/table の import を禁止しない', async () => {
        const code =
          "import { createKeelApp } from '@keel/runtime/http';\nimport { newTable } from '@keel/runtime/table';\nexport const ok = [createKeelApp, newTable];\n";

        expect(await ruleIdsAt(code, API_ROUTE)).not.toContain('no-restricted-imports');
      });
    });
  });
});
