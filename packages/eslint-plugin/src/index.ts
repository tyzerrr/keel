import tsParser from '@typescript-eslint/parser';
import type { TSESLint } from '@typescript-eslint/utils';
import { apiDirectoryStructureRule } from './rules/api-directory-structure.ts';
import { noAmbientInputsRule } from './rules/no-ambient-inputs.ts';
import { noAmbiguousHttpErrorAssertionRule } from './rules/no-ambiguous-http-error-assertion.ts';
import { noApiCallOutsideQueryRule } from './rules/no-api-call-outside-query.ts';
import { noBlindAsyncWaitInTestsRule } from './rules/no-blind-async-wait-in-tests.ts';
import { noBooleanPositionalParamsRule } from './rules/no-boolean-positional-params.ts';
import { noClonedTxContextRule } from './rules/no-cloned-tx-context.ts';
import { noCommentsRule } from './rules/no-comments.ts';
import { noDefaultExportRule } from './rules/no-default-export.ts';
import { noDuplicateKeelDatabaseRule } from './rules/no-duplicate-keel-database.ts';
import { noDynamicEnvLookupRule } from './rules/no-dynamic-env-lookup.ts';
import { noExportAllRule } from './rules/no-export-all.ts';
import { noFunctionsInTypeFilesRule } from './rules/no-functions-in-type-files.ts';
import { noHandwrittenDdlInTestsRule } from './rules/no-handwritten-ddl-in-tests.ts';
import { noHandwrittenTypeGuardsRule } from './rules/no-handwritten-type-guards.ts';
import { noHttpStatusBranchingRule } from './rules/no-http-status-branching.ts';
import { noImplicitPartialSearchInE2eRule } from './rules/no-implicit-partial-search-in-e2e.ts';
import { noInconsistentIdempotencyKeyInE2eRule } from './rules/no-inconsistent-idempotency-key-in-e2e.ts';
import { noJsImportExtensionRule } from './rules/no-js-import-extension.ts';
import { noLateWildcardMiddlewareRule } from './rules/no-late-wildcard-middleware.ts';
import { noNaiveTimestampRule } from './rules/no-naive-timestamp.ts';
import { noNeverthrowInstanceofRule } from './rules/no-neverthrow-instanceof.ts';
import { noNonStrictZodObjectRule } from './rules/no-non-strict-zod-object.ts';
import { noOptionalOpenapiBodyRule } from './rules/no-optional-openapi-body.ts';
import { noOrmNameInDbRepositoryRule } from './rules/no-orm-name-in-db-repository.ts';
import { noParallelQueriesInTransactionRule } from './rules/no-parallel-queries-in-transaction.ts';
import { noPhysicalDeleteRule } from './rules/no-physical-delete.ts';
import { noPromiseInUsecaseRule } from './rules/no-promise-in-usecase.ts';
import { noQueryCacheCallInRenderRule } from './rules/no-query-cache-call-in-render.ts';
import { noRawDateFormatRule } from './rules/no-raw-date-format.ts';
import { noRawDbRule } from './rules/no-raw-db.ts';
import { noRawFormElementsRule } from './rules/no-raw-form-elements.ts';
import { noRawRouteRegistrationRule } from './rules/no-raw-route-registration.ts';
import { noRealTimeWaitInTestsRule } from './rules/no-real-time-wait-in-tests.ts';
import { noRawWebRequestRule } from './rules/no-raw-web-request.ts';
import { noReactDataMutationRule } from './rules/no-react-data-mutation.ts';
import { noReexportGuardedApiRule } from './rules/no-reexport-guarded-api.ts';
import { noRepeatedEmptyCountInE2eRule } from './rules/no-repeated-empty-count-in-e2e.ts';
import { noSameTypePositionalParamsRule } from './rules/no-same-type-positional-params.ts';
import { noStatefulRegexpTestRule } from './rules/no-stateful-regexp-test.ts';
import { noSwallowedResultRule } from './rules/no-swallowed-result.ts';
import { noToPrefixFunctionsRule } from './rules/no-to-prefix-functions.ts';
import { noTransactionOutsideUsecaseRule } from './rules/no-transaction-outside-usecase.ts';
import { noUnescapedLikePatternRule } from './rules/no-unescaped-like-pattern.ts';
import { noUnparameterizedSqlRule } from './rules/no-unparameterized-sql.ts';
import { noUnstableContextValueRule } from './rules/no-unstable-context-value.ts';
import { noUntypedWebApiRule } from './rules/no-untyped-web-api.ts';
import { noWeakResultAssertionRule } from './rules/no-weak-result-assertion.ts';
import { noWideRecordLookupRule } from './rules/no-wide-record-lookup.ts';
import { noZodParseRule } from './rules/no-zod-parse.ts';
import { noZodTrimAfterCheckRule } from './rules/no-zod-trim-after-check.ts';
import { parseReturnsResultRule } from './rules/parse-returns-result.ts';
import { requireCountBeforeReadAllInE2eRule } from './rules/require-count-before-read-all-in-e2e.ts';
import { requireIdempotencyHeaderInMutatingFetchRule } from './rules/require-idempotency-header-in-mutating-fetch.ts';
import { requireIdempotencyKeyInAppMutationRule } from './rules/require-idempotency-key-in-app-mutation.ts';
import { requireIdempotencyKeyRule } from './rules/require-idempotency-key.ts';
import { requireIdempotencyStoreInAppRule } from './rules/require-idempotency-store-in-app.ts';
import { requireIdempotencyUniqueIndexRule } from './rules/require-idempotency-unique-index.ts';
import { requireKeelBaseColumnsRule } from './rules/require-keel-base-columns.ts';
import { requireKeelDatabaseClientInRepositoryRule } from './rules/require-keel-database-client-in-repository.ts';
import { requireKeelContextRule } from './rules/require-keel-context.ts';
import { requireKeelEnvGuardRule } from './rules/require-keel-env-guard.ts';
import { requireQaResetInQaSpecRule } from './rules/require-qa-reset-in-qa-spec.ts';
import { requireQueryKeyFactoryRule } from './rules/require-query-key-factory.ts';
import { requireReadTransactionForPaginatedReadRule } from './rules/require-read-transaction-for-paginated-read.ts';
import { requireRelativeImportExtensionRule } from './rules/require-relative-import-extension.ts';
import { requireRouteAuthMiddlewareRule } from './rules/require-route-auth-middleware.ts';
import { requireStateCheckAfterIdempotentWriteInE2eRule } from './rules/require-state-check-after-idempotent-write-in-e2e.ts';
import { requireTransactionForMultiWriteRule } from './rules/require-transaction-for-multi-write.ts';
import { staticApiRouteRule } from './rules/static-api-route.ts';
import { staticQaTestTitleRule } from './rules/static-qa-test-title.ts';
import { staticWebApiCallRule } from './rules/static-web-api-call.ts';
import { staticRouteMetadataRule } from './rules/static-route-metadata.ts';
import { staticSeedScenariosRule } from './rules/static-seed-scenarios.ts';
import { staticTestIdRule } from './rules/static-testid.ts';
import { typesInTypeFilesRule } from './rules/types-in-type-files.ts';
import { webDirectoryStructureRule } from './rules/web-directory-structure.ts';
import { webApiFunctionShapeRule } from './rules/web-api-function-shape.ts';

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
  'no-js-import-extension': noJsImportExtensionRule,
  'require-keel-context': requireKeelContextRule,
  'no-zod-trim-after-check': noZodTrimAfterCheckRule,
  'no-unescaped-like-pattern': noUnescapedLikePatternRule,
  'no-non-strict-zod-object': noNonStrictZodObjectRule,
  'no-promise-in-usecase': noPromiseInUsecaseRule,
  'require-keel-base-columns': requireKeelBaseColumnsRule,
  'no-optional-openapi-body': noOptionalOpenapiBodyRule,
  'require-route-auth-middleware': requireRouteAuthMiddlewareRule,
  'no-late-wildcard-middleware': noLateWildcardMiddlewareRule,
  'no-ambiguous-http-error-assertion': noAmbiguousHttpErrorAssertionRule,
  'static-seed-scenarios': staticSeedScenariosRule,
  'no-unparameterized-sql': noUnparameterizedSqlRule,
  'no-handwritten-ddl-in-tests': noHandwrittenDdlInTestsRule,
  'require-idempotency-key': requireIdempotencyKeyRule,
  'require-transaction-for-multi-write': requireTransactionForMultiWriteRule,
  'no-cloned-tx-context': noClonedTxContextRule,
  'no-transaction-outside-usecase': noTransactionOutsideUsecaseRule,
  'require-idempotency-unique-index': requireIdempotencyUniqueIndexRule,
  'require-keel-database-client-in-repository': requireKeelDatabaseClientInRepositoryRule,
  'no-duplicate-keel-database': noDuplicateKeelDatabaseRule,
  'require-read-transaction-for-paginated-read': requireReadTransactionForPaginatedReadRule,
  'no-parallel-queries-in-transaction': noParallelQueriesInTransactionRule,
  'require-idempotency-store-in-app': requireIdempotencyStoreInAppRule,
  'no-real-time-wait-in-tests': noRealTimeWaitInTestsRule,
  'no-blind-async-wait-in-tests': noBlindAsyncWaitInTestsRule,
  'require-idempotency-header-in-mutating-fetch': requireIdempotencyHeaderInMutatingFetchRule,
  'require-idempotency-key-in-app-mutation': requireIdempotencyKeyInAppMutationRule,
  'no-reexport-guarded-api': noReexportGuardedApiRule,
  'require-relative-import-extension': requireRelativeImportExtensionRule,
  'no-same-type-positional-params': noSameTypePositionalParamsRule,
  'no-repeated-empty-count-in-e2e': noRepeatedEmptyCountInE2eRule,
  'no-implicit-partial-search-in-e2e': noImplicitPartialSearchInE2eRule,
  'require-count-before-read-all-in-e2e': requireCountBeforeReadAllInE2eRule,
  'require-query-key-factory': requireQueryKeyFactoryRule,
  'static-qa-test-title': staticQaTestTitleRule,
  'require-qa-reset-in-qa-spec': requireQaResetInQaSpecRule,
  'no-inconsistent-idempotency-key-in-e2e': noInconsistentIdempotencyKeyInE2eRule,
  'require-state-check-after-idempotent-write-in-e2e':
    requireStateCheckAfterIdempotentWriteInE2eRule,
  'no-raw-route-registration': noRawRouteRegistrationRule,
  'no-stateful-regexp-test': noStatefulRegexpTestRule,
  'no-dynamic-env-lookup': noDynamicEnvLookupRule,
  'no-wide-record-lookup': noWideRecordLookupRule,
  'no-raw-web-request': noRawWebRequestRule,
  'static-web-api-call': staticWebApiCallRule,
  'web-api-function-shape': webApiFunctionShapeRule,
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
  '@keel/no-js-import-extension': 'error',
  '@keel/require-keel-context': 'error',
  '@keel/no-zod-trim-after-check': 'error',
  '@keel/no-unescaped-like-pattern': 'error',
  '@keel/require-keel-base-columns': 'error',
  '@keel/no-optional-openapi-body': 'error',
  '@keel/require-route-auth-middleware': 'error',
  '@keel/no-late-wildcard-middleware': 'error',
  '@keel/static-seed-scenarios': 'error',
  '@keel/no-unparameterized-sql': 'error',
  '@keel/no-handwritten-ddl-in-tests': 'error',
  '@keel/require-idempotency-key': 'error',
  '@keel/require-transaction-for-multi-write': 'error',
  '@keel/no-cloned-tx-context': 'error',
  '@keel/no-transaction-outside-usecase': 'error',
  '@keel/require-idempotency-unique-index': 'error',
  '@keel/require-keel-database-client-in-repository': 'error',
  '@keel/no-duplicate-keel-database': 'error',
  '@keel/require-read-transaction-for-paginated-read': 'error',
  '@keel/no-parallel-queries-in-transaction': 'error',
  '@keel/require-idempotency-header-in-mutating-fetch': 'error',
  '@keel/require-idempotency-key-in-app-mutation': 'error',
  '@keel/no-reexport-guarded-api': 'error',
  '@keel/require-relative-import-extension': 'error',
  '@keel/static-qa-test-title': 'error',
  '@keel/require-qa-reset-in-qa-spec': 'error',
  '@keel/no-raw-web-request': 'error',
  '@keel/static-web-api-call': 'error',
  '@keel/web-api-function-shape': 'error',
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
  '@keel/no-non-strict-zod-object': 'error',
  '@keel/no-promise-in-usecase': 'error',
  '@keel/no-ambiguous-http-error-assertion': 'error',
  '@keel/require-idempotency-store-in-app': 'error',
  '@keel/no-real-time-wait-in-tests': 'error',
  '@keel/no-blind-async-wait-in-tests': 'error',
  '@keel/no-same-type-positional-params': 'error',
  '@keel/no-repeated-empty-count-in-e2e': 'error',
  '@keel/no-implicit-partial-search-in-e2e': 'error',
  '@keel/require-count-before-read-all-in-e2e': 'error',
  '@keel/require-query-key-factory': 'error',
  '@keel/no-inconsistent-idempotency-key-in-e2e': 'error',
  '@keel/require-state-check-after-idempotent-write-in-e2e': 'error',
  '@keel/no-raw-route-registration': 'error',
  '@keel/no-stateful-regexp-test': 'error',
  '@keel/no-dynamic-env-lookup': 'error',
  '@keel/no-wide-record-lookup': 'error',
} satisfies TSESLint.FlatConfig.Rules;

export const TS_SOURCE_EXTENSIONS = ['ts', 'tsx', 'mts', 'cts'] as const;

export const JS_SOURCE_EXTENSIONS = ['js', 'jsx', 'mjs', 'cjs'] as const;

export const SOURCE_EXTENSIONS = [...TS_SOURCE_EXTENSIONS, ...JS_SOURCE_EXTENSIONS] as const;

export const JSX_EXTENSIONS = ['tsx', 'jsx'] as const;

export const TS_EXTENSION_GLOB = `{${TS_SOURCE_EXTENSIONS.join(',')}}`;

export const JSX_EXTENSION_GLOB = `{${JSX_EXTENSIONS.join(',')}}`;

export const SOURCE_EXTENSION_GLOB = `{${SOURCE_EXTENSIONS.join(',')}}`;

const defaultFiles: readonly string[] = [`**/*.${SOURCE_EXTENSION_GLOB}`];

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
