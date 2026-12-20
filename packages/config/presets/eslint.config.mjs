import keelPlugin from '@keel/eslint-plugin';
import { defineConfig } from 'eslint/config';
import functional from 'eslint-plugin-functional';
import tseslint from 'typescript-eslint';

const resultOnlySyntax = [
  {
    selector: 'FunctionDeclaration[generator=true], FunctionExpression[generator=true]',
    message: 'ジェネレータ関数は使わず、Result は andThen / map でつないでください。',
  },
  {
    selector: 'YieldExpression',
    message: 'yield は使わず、Result は andThen / map でつないでください。',
  },
];

const brandedPropertySyntax = {
  selector:
    'TSPropertySignature TSStringKeyword, TSPropertySignature TSNumberKeyword, TSPropertySignature TSBigIntKeyword',
  message:
    'プロパティにプリミティブ型を直接使わず、zod の .brand() でブランド化した型を使ってください。',
};

const defaultIgnores = [
  '**/node_modules/**',
  '**/dist/**',
  '**/routeTree.gen.ts',
  '**/playwright-report/**',
  '**/test-results/**',
  '*.config.*',
  'apps/*/*.config.*',
  'packages/*/*.config.*',
  '**/docs/**',
];

export const newKeelEslintConfig = (extraIgnores = []) =>
  defineConfig(
    {
      ignores: [...defaultIgnores, ...extraIgnores],
    },
    keelPlugin.configs.strict,
    {
      files: ['**/*.{ts,tsx,mts,cts,js,mjs,cjs}'],
      languageOptions: {
        parser: tseslint.parser,
        sourceType: 'module',
      },
      plugins: {
        '@typescript-eslint': tseslint.plugin,
        functional,
      },
      rules: {
        'functional/no-classes': 'error',
        'functional/no-this-expressions': 'error',
        'functional/no-throw-statements': 'error',
        'functional/no-try-statements': 'error',
        'functional/no-promise-reject': 'error',
        '@typescript-eslint/consistent-type-assertions': ['error', { assertionStyle: 'never' }],
        'no-restricted-syntax': ['error', ...resultOnlySyntax],
        'no-restricted-imports': [
          'error',
          {
            paths: [
              {
                name: 'neverthrow',
                importNames: ['safeTry'],
                message: 'safeTry は使わず、Result は andThen / map でつないでください。',
              },
            ],
          },
        ],
        'no-restricted-properties': [
          'error',
          {
            property: '_unsafeUnwrap',
            message: 'Result を無理に取り出さず、map / andThen / match で扱ってください。',
          },
          {
            property: '_unsafeUnwrapErr',
            message: 'Result を無理に取り出さず、map / andThen / match で扱ってください。',
          },
        ],
      },
    },
    {
      files: ['**/*.tsx'],
      languageOptions: {
        parserOptions: {
          ecmaFeatures: { jsx: true },
        },
      },
    },
    {
      files: ['**/*.type.{ts,tsx,mts,cts}'],
      rules: {
        'no-restricted-syntax': ['error', ...resultOnlySyntax, brandedPropertySyntax],
      },
    },
    {
      files: ['**/*.{test,spec}.{ts,tsx,mts,cts}'],
      rules: {
        'functional/no-throw-statements': 'off',
        'no-restricted-properties': 'off',
      },
    },
  );

export default newKeelEslintConfig();
