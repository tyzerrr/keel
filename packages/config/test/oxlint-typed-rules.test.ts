import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

const testDir = dirname(fileURLToPath(import.meta.url));
const configPackageDir = resolve(testDir, '..');
const repoRoot = resolve(configPackageDir, '../..');
const presetConfigPath = join(configPackageDir, 'presets', 'oxlint.json');
const rootConfigPath = join(repoRoot, 'oxlint.json');
const oxlintBin = join(configPackageDir, 'node_modules', '.bin', 'oxlint');

const OxlintRuleEntrySchema = z.object({
  scope: z.string().min(1),
  value: z.string().min(1),
  type_aware: z.boolean(),
});

const OxlintRulesOutputSchema = z.array(OxlintRuleEntrySchema);

const OxlintOverrideSchema = z.object({
  files: z.array(z.string()),
  rules: z.record(z.string(), z.unknown()).optional(),
});

const OxlintConfigSchema = z
  .object({
    extends: z.array(z.string()).optional(),
    rules: z.record(z.string(), z.unknown()).optional(),
    overrides: z.array(OxlintOverrideSchema).optional(),
  })
  .catchall(z.unknown());

type OxlintConfig = z.infer<typeof OxlintConfigSchema>;
type OxlintOverride = z.infer<typeof OxlintOverrideSchema>;

const EXPECTED_ENABLED_TYPED_RULES: Readonly<Record<string, unknown>> = {
  'typescript/no-floating-promises': ['error', { checkThenables: true, ignoreVoid: true }],
  'typescript/no-misused-promises': 'error',
};

const readOxlintConfig = (configPath: string): OxlintConfig =>
  OxlintConfigSchema.parse(JSON.parse(readFileSync(configPath, 'utf8')));

const resolveMergedRules = (configPath: string): Readonly<Record<string, unknown>> => {
  const config = readOxlintConfig(configPath);
  const baseDir = dirname(configPath);
  const extendedEntries = (config.extends ?? []).flatMap((relativeExtends) =>
    Object.entries(resolveMergedRules(resolve(baseDir, relativeExtends))),
  );
  return Object.fromEntries([...extendedEntries, ...Object.entries(config.rules ?? {})]);
};

type OxlintRuleCatalog = {
  readonly allRules: readonly string[];
  readonly typeAwareRules: readonly string[];
};

