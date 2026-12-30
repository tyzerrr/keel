import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ESLint, type Linter } from 'eslint';
import { builtinRules } from 'eslint/use-at-your-own-risk';
import functional from 'eslint-plugin-functional';
import playwright from 'eslint-plugin-playwright';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { newKeelEslintConfig } from '../presets/eslint.config.mjs';
import { ANTIPATTERNS_DOC_PATH, REPOSITORY_ROOT } from './docs-ratchet-shared.ts';

type ExternalRuleReference = {
  readonly id: string;
  readonly line: number;
  readonly ruleName: string;
};

type PresetRuleSets = {
  readonly eslintEnabled: ReadonlySet<string>;
  readonly oxlintEnabled: ReadonlySet<string>;
};

const PACKAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OXLINT_BIN = join(PACKAGE_DIR, 'node_modules', '.bin', 'oxlint');
const APP_OXLINT_CONFIG_PATH = resolve(REPOSITORY_ROOT, 'packages/config/presets/oxlint.json');
const REPO_OXLINT_CONFIG_PATH = resolve(REPOSITORY_ROOT, 'oxlint.json');

const APP_REPRESENTATIVE_PATHS: readonly string[] = [
  'packages/shared/src/x.ts',
  'apps/api/src/x.ts',
  'apps/api/src/x.type.ts',
  'apps/web/src/x.tsx',
  'apps/worker/src/x.ts',
  'e2e/x.ts',
  'e2e/x.spec.ts',
  'e2e/qa/x.qa.spec.ts',
];

const REPO_REPRESENTATIVE_PATHS: readonly string[] = [
  'packages/runtime/src/x.ts',
  'packages/runtime/src/x.type.ts',
  'packages/ui/src/x.tsx',
  'packages/cli/src/x.ts',
];

const UNENABLED_EXTERNAL_RULE_EXCEPTIONS: ReadonlyMap<string, string> = new Map([
  [
    'eslint-comments/no-use',
    'ESLint の linterOptions.noInlineConfig と reportUnusedDisableDirectives で代替済み（プラグイン未導入）。docs-sync-1 で記述更新',
  ],
  [
    'functional/immutable-data',
    '型情報が必要なため未有効化。cfg-rules-3 / cfg-rules-3b の app-immutable-data / app-immutable-entries で代替済み（docs-sync-1 で記述更新）',
  ],
  [
    'functional/prefer-readonly-type',
    '型情報が必要なため未有効化（将来の型付き Lint 検討枠。docs-sync-1 で記述整理）',
  ],
  [
    'neverthrow/must-use-result',
    '型情報を使う neverthrow プラグイン未導入（将来の型付き Lint 検討枠。docs-sync-1 で記述整理）',
  ],
  [
    'no-unnecessary-type-parameters',
    'packages/config/presets/oxlint.json で typescript/no-unnecessary-type-parameters を off（lint-typed 後続の個別有効化候補）',
  ],
  [
    'prefer-immutable-types',
    '型情報が必要なため未有効化（functional/prefer-immutable-types。docs-sync-1 で記述整理）',
  ],
  [
    'switch-exhaustiveness-check',
    'packages/config/presets/oxlint.json で typescript/switch-exhaustiveness-check を off（lint-typed 後続の個別有効化候補 #446 R1）',
  ],
]);

const FIX_GUIDANCE =
  'プリセットでルールを有効にするか、antipatterns.md の記述を実態に合わせる（文章の変更は文章レーンに頼む）';

const PREFIXED_EXTERNAL_RULE_PATTERN =
  /^(?:@typescript-eslint|(?:functional|typescript|unicorn|react|react-hooks|jsx-a11y|eslint|eslint-comments|playwright|neverthrow|oxc|import|vitest|promise|jsdoc|node|n))\/[a-z][a-z0-9-]+$/;
