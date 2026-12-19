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

const typeSafetySyntax = [
  {
    selector: 'TSEnumDeclaration',
    message:
      "enum はランタイムコードを生成し値と型の対応が崩れやすいため禁止です。z.enum([...]) か文字列リテラルのユニオン型 (type Role = 'admin' | 'viewer') を使ってください。",
  },
  {
    selector: 'TSModuleDeclaration',
    message:
      'namespace / module / declare global は宣言マージやグローバル名前空間の汚染を招くため禁止です。ES Modules の import / export で公開範囲を明示してください。',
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
        '@typescript-eslint/no-non-null-assertion': 'error',
        '@typescript-eslint/method-signature-style': ['error', 'property'],
        '@typescript-eslint/no-empty-object-type': 'error',
        '@typescript-eslint/no-wrapper-object-types': 'error',
        '@typescript-eslint/no-unsafe-function-type': 'error',
        'prefer-const': 'error',
        'no-restricted-syntax': ['error', ...resultOnlySyntax, ...typeSafetySyntax],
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
        'no-restricted-syntax': ['error', ...resultOnlySyntax, ...typeSafetySyntax, brandedPropertySyntax],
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
