import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import extractDepcruiseConfig from 'dependency-cruiser/config-utl/extract-depcruise-config';
import { ESLint, type Linter } from 'eslint';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { newKeelEslintConfig, presetRestrictionGroups } from '../presets/eslint.config.mjs';
import type { RestrictionGroup } from '../presets/eslint-base.mjs';

const testDir = dirname(fileURLToPath(import.meta.url));
const eslintPresetPath = resolve(testDir, '../presets/eslint.config.mjs');
const depcruisePresetPath = resolve(testDir, '../presets/dependency-cruiser.cjs');

type GroupDecision = 'apply' | { readonly omit: string };

type LocationSpec = {
  readonly key: string;
  readonly samplePath: string;
  readonly isTestSample: boolean;
  readonly decisions: Readonly<Record<string, GroupDecision>>;
};

const ComputedConfigSchema = z.object({
  rules: z.record(z.string(), z.tuple([z.number()]).rest(z.unknown())),
});
type ComputedRules = z.infer<typeof ComputedConfigSchema>['rules'];

const ImportOptionsSchema = z.object({
  paths: z.array(z.unknown()),
  patterns: z.array(z.unknown()),
});

const collectActiveEntries = (rules: ComputedRules, ruleId: string): readonly unknown[] => {
  const [severity, ...options] = rules[ruleId] ?? [0];
  return severity === 2 ? options : [];
};

const collectImportEntries = (rules: ComputedRules): readonly unknown[] =>
  collectActiveEntries(rules, 'no-restricted-imports').flatMap((options) => {
    const { paths, patterns } = ImportOptionsSchema.parse(options);
    return [...paths, ...patterns];
  });

const newRuleOptions = (entry: Linter.RuleEntry | undefined): readonly unknown[] =>
  Array.isArray(entry) ? entry.slice(1) : [];

const collectGroupPresence = (
  group: RestrictionGroup,
  rules: ComputedRules,
): readonly boolean[] => {
  const contributions: readonly (readonly [readonly unknown[], readonly unknown[]])[] = [
    [group.syntax ?? [], collectActiveEntries(rules, 'no-restricted-syntax')],
    [group.properties ?? [], collectActiveEntries(rules, 'no-restricted-properties')],
    [group.globals ?? [], collectActiveEntries(rules, 'no-restricted-globals')],
    [[...(group.importPaths ?? []), ...(group.importPatterns ?? [])], collectImportEntries(rules)],
  ];
  return [
    ...contributions.flatMap(([expected, active]) =>
      expected.map((entry) =>
        active.some((candidate) => JSON.stringify(candidate) === JSON.stringify(entry)),
      ),
    ),
    ...Object.entries(group.rules ?? {}).map(([ruleId, entry]) => {
      const [severity, ...options] = rules[ruleId] ?? [0];
      return (
        severity === 2 &&
        newRuleOptions(entry).every(
          (option, index) => JSON.stringify(options[index]) === JSON.stringify(option),
        )
      );
    }),
  ];
};

const extractStringProperty = (
  obj: ts.ObjectLiteralExpression,
  propName: string,
): string | undefined => {
  for (const prop of obj.properties) {
    if (
      ts.isPropertyAssignment(prop) &&
      ts.isIdentifier(prop.name) &&
      prop.name.text === propName &&
      ts.isStringLiteral(prop.initializer)
    ) {
      return prop.initializer.text;
    }
  }
  return undefined;
};

