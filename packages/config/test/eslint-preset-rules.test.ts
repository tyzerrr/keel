import { ESLint, type Linter } from 'eslint';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { newKeelEslintConfig } from '../presets/eslint.config.mjs';

const REPRESENTATIVE_PATHS = [
  'packages/shared/src/x.ts',
  'packages/shared/src/x.mjs',
  'packages/shared/src/x.type.ts',
  'packages/shared/src/x.test.ts',
  'packages/shared/src/x.type.test.ts',
  'apps/worker/src/x.ts',
  'apps/worker/src/x.type.ts',
  'apps/worker/src/x.test.ts',
  'apps/worker/src/qa-main.ts',
  'apps/worker/src/qa-auth.type.ts',
  'apps/api/src/x.ts',
  'apps/api/src/x.type.ts',
  'apps/api/src/x.test.ts',
  'apps/api/src/qa-main.ts',
  'apps/api/src/qa-auth.ts',
  'apps/api/src/qa-auth/x.type.ts',
  'apps/api/src/__qa/x.ts',
  'apps/api/src/__qa/x.type.ts',
  'apps/api/src/__qa/x.test.ts',
  'apps/api/src/adapter/infrastructure/db/client.ts',
  'apps/api/src/adapter/presentation/routes/x.ts',
  'apps/api/src/adapter/presentation/routes/x.type.ts',
  'apps/api/src/adapter/presentation/routes/x.test.ts',
  'apps/api/src/adapter/presentation/routes/qa-auth.type.ts',
  'apps/api/src/adapter/presentation/routes/qa-auth/x.type.ts',
  'apps/web/x.ts',
  'apps/web/x.type.ts',
  'apps/web/x.test.ts',
  'apps/web/src/x.tsx',
  'apps/web/src/x.type.ts',
  'apps/web/src/x.test.tsx',
  'apps/web/src/x.test.js',
  'apps/web/src/qa-main.tsx',
  'apps/web/src/qa-auth.ts',
  'apps/web/src/qa-auth.type.ts',
  'apps/web/src/qa-auth.test.ts',
  'apps/web/src/shared/api-client.ts',
  'apps/web/src/shared/api-client.mts',
  'apps/web/src/shared/api-client.test.ts',
  'e2e/x.ts',
  'e2e/x.type.ts',
  'e2e/x.spec.ts',
  'e2e/fixtures.ts',
] as const;

const ALL_PATHS_LABEL = '(すべての代表パス)';

const ComputedConfigSchema = z.object({
  rules: z.record(z.string(), z.tuple([z.number()]).rest(z.unknown())),
});
type ComputedRules = z.infer<typeof ComputedConfigSchema>['rules'];

const ImportOptionsSchema = z.object({
  paths: z.array(z.unknown()).default([]),
  patterns: z.array(z.unknown()).default([]),
});

const LIST_RULES: ReadonlySet<string> = new Set([
  'no-restricted-syntax',
  'no-restricted-properties',
  'no-restricted-globals',
]);

const computeRules = async (
  config: readonly Linter.Config[],
  path: string,
): Promise<ComputedRules> => {
  const eslint = new ESLint({
    cwd: '/repo',
    overrideConfigFile: true,
    overrideConfig: [...config],
  });
  return ComputedConfigSchema.parse(await eslint.calculateConfigForFile(`/repo/${path}`)).rules;
};

const collectEntries = (
  ruleId: string,
  [severity, ...options]: ComputedRules[string],
): readonly string[] => {
  if (severity === 0) {
    return ruleId.startsWith('@keel/') ? [`${ruleId} off`] : [];
  }
  if (LIST_RULES.has(ruleId)) {
    return options.map((option) => `${ruleId} [${severity}] ${JSON.stringify(option)}`);
  }
  if (ruleId === 'no-restricted-imports') {
    const { paths, patterns } = ImportOptionsSchema.parse(options[0]);
    return [
      ...paths.map((path) => `${ruleId} [${severity}] path ${JSON.stringify(path)}`),
      ...patterns.map((pattern) => `${ruleId} [${severity}] pattern ${JSON.stringify(pattern)}`),
    ];
  }
  return [`${ruleId} [${severity}] ${JSON.stringify(options)}`];
};

describe('アプリ向け ESLint プリセットの計算済み設定', () => {
  it('代表パスごとに有効な禁止項目が変わっていない', async () => {
    const strictRules = await computeRules(
      newKeelEslintConfig().filter(({ name }) => name === '@keel/strict'),
      'packages/shared/src/x.ts',
    );
    const entriesByPath = await Promise.all(
      REPRESENTATIVE_PATHS.map(async (path) => {
        const rules = await computeRules(newKeelEslintConfig(), path);
        const missingStrictRules = Object.keys(strictRules).filter((ruleId) => !(ruleId in rules));
        expect({ path, missingStrictRules }).toEqual({ path, missingStrictRules: [] });
        const entries = Object.entries(rules)
          .filter(([ruleId, rule]) => JSON.stringify(rule) !== JSON.stringify(strictRules[ruleId]))
          .flatMap(([ruleId, rule]) => collectEntries(ruleId, rule));
        expect({ path, duplicated: entries.length - new Set(entries).size }).toEqual({
          path,
          duplicated: 0,
        });
        return { path, entries: new Set(entries) };
      }),
    );

    const allEntries = [...new Set(entriesByPath.flatMap(({ entries }) => [...entries]))].sort();
    const newPathsLabel = (entry: string): string => {
      const paths = entriesByPath.flatMap(({ path, entries }) =>
        entries.has(entry) ? [path] : [],
      );
      return paths.length === REPRESENTATIVE_PATHS.length ? ALL_PATHS_LABEL : paths.join('\n');
    };
    const labeledEntries = allEntries.map((entry) => ({ entry, label: newPathsLabel(entry) }));
    const labels = [...new Set(labeledEntries.map(({ label }) => label))];

    expect(
      labels.map((label) => ({
        paths: label.split('\n'),
        entries: labeledEntries.flatMap((labeled) =>
          labeled.label === label ? [labeled.entry] : [],
        ),
      })),
    ).toMatchSnapshot();
  });
});
