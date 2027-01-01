import keelPlugin, {
  JSX_EXTENSION_GLOB,
  rules,
  SOURCE_EXTENSION_GLOB,
} from '@keel/eslint-plugin';
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';

export const keelArchitectureEslintPlugin = {
  meta: {
    name: '@keel/eslint-plugin-arch',
    version: '0.1.0',
  },
  rules: {
    'api-directory-structure': rules['api-directory-structure'],
    'no-orm-name-in-db-repository': rules['no-orm-name-in-db-repository'],
    'web-directory-structure': rules['web-directory-structure'],
  },
};

export const keelArchitectureEslintConfig = defineConfig(
  {
    name: '@keel/architecture',
    files: [`**/*.${SOURCE_EXTENSION_GLOB}`],
    languageOptions: {
      parser: tseslint.parser,
      sourceType: 'module',
    },
    plugins: keelPlugin.configs.strict.plugins,
    rules: {
      '@keel/api-directory-structure': 'error',
      '@keel/no-orm-name-in-db-repository': 'error',
      '@keel/web-directory-structure': 'error',
    },
  },
  {
    name: '@keel/architecture/jsx',
    files: [`**/*.${JSX_EXTENSION_GLOB}`],
    languageOptions: {
      parserOptions: {
        ecmaFeatures: { jsx: true },
        jsxPragma: null,
      },
    },
  },
);
