import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import keelPlugin, { SOURCE_EXTENSION_GLOB, SOURCE_EXTENSIONS } from '@keel/eslint-plugin';
import extractDepcruiseConfig from 'dependency-cruiser/config-utl/extract-depcruise-config';
import { ESLint, type Linter } from 'eslint';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { keelArchitectureEslintConfig } from '../presets/architecture-eslint.mjs';
import { newKeelEslintConfig } from '../presets/eslint.config.mjs';
import { crossCuttingConfigs } from '../presets/eslint-base.mjs';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

const RAW_BUTTON_CODE =
  'export const SaveButton = () => <button data-testid="invoice.save" type="button">保存</button>;\n';

const keelStrictConfigs = crossCuttingConfigs.filter(({ name }) => name === '@keel/strict');

const newEslint = (config: readonly Linter.Config[]) =>
  new ESLint({ cwd: '/repo', overrideConfigFile: true, overrideConfig: [...config] });

const lint = async (config: readonly Linter.Config[], path: string, code: string) => {
  const results = await newEslint(config).lintText(code, { filePath: `/repo/${path}` });
  return results.flatMap(({ messages }) =>
    messages.map(({ ruleId, message }) => ({ ruleId, message })),
  );
};

const ComputedConfigSchema = z
  .object({
    rules: z.record(z.string(), z.unknown()),
    linterOptions: z.unknown(),
    languageOptions: z.object({ sourceType: z.unknown(), parserOptions: z.unknown() }),
  })
  .optional();

const computeConfig = async (config: readonly Linter.Config[], path: string) =>
  ComputedConfigSchema.parse(await newEslint(config).calculateConfigForFile(`/repo/${path}`));

describe('@keel/eslint-plugin のプリセットの対象', () => {
  it.each(['recommended', 'strict'] as const)('%s が .jsx の違反を報告する', async (presetName) => {
    const { files, rules } = keelPlugin.configs[presetName];
    const messages = await lint(
      keelStrictConfigs.map((config) => ({ ...config, files, rules })),
      'apps/web/src/features/invoices/components/save-button.jsx',
      RAW_BUTTON_CODE,
    );
    expect(messages.map(({ ruleId }) => ruleId)).toEqual(['@keel/no-raw-form-elements']);
  });
});

const APP_SRC_NO_JS_ENTRY = {
  selector: 'Program',
  message:
    'apps/*/src 配下に JavaScript ソースファイル（.js / .jsx / .mjs / .cjs）を置かないでください。TypeScript（.ts / .tsx / .mts / .cts）で記述してください。',
};

const stripAppSrcNoJsEntry = (
  config: z.infer<typeof ComputedConfigSchema>,
): {
  readonly hasNoJsEntry: boolean;
  readonly normalized: z.infer<typeof ComputedConfigSchema>;
} => {
  if (config === undefined) {
    return { hasNoJsEntry: false, normalized: config };
  }
  const syntaxRule = config.rules['no-restricted-syntax'];
  if (!Array.isArray(syntaxRule)) {
    return { hasNoJsEntry: false, normalized: config };
  }
  const targetJson = JSON.stringify(APP_SRC_NO_JS_ENTRY);
  const filtered = syntaxRule.filter((entry) => JSON.stringify(entry) !== targetJson);
  return {
    hasNoJsEntry: filtered.length === syntaxRule.length - 1,
    normalized: {
      ...config,
      rules: {
        ...config.rules,
        'no-restricted-syntax': filtered,
      },
    },
  };
};

