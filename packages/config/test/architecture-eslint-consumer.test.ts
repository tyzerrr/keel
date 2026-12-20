import { ESLint } from 'eslint';
import { defineConfig } from 'eslint/config';
import { describe, expect, it } from 'vitest';
import { keelArchitectureEslintConfig } from '../presets/architecture-eslint.mjs';
import { newKeelEslintConfig } from '../presets/eslint.config.mjs';

describe('keelArchitectureEslintConfig public type', () => {
  it('is accepted by defineConfig directly', () => {
    const config = defineConfig(keelArchitectureEslintConfig);
    expect(config).toHaveLength(keelArchitectureEslintConfig.length);
  });

  it('is accepted by defineConfig through extends', () => {
    const config = defineConfig({ extends: [keelArchitectureEslintConfig] });
    expect(config).toHaveLength(keelArchitectureEslintConfig.length);
  });

  it('can be combined with the @keel/config eslint preset without redefining the @keel plugin', async () => {
    const eslint = new ESLint({
      cwd: '/repo',
      overrideConfigFile: true,
      overrideConfig: defineConfig(newKeelEslintConfig(), keelArchitectureEslintConfig),
    });
    const results = await eslint.lintText('export const x = 1;\n', {
      filePath: '/repo/apps/api/src/db/schema.ts',
    });
    expect(results.flatMap((result) => result.messages.map((message) => message.ruleId))).toEqual([
      '@keel/api-directory-structure',
    ]);
  });
});
