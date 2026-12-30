import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ANTIPATTERNS_DOC_PATH,
  extractKeelReferencesFromDocument,
  loadRegisteredKeelRuleNames,
  REPOSITORY_ROOT,
  sortStrings,
} from './docs-ratchet-shared.ts';

const UNLISTED_ANTIPATTERNS_RULES: readonly string[] = [
  'no-ambiguous-http-error-assertion',
  'no-api-call-outside-query',
  'no-dynamic-env-lookup',
  'no-export-all',
  'no-handwritten-ddl-in-tests',
  'no-handwritten-type-guards',
  'no-http-status-branching',
  'no-implicit-partial-search-in-e2e',
  'no-inconsistent-idempotency-key-in-e2e',
  'no-js-import-extension',
  'no-late-wildcard-middleware',
  'no-neverthrow-instanceof',
  'no-non-strict-zod-object',
  'no-optional-openapi-body',
  'no-promise-in-usecase',
  'no-query-cache-call-in-render',
  'no-raw-route-registration',
  'no-raw-web-request',
  'no-react-data-mutation',
  'no-reexport-guarded-api',
  'no-repeated-empty-count-in-e2e',
  'no-same-type-positional-params',
  'no-stateful-regexp-test',
  'no-unescaped-like-pattern',
  'no-unparameterized-sql',
  'no-unstable-context-value',
  'no-untyped-web-api',
  'no-wide-record-lookup',
  'no-zod-parse',
  'no-zod-trim-after-check',
  'require-count-before-read-all-in-e2e',
  'require-keel-base-columns',
  'require-keel-context',
  'require-keel-env-guard',
  'require-qa-reset-in-qa-spec',
  'require-query-key-factory',
  'require-relative-import-extension',
  'require-route-auth-middleware',
  'require-state-check-after-idempotent-write-in-e2e',
  'static-qa-test-title',
  'static-seed-scenarios',
  'static-web-api-call',
  'web-api-function-shape',
];

const MISSING_RULE_GUIDANCE =
  'antipatterns.md の該当する項目の『ラチェット先』に書くか、未掲載の一覧に足してください（文章は文章レーンが書きます）';

const evaluateAntipatternsCoverage = ({
  registeredRules,
  antipatternsContent,
  unlistedRules,
}: {
  readonly registeredRules: readonly string[];
  readonly antipatternsContent: string;
  readonly unlistedRules: readonly string[];
}): readonly string[] => {
  const registeredSet = new Set(registeredRules);
  const listedSet = new Set(
    extractKeelReferencesFromDocument({
      file: ANTIPATTERNS_DOC_PATH,
      content: antipatternsContent,
    }).map((ref) => ref.name),
  );
  const unlistedSet = new Set(unlistedRules);

  const duplicates = sortStrings(
    unlistedRules.filter((name, index) => unlistedRules.indexOf(name) !== index),
  );
  const uniqueDuplicates = [...new Set(duplicates)];
  const sortedUnlisted = sortStrings(unlistedRules);
  const isSorted = unlistedRules.every((name, index) => name === sortedUnlisted[index]);

  const orderViolations = [
    ...uniqueDuplicates.map(
      (name) => `未掲載の一覧に @keel/${name} が重複しています。1 行だけ残してください。`,
    ),
    ...(isSorted ? [] : ['未掲載の一覧はルール名の昇順（ASCII 順）で並べてください。']),
  ];

  const missingViolations = sortStrings(registeredRules).flatMap((ruleName) =>
    listedSet.has(ruleName) || unlistedSet.has(ruleName)
      ? []
      : [
          `@keel/${ruleName} が ${ANTIPATTERNS_DOC_PATH} に載っていません。${MISSING_RULE_GUIDANCE}`,
        ],
  );

  const staleUnlistedViolations = [...unlistedSet].flatMap((ruleName) => [
    ...(registeredSet.has(ruleName)
      ? []
      : [
          `未掲載の一覧の @keel/${ruleName} は @keel/eslint-plugin に登録されていません。未掲載の一覧から削除してください。`,
        ]),
    ...(listedSet.has(ruleName)
      ? [
          `未掲載の一覧の @keel/${ruleName} はすでに ${ANTIPATTERNS_DOC_PATH} に載っています。未掲載の一覧から削除してください。`,
        ]
      : []),
  ]);

  return [...orderViolations, ...missingViolations, ...staleUnlistedViolations];
};

