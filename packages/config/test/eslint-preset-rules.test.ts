import { ESLint, type Linter } from 'eslint';
import { builtinRules } from 'eslint/use-at-your-own-risk';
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
  'apps/web/src/shared/qa-auth.ts',
  'apps/web/src/shared/qa-auth.type.ts',
  'apps/web/src/shared/api-client.ts',
  'apps/web/src/shared/api-client.mts',
  'apps/web/src/shared/api-client.test.ts',
  'e2e/x.ts',
  'e2e/x.type.ts',
  'e2e/x.spec.ts',
  'e2e/qa/x.qa.spec.ts',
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

const DeprecatedReplacementSchema = z.object({
  rule: z.object({ name: z.string() }).optional(),
});

const DeprecatedInfoSchema = z.union([
  z.boolean(),
  z.object({
    replacedBy: z.array(DeprecatedReplacementSchema).optional(),
  }),
]);

const RuleDefinitionSchema = z.object({
  meta: z
    .object({
      deprecated: DeprecatedInfoSchema.optional(),
    })
    .optional(),
});

const isEnabledSeverity = (severity: unknown): boolean =>
  severity !== undefined && severity !== 0 && severity !== 'off';

const isEnabledRuleEntry = (entry: unknown): boolean =>
  Array.isArray(entry) ? isEnabledSeverity(entry[0]) : isEnabledSeverity(entry);

const collectPluginRules = (config: readonly Linter.Config[]): ReadonlyMap<string, unknown> =>
  new Map(
    config.flatMap((entry) =>
      Object.entries(entry.plugins ?? {}).flatMap(([pluginName, plugin]) =>
        Object.entries(plugin.rules ?? {}).map(
          ([ruleName, definition]): readonly [string, unknown] => [
            `${pluginName}/${ruleName}`,
            definition,
          ],
        ),
      ),
    ),
  );

const resolveRuleDefinition = (
  ruleId: string,
  pluginRules: ReadonlyMap<string, unknown>,
): unknown => (ruleId.includes('/') ? pluginRules.get(ruleId) : builtinRules.get(ruleId));

const formatDeprecatedFinding = (
  ruleId: string,
  deprecated: z.infer<typeof DeprecatedInfoSchema>,
): string => {
  const replacements =
    typeof deprecated === 'object'
      ? (deprecated.replacedBy ?? []).flatMap((item) =>
          item.rule?.name !== undefined ? [item.rule.name] : [],
        )
      : [];
  return replacements.length > 0
    ? `${ruleId} は非推奨です。meta.deprecated.replacedBy が示す後継ルール（${replacements.join(', ')}）を使ってください。`
    : `${ruleId} は非推奨です。`;
};

const findDeprecatedOrUnresolvedRules = async (
  config: readonly Linter.Config[],
): Promise<readonly string[]> => {
  const pluginRules = collectPluginRules(config);
  const enabledFromConfigArray = config.flatMap((entry) =>
    Object.entries(entry.rules ?? {})
      .filter(([, ruleEntry]) => isEnabledRuleEntry(ruleEntry))
      .map(([ruleId]) => ruleId),
  );
  const enabledFromComputedPaths = (
    await Promise.all(
      REPRESENTATIVE_PATHS.map(async (path) => {
        const rules = await computeRules(config, path);
        return Object.entries(rules)
          .filter(([, ruleEntry]) => isEnabledRuleEntry(ruleEntry))
          .map(([ruleId]) => ruleId);
      }),
    )
  ).flat();

  const enabledRuleIds = [
    ...new Set([...enabledFromConfigArray, ...enabledFromComputedPaths]),
  ].sort();

  return enabledRuleIds.flatMap((ruleId) => {
    const definition = resolveRuleDefinition(ruleId, pluginRules);
    if (definition === undefined) {
      return [`${ruleId} のルール定義を解決できません`];
    }
    const parsed = RuleDefinitionSchema.safeParse(definition);
    if (!parsed.success) {
      return [`${ruleId} のルール定義の形式が不正です`];
    }
    const deprecated = parsed.data.meta?.deprecated;
    return deprecated !== undefined && deprecated !== false
      ? [formatDeprecatedFinding(ruleId, deprecated)]
      : [];
  });
};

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

  it('共有プリセットの全設定要素と代表パスで非推奨ルールが 1 件も有効化されていない', async () => {
    expect(await findDeprecatedOrUnresolvedRules(newKeelEslintConfig())).toEqual([]);
  });

  it('陽性対照: @typescript-eslint/no-restricted-imports を有効化すると非推奨ルールと後継名で検出する', async () => {
    const configWithDeprecated: readonly Linter.Config[] = [
      ...newKeelEslintConfig(),
      {
        rules: {
          '@typescript-eslint/no-restricted-imports': ['error', { paths: ['lodash'] }],
        },
      },
    ];
    const findings = await findDeprecatedOrUnresolvedRules(configWithDeprecated);
    expect(findings).toEqual([
      '@typescript-eslint/no-restricted-imports は非推奨です。meta.deprecated.replacedBy が示す後継ルール（no-restricted-imports）を使ってください。',
    ]);
  });

  it('陽性対照: 代表パスに当たらない files 限定で非推奨ルールを有効化しても flat config 走査で検出する', async () => {
    const configWithUnmatchedFiles: readonly Linter.Config[] = [
      ...newKeelEslintConfig(),
      {
        files: ['**/*.unmatched.ts'],
        rules: {
          '@typescript-eslint/no-restricted-imports': 'error',
        },
      },
    ];
    const findings = await findDeprecatedOrUnresolvedRules(configWithUnmatchedFiles);
    expect(findings).toEqual([
      '@typescript-eslint/no-restricted-imports は非推奨です。meta.deprecated.replacedBy が示す後継ルール（no-restricted-imports）を使ってください。',
    ]);
  });

  it('陽性対照: 定義が解決できないルール ID を有効化した場合も fail-closed で検出する', async () => {
    const configWithUnknownRule: readonly Linter.Config[] = [
      ...newKeelEslintConfig(),
      {
        files: ['**/*.unmatched.ts'],
        rules: {
          '@keel/nonexistent-rule-for-test': 'error',
        },
      },
    ];
    const findings = await findDeprecatedOrUnresolvedRules(configWithUnknownRule);
    expect(findings).toEqual(['@keel/nonexistent-rule-for-test のルール定義を解決できません']);
  });

  it('off / 0 で無効化した非推奨ルールは誤検知しない', async () => {
    const configWithDisabledDeprecated: readonly Linter.Config[] = [
      ...newKeelEslintConfig(),
      {
        files: ['**/*.unmatched.ts'],
        rules: {
          '@typescript-eslint/no-restricted-imports': 'off',
        },
      },
    ];
    expect(await findDeprecatedOrUnresolvedRules(configWithDisabledDeprecated)).toEqual([]);
  });
});