const BARE_HYPHENATED_RULE_PATTERN = /^[a-z][a-z0-9]*-[a-z0-9-]+$/;
const ANTIPATTERN_ROW_PATTERN = /^\|\s*([A-Z]+-\d+)\s*\|/;
const INLINE_CODE_PATTERN = /(?<!`)(`+)([^`\n]+)\1(?!`)/g;
const ESLINT_BARE_PREFIXES: readonly string[] = ['@typescript-eslint', 'functional', 'playwright'];
const OXLINT_BARE_PREFIXES: readonly string[] = [
  'eslint',
  'typescript',
  'react',
  'unicorn',
  'jsx-a11y',
  'oxc',
];

const ComputedEslintConfigSchema = z.object({
  rules: z.record(z.string(), z.tuple([z.number()]).rest(z.unknown())),
});

const OxlintPrintedConfigSchema = z.object({
  rules: z.record(z.string(), z.unknown()),
});

const OxlintRawConfigSchema = z.object({
  rules: z.record(z.string(), z.unknown()).optional(),
});

const PluginWithRulesSchema = z.object({
  rules: z.record(z.string(), z.unknown()).optional(),
});

const RepositoryEslintModuleSchema = z.object({
  default: z.array(z.custom<Linter.Config>((value) => typeof value === 'object' && value !== null)),
});

const isOxlintErrorSeverity = (entry: unknown): boolean => {
  const severity = Array.isArray(entry) ? entry[0] : entry;
  return severity === 'error' || severity === 'deny' || severity === 2;
};

const computeEnabledEslintRules = async ({
  config,
  paths,
}: {
  readonly config: readonly Linter.Config[];
  readonly paths: readonly string[];
}): Promise<ReadonlySet<string>> => {
  const eslint = new ESLint({
    cwd: '/repo',
    overrideConfigFile: true,
    overrideConfig: [...config],
  });
  const ruleSets = await Promise.all(
    paths.map(async (targetPath) => {
      const calculated = await eslint.calculateConfigForFile(`/repo/${targetPath}`);
      const parsed = ComputedEslintConfigSchema.safeParse(calculated);
      if (!parsed.success) {
        return [];
      }
      return Object.entries(parsed.data.rules)
        .filter(([, [severity]]) => severity === 2)
        .map(([ruleId]) => ruleId);
    }),
  );
  return new Set(ruleSets.flat());
};

const loadOxlintPrintedRules = (
  configPath: string,
):
  | { readonly ok: true; readonly rules: Readonly<Record<string, unknown>> }
  | { readonly ok: false; readonly error: string } => {
  const proc = spawnSync(OXLINT_BIN, ['-c', configPath, '--print-config'], {
    cwd: REPOSITORY_ROOT,
    encoding: 'utf8',
  });
  if (proc.status !== 0) {
    return {
      ok: false,
      error: `oxlint --print-config が失敗しました (${configPath}): ${proc.stderr}`,
    };
  }
  const parsed = OxlintPrintedConfigSchema.safeParse(JSON.parse(proc.stdout));
  if (!parsed.success) {
    return {
      ok: false,
      error: `oxlint --print-config の出力形式が不正です (${configPath}): ${parsed.error.message}`,
    };
  }
  return { ok: true, rules: parsed.data.rules };
};

const extractBareRuleName = (ruleId: string): string => {
  const slashIndex = ruleId.indexOf('/');
  return slashIndex === -1 ? ruleId : ruleId.slice(slashIndex + 1);
};

const normalizeOxlintRuleId = (ruleId: string): string => {
  const slashIndex = ruleId.indexOf('/');
  if (slashIndex === -1) {
    return ruleId;
  }
  const prefix = ruleId.slice(0, slashIndex).replaceAll('_', '-');
  return `${prefix}${ruleId.slice(slashIndex)}`;
};

const collectEnabledOxlintRules = (rules: Readonly<Record<string, unknown>>): ReadonlySet<string> =>
  new Set(
    Object.entries(rules)
      .filter(([, entry]) => isOxlintErrorSeverity(entry))
      .map(([ruleId]) => normalizeOxlintRuleId(ruleId)),
  );

const buildKnownBareRuleCatalog = (oxlintRuleIds: readonly string[]): ReadonlySet<string> => {
  const rawPreset = OxlintRawConfigSchema.safeParse(
    JSON.parse(readFileSync(APP_OXLINT_CONFIG_PATH, 'utf8')),
  );
  const rawPresetRuleIds = rawPreset.success ? Object.keys(rawPreset.data.rules ?? {}) : [];
  const oxlintBareNames = [...oxlintRuleIds, ...rawPresetRuleIds].map(extractBareRuleName);
  const parsedTsPlugin = PluginWithRulesSchema.safeParse(tseslint.plugin);
  const tsRuleNames = parsedTsPlugin.success ? Object.keys(parsedTsPlugin.data.rules ?? {}) : [];
  const parsedFunctionalPlugin = PluginWithRulesSchema.safeParse(functional);
  const functionalRuleNames = parsedFunctionalPlugin.success
    ? Object.keys(parsedFunctionalPlugin.data.rules ?? {})
    : [];
  const parsedPlaywrightPlugin = PluginWithRulesSchema.safeParse(playwright);
  const playwrightRuleNames = parsedPlaywrightPlugin.success
    ? Object.keys(parsedPlaywrightPlugin.data.rules ?? {})
    : [];

  return new Set([
    ...builtinRules.keys(),
    ...tsRuleNames,
    ...functionalRuleNames,
    ...playwrightRuleNames,
    ...oxlintBareNames,
  ]);
};

const extractExternalRulesFromAntipatterns = ({
  content,
  knownBareRules,
}: {
  readonly content: string;
  readonly knownBareRules: ReadonlySet<string>;
}): readonly ExternalRuleReference[] =>
  content
    .replaceAll('\r\n', '\n')
    .split('\n')
    .flatMap((lineText, index) => {
      const idMatch = ANTIPATTERN_ROW_PATTERN.exec(lineText);
      if (idMatch === null) {
        return [];
      }
      const id = idMatch[1] ?? '';
      const cells = lineText
        .split('|')
        .slice(1, -1)
        .map((cell) => cell.trim());
      const ratchetColumn = cells[3] ?? '';
      return [...ratchetColumn.matchAll(INLINE_CODE_PATTERN)].flatMap((match) => {
        const token = (match[2] ?? '').trim();
        if (token === '' || token.startsWith('@keel/')) {
          return [];
        }
        const isPrefixedRule = PREFIXED_EXTERNAL_RULE_PATTERN.test(token);
        const isBareRule = BARE_HYPHENATED_RULE_PATTERN.test(token) && knownBareRules.has(token);
        return isPrefixedRule || isBareRule ? [{ id, line: index + 1, ruleName: token }] : [];
      });
    });

const isExternalRuleEnabled = ({
  ruleName,
  presets,
}: {
  readonly ruleName: string;
  readonly presets: PresetRuleSets;
}): boolean => {
  const slashIndex = ruleName.indexOf('/');
  if (slashIndex !== -1) {
    const prefix = ruleName.slice(0, slashIndex);
    const localName = ruleName.slice(slashIndex + 1);
    if (prefix === 'eslint') {
      return (
        presets.eslintEnabled.has(localName) ||
        presets.oxlintEnabled.has(localName) ||
        presets.oxlintEnabled.has(ruleName)
      );
    }
    if (prefix === 'typescript' || prefix === '@typescript-eslint') {
      return (
        presets.eslintEnabled.has(`@typescript-eslint/${localName}`) ||
        presets.oxlintEnabled.has(`typescript/${localName}`)
      );
    }
    return presets.eslintEnabled.has(ruleName) || presets.oxlintEnabled.has(ruleName);
  }

  return (
    presets.eslintEnabled.has(ruleName) ||
    ESLINT_BARE_PREFIXES.some((prefix) => presets.eslintEnabled.has(`${prefix}/${ruleName}`)) ||
    presets.oxlintEnabled.has(ruleName) ||
    OXLINT_BARE_PREFIXES.some((prefix) => presets.oxlintEnabled.has(`${prefix}/${ruleName}`))
  );
};

const classifyExternalRuleStatus = ({
  ruleName,
  appPresets,
  repoPresets,
}: {
  readonly ruleName: string;
  readonly appPresets: PresetRuleSets;
  readonly repoPresets: PresetRuleSets;
}): 'app-enabled' | 'keel-only' | 'nowhere' => {
  if (isExternalRuleEnabled({ ruleName, presets: appPresets })) {
    return 'app-enabled';
  }
  if (isExternalRuleEnabled({ ruleName, presets: repoPresets })) {
    return 'keel-only';
  }
  return 'nowhere';
};

const evaluateExternalRules = ({
  references,
  appPresets,
  repoPresets,
  exceptions,
}: {
  readonly references: readonly ExternalRuleReference[];
  readonly appPresets: PresetRuleSets;
  readonly repoPresets: PresetRuleSets;
  readonly exceptions: ReadonlyMap<string, string>;
}): readonly string[] => {
  const seenRuleNames = new Set(references.map((ref) => ref.ruleName));

  const missingViolations = references.flatMap((ref) => {
    const status = classifyExternalRuleStatus({
      ruleName: ref.ruleName,
      appPresets,
      repoPresets,
    });
    if (status === 'app-enabled' || exceptions.has(ref.ruleName)) {
      return [];
    }
    const statusDetail =
      status === 'keel-only'
        ? 'keel 本体の設定にだけ掛かっており、アプリ向けプリセットでは有効になっていません'
        : 'アプリ向け・keel 本体のいずれのプリセットでも有効になっていません';
    return [
      `${ANTIPATTERNS_DOC_PATH}:${ref.line} (${ref.id}) の \`${ref.ruleName}\` は${statusDetail}。${FIX_GUIDANCE}`,
    ];
  });

  const exceptionViolations = [...exceptions.entries()].flatMap(([ruleName, reason]) => {
    const enabledInApp = isExternalRuleEnabled({ ruleName, presets: appPresets });
    return [
      ...(reason.trim() === '' ? [`例外表の \`${ruleName}\` に理由が書かれていません。`] : []),
      ...(enabledInApp
        ? [
            `例外表の \`${ruleName}\` はアプリ向けプリセットで有効になりました。例外表から削除してください。`,
          ]
        : []),
      ...(seenRuleNames.has(ruleName)
        ? []
        : [
            `例外表の \`${ruleName}\` は ${ANTIPATTERNS_DOC_PATH} から消えています。古い例外を残さず例外表から削除してください。`,
          ]),
    ];
  });

  return [...missingViolations, ...exceptionViolations];
};

describe('antipatterns.md に書かれた @keel/ 以外のルール名とプリセット設定の整合性', () => {
  it('ラチェット候補欄の外部ルール名がアプリ向けプリセットで有効になっており、古い例外がない', async () => {
    const appOxlintLoaded = loadOxlintPrintedRules(APP_OXLINT_CONFIG_PATH);
    expect(appOxlintLoaded.ok).toBe(true);
    if (!appOxlintLoaded.ok) {
      return;
    }

    const repoOxlintLoaded = loadOxlintPrintedRules(REPO_OXLINT_CONFIG_PATH);
    expect(repoOxlintLoaded.ok).toBe(true);
    if (!repoOxlintLoaded.ok) {
      return;
    }

    const repoModule = RepositoryEslintModuleSchema.safeParse(
      await import(pathToFileURL(resolve(REPOSITORY_ROOT, 'eslint.config.js')).href),
    );
    expect(repoModule.success).toBe(true);
    if (!repoModule.success) {
      return;
    }

    const [appEslintEnabled, repoEslintEnabled] = await Promise.all([
      computeEnabledEslintRules({
        config: newKeelEslintConfig(),
        paths: APP_REPRESENTATIVE_PATHS,
      }),
      computeEnabledEslintRules({
        config: repoModule.data.default,
        paths: REPO_REPRESENTATIVE_PATHS,
      }),
    ]);

    const appPresets: PresetRuleSets = {
      eslintEnabled: appEslintEnabled,
      oxlintEnabled: collectEnabledOxlintRules(appOxlintLoaded.rules),
    };
    const repoPresets: PresetRuleSets = {
      eslintEnabled: repoEslintEnabled,
      oxlintEnabled: collectEnabledOxlintRules(repoOxlintLoaded.rules),
    };

    const antipatternsContent = readFileSync(
      resolve(REPOSITORY_ROOT, ANTIPATTERNS_DOC_PATH),
      'utf8',
    );
    const knownBareRules = buildKnownBareRuleCatalog(Object.keys(appOxlintLoaded.rules));
    const references = extractExternalRulesFromAntipatterns({
      content: antipatternsContent,
      knownBareRules,
    });
    expect(references.length).toBeGreaterThan(0);

    const violations = evaluateExternalRules({
      references,
      appPresets,
      repoPresets,
      exceptions: UNENABLED_EXTERNAL_RULE_EXCEPTIONS,
    });
    expect(violations).toEqual([]);
  });

  it('実際の oxlint --print-config から集めた有効ルールで jsx-a11y のルールが接頭辞付き・なしの両方で有効と判定される', () => {
    const appOxlintLoaded = loadOxlintPrintedRules(APP_OXLINT_CONFIG_PATH);
    expect(appOxlintLoaded.ok).toBe(true);
    if (!appOxlintLoaded.ok) {
      return;
    }

    const presets: PresetRuleSets = {
      eslintEnabled: new Set(),
      oxlintEnabled: collectEnabledOxlintRules(appOxlintLoaded.rules),
    };

    expect(
      isExternalRuleEnabled({
        ruleName: 'jsx-a11y/label-has-associated-control',
        presets,
      }),
    ).toBe(true);
    expect(
      isExternalRuleEnabled({
        ruleName: 'label-has-associated-control',
        presets,
      }),
    ).toBe(true);
  });

  it('アプリ向けプリセットで有効な全外部ルール（@keel/ を除く）がプリセット表記と接頭辞なしの両方で有効と判定される', async () => {
    const appOxlintLoaded = loadOxlintPrintedRules(APP_OXLINT_CONFIG_PATH);
    expect(appOxlintLoaded.ok).toBe(true);
    if (!appOxlintLoaded.ok) {
      return;
    }

    const rawPreset = OxlintRawConfigSchema.safeParse(
      JSON.parse(readFileSync(APP_OXLINT_CONFIG_PATH, 'utf8')),
    );
    expect(rawPreset.success).toBe(true);
    if (!rawPreset.success) {
      return;
    }

    const appEslintEnabled = await computeEnabledEslintRules({
      config: newKeelEslintConfig(),
      paths: APP_REPRESENTATIVE_PATHS,
    });
    const appOxlintEnabled = collectEnabledOxlintRules(appOxlintLoaded.rules);
    const appPresets: PresetRuleSets = {
      eslintEnabled: appEslintEnabled,
      oxlintEnabled: appOxlintEnabled,
    };

    const nonKeelEslintRules = [...appEslintEnabled].filter(
      (ruleId) => !ruleId.startsWith('@keel/'),
    );
    const rawEnabledOxlintRules = Object.entries(rawPreset.data.rules ?? {})
      .filter(([, entry]) => isOxlintErrorSeverity(entry))
      .map(([ruleId]) => ruleId);

    expect(nonKeelEslintRules.length).toBeGreaterThan(0);
    expect(appOxlintEnabled.size).toBeGreaterThan(0);
    expect(rawEnabledOxlintRules.length).toBeGreaterThan(0);

    const unnormalizedOxlintPrefixes = [...appOxlintEnabled].filter((ruleId) => {
      const slashIndex = ruleId.indexOf('/');
      return slashIndex !== -1 && ruleId.slice(0, slashIndex).includes('_');
    });
    expect(unnormalizedOxlintPrefixes).toEqual([]);

    const allCheckedRuleIds = [
      ...new Set([...nonKeelEslintRules, ...appOxlintEnabled, ...rawEnabledOxlintRules]),
    ];

    const missingMatches = allCheckedRuleIds.flatMap((ruleId) => {
      const bareName = extractBareRuleName(ruleId);
      const prefixedOk = isExternalRuleEnabled({ ruleName: ruleId, presets: appPresets });
      const bareOk = isExternalRuleEnabled({ ruleName: bareName, presets: appPresets });
      return [
        ...(prefixedOk
          ? []
          : [
              `\`${ruleId}\` はプリセットで有効なのに、照合で無効と判定されました。出力の接頭辞の正規化か、接頭辞の一覧に追加してください`,
            ]),
        ...(bareOk
          ? []
          : [
              `\`${bareName}\`（元ルール \`${ruleId}\`）はプリセットで有効なのに、接頭辞なし照合で無効と判定されました。出力の接頭辞の正規化か、接頭辞の一覧に追加してください`,
            ]),
      ];
    });

    expect(missingMatches).toEqual([]);
  });
});

describe('evaluateExternalRules', () => {
  const sampleAppPresets: PresetRuleSets = {
    eslintEnabled: new Set(['functional/no-let', 'prefer-const']),
    oxlintEnabled: new Set(['typescript/no-explicit-any', 'react/no-array-index-key']),
  };
  const sampleRepoPresets: PresetRuleSets = {
    eslintEnabled: new Set(['prefer-const', 'functional/no-classes']),
    oxlintEnabled: new Set(['typescript/no-explicit-any']),
  };

  it('アプリ向け ESLint / oxlint で有効なルールと妥当な例外は通過する', () => {
    const violations = evaluateExternalRules({
      references: [
        { id: 'FN-02', line: 45, ruleName: 'functional/no-let' },
        { id: 'TS-01', line: 12, ruleName: 'no-explicit-any' },
        { id: 'UI-05', line: 74, ruleName: 'no-array-index-key' },
        { id: 'FN-02', line: 45, ruleName: 'functional/immutable-data' },
      ],
      appPresets: sampleAppPresets,
      repoPresets: sampleRepoPresets,
      exceptions: new Map([['functional/immutable-data', '未有効化']]),
    });

    expect(violations).toEqual([]);
  });

  it('keel 本体にだけ掛かっているルールとどこにも掛かっていないルールを区別して検出する', () => {
    const violations = evaluateExternalRules({
      references: [
        { id: 'FN-01', line: 44, ruleName: 'functional/no-classes' },
        { id: 'FN-02', line: 45, ruleName: 'functional/immutable-data' },
      ],
      appPresets: sampleAppPresets,
      repoPresets: sampleRepoPresets,
      exceptions: new Map(),
    });

    expect(violations).toEqual([
      `${ANTIPATTERNS_DOC_PATH}:44 (FN-01) の \`functional/no-classes\` はkeel 本体の設定にだけ掛かっており、アプリ向けプリセットでは有効になっていません。${FIX_GUIDANCE}`,
      `${ANTIPATTERNS_DOC_PATH}:45 (FN-02) の \`functional/immutable-data\` はアプリ向け・keel 本体のいずれのプリセットでも有効になっていません。${FIX_GUIDANCE}`,
    ]);
  });

  it('例外表のルールが有効になった場合と文書から消えた場合を検出する', () => {
    const violations = evaluateExternalRules({
      references: [{ id: 'FN-02', line: 45, ruleName: 'functional/no-let' }],
      appPresets: sampleAppPresets,
      repoPresets: sampleRepoPresets,
      exceptions: new Map([
        ['functional/no-let', 'すでに有効化済み'],
        ['functional/immutable-data', '文書から消えた'],
      ]),
    });

    expect(violations).toEqual([
      '例外表の `functional/no-let` はアプリ向けプリセットで有効になりました。例外表から削除してください。',
      `例外表の \`functional/immutable-data\` は ${ANTIPATTERNS_DOC_PATH} から消えています。古い例外を残さず例外表から削除してください。`,
    ]);
  });

  it('接頭辞なしの functional ルール（prefer-immutable-types）が ESLint で有効化された場合、例外表の違反として検出する', () => {
    const violations = evaluateExternalRules({
      references: [{ id: 'TS-12', line: 22, ruleName: 'prefer-immutable-types' }],
      appPresets: {
        eslintEnabled: new Set(['functional/prefer-immutable-types']),
        oxlintEnabled: new Set(),
      },
      repoPresets: {
        eslintEnabled: new Set(),
        oxlintEnabled: new Set(),
      },
      exceptions: new Map([['prefer-immutable-types', '型情報が必要なため未有効化']]),
    });

    expect(violations).toEqual([
      '例外表の `prefer-immutable-types` はアプリ向けプリセットで有効になりました。例外表から削除してください。',
    ]);
  });

  it('extractExternalRulesFromAntipatterns は @keel/ ルール・プリセット名・ツール名を除外し外部ルールだけを取り出す', () => {
    const sample = [
      '| ID | 疑うこと | なぜ壊れるか | ラチェット候補 |',
      '|---|---|---|---|',
      '| FN-02 | ... | ... | `functional/no-let`、`functional/immutable-data`、`prefer-const` |',
      '| DOM-08 | ... | ... | `@keel/require-idempotency-key`（`strict`）、`dependency-cruiser`、`fast-check` |',
    ].join('\n');

    const extracted = extractExternalRulesFromAntipatterns({
      content: sample,
      knownBareRules: new Set(['prefer-const', 'strict']),
    });

    expect(extracted).toEqual([
      { id: 'FN-02', line: 3, ruleName: 'functional/no-let' },
      { id: 'FN-02', line: 3, ruleName: 'functional/immutable-data' },
      { id: 'FN-02', line: 3, ruleName: 'prefer-const' },
    ]);
  });
});