describe('アプリ向けプリセットの対象', () => {
  it('apps/web/src の .jsx に書いた生の <button> を報告する（JS ソース禁止と多重防御）', async () => {
    const messages = await lint(
      newKeelEslintConfig(),
      'apps/web/src/features/invoices/components/save-button.jsx',
      RAW_BUTTON_CODE,
    );
    expect(messages.map(({ ruleId }) => ruleId)).toEqual([
      'no-restricted-syntax',
      '@keel/no-raw-form-elements',
    ]);
  });

  it('違反のない .jsx を解析エラーなしで受け入れ、apps/*/src の JS ソース禁止だけを報告する', async () => {
    const messages = await lint(
      newKeelEslintConfig(),
      'apps/web/src/features/invoices/components/save-button.jsx',
      [
        "import { Button } from '@keel/ui';",
        '',
        'export const SaveButton = () => (',
        '  <Button testId="invoice.save" type="button">',
        '    保存',
        '  </Button>',
        ');',
        '',
      ].join('\n'),
    );
    expect(messages).toEqual([
      {
        ruleId: 'no-restricted-syntax',
        message: APP_SRC_NO_JS_ENTRY.message,
      },
    ]);
  });

  it('JSX のために足される参照を数えず、React と名付けた apiGet の import を 1 回だけ報告する', async () => {
    const messages = await lint(
      newKeelEslintConfig(),
      'apps/web/src/features/invoices/components/invoice-page.tsx',
      "import { apiGet as React } from '@keel/ui';\n\nexport const View = () => <i />;\n",
    );
    expect(messages.map(({ ruleId }) => ruleId)).toEqual(['@keel/static-web-api-call']);
  });

  it.each(['tsx', 'jsx'])('.%s の解析で JSX の pragma を無効にする', async (extension) => {
    const config = await computeConfig(newKeelEslintConfig(), `apps/web/src/x.${extension}`);
    expect(config).toMatchObject({ languageOptions: { parserOptions: { jsxPragma: null } } });
  });

  it.each(['apps/web/x', 'e2e/x', 'e2e/x.spec', 'e2e/qa/x.qa.spec'])(
    'apps/*/src・packages/*/src 以外の %s.jsx の計算済み設定が .tsx と同じになる',
    async (basePath) => {
      const tsxConfig = await computeConfig(newKeelEslintConfig(), `${basePath}.tsx`);
      expect(tsxConfig).toMatchObject({
        languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
      });
      expect(await computeConfig(newKeelEslintConfig(), `${basePath}.jsx`)).toEqual(tsxConfig);
    },
  );

  it.each([
    'packages/shared/src/x',
    'packages/shared/src/x.test',
    'apps/worker/src/qa-main',
    'apps/api/src/x',
    'apps/api/src/__qa/x',
    'apps/api/src/adapter/presentation/routes/x',
    'apps/web/src/x',
    'apps/web/src/x.test',
    'apps/web/src/qa-auth',
    'apps/web/src/shared/api-client',
  ])(
    'apps/*/src・packages/*/src 配下の %s.jsx は .tsx の全ルールを維持した上で JS ソース禁止が加わる',
    async (basePath) => {
      const tsxConfig = await computeConfig(newKeelEslintConfig(), `${basePath}.tsx`);
      expect(tsxConfig).toMatchObject({
        languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
      });
      const jsxConfig = await computeConfig(newKeelEslintConfig(), `${basePath}.jsx`);
      const { hasNoJsEntry, normalized } = stripAppSrcNoJsEntry(jsxConfig);
      expect(hasNoJsEntry).toBe(true);
      expect(normalized).toEqual(tsxConfig);
    },
  );

  it.each(['js', 'mjs', 'cjs'])(
    'apps/web/src の .test.%s は .test.ts の全ルールを維持した上で JS ソース禁止が加わる',
    async (extension) => {
      const tsConfig = await computeConfig(newKeelEslintConfig(), 'apps/web/src/x.test.ts');
      const jsConfig = await computeConfig(
        newKeelEslintConfig(),
        `apps/web/src/x.test.${extension}`,
      );
      const { hasNoJsEntry, normalized } = stripAppSrcNoJsEntry(jsConfig);
      expect(hasNoJsEntry).toBe(true);
      expect(normalized).toEqual(tsConfig);
    },
  );
});

