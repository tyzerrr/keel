import keelPlugin from '@keel/eslint-plugin';
import { ESLint, type Linter } from 'eslint';
import { describe, expect, it } from 'vitest';
import { crossCuttingConfigs } from '../presets/eslint-base.mjs';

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