const listOxlintRules = (): OxlintRuleCatalog => {
  const result = spawnSync(oxlintBin, ['--rules', '-f', 'json'], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  if (result.error !== undefined) {
    throw new Error(`Failed to execute oxlint --rules: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(
      `oxlint --rules exited with ${String(result.status)}\nstderr:\n${result.stderr}`,
    );
  }
  const parsed = OxlintRulesOutputSchema.parse(JSON.parse(result.stdout));
  return {
    allRules: parsed
      .map((entry) => `${entry.scope}/${entry.value}`)
      .sort((a, b) => a.localeCompare(b)),
    typeAwareRules: parsed
      .filter((entry) => entry.type_aware)
      .map((entry) => `${entry.scope}/${entry.value}`)
      .sort((a, b) => a.localeCompare(b)),
  };
};

const classifyRuleSetting = (
  setting: unknown,
):
  | { readonly kind: 'off' }
  | { readonly kind: 'error'; readonly raw: unknown }
  | { readonly kind: 'invalid' } => {
  if (setting === 'off') {
    return { kind: 'off' };
  }
  if (setting === 'error') {
    return { kind: 'error', raw: setting };
  }
  if (Array.isArray(setting) && setting.length >= 1 && setting[0] === 'error') {
    return { kind: 'error', raw: setting };
  }
  return { kind: 'invalid' };
};

const checkTypedRuleCoverage = ({
  label,
  typeAwareRules,
  rules,
}: {
  readonly label: string;
  readonly typeAwareRules: readonly string[];
  readonly rules: Readonly<Record<string, unknown>>;
}): readonly string[] =>
  typeAwareRules.flatMap((ruleName) => {
    if (!Object.hasOwn(rules, ruleName)) {
      return [
        `${label}: 型つきルール "${ruleName}" が明記されていません ("error" または "off" を明記してください)`,
      ];
    }
    const classification = classifyRuleSetting(rules[ruleName]);
    if (classification.kind === 'invalid') {
      return [
        `${label}: 型つきルール "${ruleName}" の設定が "error" / ["error", ...] / "off" ではありません (実際: ${JSON.stringify(rules[ruleName])})`,
      ];
    }
    return [];
  });

const extractEnabledTypedRules = ({
  typeAwareRules,
  rules,
}: {
  readonly typeAwareRules: readonly string[];
  readonly rules: Readonly<Record<string, unknown>>;
}): Readonly<Record<string, unknown>> =>
  Object.fromEntries(
    typeAwareRules.flatMap((ruleName) => {
      const classification = classifyRuleSetting(rules[ruleName]);
      return classification.kind === 'error' ? [[ruleName, classification.raw]] : [];
    }),
  );

const checkTypedRuleParity = ({
  typeAwareRules,
  presetRules,
  rootRules,
  rootOverrides,
}: {
  readonly typeAwareRules: readonly string[];
  readonly presetRules: Readonly<Record<string, unknown>>;
  readonly rootRules: Readonly<Record<string, unknown>>;
  readonly rootOverrides: readonly OxlintOverride[];
}): readonly string[] => {
  const presetEnabled = extractEnabledTypedRules({ typeAwareRules, rules: presetRules });
  const rootEnabled = extractEnabledTypedRules({ typeAwareRules, rules: rootRules });

  const allEnabledNames = [
    ...new Set([...Object.keys(presetEnabled), ...Object.keys(rootEnabled)]),
  ].sort((a, b) => a.localeCompare(b));

  const parityViolations = allEnabledNames.flatMap((ruleName) => {
    const inPreset = Object.hasOwn(presetEnabled, ruleName);
    const inRoot = Object.hasOwn(rootEnabled, ruleName);
    if (!inPreset || !inRoot) {
      return [
        `有効な型つきルール "${ruleName}" がプリセット (${inPreset ? '有効' : '無効'}) とルート (${inRoot ? '有効' : '無効'}) で一致していません`,
      ];
    }
    const presetSerialized = JSON.stringify(presetEnabled[ruleName]);
    const rootSerialized = JSON.stringify(rootEnabled[ruleName]);
    if (presetSerialized !== rootSerialized) {
      return [
        `有効な型つきルール "${ruleName}" のオプションがプリセット (${presetSerialized}) とルート (${rootSerialized}) で一致していません`,
      ];
    }
    return [];
  });

  const overrideViolations = rootOverrides.flatMap((override) =>
    Object.entries(override.rules ?? {})
      .filter(
        ([ruleName, setting]) =>
          Object.hasOwn(presetEnabled, ruleName) && classifyRuleSetting(setting).kind !== 'error',
      )
      .map(
        ([ruleName]) =>
          `ルート oxlint.json の overrides (${override.files.join(', ')}) で有効な型つきルール "${ruleName}" が無効化されています`,
      ),
  );

  return [...parityViolations, ...overrideViolations];
};

const ruleShortName = (ruleName: string): string => ruleName.slice(ruleName.lastIndexOf('/') + 1);

const checkTypedRuleAliases = ({
  allRules,
  typeAwareRules,
  config,
}: {
  readonly allRules: readonly string[];
  readonly typeAwareRules: readonly string[];
  readonly config: OxlintConfig;
}): readonly string[] => {
  const canonicalNames = new Set(allRules);
  const typedByShortName = new Map(
    typeAwareRules.map((ruleName): readonly [string, string] => [
      ruleShortName(ruleName),
      ruleName,
    ]),
  );
  return [config.rules ?? {}, ...(config.overrides ?? []).map(({ rules }) => rules ?? {})]
    .flatMap((rules) => Object.keys(rules))
    .flatMap((key) => {
      const typedRule = typedByShortName.get(ruleShortName(key));
      return typedRule === undefined || canonicalNames.has(key)
        ? []
        : [`型つきルールの別名 "${key}" は使えません。正式名 "${typedRule}" で書いてください`];
    });
};

describe('型つきルール明示ラチェットの単体テスト', () => {
  const sampleTypedRules = ['typescript/no-floating-promises', 'typescript/no-misused-promises'];

  it('未記載や warn 設定の型つきルールを違反として検出する', () => {
    const violations = checkTypedRuleCoverage({
      label: 'preset',
      typeAwareRules: sampleTypedRules,
      rules: {
        'typescript/no-floating-promises': 'warn',
      },
    });

    expect(violations).toEqual([
      'preset: 型つきルール "typescript/no-floating-promises" の設定が "error" / ["error", ...] / "off" ではありません (実際: "warn")',
      'preset: 型つきルール "typescript/no-misused-promises" が明記されていません ("error" または "off" を明記してください)',
    ]);
  });

  it('プリセットとルートで有効な型つきルールやオプションが食い違う場合を検出する', () => {
    const violations = checkTypedRuleParity({
      typeAwareRules: sampleTypedRules,
      presetRules: {
        'typescript/no-floating-promises': ['error', { checkThenables: true, ignoreVoid: true }],
        'typescript/no-misused-promises': 'off',
      },
      rootRules: {
        'typescript/no-floating-promises': ['error', { checkThenables: false, ignoreVoid: true }],
        'typescript/no-misused-promises': 'error',
      },
      rootOverrides: [
        {
          files: ['packages/cli/**'],
          rules: { 'typescript/no-floating-promises': 'off' },
        },
      ],
    });

    expect(violations).toEqual([
      '有効な型つきルール "typescript/no-floating-promises" のオプションがプリセット (["error",{"checkThenables":true,"ignoreVoid":true}]) とルート (["error",{"checkThenables":false,"ignoreVoid":true}]) で一致していません',
      '有効な型つきルール "typescript/no-misused-promises" がプリセット (無効) とルート (有効) で一致していません',
      'ルート oxlint.json の overrides (packages/cli/**) で有効な型つきルール "typescript/no-floating-promises" が無効化されています',
    ]);
  });

  it('全型つきルールが error/off で明記されプリセットとルートが一致すれば違反 0 件で通る', () => {
    const rules = {
      'typescript/no-floating-promises': ['error', { checkThenables: true, ignoreVoid: true }],
      'typescript/no-misused-promises': 'off',
    };

    expect(
      checkTypedRuleCoverage({ label: 'preset', typeAwareRules: sampleTypedRules, rules }),
    ).toEqual([]);
    expect(
      checkTypedRuleParity({
        typeAwareRules: sampleTypedRules,
        presetRules: rules,
        rootRules: rules,
        rootOverrides: [],
      }),
    ).toEqual([]);
  });

  describe('checkTypedRuleAliases', () => {
    const sampleAllRules = [
      'eslint/require-await',
      'typescript/no-floating-promises',
      'typescript/no-misused-promises',
      'typescript/require-await',
    ];
    const sampleAliasTypedRules = [
      'typescript/no-floating-promises',
      'typescript/no-misused-promises',
      'typescript/require-await',
    ];

    it('overrides の短縮別名 no-floating-promises を違反として検出する', () => {
      const violations = checkTypedRuleAliases({
        allRules: sampleAllRules,
        typeAwareRules: sampleAliasTypedRules,
        config: {
          overrides: [
            {
              files: ['**/*.test.ts'],
              rules: { 'no-floating-promises': 'off' },
            },
          ],
        },
      });

      expect(violations).toEqual([
        '型つきルールの別名 "no-floating-promises" は使えません。正式名 "typescript/no-floating-promises" で書いてください',
      ]);
    });

    it('rules の短縮別名 no-floating-promises を違反として検出する', () => {
      const violations = checkTypedRuleAliases({
        allRules: sampleAllRules,
        typeAwareRules: sampleAliasTypedRules,
        config: {
          rules: { 'no-floating-promises': 'off' },
        },
      });

      expect(violations).toEqual([
        '型つきルールの別名 "no-floating-promises" は使えません。正式名 "typescript/no-floating-promises" で書いてください',
      ]);
    });

    it('rules の @typescript-eslint/no-floating-promises を違反として検出する', () => {
      const violations = checkTypedRuleAliases({
        allRules: sampleAllRules,
        typeAwareRules: sampleAliasTypedRules,
        config: {
          rules: { '@typescript-eslint/no-floating-promises': 'off' },
        },
      });

      expect(violations).toEqual([
        '型つきルールの別名 "@typescript-eslint/no-floating-promises" は使えません。正式名 "typescript/no-floating-promises" で書いてください',
      ]);
    });

    it('同じ短い名前を持つ別スコープの正式名 eslint/require-await や非型つきルールの別名は違反にしない', () => {
      const violations = checkTypedRuleAliases({
        allRules: sampleAllRules,
        typeAwareRules: sampleAliasTypedRules,
        config: {
          rules: {
            'eslint/require-await': 'off',
            'typescript/no-floating-promises': 'error',
          },
          overrides: [
            {
              files: ['**/*.test.ts'],
              rules: { 'no-underscore-dangle': 'off' },
            },
          ],
        },
      });

      expect(violations).toEqual([]);
    });
  });
});

describe('実バイナリの oxlint 型つきルール一覧ラチェット', () => {
  const { allRules, typeAwareRules } = listOxlintRules();
  const presetConfig = readOxlintConfig(presetConfigPath);
  const presetRules = resolveMergedRules(presetConfigPath);
  const rootConfig = readOxlintConfig(rootConfigPath);
  const rootRules = resolveMergedRules(rootConfigPath);

  it('oxlint --rules -f json から type_aware: true のルール一覧を取得できる', () => {
    expect(typeAwareRules.length).toBeGreaterThanOrEqual(62);
    expect(typeAwareRules).toContain('typescript/no-floating-promises');
    expect(typeAwareRules).toContain('typescript/no-misused-promises');
  });

  it('プリセットとルートの設定に全 type_aware ルールが error または off で明記されている', () => {
    expect(
      checkTypedRuleCoverage({
        label: 'packages/config/presets/oxlint.json',
        typeAwareRules,
        rules: presetRules,
      }),
    ).toEqual([]);
    expect(
      checkTypedRuleCoverage({
        label: 'oxlint.json',
        typeAwareRules,
        rules: rootRules,
      }),
    ).toEqual([]);
  });

  it('プリセットとルートの設定で型つきルールを別名で指定していない', () => {
    expect(checkTypedRuleAliases({ allRules, typeAwareRules, config: presetConfig })).toEqual([]);
    expect(checkTypedRuleAliases({ allRules, typeAwareRules, config: rootConfig })).toEqual([]);
  });

  it('プリセットとルートの設定で有効な型つきルールとオプションが一致している', () => {
    expect(rootConfig.extends).toContain('./packages/config/presets/oxlint.json');
    expect(
      checkTypedRuleParity({
        typeAwareRules,
        presetRules,
        rootRules,
        rootOverrides: rootConfig.overrides ?? [],
      }),
    ).toEqual([]);
    expect(extractEnabledTypedRules({ typeAwareRules, rules: presetRules })).toEqual(
      EXPECTED_ENABLED_TYPED_RULES,
    );
    expect(extractEnabledTypedRules({ typeAwareRules, rules: rootRules })).toEqual(
      EXPECTED_ENABLED_TYPED_RULES,
    );
  });
});

describe('実バイナリの typescript/no-misused-promises 検出', () => {
  const OxlintReportSchema = z.object({
    diagnostics: z.array(z.object({ code: z.string(), severity: z.string() })),
  });
  const tsgolintBin = join(repoRoot, 'node_modules', '.bin', 'tsgolint');
  const createdDirs: string[] = [];

  const createTypedWorkspace = (source: string): string => {
    const dir = mkdtempSync(join(tmpdir(), 'keel-oxlint-misused-'));
    createdDirs.push(dir);
    const installedPresetsDir = join(dir, 'node_modules', '@keel', 'config', 'presets');
    mkdirSync(installedPresetsDir, { recursive: true });
    copyFileSync(presetConfigPath, join(installedPresetsDir, 'oxlint.json'));
    writeFileSync(
      join(dir, 'oxlint.json'),
      JSON.stringify({
        extends: ['./node_modules/@keel/config/presets/oxlint.json'],
        ignorePatterns: ['**/dist/**', '**/node_modules/**'],
      }),
    );
    writeFileSync(
      join(dir, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          target: 'ES2024',
          module: 'ESNext',
          moduleResolution: 'Bundler',
          strict: true,
          noEmit: true,
        },
        include: ['src'],
      }),
    );
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(join(dir, 'src', 'sample.ts'), source);
    return dir;
  };

  const runTypedOxlint = (dir: string) => {
    const result = spawnSync(
      oxlintBin,
      ['-c', 'oxlint.json', '--type-aware', '--type-check', '-f', 'json', '--deny-warnings', '.'],
      {
        cwd: dir,
        env: {
          PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
          OXLINT_TSGOLINT_PATH: tsgolintBin,
        },
        encoding: 'utf8',
      },
    );
    return {
      status: result.status,
      diagnostics: OxlintReportSchema.parse(JSON.parse(result.stdout)).diagnostics,
    };
  };

  afterEach(() => {
    for (const dir of createdDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('void を期待するコールバックへの async 関数渡しを typescript(no-misused-promises) で検出する', () => {
    const dir = createTypedWorkspace(
      [
        'const register = (onClick: () => void): void => {',
        '  onClick();',
        '};',
        'const handleAsync = async (): Promise<void> => {',
        '  await Promise.resolve();',
        '};',
        'export const wire = (): void => {',
        '  register(handleAsync);',
        '};',
        '',
      ].join('\n'),
    );

    const { status, diagnostics } = runTypedOxlint(dir);
    expect(status).toBe(1);
    expect(diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'typescript(no-misused-promises)',
          severity: 'error',
        }),
      ]),
    );
  });

  it('void ラッパーで非同期呼び出しを包んだコールバックは許可する', () => {
    const dir = createTypedWorkspace(
      [
        'const register = (onClick: () => void): void => {',
        '  onClick();',
        '};',
        'const handleAsync = async (): Promise<void> => {',
        '  await Promise.resolve();',
        '};',
        'export const wire = (): void => {',
        '  register(() => {',
        '    void handleAsync();',
        '  });',
        '};',
        '',
      ].join('\n'),
    );

    const { status, diagnostics } = runTypedOxlint(dir);
    expect(status).toBe(0);
    expect(diagnostics).toEqual([]);
  });
});