describe('横断グループの対象', () => {
  it.each(['x', 'x.test'])('%s.jsx の計算済み設定が .tsx と同じになる', async (baseName) => {
    const tsxConfig = await computeConfig(crossCuttingConfigs, `packages/ui/src/${baseName}.tsx`);
    expect(tsxConfig).toMatchObject({ rules: { 'functional/no-classes': [2] } });
    expect(await computeConfig(crossCuttingConfigs, `packages/ui/src/${baseName}.jsx`)).toEqual(
      tsxConfig,
    );
  });

  it.each(['tsx', 'jsx'])('.%s に書いた throw とクラスを報告する', async (extension) => {
    const messages = await lint(
      crossCuttingConfigs,
      `packages/ui/src/x.${extension}`,
      [
        'export class Panel {}',
        'export const View = () => {',
        '  throw new Error();',
        '};',
        'export const Label = () => <span>a</span>;',
        '',
      ].join('\n'),
    );
    expect(messages.map(({ ruleId }) => ruleId)).toEqual([
      'functional/no-classes',
      'functional/no-throw-statements',
    ]);
  });
});

describe('@keel/architecture の対象', () => {
  it('配置の規約に反する .jsx を報告する', async () => {
    const messages = await lint(
      keelArchitectureEslintConfig,
      'apps/web/src/components/label.jsx',
      'export const Label = () => <span>a</span>;\n',
    );
    expect(messages.map(({ ruleId }) => ruleId)).toEqual(['@keel/web-directory-structure']);
  });

  it.each(['tsx', 'jsx'])('.%s の解析で JSX の pragma を無効にする', async (extension) => {
    const config = await computeConfig(keelArchitectureEslintConfig, `apps/web/src/x.${extension}`);
    expect(config).toMatchObject({ languageOptions: { parserOptions: { jsxPragma: null } } });
  });

  it('.jsx の計算済み設定が .tsx と同じになる', async () => {
    const tsxConfig = await computeConfig(keelArchitectureEslintConfig, 'apps/web/src/x.tsx');
    expect(tsxConfig).toMatchObject({
      languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
    });
    expect(await computeConfig(keelArchitectureEslintConfig, 'apps/web/src/x.jsx')).toEqual(
      tsxConfig,
    );
  });
});

const OxlintOverridesSchema = z.object({
  overrides: z.array(z.object({ files: z.array(z.string()) })),
});

describe('JSON・正規表現のテスト拡張子一覧が定義元と一致している', () => {
  it('ルート oxlint.json のテスト向け override が全 8 拡張子を含む', () => {
    const oxlint = OxlintOverridesSchema.parse(
      JSON.parse(readFileSync(resolve(repositoryRoot, 'oxlint.json'), 'utf8')),
    );
    const testPatterns = oxlint.overrides.flatMap(({ files }) =>
      files.filter((pattern) => pattern.includes('{test,spec}')),
    );
    expect(testPatterns).toEqual([`**/*.{test,spec}.${SOURCE_EXTENSION_GLOB}`]);
  });

  it.each([
    ['プリセット dependency-cruiser.cjs', 'packages/config/presets/dependency-cruiser.cjs'],
    ['ルート .dependency-cruiser.cjs', '.dependency-cruiser.cjs'],
  ])('%s のテストファイル判定正規表現が全 8 拡張子に一致する', async (_label, relPath) => {
    const config = await extractDepcruiseConfig(resolve(repositoryRoot, relPath));
    const patterns = (config.forbidden ?? []).flatMap(({ from }) =>
      [from.path, from.pathNot].flatMap((entry) => {
        const list = Array.isArray(entry) ? entry : entry === undefined ? [] : [entry];
        return list.flatMap((value) =>
          typeof value === 'string' && value.includes('(test|spec)') ? [value] : [],
        );
      }),
    );

    expect(patterns.length).toBeGreaterThan(0);

    for (const pattern of patterns) {
      expect(pattern).not.toContain('[cm]?tsx?');
      const regex = new RegExp(pattern);
      for (const ext of SOURCE_EXTENSIONS) {
        for (const kind of ['test', 'spec']) {
          const samplePath = `apps/api/src/usecase/interactors/sample.${kind}.${ext}`;
          expect({ pattern, samplePath, matched: regex.test(samplePath) }).toEqual({
            pattern,
            samplePath,
            matched: true,
          });
        }
      }
    }
  });
});
