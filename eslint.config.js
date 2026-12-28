import { defineConfig } from 'eslint/config';
import keel from '@keel/eslint-plugin';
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

export default defineConfig(
  {
    ignores: ['**/dist/**', '**/node_modules/**'],
  },
  keel.configs.strict,
  {
    linterOptions: {
      noInlineConfig: true,
      reportUnusedDisableDirectives: 'error',
    },
  },
  {
    files: ['**/*.{ts,tsx,mts,cts,js,mjs,cjs}'],
    extends: [tseslint.configs.base],
    plugins: { functional },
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
    files: ['**/*.type.{ts,tsx,mts,cts}'],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...resultOnlySyntax,
        ...typeSafetySyntax,
        brandedPropertySyntax,
      ],
    },
  },
  {
    files: [
      'packages/runtime/src/idempotency.ts',
      'packages/runtime/src/idempotency.test.ts',
      'packages/runtime/src/scoped-repo.ts',
      'packages/runtime/src/scoped-repo.test.ts',
    ],
    rules: {
      '@keel/no-raw-db': [
        'error',
        {
          allow: [
            'packages/runtime/src/idempotency.ts',
            'packages/runtime/src/idempotency.test.ts',
            'packages/runtime/src/scoped-repo.ts',
            'packages/runtime/src/scoped-repo.test.ts',
          ],
        },
      ],
    },
  },
  {
    files: ['packages/runtime/src/http-error.ts'],
    rules: {
      '@keel/no-to-prefix-functions': ['error', { allow: ['toHttpResponse'] }],
    },
  },
  {
    files: [
      'packages/cli/src/cli.ts',
      'packages/cli/src/runner.ts',
      'packages/e2e/src/keel-test.ts',
      'packages/runtime/src/idempotency.ts',
      'packages/runtime/src/scoped-repo.ts',
      'packages/ui/src/use-app-mutation.ts',
    ],
    rules: {
      '@keel/no-ambient-inputs': [
        'error',
        {
          allow: [
            'packages/cli/src/cli.ts',
            'packages/cli/src/runner.ts',
            'packages/e2e/src/keel-test.ts',
            'packages/runtime/src/idempotency.ts',
            'packages/runtime/src/scoped-repo.ts',
            'packages/ui/src/use-app-mutation.ts',
          ],
        },
      ],
    },
  },
  {
    files: ['packages/ui/src/api-error.ts'],
    rules: {
      '@keel/parse-returns-result': ['error', { allow: ['parseApiError'] }],
    },
  },
  {
    files: ['packages/cli/src/runner.test.ts', 'packages/e2e/src/keel-test.test.ts'],
    rules: {
      '@keel/no-real-time-wait-in-tests': [
        'error',
        {
          allow: ['packages/cli/src/runner.test.ts', 'packages/e2e/src/keel-test.test.ts'],
        },
      ],
    },
  },
  {
    files: [
      'packages/cli/src/runner.test.ts',
      'packages/e2e/src/keel-test.test.ts',
      'packages/runtime/src/idempotency.test.ts',
    ],
    rules: {
      '@keel/no-blind-async-wait-in-tests': [
        'error',
        {
          allow: [
            'packages/cli/src/runner.test.ts',
            'packages/e2e/src/keel-test.test.ts',
            'packages/runtime/src/idempotency.test.ts',
          ],
        },
      ],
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