const discoverGroupNamesFromSource = (sourceText: string): readonly string[] => {
  const sourceFile = ts.createSourceFile('eslint.config.mjs', sourceText, ts.ScriptTarget.Latest);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isObjectLiteralExpression(node)) {
      const name = extractStringProperty(node, 'name');
      const scope = extractStringProperty(node, 'scope');
      if (name !== undefined && (scope === 'all' || scope === 'non-test' || scope === 'type')) {
        found.push(name);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
};

const findPropertyAssignment = (
  obj: ts.ObjectLiteralExpression,
  propName: string,
): ts.PropertyAssignment | undefined => {
  for (const prop of obj.properties) {
    if (
      ts.isPropertyAssignment(prop) &&
      ts.isIdentifier(prop.name) &&
      prop.name.text === propName
    ) {
      return prop;
    }
  }
  return undefined;
};

const discoverLocationKeysFromSource = (sourceText: string): readonly string[] => {
  const sourceFile = ts.createSourceFile('eslint.config.mjs', sourceText, ts.ScriptTarget.Latest);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === 'newKeelEslintConfig' &&
      node.initializer !== undefined
    ) {
      const visitConfigBody = (inner: ts.Node): void => {
        if (
          ts.isCallExpression(inner) &&
          ts.isIdentifier(inner.expression) &&
          (inner.expression.text === 'newRestrictionConfigs' ||
            inner.expression.text === 'newAppConfigs') &&
          inner.arguments.length >= 1 &&
          inner.arguments[0] !== undefined &&
          ts.isObjectLiteralExpression(inner.arguments[0])
        ) {
          const argObj = inner.arguments[0];
          const filesProp = findPropertyAssignment(argObj, 'files');
          const ignoresProp = findPropertyAssignment(argObj, 'ignores');
          if (filesProp !== undefined) {
            const filesText = filesProp.initializer.getText(sourceFile).replace(/\s+/g, ' ');
            const ignoresText =
              ignoresProp === undefined
                ? undefined
                : ignoresProp.initializer.getText(sourceFile).replace(/\s+/g, ' ');
            found.push(ignoresText === undefined ? filesText : `${filesText}!${ignoresText}`);
          }
        }
        ts.forEachChild(inner, visitConfigBody);
      };
      visitConfigBody(node.initializer);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
};

const LOCATION_HELPERS = ['newRestrictionConfigs', 'newAppConfigs'];

const listUntrackedBlocks = (sourceText: string): readonly string[] => {
  const sourceFile = ts.createSourceFile('eslint.config.mjs', sourceText, ts.ScriptTarget.Latest);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'defineConfig'
    ) {
      for (const arg of node.arguments) {
        const text = arg.getText(sourceFile).replace(/\s+/g, ' ');
        const isTracked =
          ts.isCallExpression(arg) &&
          ts.isIdentifier(arg.expression) &&
          LOCATION_HELPERS.includes(arg.expression.text) &&
          arg.arguments[0] !== undefined &&
          ts.isObjectLiteralExpression(arg.arguments[0]) &&
          findPropertyAssignment(arg.arguments[0], 'files') !== undefined;
        const isPlain = ts.isObjectLiteralExpression(arg) && !text.includes('no-restricted-');
        if (!isTracked && !isPlain && text !== 'crossCuttingConfigs') {
          found.push(text);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
};

const ALL_GROUP_NAMES = [
  'e2e',
  'playwright-import',
  'e2e-spec',
  'e2e-qa-spec',
  'app',
  'no-runtime-testing-import',
  'no-runtime-qa-import',
  'no-runtime-qa-protocol-import',
  'no-runtime-archive-import',
  'package-no-raw-hono-app',
  'package-allowed-imports',
  'app-no-raw-hono-app',
  'api-no-raw-hono-app',
  'app-immutable-data',
  'app-immutable-entries',
  'app-no-dynamic-method-call',
  'api',
  'api-raw-db-driver',
  'api-table-definition',
  'api-route-definition',
  'api-report-internal-error',
  'web',
  'web-fetch',
  'app-qa-literal',
  'web-test-id',
  'web-api-error',
  'web-no-query-cache',
  'api-db-client-dynamic-import',
  'app-no-js-source',
  'app-no-bind-call-apply',
  'app-no-node-module',
  'app-safe-import-meta-url',
] as const;

type GroupName = (typeof ALL_GROUP_NAMES)[number];

const ROOT_LOCATION = '[`**/*.${sourceExtensions}`]';
const E2E_LOCATIONS = ['e2eFiles', 'e2eSpecFiles', 'e2eQaSpecFiles', 'e2eFixtureFiles'] as const;
const NON_APP_LOCATIONS = [ROOT_LOCATION, ...E2E_LOCATIONS] as const;
const PACKAGE_LOCATIONS = ['packageSourceFiles', 'packageSrcJsFiles'] as const;
const APP_OTHER_LOCATIONS = ['appFiles', 'appSourceFiles'] as const;
const API_LOCATIONS = [
  'apiSourceFiles',
  'apiDbClientFiles',
  'apiDbClientTypeFiles',
  'apiArchiveRepositoryFiles',
  'apiQaMainFiles',
  'apiQaFiles',
] as const;
const WEB_LOCATIONS = [
  'webFiles',
  'webSourceFiles',
  'webSourceFiles!webSourceTestFiles',
  'webQaAuthFiles!webSourceTestFiles',
] as const;

const defaultOmissions: Readonly<
  Record<GroupName, { readonly omit: string; readonly locations: readonly string[] }>
> = {
  e2e: {
    omit: 'E2E テスト専用ルールのため e2e/ 以外には掛けない',
    locations: [
      ROOT_LOCATION,
      ...PACKAGE_LOCATIONS,
      ...APP_OTHER_LOCATIONS,
      ...API_LOCATIONS,
      ...WEB_LOCATIONS,
    ],
  },
  'playwright-import': {
    omit: 'Playwright 直接 import 禁止は e2e/（fixtures 除く）専用',
    locations: [
      ROOT_LOCATION,
      ...PACKAGE_LOCATIONS,
      ...APP_OTHER_LOCATIONS,
      ...API_LOCATIONS,
      ...WEB_LOCATIONS,
    ],
  },
  'e2e-spec': {
    omit: 'E2E spec 専用ルールのため e2e/**/*.spec.* 以外には掛けない',
    locations: [
      ROOT_LOCATION,
      'e2eFiles',
      'e2eFixtureFiles',
      ...PACKAGE_LOCATIONS,
      ...APP_OTHER_LOCATIONS,
      ...API_LOCATIONS,
      ...WEB_LOCATIONS,
    ],
  },
  'e2e-qa-spec': {
    omit: 'QA spec 専用ルールのため e2e/qa/**/*.qa.spec.* 以外には掛けない',
    locations: [
      ROOT_LOCATION,
      'e2eFiles',
      'e2eSpecFiles',
      'e2eFixtureFiles',
      ...PACKAGE_LOCATIONS,
      ...APP_OTHER_LOCATIONS,
      ...API_LOCATIONS,
      ...WEB_LOCATIONS,
    ],
  },
  app: {
    omit: 'アプリ共通ルールは apps/・packages/*/src 専用',
    locations: NON_APP_LOCATIONS,
  },
  'no-runtime-testing-import': {
    omit: '@keel/runtime/testing 禁止はアプリ・パッケージ本番ソース専用',
    locations: [...NON_APP_LOCATIONS, 'appFiles', 'webFiles'],
  },
  'no-runtime-qa-import': {
    omit: '@keel/runtime/qa 禁止は apps/api/src/__qa/** と apps/api/src/qa-main.ts 以外の非テストコード専用',
    locations: [],
  },
  'no-runtime-qa-protocol-import': {
    omit: '@keel/runtime/qa-protocol 禁止は QA 境界（__qa・qa-main.ts・web/src/shared/qa-auth*・e2e/**）以外の非テストコード専用',
    locations: [],
  },
  'no-runtime-archive-import': {
    omit: '@keel/runtime/archive 禁止は *-archive-repository.ts 以外の非テストコード専用',
    locations: ['apiArchiveRepositoryFiles'],
  },
  'package-no-raw-hono-app': {
    omit: 'packages/*/src 向けの Hono 直接生成禁止（apps では app/api 用グループが担当）',
    locations: [...NON_APP_LOCATIONS, ...APP_OTHER_LOCATIONS, ...API_LOCATIONS, ...WEB_LOCATIONS],
  },
  'package-allowed-imports': {
    omit: '共有パッケージ許可 import リストは packages/*/src 本番専用',
    locations: [...NON_APP_LOCATIONS, ...APP_OTHER_LOCATIONS, ...API_LOCATIONS, ...WEB_LOCATIONS],
  },
  'app-no-raw-hono-app': {
    omit: 'apps 向けの Hono 直接生成禁止（api は api-no-raw-hono-app、packages は package-no-raw-hono-app が担当）',
    locations: [...NON_APP_LOCATIONS, ...PACKAGE_LOCATIONS, ...API_LOCATIONS, ...WEB_LOCATIONS],
  },
  'api-no-raw-hono-app': {
    omit: 'apps/api/src 向けの Hono 直接生成禁止（api グループと重複しない構成）',
    locations: [
      ...NON_APP_LOCATIONS,
      ...PACKAGE_LOCATIONS,
      ...APP_OTHER_LOCATIONS,
      ...WEB_LOCATIONS,
    ],
  },
  'app-immutable-data': {
    omit: '項目 5 の書き換え禁止は apps/*/src と packages/*/src の本番ソース専用',
    locations: [...NON_APP_LOCATIONS, 'appFiles', 'webFiles', 'webSourceFiles'],
  },
  'app-immutable-entries': {
    omit: '項目 7 の書き換え入口禁止は apps/*/src と packages/*/src の本番ソース専用',
    locations: [...NON_APP_LOCATIONS, 'appFiles', 'webFiles', 'webSourceFiles'],
  },
  'app-no-dynamic-method-call': {
    omit: '動的キーでのメソッド呼び出し禁止は apps/*/src と packages/*/src の本番ソース専用',
    locations: [...NON_APP_LOCATIONS, 'appFiles', 'webFiles', 'webSourceFiles'],
  },
  api: {
    omit: 'apps/api/src 専用の Hono 制約（packages/*/src と apps/web は web グループがより強く包含）',
    locations: [...NON_APP_LOCATIONS, ...APP_OTHER_LOCATIONS, ...WEB_LOCATIONS],
  },
  'api-raw-db-driver': {
    omit: '生 DB ドライバ禁止は apps/api/src（db/client と __qa 除く）と packages/*/src 専用',
    locations: [...NON_APP_LOCATIONS, ...APP_OTHER_LOCATIONS, ...WEB_LOCATIONS],
  },
  'api-table-definition': {
    omit: 'テーブル定義の制約は apps/api/src の本番ソース（__qa 除く）専用（packages/*/src は package-allowed-imports が drizzle-orm 自体を禁止）',
    locations: [
      ...NON_APP_LOCATIONS,
      ...PACKAGE_LOCATIONS,
      ...APP_OTHER_LOCATIONS,
      ...WEB_LOCATIONS,
    ],
  },
  'api-route-definition': {
    omit: 'createRoute 等旧ルート構築 API の禁止は apps/api/src の本番ソース専用（apps/web・packages/*/src は @hono/* 自体を禁止）',
    locations: [
      ...NON_APP_LOCATIONS,
      ...PACKAGE_LOCATIONS,
      ...APP_OTHER_LOCATIONS,
      ...WEB_LOCATIONS,
    ],
  },
  'api-report-internal-error': {
    omit: '空 reportInternalError 禁止は apps/api/src と packages/*/src 専用',
    locations: [...NON_APP_LOCATIONS, ...APP_OTHER_LOCATIONS, ...WEB_LOCATIONS],
  },
  web: {
    omit: 'ブラウザ制約は apps/web と packages/*/src（api/web 共通利用）専用',
    locations: [...NON_APP_LOCATIONS, ...APP_OTHER_LOCATIONS, ...API_LOCATIONS],
  },
  'web-fetch': {
    omit: '直接 fetch/XHR 禁止は apps/web と packages/*/src 専用',
    locations: [...NON_APP_LOCATIONS, ...APP_OTHER_LOCATIONS, ...API_LOCATIONS],
  },
  'app-qa-literal': {
    omit: 'QA 固定値禁止は apps/（QA 例外ファイル除く）と packages/*/src 専用',
    locations: NON_APP_LOCATIONS,
  },
  'web-test-id': {
    omit: 'data-testid / import.meta.glob 禁止は apps/web/src（非テスト）と packages/*/src 専用',
    locations: [...NON_APP_LOCATIONS, ...APP_OTHER_LOCATIONS, ...API_LOCATIONS, 'webFiles'],
  },
  'web-api-error': {
    omit: 'ApiError 手組み禁止は apps/web/src（非テスト）と packages/*/src 専用',
    locations: [...NON_APP_LOCATIONS, ...APP_OTHER_LOCATIONS, ...API_LOCATIONS, 'webFiles'],
  },
  'web-no-query-cache': {
    omit: 'QueryCache/MutationCache 禁止は apps/web/src と packages/*/src 専用',
    locations: [...NON_APP_LOCATIONS, ...APP_OTHER_LOCATIONS, ...API_LOCATIONS, 'webFiles'],
  },
  'api-db-client-dynamic-import': {
    omit: 'pglite 動的 import 許可代替は apps/api/src/adapter/infrastructure/db/client.ts 専用',
    locations: [
      ...NON_APP_LOCATIONS,
      ...PACKAGE_LOCATIONS,
      ...APP_OTHER_LOCATIONS,
      'apiSourceFiles',
      'apiDbClientTypeFiles',
      'apiArchiveRepositoryFiles',
      'apiQaMainFiles',
      'apiQaFiles',
      ...WEB_LOCATIONS,
    ],
  },
  'app-no-js-source': {
    omit: 'JS 拡張子禁止は apps/*/src と packages/*/src の .js/.jsx/.mjs/.cjs ファイル専用',
    locations: [
      ...NON_APP_LOCATIONS,
      'packageSourceFiles',
      ...APP_OTHER_LOCATIONS,
      ...API_LOCATIONS,
      ...WEB_LOCATIONS,
    ],
  },
  'app-no-bind-call-apply': {
    omit: '全ソースに適用されるため通常は除外しない',
    locations: [],
  },
  'app-no-node-module': {
    omit: '全ソースに適用されるため通常は除外しない',
    locations: [],
  },
  'app-safe-import-meta-url': {
    omit: '全ソースに適用されるため通常は除外しない',
    locations: [],
  },
};

const newDecisions = (
  key: string,
  applied: readonly GroupName[],
  customOmits: Readonly<Record<string, string>> = {},
): Readonly<Record<string, GroupDecision>> => {
  const customMap = new Map(Object.entries(customOmits));
  return Object.fromEntries(
    ALL_GROUP_NAMES.flatMap((name): readonly (readonly [string, GroupDecision])[] => {
      if (applied.includes(name)) {
        return [[name, 'apply']];
      }
      const customReason = customMap.get(name);
      if (customReason !== undefined) {
        return [[name, { omit: customReason }]];
      }
      const { omit, locations } = defaultOmissions[name];
      return locations.includes(key) ? [[name, { omit }]] : [];
    }),
  );
};

const APP_BASE_GROUPS = [
  'app-no-bind-call-apply',
  'app-no-node-module',
  'app-safe-import-meta-url',
  'app',
  'app-qa-literal',
] as const;
const PACKAGE_SOURCE_GROUPS = [
  ...APP_BASE_GROUPS,
  'no-runtime-testing-import',
  'no-runtime-qa-import',
  'no-runtime-archive-import',
  'no-runtime-qa-protocol-import',
  'package-no-raw-hono-app',
  'package-allowed-imports',
  'app-immutable-data',
  'app-immutable-entries',
  'app-no-dynamic-method-call',
  'api-raw-db-driver',
  'api-report-internal-error',
  'web',
  'web-fetch',
  'web-test-id',
  'web-api-error',
  'web-no-query-cache',
] as const;

const LOCATION_MATRIX: readonly LocationSpec[] = [
  {
    key: '[`**/*.${sourceExtensions}`]',
    samplePath: 'scripts/helper.ts',
    isTestSample: false,
    decisions: newDecisions('[`**/*.${sourceExtensions}`]', [
      'app-no-bind-call-apply',
      'app-no-node-module',
      'app-safe-import-meta-url',
      'no-runtime-qa-import',
      'no-runtime-archive-import',
      'no-runtime-qa-protocol-import',
    ]),
  },
  {
    key: 'e2eFiles',
    samplePath: 'e2e/x.ts',
    isTestSample: false,
    decisions: newDecisions(
      'e2eFiles',
      [
        'app-no-bind-call-apply',
        'app-no-node-module',
        'app-safe-import-meta-url',
        'no-runtime-qa-import',
        'no-runtime-archive-import',
        'e2e',
        'playwright-import',
      ],
      {
        'no-runtime-qa-protocol-import': 'e2e/** は QA 境界のため @keel/runtime/qa-protocol を許可',
      },
    ),
  },
  {
    key: 'e2eSpecFiles',
    samplePath: 'e2e/x.spec.ts',
    isTestSample: true,
    decisions: newDecisions(
      'e2eSpecFiles',
      [
        'app-no-bind-call-apply',
        'app-no-node-module',
        'app-safe-import-meta-url',
        'no-runtime-qa-import',
        'no-runtime-archive-import',
        'e2e',
        'playwright-import',
        'e2e-spec',
      ],
      {
        'no-runtime-qa-protocol-import': 'e2e/** は QA 境界のため @keel/runtime/qa-protocol を許可',
      },
    ),
  },
  {
    key: 'e2eQaSpecFiles',
    samplePath: 'e2e/qa/x.qa.spec.ts',
    isTestSample: true,
    decisions: newDecisions(
      'e2eQaSpecFiles',
      [
        'app-no-bind-call-apply',
        'app-no-node-module',
        'app-safe-import-meta-url',
        'no-runtime-qa-import',
        'no-runtime-archive-import',
        'e2e',
        'playwright-import',
        'e2e-spec',
        'e2e-qa-spec',
      ],
      {
        'no-runtime-qa-protocol-import': 'e2e/** は QA 境界のため @keel/runtime/qa-protocol を許可',
      },
    ),
  },
  {
    key: 'e2eFixtureFiles',
    samplePath: 'e2e/fixtures.ts',
    isTestSample: false,
    decisions: newDecisions(
      'e2eFixtureFiles',
      [
        'app-no-bind-call-apply',
        'app-no-node-module',
        'app-safe-import-meta-url',
        'no-runtime-qa-import',
        'no-runtime-archive-import',
        'e2e',
      ],
      {
        'playwright-import': 'e2e/fixtures.ts は @playwright/test を包んで公開する唯一の正規入口',
        'no-runtime-qa-protocol-import': 'e2e/** は QA 境界のため @keel/runtime/qa-protocol を許可',
      },
    ),
  },
  {
    key: 'packageSourceFiles',
    samplePath: 'packages/shared/src/x.ts',
    isTestSample: false,
    decisions: newDecisions('packageSourceFiles', PACKAGE_SOURCE_GROUPS, {
      api: 'web グループと package-allowed-imports が hono / @hono/* を型専用含めて包含するため不要',
    }),
  },
  {
    key: 'packageSrcJsFiles',
    samplePath: 'packages/shared/src/x.mjs',
    isTestSample: false,
    decisions: newDecisions('packageSrcJsFiles', [...PACKAGE_SOURCE_GROUPS, 'app-no-js-source'], {
      api: 'web グループと package-allowed-imports が hono / @hono/* を型専用含めて包含するため不要',
    }),
  },
  {
    key: 'appFiles',
    samplePath: 'apps/worker/x.ts',
    isTestSample: false,
    decisions: newDecisions('appFiles', [
      ...APP_BASE_GROUPS,
      'no-runtime-qa-import',
      'no-runtime-archive-import',
      'no-runtime-qa-protocol-import',
      'app-no-raw-hono-app',
    ]),
  },
  {
    key: 'appSourceFiles',
    samplePath: 'apps/worker/src/x.ts',
    isTestSample: false,
    decisions: newDecisions('appSourceFiles', [
      ...APP_BASE_GROUPS,
      'no-runtime-testing-import',
      'no-runtime-qa-import',
      'no-runtime-archive-import',
      'no-runtime-qa-protocol-import',
      'app-no-raw-hono-app',
      'app-immutable-data',
      'app-immutable-entries',
      'app-no-dynamic-method-call',
    ]),
  },
  {
    key: 'apiSourceFiles',
    samplePath: 'apps/api/src/x.ts',
    isTestSample: false,
    decisions: newDecisions('apiSourceFiles', [
      ...APP_BASE_GROUPS,
      'api',
      'api-no-raw-hono-app',
      'api-raw-db-driver',
      'api-table-definition',
      'api-route-definition',
      'api-report-internal-error',
      'no-runtime-testing-import',
      'no-runtime-qa-import',
      'no-runtime-archive-import',
      'no-runtime-qa-protocol-import',
      'app-immutable-data',
      'app-immutable-entries',
      'app-no-dynamic-method-call',
    ]),
  },
  {
    key: 'apiDbClientFiles',
    samplePath: 'apps/api/src/adapter/infrastructure/db/client.ts',
    isTestSample: false,
    decisions: newDecisions(
      'apiDbClientFiles',
      [
        ...APP_BASE_GROUPS,
        'api',
        'api-no-raw-hono-app',
        'api-table-definition',
        'api-route-definition',
        'api-report-internal-error',
        'api-db-client-dynamic-import',
        'no-runtime-testing-import',
        'no-runtime-qa-import',
        'no-runtime-archive-import',
        'no-runtime-qa-protocol-import',
        'app-immutable-data',
        'app-immutable-entries',
        'app-no-dynamic-method-call',
      ],
      {
        'api-raw-db-driver': 'DB クライアント接続ファイルは生 DB ドライバを扱う唯一の正規入口',
      },
    ),
  },
  {
    key: 'apiDbClientTypeFiles',
    samplePath: 'apps/api/src/adapter/infrastructure/db/client.type.ts',
    isTestSample: false,
    decisions: newDecisions(
      'apiDbClientTypeFiles',
      [
        ...APP_BASE_GROUPS,
        'api',
        'api-no-raw-hono-app',
        'api-table-definition',
        'api-route-definition',
        'api-report-internal-error',
        'no-runtime-testing-import',
        'no-runtime-qa-import',
        'no-runtime-archive-import',
        'no-runtime-qa-protocol-import',
        'app-immutable-data',
        'app-immutable-entries',
        'app-no-dynamic-method-call',
      ],
      {
        'api-raw-db-driver': 'db/client.type.ts は DB クライアントの型を公開する正規入口',
      },
    ),
  },
  {
    key: 'apiArchiveRepositoryFiles',
    samplePath: 'apps/api/src/adapter/infrastructure/db/repositories/x-archive-repository.ts',
    isTestSample: false,
    decisions: newDecisions('apiArchiveRepositoryFiles', [
      ...APP_BASE_GROUPS,
      'api',
      'api-no-raw-hono-app',
      'api-raw-db-driver',
      'api-table-definition',
      'api-route-definition',
      'api-report-internal-error',
      'no-runtime-testing-import',
      'no-runtime-qa-import',
      'no-runtime-qa-protocol-import',
      'app-immutable-data',
      'app-immutable-entries',
      'app-no-dynamic-method-call',
    ]),
  },
  {
    key: 'apiQaMainFiles',
    samplePath: 'apps/api/src/qa-main.ts',
    isTestSample: false,
    decisions: newDecisions(
      'apiQaMainFiles',
      [
        'app-no-bind-call-apply',
        'app-no-node-module',
        'app-safe-import-meta-url',
        'app',
        'api',
        'api-no-raw-hono-app',
        'api-raw-db-driver',
        'api-table-definition',
        'api-route-definition',
        'api-report-internal-error',
        'no-runtime-testing-import',
        'no-runtime-archive-import',
        'app-immutable-data',
        'app-immutable-entries',
        'app-no-dynamic-method-call',
      ],
      {
        'app-qa-literal': 'apps/api/src/qa-main.ts は QA 起動口のため QA リテラルを許可',
        'no-runtime-qa-import': 'apps/api/src/qa-main.ts は @keel/runtime/qa の正規起動口',
        'no-runtime-qa-protocol-import':
          'apps/api/src/qa-main.ts は QA 起動口のため @keel/runtime/qa-protocol を許可',
      },
    ),
  },
  {
    key: 'apiQaFiles',
    samplePath: 'apps/api/src/__qa/x.ts',
    isTestSample: false,
    decisions: newDecisions(
      'apiQaFiles',
      [
        'app-no-bind-call-apply',
        'app-no-node-module',
        'app-safe-import-meta-url',
        'app',
        'api',
        'api-no-raw-hono-app',
        'api-route-definition',
        'api-report-internal-error',
        'no-runtime-testing-import',
        'no-runtime-archive-import',
        'app-immutable-data',
        'app-immutable-entries',
        'app-no-dynamic-method-call',
      ],
      {
        'app-qa-literal': 'apps/api/src/__qa/ は QA 境界実装のため QA リテラルを許可',
        'api-raw-db-driver': 'apps/api/src/__qa/ は QA DB 初期化の正規入口',
        'api-table-definition': 'apps/api/src/__qa/ は QA 用の土台で、業務テーブルを定義しない',
        'no-runtime-qa-import': 'apps/api/src/__qa/ は @keel/runtime/qa の正規利用元',
        'no-runtime-qa-protocol-import':
          'apps/api/src/__qa/ は QA 境界実装のため @keel/runtime/qa-protocol を許可',
      },
    ),
  },
  {
    key: 'webFiles',
    samplePath: 'apps/web/x.ts',
    isTestSample: false,
    decisions: newDecisions('webFiles', [
      ...APP_BASE_GROUPS,
      'web',
      'web-fetch',
      'no-runtime-qa-import',
      'no-runtime-archive-import',
      'no-runtime-qa-protocol-import',
    ]),
  },
  {
    key: 'webSourceFiles',
    samplePath: 'apps/web/src/x.test.tsx',
    isTestSample: true,
    decisions: newDecisions(
      'webSourceFiles',
      [
        ...APP_BASE_GROUPS,
        'web',
        'web-fetch',
        'web-no-query-cache',
        'no-runtime-testing-import',
        'no-runtime-qa-import',
        'no-runtime-archive-import',
        'no-runtime-qa-protocol-import',
      ],
      {
        'web-test-id': 'apps/web/src のテストファイルは動的 data-testid を用いるテスト記述を許可',
        'web-api-error': 'apps/web/src のテストファイルはエラー結果フィクスチャの組み立てを許可',
      },
    ),
  },
  {
    key: 'webSourceFiles!webSourceTestFiles',
    samplePath: 'apps/web/src/x.tsx',
    isTestSample: false,
    decisions: newDecisions('webSourceFiles!webSourceTestFiles', [
      ...APP_BASE_GROUPS,
      'web',
      'web-fetch',
      'web-test-id',
      'web-api-error',
      'web-no-query-cache',
      'no-runtime-testing-import',
      'no-runtime-qa-import',
      'no-runtime-archive-import',
      'no-runtime-qa-protocol-import',
      'app-immutable-data',
      'app-immutable-entries',
      'app-no-dynamic-method-call',
    ]),
  },
  {
    key: 'webQaAuthFiles!webSourceTestFiles',
    samplePath: 'apps/web/src/shared/qa-auth.ts',
    isTestSample: false,
    decisions: newDecisions(
      'webQaAuthFiles!webSourceTestFiles',
      [
        'app-no-bind-call-apply',
        'app-no-node-module',
        'app-safe-import-meta-url',
        'app',
        'web',
        'web-fetch',
        'web-test-id',
        'web-api-error',
        'web-no-query-cache',
        'no-runtime-testing-import',
        'no-runtime-qa-import',
        'no-runtime-archive-import',
        'app-immutable-data',
        'app-immutable-entries',
        'app-no-dynamic-method-call',
      ],
      {
        'app-qa-literal': 'apps/web/src/shared/qa-auth* は QA 認証アダプタのため QA リテラルを許可',
        'no-runtime-qa-protocol-import':
          'apps/web/src/shared/qa-auth* は QA 認証アダプタのため @keel/runtime/qa-protocol を許可',
      },
    ),
  },
];

type DepcruiseZone =
  'all' | 'apps/*' | 'apps/api/src' | 'apps/web/src' | 'e2e' | 'packages/*' | 'packages/shared';

const DEPCRUISE_RULE_ZONES: Readonly<Record<string, DepcruiseZone>> = {
  'no-circular': 'all',
  'api-domain-no-outer-layers': 'apps/api/src',
  'api-core-no-framework-or-orm': 'apps/api/src',
  'api-usecase-interfaces-only-domain': 'apps/api/src',
  'api-usecase-interactors-only-domain-and-interfaces': 'apps/api/src',
  'api-usecase-interactor-tests-only-own-subject': 'apps/api/src',
  'api-usecase-services-no-adapter-or-interactors': 'apps/api/src',
  'api-usecase-repositories-no-adapter-or-upper': 'apps/api/src',
  'api-presentation-no-infrastructure-or-di': 'apps/api/src',
  'api-infrastructure-no-presentation-di-or-interactors': 'apps/api/src',
  'api-di-no-presentation-or-qa': 'apps/api/src',
  'api-main-no-qa-imports': 'apps/api/src',
  'no-runtime-qa-outside-api-qa': 'all',
  'no-runtime-archive-outside-archive-repositories': 'all',
  'api-archive-repositories-only-from-di': 'apps/api/src',
  'api-repository-tests-no-fake-database': 'apps/api/src',
  'api-qa-top-level-only': 'apps/api/src',
  'api-runtime-no-dev-deps': 'apps/api/src',
  'api-runtime-no-static-pglite-driver': 'apps/api/src',
  'api-no-direct-hono-import': 'apps/api/src',
  'api-no-raw-db-driver-import': 'apps/api/src',
  'web-no-cross-feature-imports': 'apps/web/src',
  'web-features-no-routes': 'apps/web/src',
  'web-shared-no-features-or-routes': 'apps/web/src',
  'web-no-node-builtins': 'apps/web/src',
  'web-no-server-runtime-or-packages': 'apps/web/src',
  'shared-must-not-import-apps': 'packages/shared',
  'no-cross-app-imports': 'apps/*',
  'no-production-to-test-imports': 'all',
  'packages-only-shared-from': 'packages/*',
  'packages-only-shared-orphan': 'packages/*',
  'packages-only-shared-to': 'packages/*',
  'packages-must-not-import-apps': 'packages/*',
  'e2e-must-not-import-apps': 'e2e',
  'shared-no-node-builtins': 'packages/shared',
  'shared-no-server-runtime-or-packages': 'packages/shared',
  'shared-runtime-no-qa-protocol': 'packages/shared',
  'shared-runtime-no-dev-deps': 'packages/shared',
  'src-imports-only-allowed-places': 'all',
  'src-imports-must-resolve': 'all',
  'e2e-imports-only-allowed-places': 'e2e',
  'e2e-imports-must-resolve': 'e2e',
  'no-unchecked-file-name-imports': 'all',
  'web-packages-allowlist': 'apps/web/src',
  'web-packages-allowlist-unresolved': 'apps/web/src',
  'web-packages-allowlist-test-only': 'apps/web/src',
  'api-packages-allowlist': 'apps/api/src',
  'api-packages-allowlist-unresolved': 'apps/api/src',
  'api-packages-allowlist-test-only': 'apps/api/src',
  'shared-packages-allowlist': 'packages/*',
  'shared-packages-allowlist-unresolved': 'packages/*',
  'shared-packages-allowlist-test-only': 'packages/*',
  'e2e-packages-allowlist': 'e2e',
  'e2e-packages-allowlist-unresolved': 'e2e',
  'config-packages-allowlist': 'apps/*',
  'config-packages-allowlist-unresolved': 'apps/*',
};

const validateMatrixCompleteness = ({
  discoveredGroups,
  exportedGroups,
  discoveredLocations,
  matrix,
}: {
  readonly discoveredGroups: readonly string[];
  readonly exportedGroups: readonly string[];
  readonly discoveredLocations: readonly string[];
  readonly matrix: readonly LocationSpec[];
}): readonly string[] => {
  const issues: string[] = [];
  const discoveredGroupSet = new Set(discoveredGroups);
  const exportedGroupSet = new Set(exportedGroups);
  const matrixLocationKeys = matrix.map(({ key }) => key);
  const matrixLocationSet = new Set(matrixLocationKeys);

  for (const name of discoveredGroups) {
    if (!exportedGroupSet.has(name)) {
      issues.push(`未公開グループ: ${name}`);
    }
  }
  for (const name of exportedGroups) {
    if (!discoveredGroupSet.has(name)) {
      issues.push(`AST 未検出の公開グループ: ${name}`);
    }
  }
  for (const key of discoveredLocations) {
    if (!matrixLocationSet.has(key)) {
      issues.push(`網羅表に未登録の置き場所: ${key}`);
    }
  }
  for (const key of matrixLocationKeys) {
    if (!discoveredLocations.includes(key)) {
      issues.push(`preset に存在しない置き場所: ${key}`);
    }
  }
  for (const location of matrix) {
    for (const groupName of discoveredGroups) {
      const decision = location.decisions[groupName];
      if (decision === undefined) {
        issues.push(`未決定セル: (${location.key}, ${groupName})`);
      } else if (decision !== 'apply' && decision.omit.trim() === '') {
        issues.push(`省略理由が空: (${location.key}, ${groupName})`);
      }
    }
  }
  return issues;
};

describe('項目 d: 置き場所 × group 網羅表テスト', () => {
  const presetSource = readFileSync(eslintPresetPath, 'utf8');
  const discoveredGroups = discoverGroupNamesFromSource(presetSource);
  const discoveredLocations = discoverLocationKeysFromSource(presetSource);
  const exportedGroupNames = presetRestrictionGroups.map(({ name }) => name);
  const groupByName = new Map(presetRestrictionGroups.map((group) => [group.name, group]));

  it('eslint.config.mjs の全 group と全置き場所が網羅表と 1 対 1 で一致し、省略理由が空でない', () => {
    expect(new Set(discoveredGroups).size).toBe(discoveredGroups.length);
    expect(new Set(discoveredLocations).size).toBe(discoveredLocations.length);
    expect(listUntrackedBlocks(presetSource)).toEqual([]);
    const discoveredLocationSet = new Set(discoveredLocations);
    const unknownDefaultOmissionLocations = Object.entries(defaultOmissions).flatMap(
      ([groupName, { locations }]) =>
        locations
          .filter((location) => !discoveredLocationSet.has(location))
          .map((location) => `未存在の省略置き場所: (${location}, ${groupName})`),
    );
    expect(unknownDefaultOmissionLocations).toEqual([]);
    expect(
      validateMatrixCompleteness({
        discoveredGroups,
        exportedGroups: exportedGroupNames,
        discoveredLocations,
        matrix: LOCATION_MATRIX,
      }),
    ).toEqual([]);
  });

  it.each(LOCATION_MATRIX)(
    '置き場所 $key（$samplePath）で網羅表どおりの group が有効になっている',
    async ({ samplePath, isTestSample, decisions }) => {
      const eslint = new ESLint({
        cwd: '/repo',
        overrideConfigFile: true,
        overrideConfig: newKeelEslintConfig(),
      });
      const { rules } = ComputedConfigSchema.parse(
        await eslint.calculateConfigForFile(`/repo/${samplePath}`),
      );
      const activeApplied = Object.entries(decisions).flatMap(([groupName, decision]) => {
        if (decision !== 'apply') {
          return [];
        }
        const group = groupByName.get(groupName);
        if (group === undefined) {
          return [`missing-group:${groupName}`];
        }
        const activeOnSample =
          group.scope === 'all' || (!isTestSample && group.scope === 'non-test');
        const presence = collectGroupPresence(group, rules);
        if (presence.length === 0) {
          return [`empty-group:${groupName}`];
        }
        const allPresent = presence.every(Boolean);
        return allPresent === activeOnSample
          ? []
          : [`${groupName}:expected=${String(activeOnSample)}`];
      });
      expect(activeApplied).toEqual([]);

      const unexpectedOmitted = Object.entries(decisions).flatMap(([groupName, decision]) => {
        if (decision === 'apply') {
          return [];
        }
        const group = groupByName.get(groupName);
        if (group === undefined) {
          return [];
        }
        const presence = collectGroupPresence(group, rules);
        return presence.length > 0 && presence.every(Boolean) ? [groupName] : [];
      });
      expect(unexpectedOmitted).toEqual([]);
    },
  );

  it('dependency-cruiser.cjs の全ルールが置き場所区分表に 1 対 1 で登録され、全境界区分を覆っている', async () => {
    const config = await extractDepcruiseConfig(depcruisePresetPath);
    const ruleNames = (config.forbidden ?? []).map((rule) => rule.name);
    expect(Object.keys(DEPCRUISE_RULE_ZONES).sort()).toEqual([...ruleNames].sort());

    const zones = new Set(Object.values(DEPCRUISE_RULE_ZONES));
    expect([...zones].sort()).toEqual([
      'all',
      'apps/*',
      'apps/api/src',
      'apps/web/src',
      'e2e',
      'packages/*',
      'packages/shared',
    ]);
  });

  it('検証ロジック自体が未登録 group・未登録置き場所・空の省略理由を必ず検出する', () => {
    const withNewGroup = `${presetSource}\nconst untrackedGroup = { name: 'untracked-new-group', scope: 'all', syntax: [] };\n`;
    const discoveredWithNewGroup = discoverGroupNamesFromSource(withNewGroup);
    expect(discoveredWithNewGroup).toContain('untracked-new-group');
    expect(
      validateMatrixCompleteness({
        discoveredGroups: discoveredWithNewGroup,
        exportedGroups: exportedGroupNames,
        discoveredLocations,
        matrix: LOCATION_MATRIX,
      }),
    ).toContain('未公開グループ: untracked-new-group');

    const withNewLocation = presetSource.replace(
      'newRestrictionConfigs({\n      files: packageSrcJsFiles,',
      'newRestrictionConfigs({\n      files: extraUnknownFiles,\n      groups: [],\n    }),\n    newRestrictionConfigs({\n      files: packageSrcJsFiles,',
    );
    const discoveredWithNewLocation = discoverLocationKeysFromSource(withNewLocation);
    expect(discoveredWithNewLocation).toContain('extraUnknownFiles');
    expect(
      validateMatrixCompleteness({
        discoveredGroups,
        exportedGroups: exportedGroupNames,
        discoveredLocations: discoveredWithNewLocation,
        matrix: LOCATION_MATRIX,
      }),
    ).toContain('網羅表に未登録の置き場所: extraUnknownFiles');

    const withEmptyOmit = LOCATION_MATRIX.map((loc, index) =>
      index === 0 ? { ...loc, decisions: { ...loc.decisions, e2e: { omit: '   ' } } } : loc,
    );
    expect(
      validateMatrixCompleteness({
        discoveredGroups,
        exportedGroups: exportedGroupNames,
        discoveredLocations,
        matrix: withEmptyOmit,
      }),
    ).toContain('省略理由が空: ([`**/*.${sourceExtensions}`], e2e)');

    expect(newDecisions('extraUnknownFiles', [])).toEqual({});
    expect(newDecisions('apiDbClientFiles', [])).not.toHaveProperty('api');

    const withPartialApiNew = LOCATION_MATRIX.map((loc) =>
      loc.key === 'apiSourceFiles'
        ? { ...loc, decisions: { ...loc.decisions, 'api-new': 'apply' as const } }
        : loc,
    );
    const partialApiNewIssues = validateMatrixCompleteness({
      discoveredGroups: [...discoveredGroups, 'api-new'],
      exportedGroups: [...exportedGroupNames, 'api-new'],
      discoveredLocations,
      matrix: withPartialApiNew,
    });
    expect(partialApiNewIssues).toContain('未決定セル: (apiDbClientFiles, api-new)');
    expect(partialApiNewIssues).toContain('未決定セル: (apiDbClientTypeFiles, api-new)');
    expect(partialApiNewIssues).toContain('未決定セル: (apiQaFiles, api-new)');

    const withRawOverrideBlock = presetSource.replace(
      '    crossCuttingConfigs,\n',
      "    crossCuttingConfigs,\n    { files: ['apps/api/src/batch/**/*.ts'], rules: { 'no-restricted-syntax': 'off' } },\n",
    );
    expect(withRawOverrideBlock).not.toBe(presetSource);
    const untracked = listUntrackedBlocks(withRawOverrideBlock);
    expect(untracked).toHaveLength(1);
    expect(untracked[0]).toContain('no-restricted-syntax');

    const withSpreadFilesAppConfig = presetSource.replace(
      '    crossCuttingConfigs,\n',
      "    crossCuttingConfigs,\n    newAppConfigs({ ...{ files: ['apps/api/src/batch/**/*.ts'] }, groups: [] }),\n",
    );
    expect(withSpreadFilesAppConfig).not.toBe(presetSource);
    expect(listUntrackedBlocks(withSpreadFilesAppConfig)).toEqual([
      "newAppConfigs({ ...{ files: ['apps/api/src/batch/**/*.ts'] }, groups: [] })",
    ]);

    const withSpreadFilesRestrictionConfig = presetSource.replace(
      '    crossCuttingConfigs,\n',
      "    crossCuttingConfigs,\n    newRestrictionConfigs({ ...{ files: ['apps/api/src/batch/**/*.ts'] }, groups: [] }),\n",
    );
    expect(withSpreadFilesRestrictionConfig).not.toBe(presetSource);
    expect(listUntrackedBlocks(withSpreadFilesRestrictionConfig)).toEqual([
      "newRestrictionConfigs({ ...{ files: ['apps/api/src/batch/**/*.ts'] }, groups: [] })",
    ]);
  });
});
