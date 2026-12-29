import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint, type Linter } from 'eslint';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { newKeelEslintConfig } from '../presets/eslint.config.mjs';
import { crossCuttingGroups, type RestrictionGroup } from '../presets/eslint-base.mjs';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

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

const collectPresence = (group: RestrictionGroup, rules: ComputedRules): readonly boolean[] => {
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

const SOURCE_SCOPES: readonly RestrictionGroup['scope'][] = ['all', 'non-test'];
const TYPE_SCOPES: readonly RestrictionGroup['scope'][] = ['all', 'non-test', 'type'];
const TEST_SCOPES: readonly RestrictionGroup['scope'][] = ['all'];

const newKeelEslint = () =>
  new ESLint({
    cwd: repositoryRoot,
    overrideConfigFile: resolve(repositoryRoot, 'eslint.config.js'),
  });
const newAppEslint = () =>
  new ESLint({
    cwd: repositoryRoot,
    overrideConfigFile: true,
    overrideConfig: newKeelEslintConfig(),
  });

const TARGETS = [
  {
    config: 'keel 自身',
    newEslint: newKeelEslint,
    path: 'eslint.config.js',
    scopes: SOURCE_SCOPES,
  },
  ...[
    { path: 'packages/runtime/src/x.ts', scopes: SOURCE_SCOPES },
    { path: 'packages/ui/src/x.tsx', scopes: SOURCE_SCOPES },
    { path: 'packages/cli/src/x.mjs', scopes: SOURCE_SCOPES },
    { path: 'packages/runtime/src/x.type.ts', scopes: TYPE_SCOPES },
    { path: 'packages/runtime/src/x.test.ts', scopes: TEST_SCOPES },
    { path: 'packages/ui/src/x.test.tsx', scopes: TEST_SCOPES },
  ].map((target) => ({ config: 'keel 自身', newEslint: newKeelEslint, ...target })),
  ...[
    { path: 'packages/shared/src/x.ts', scopes: SOURCE_SCOPES },
    { path: 'packages/shared/src/x.type.ts', scopes: TYPE_SCOPES },
    { path: 'packages/shared/src/x.test.ts', scopes: TEST_SCOPES },
    { path: 'apps/api/src/x.ts', scopes: SOURCE_SCOPES },
    { path: 'apps/api/src/x.type.ts', scopes: TYPE_SCOPES },
    { path: 'apps/api/src/x.test.ts', scopes: TEST_SCOPES },
    { path: 'apps/api/src/qa-main.ts', scopes: SOURCE_SCOPES },
    { path: 'apps/api/src/__qa/x.ts', scopes: SOURCE_SCOPES },
    { path: 'apps/api/src/__qa/x.type.ts', scopes: TYPE_SCOPES },
    { path: 'apps/api/src/adapter/presentation/routes/x.ts', scopes: SOURCE_SCOPES },
    { path: 'apps/api/src/adapter/presentation/routes/x.type.ts', scopes: TYPE_SCOPES },
    { path: 'apps/web/x.ts', scopes: SOURCE_SCOPES },
    { path: 'apps/web/src/x.tsx', scopes: SOURCE_SCOPES },
    { path: 'apps/web/src/x.type.ts', scopes: TYPE_SCOPES },
    { path: 'apps/web/src/x.test.tsx', scopes: TEST_SCOPES },
    { path: 'apps/web/src/qa-auth.type.ts', scopes: TYPE_SCOPES },
    { path: 'apps/web/src/shared/api-client.ts', scopes: SOURCE_SCOPES },
    { path: 'apps/web/src/shared/api-client.mts', scopes: SOURCE_SCOPES },
    { path: 'e2e/x.ts', scopes: SOURCE_SCOPES },
    { path: 'e2e/x.type.ts', scopes: TYPE_SCOPES },
    { path: 'e2e/x.spec.ts', scopes: TEST_SCOPES },
    { path: 'e2e/fixtures.ts', scopes: SOURCE_SCOPES },
  ].map((target) => ({ config: 'アプリ向けプリセット', newEslint: newAppEslint, ...target })),
];

describe('横断グループの適用範囲', () => {
  it('グループ名が重複せず、すべてのグループが 1 件以上の禁止を持つ', () => {
    const names = crossCuttingGroups.map(({ name }) => name);
    expect(names).toEqual([...new Set(names)]);
    expect(
      crossCuttingGroups.flatMap((group) =>
        collectPresence(group, {}).length === 0 ? [group.name] : [],
      ),
    ).toEqual([]);
  });

  it.each(TARGETS)(
    '$config の $path に、適用範囲どおりのグループだけが効く',
    async ({ newEslint, path, scopes }) => {
      const { rules } = ComputedConfigSchema.parse(
        await newEslint().calculateConfigForFile(resolve(repositoryRoot, path)),
      );
      const actual = crossCuttingGroups.map((group) => ({
        name: group.name,
        presence: [...new Set(collectPresence(group, rules))],
      }));
      expect(actual).toEqual(
        crossCuttingGroups.map(({ name, scope }) => ({ name, presence: [scopes.includes(scope)] })),
      );
    },
  );
});