describe('登録済み @keel/ ルールと antipatterns.md の網羅性', () => {
  it('登録済みの全ルールが antipatterns.md に掲載されているか未掲載の一覧で管理されており、古い項目がない', () => {
    const antipatternsContent = readFileSync(
      resolve(REPOSITORY_ROOT, ANTIPATTERNS_DOC_PATH),
      'utf8',
    );
    const violations = evaluateAntipatternsCoverage({
      registeredRules: loadRegisteredKeelRuleNames(),
      antipatternsContent,
      unlistedRules: UNLISTED_ANTIPATTERNS_RULES,
    });

    expect(violations).toEqual([]);
  });
});

describe('evaluateAntipatternsCoverage', () => {
  const sampleRegistered = ['no-physical-delete', 'no-raw-db', 'static-testid'];

  it('antipatterns.md 掲載済みと未掲載一覧で全登録ルールを過不足なく覆えば通過する', () => {
    const violations = evaluateAntipatternsCoverage({
      registeredRules: sampleRegistered,
      antipatternsContent:
        '| DOM-01 | ... | ... | `@keel/no-raw-db` |\n| UI-01 | ... | ... | `@keel/static-testid` |',
      unlistedRules: ['no-physical-delete'],
    });

    expect(violations).toEqual([]);
  });

  it('antipatterns.md にも未掲載一覧にもない登録ルールを検出し直し方を出す', () => {
    const violations = evaluateAntipatternsCoverage({
      registeredRules: sampleRegistered,
      antipatternsContent: '| DOM-01 | ... | ... | `@keel/no-raw-db` |',
      unlistedRules: ['no-physical-delete'],
    });

    expect(violations).toEqual([
      `@keel/static-testid が ${ANTIPATTERNS_DOC_PATH} に載っていません。${MISSING_RULE_GUIDANCE}`,
    ]);
  });

  it('すでに掲載済みのルールや未登録ルールが未掲載一覧に残っていると失敗する', () => {
    const violations = evaluateAntipatternsCoverage({
      registeredRules: ['no-raw-db'],
      antipatternsContent: '| DOM-01 | ... | ... | `@keel/no-raw-db` |',
      unlistedRules: ['no-raw-db', 'removed-rule'],
    });

    expect(violations).toEqual([
      `未掲載の一覧の @keel/no-raw-db はすでに ${ANTIPATTERNS_DOC_PATH} に載っています。未掲載の一覧から削除してください。`,
      '未掲載の一覧の @keel/removed-rule は @keel/eslint-plugin に登録されていません。未掲載の一覧から削除してください。',
    ]);
  });

  it('未掲載一覧の重複や並び順違反を検出する', () => {
    const violations = evaluateAntipatternsCoverage({
      registeredRules: ['no-physical-delete', 'no-raw-db'],
      antipatternsContent: '',
      unlistedRules: ['no-raw-db', 'no-physical-delete', 'no-raw-db'],
    });

    expect(violations).toEqual([
      '未掲載の一覧に @keel/no-raw-db が重複しています。1 行だけ残してください。',
      '未掲載の一覧はルール名の昇順（ASCII 順）で並べてください。',
    ]);
  });

  it('部分一致の別ルール名（@keel/no-raw-db-extra）では @keel/no-raw-db が掲載済みにならない', () => {
    const violations = evaluateAntipatternsCoverage({
      registeredRules: ['no-raw-db'],
      antipatternsContent: '| DOM-01 | ... | ... | `@keel/no-raw-db-extra` |',
      unlistedRules: [],
    });

    expect(violations).toEqual([
      `@keel/no-raw-db が ${ANTIPATTERNS_DOC_PATH} に載っていません。${MISSING_RULE_GUIDANCE}`,
    ]);
  });
});
