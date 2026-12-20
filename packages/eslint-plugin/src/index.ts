import tsParser from '@typescript-eslint/parser';
import type { TSESLint } from '@typescript-eslint/utils';
import { apiDirectoryStructureRule } from './rules/api-directory-structure.js';
import { noAmbientInputsRule } from './rules/no-ambient-inputs.js';
import { noApiCallOutsideQueryRule } from './rules/no-api-call-outside-query.js';
import { noBooleanPositionalParamsRule } from './rules/no-boolean-positional-params.js';
import { noCommentsRule } from './rules/no-comments.js';
import { noDefaultExportRule } from './rules/no-default-export.js';
import { noExportAllRule } from './rules/no-export-all.js';
import { noFunctionsInTypeFilesRule } from './rules/no-functions-in-type-files.js';
import { noHandwrittenTypeGuardsRule } from './rules/no-handwritten-type-guards.js';
import { noHttpStatusBranchingRule } from './rules/no-http-status-branching.js';
import { noNaiveTimestampRule } from './rules/no-naive-timestamp.js';
import { noNeverthrowInstanceofRule } from './rules/no-neverthrow-instanceof.js';
import { noOrmNameInDbRepositoryRule } from './rules/no-orm-name-in-db-repository.js';
import { noPhysicalDeleteRule } from './rules/no-physical-delete.js';
import { noQueryCacheCallInRenderRule } from './rules/no-query-cache-call-in-render.js';
import { noRawDateFormatRule } from './rules/no-raw-date-format.js';
import { noRawDbRule } from './rules/no-raw-db.js';
import { noRawFormElementsRule } from './rules/no-raw-form-elements.js';
import { noReactDataMutationRule } from './rules/no-react-data-mutation.js';
import { noSwallowedResultRule } from './rules/no-swallowed-result.js';
import { noToPrefixFunctionsRule } from './rules/no-to-prefix-functions.js';
import { noUnstableContextValueRule } from './rules/no-unstable-context-value.js';
import { noUntypedWebApiRule } from './rules/no-untyped-web-api.js';
import { noWeakResultAssertionRule } from './rules/no-weak-result-assertion.js';
import { noZodParseRule } from './rules/no-zod-parse.js';
import { parseReturnsResultRule } from './rules/parse-returns-result.js';
import { requireKeelEnvGuardRule } from './rules/require-keel-env-guard.js';
import { staticApiRouteRule } from './rules/static-api-route.js';
import { staticRouteMetadataRule } from './rules/static-route-metadata.js';
import { staticTestIdRule } from './rules/static-testid.js';
import { typesInTypeFilesRule } from './rules/types-in-type-files.js';
import { webDirectoryStructureRule } from './rules/web-directory-structure.js';

export const rules = {
  'no-raw-db': noRawDbRule,
  'no-physical-delete': noPhysicalDeleteRule,
  'no-raw-form-elements': noRawFormElementsRule,
  'static-testid': staticTestIdRule,
  'static-route-metadata': staticRouteMetadataRule,
  'no-naive-timestamp': noNaiveTimestampRule,
  'no-raw-date-format': noRawDateFormatRule,
  'no-comments': noCommentsRule,
  'types-in-type-files': typesInTypeFilesRule,
  'no-functions-in-type-files': noFunctionsInTypeFilesRule,
  'no-to-prefix-functions': noToPrefixFunctionsRule,
  'no-handwritten-type-guards': noHandwrittenTypeGuardsRule,
  'no-export-all': noExportAllRule,
  'no-zod-parse': noZodParseRule,
  'no-swallowed-result': noSwallowedResultRule,
  'parse-returns-result': parseReturnsResultRule,
  'no-boolean-positional-params': noBooleanPositionalParamsRule,
  'no-ambient-inputs': noAmbientInputsRule,
  'static-api-route': staticApiRouteRule,
  'no-weak-result-assertion': noWeakResultAssertionRule,
  'no-default-export': noDefaultExportRule,
  'api-directory-structure': apiDirectoryStructureRule,
  'web-directory-structure': webDirectoryStructureRule,
  'no-orm-name-in-db-repository': noOrmNameInDbRepositoryRule,
  'require-keel-env-guard': requireKeelEnvGuardRule,
  'no-neverthrow-instanceof': noNeverthrowInstanceofRule,
  'no-http-status-branching': noHttpStatusBranchingRule,
  'no-api-call-outside-query': noApiCallOutsideQueryRule,
  'no-react-data-mutation': noReactDataMutationRule,
  'no-unstable-context-value': noUnstableContextValueRule,
  'no-query-cache-call-in-render': noQueryCacheCallInRenderRule,
  'no-untyped-web-api': noUntypedWebApiRule,
};

