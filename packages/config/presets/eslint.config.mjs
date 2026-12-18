import tsParser from '@typescript-eslint/parser';
import keelPlugin, { recommendedRules } from '@keel/eslint-plugin';

export function createKeelEslintConfig(extraIgnores = []) {
  return [
    {
      ignores: [
        '**/node_modules/**',
        '**/dist/**',
        '**/routeTree.gen.ts',
        '**/playwright-report/**',
        '**/test-results/**',
        '**/*.config.*',
        '**/docs/**',
        ...extraIgnores,
      ],
    },
    {
      files: ['apps/*/src/**/*.{ts,tsx}', 'packages/*/src/**/*.{ts,tsx}'],
      languageOptions: {
        parser: tsParser,
        ecmaVersion: 2023,
        sourceType: 'module',
        parserOptions: {
          ecmaFeatures: { jsx: true },
        },
      },
      plugins: {
        '@keel': keelPlugin,
      },
      rules: {
        ...recommendedRules,
      },
    },
  ];
}

export default createKeelEslintConfig;