const basePlugin = {
  meta: {
    name: '@keel/eslint-plugin',
    version: '0.1.0',
  },
  rules,
} satisfies TSESLint.FlatConfig.Plugin;

const recommendedRules = {
  '@keel/no-raw-db': 'error',
  '@keel/no-physical-delete': 'error',
  '@keel/no-raw-form-elements': 'error',
  '@keel/static-testid': 'error',
  '@keel/static-route-metadata': 'error',
  '@keel/no-naive-timestamp': 'error',
  '@keel/no-raw-date-format': 'error',
  '@keel/no-comments': 'error',
  '@keel/no-handwritten-type-guards': 'error',
  '@keel/no-export-all': 'error',
  '@keel/no-zod-parse': 'error',
  '@keel/no-swallowed-result': 'error',
  '@keel/static-api-route': 'error',
  '@keel/api-directory-structure': 'error',
  '@keel/web-directory-structure': 'error',
  '@keel/no-orm-name-in-db-repository': 'error',
  '@keel/require-keel-env-guard': 'error',
  '@keel/no-neverthrow-instanceof': 'error',
  '@keel/no-http-status-branching': 'error',
  '@keel/no-react-data-mutation': 'error',
  '@keel/no-unstable-context-value': 'error',
  '@keel/no-query-cache-call-in-render': 'error',
} satisfies TSESLint.FlatConfig.Rules;

const strictRules = {
  ...recommendedRules,
  '@keel/types-in-type-files': 'error',
  '@keel/no-functions-in-type-files': 'error',
  '@keel/no-to-prefix-functions': 'error',
  '@keel/parse-returns-result': 'error',
  '@keel/no-boolean-positional-params': 'error',
  '@keel/no-ambient-inputs': 'error',
  '@keel/no-weak-result-assertion': 'error',
  '@keel/no-default-export': 'error',
  '@keel/no-api-call-outside-query': 'error',
  '@keel/no-untyped-web-api': 'error',
} satisfies TSESLint.FlatConfig.Rules;

const defaultFiles: readonly string[] = ['**/*.{ts,tsx,js,mjs,cjs,mts,cts}'];

const sharedLanguageOptions = {
  parser: tsParser,
} satisfies TSESLint.FlatConfig.LanguageOptions;

const sharedLinterOptions = {
  noInlineConfig: true,
  reportUnusedDisableDirectives: 'error',
} satisfies TSESLint.FlatConfig.LinterOptions;

export const configs = {
  recommended: {
    name: '@keel/recommended',
    files: [...defaultFiles],
    languageOptions: sharedLanguageOptions,
    linterOptions: sharedLinterOptions,
    plugins: {
      '@keel': basePlugin,
    },
    rules: recommendedRules,
  },
  strict: {
    name: '@keel/strict',
    files: [...defaultFiles],
    languageOptions: sharedLanguageOptions,
    linterOptions: sharedLinterOptions,
    plugins: {
      '@keel': basePlugin,
    },
    rules: strictRules,
  },
} satisfies Record<'recommended' | 'strict', TSESLint.FlatConfig.Config>;

const plugin = {
  ...basePlugin,
  configs,
} satisfies TSESLint.FlatConfig.Plugin;

export default plugin;
