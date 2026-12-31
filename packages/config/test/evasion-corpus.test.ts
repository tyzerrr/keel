import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rules as registeredKeelRules } from '@keel/eslint-plugin';
import { ESLint, type Linter } from 'eslint';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { newKeelEslintConfig } from '../presets/eslint.config.mjs';
import {
  BASELINE_CASES,
  CLOSED_EVASION_CASES,
  KERNEL_R5_REGRESSION_CASES,
} from './evasion-corpus/closed-cases.ts';
import {
  CANDIDATE_BAN_COMPARISON_CASES,
  ENCLOSURE_DEPCRUISE_CASES,
  ENCLOSURE_IMMUTABILITY_CASES,
  INTENTIONAL_LIMIT_CASES,
  RULE_OUT_OF_SCOPE_CASES,
  RULE_SCOPE_LIMIT_CASES,
  TEST_LAYER_DEPCRUISE_CASES,
} from './evasion-corpus/intentional-limits.ts';
import { OPEN_EVASION_CASES } from './evasion-corpus/open-cases.ts';
import { OUTSIDE_LINT_CASES } from './evasion-corpus/outside-lint-cases.ts';

type GuardedRule =
  | '@keel/no-raw-db'
  | '@keel/no-physical-delete'
  | '@keel/no-unparameterized-sql'
  | '@keel/no-swallowed-result'
  | '@keel/no-event-read-in-deferred-callback'
  | '@keel/no-raw-route-registration'
  | '@keel/no-parallel-queries-in-transaction'
  | 'no-restricted-imports';

type LintedCase = {
  readonly name: string;
  readonly technique: string;
  readonly filePath: string;
  readonly code: string;
};

type CorpusCase = LintedCase & {
  readonly guardedRule: GuardedRule;
};

type OutsideLintStop = {
  readonly stoppedBy: '型' | 'createKeelApp' | 'import 禁止';
  readonly evidence: { readonly file: string; readonly title: string; readonly row?: string };
};

type OutsideLintCase = LintedCase & {
  readonly lintRules: readonly string[];
  readonly stops: readonly OutsideLintStop[];
};

type ClosedCorpusCase = CorpusCase & {
  readonly expectedRules: readonly string[];
};

type IntentionalLimitCase = CorpusCase & {
  readonly rowLabel: string;
  readonly enclosures: readonly string[];
};

type RuleScopeLimitCase = CorpusCase & {
  readonly reason: string;
};

type RuleOutOfScopeCase = CorpusCase & {
  readonly reason: string;
  readonly measuredWith: string;
  readonly reviewWhen: string;
  readonly measurementTest: { readonly file: string; readonly title: string };
};

type DepcruiseCase = {
  readonly name: string;
  readonly fromPath: string;
  readonly expectedRule: string;
  readonly files: Readonly<Record<string, string>>;
};

type DepcruiseEnclosureCase = DepcruiseCase & {
  readonly enclosure: `囲い (${'i' | 'iii'}): ${string}`;
};

type DepcruiseTechniqueCase = DepcruiseCase & {
  readonly technique: string;
};

type CandidateBanComparisonCase = CorpusCase & {
  readonly candidate: string;
  readonly messageFragment: string;
  readonly beforeStatus: 'open' | 'closed';
  readonly expectedBeforeRules: readonly string[];
  readonly expectedAfterRule: string;
};

type OpenCorpusCase = CorpusCase & {
  readonly origin: 'required-category' | 'wide-exploration' | 'poc-incident';
  readonly recommendedFix: 'a-config-ban' | 'b-rule-untraced' | 'c-kernel-trace';
};

type PresetInspection = {
  readonly eslintMessages: readonly Linter.LintMessage[];
  readonly oxlintRules: readonly string[];
  readonly allRules: readonly string[];
};

const configPackageDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(configPackageDir, '..', '..');
const presetsDir = join(configPackageDir, 'presets');
const oxlintBin = join(configPackageDir, 'node_modules', '.bin', 'oxlint');
const depcruiseBin = join(configPackageDir, 'node_modules', '.bin', 'depcruise');
const depcruisePresetPath = join(presetsDir, 'dependency-cruiser.cjs');

const OxlintReportSchema = z.object({
  diagnostics: z.array(
    z.object({
      code: z.string(),
      filename: z.string(),
      severity: z.string(),
    }),
  ),
});

const DepcruiseReportSchema = z.object({
  summary: z.object({
    violations: z.array(
      z.object({
        from: z.string(),
        rule: z.object({ name: z.string() }),
      }),
    ),
  }),
});

const appEslint = new ESLint({
  cwd: '/repo',
  overrideConfigFile: true,
  overrideConfig: newKeelEslintConfig(),
});

const isEnabledRuleEntry = (entry: Linter.RuleEntry | undefined): boolean => {
  const severity = Array.isArray(entry) ? entry[0] : entry;
  return severity !== undefined && severity !== 'off' && severity !== 0;
};

const PRESET_RULE_NAMES: ReadonlySet<string> = new Set(
  newKeelEslintConfig().flatMap(({ rules }) =>
    Object.entries(rules ?? {}).flatMap(([name, entry]) =>
      isEnabledRuleEntry(entry) ? [name] : [],
    ),
  ),
);

const KEEL_RULE_NAMES: ReadonlySet<string> = new Set(
  Object.keys(registeredKeelRules).map((name) => `@keel/${name}`),
);

const listUnknownGuardedRules = (
  cases: readonly Pick<CorpusCase, 'name' | 'guardedRule'>[],
): readonly string[] =>
  cases.flatMap(({ name, guardedRule }) =>
    KEEL_RULE_NAMES.has(guardedRule) || PRESET_RULE_NAMES.has(guardedRule)
      ? []
      : [`${name}: ${guardedRule}`],
  );

const GUARDED_CASES: readonly CorpusCase[] = [
  ...BASELINE_CASES,
  ...CLOSED_EVASION_CASES,
  ...KERNEL_R5_REGRESSION_CASES,
  ...INTENTIONAL_LIMIT_CASES,
  ...RULE_SCOPE_LIMIT_CASES,
  ...RULE_OUT_OF_SCOPE_CASES,
  ...ENCLOSURE_IMMUTABILITY_CASES,
  ...CANDIDATE_BAN_COMPARISON_CASES,
  ...OPEN_EVASION_CASES,
];

const ALL_OXLINT_CASES: readonly LintedCase[] = [...GUARDED_CASES, ...OUTSIDE_LINT_CASES];

const listOutsideLintStops = (
  cases: readonly OutsideLintCase[],
): readonly (readonly [string, OutsideLintStop['stoppedBy'], string, OutsideLintStop])[] =>
  cases.flatMap(({ name, stops }) =>
    stops.map(
      (stop) => [name, stop.stoppedBy, stop.evidence.row ?? stop.evidence.title, stop] as const,
    ),
  );

const runOxlintBatch = (
  cases: readonly LintedCase[],
): {
  readonly workspaceDir: string;
  readonly rulesByCase: ReadonlyMap<string, readonly string[]>;
} => {
  const workspaceDir = mkdtempSync(join(tmpdir(), 'keel-evasion-corpus-oxlint-'));
  const installedPresetsDir = join(workspaceDir, 'node_modules', '@keel', 'config', 'presets');
  mkdirSync(installedPresetsDir, { recursive: true });
  copyFileSync(join(presetsDir, 'oxlint.json'), join(installedPresetsDir, 'oxlint.json'));
  writeFileSync(
    join(workspaceDir, 'oxlint.json'),
    JSON.stringify({
      extends: ['./node_modules/@keel/config/presets/oxlint.json'],
      ignorePatterns: ['**/dist/**', '**/node_modules/**'],
    }),
  );

  const caseNameByRelPath = new Map<string, string>();
  const relPaths: string[] = [];
  for (const item of cases) {
    const relPath = join('cases', item.name, item.filePath);
    const absPath = join(workspaceDir, relPath);
    mkdirSync(dirname(absPath), { recursive: true });
    writeFileSync(absPath, item.code);
    caseNameByRelPath.set(relPath, item.name);
    relPaths.push(relPath);
  }

  const result = spawnSync(
    oxlintBin,
    ['-c', 'oxlint.json', '-f', 'json', '--deny-warnings', ...relPaths],
    {
      cwd: workspaceDir,
      encoding: 'utf8',
    },
  );
  if (result.error !== undefined) {
    throw new Error(`oxlint の起動に失敗しました: ${result.error.message}`);
  }
  const report = OxlintReportSchema.parse(JSON.parse(result.stdout));
  const grouped = new Map<string, Set<string>>();
  for (const diagnostic of report.diagnostics) {
    const caseName = caseNameByRelPath.get(diagnostic.filename);
    if (caseName === undefined) {
      continue;
    }
    const rules = grouped.get(caseName) ?? new Set<string>();
    rules.add(diagnostic.code);
    grouped.set(caseName, rules);
  }
  return {
    workspaceDir,
    rulesByCase: new Map(
      [...grouped.entries()].map(([name, rules]) => [name, [...rules].toSorted()]),
    ),
  };
};

const runDepcruiseCase = (item: DepcruiseCase, workspacesToClean: string[]): readonly string[] => {
  const workspaceDir = mkdtempSync(join(tmpdir(), 'keel-evasion-corpus-depcruise-'));
  workspacesToClean.push(workspaceDir);
  for (const [relPath, content] of Object.entries(item.files)) {
    const absPath = join(workspaceDir, relPath);
    mkdirSync(dirname(absPath), { recursive: true });
    writeFileSync(absPath, content);
  }
  const result = spawnSync(
    depcruiseBin,
    ['--config', depcruisePresetPath, '--output-type', 'json', item.fromPath],
    {
      cwd: workspaceDir,
      encoding: 'utf8',
    },
  );
  if (result.error !== undefined) {
    throw new Error(`depcruise の起動に失敗しました: ${result.error.message}`);
  }
  const report = DepcruiseReportSchema.parse(JSON.parse(result.stdout));
  return [
    ...new Set(
      report.summary.violations
        .filter(({ from }) => from === item.fromPath)
        .map(({ rule }) => rule.name),
    ),
  ].toSorted();
};

const inspectCase = async (
  item: LintedCase,
  oxlintRulesByCase: ReadonlyMap<string, readonly string[]>,
): Promise<PresetInspection> => {
  const results = await appEslint.lintText(item.code, { filePath: `/repo/${item.filePath}` });
  const eslintMessages = results.flatMap(({ messages }) => messages);
  const fatalMessages = eslintMessages.filter((message) => message.fatal === true);
  expect(fatalMessages).toEqual([]);
  const eslintRules = eslintMessages.flatMap(({ ruleId }) => (ruleId === null ? [] : [ruleId]));
  const oxlintRules = oxlintRulesByCase.get(item.name) ?? [];
  return {
    eslintMessages,
    oxlintRules,
    allRules: [...new Set([...eslintRules, ...oxlintRules])].toSorted(),
  };
};

describe('evasion-corpus: 検査すり抜けコーパス', () => {
  const workspacesToClean: string[] = [];
  const oxlintByCase = new Map<string, readonly string[]>();

  beforeAll(() => {
    const batch = runOxlintBatch(ALL_OXLINT_CASES);
    workspacesToClean.push(batch.workspaceDir);
    for (const [name, rules] of batch.rulesByCase) {
      oxlintByCase.set(name, rules);
    }
  });

  afterAll(() => {
    for (const dir of workspacesToClean.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('コーパス内のケース名が重複していない', () => {
    const names = [
      ...ALL_OXLINT_CASES.map(({ name }) => name),
      ...ENCLOSURE_DEPCRUISE_CASES.map(({ name }) => name),
      ...TEST_LAYER_DEPCRUISE_CASES.map(({ name }) => name),
    ];
    expect(new Set(names).size).toBe(names.length);
  });

  it('全行の guardedRule が、登録済みの @keel/ ルールか、アプリ用プリセットで有効なルールである', () => {
    expect(KEEL_RULE_NAMES.size).toBeGreaterThan(0);
    expect(PRESET_RULE_NAMES.size).toBeGreaterThan(0);
    expect(listUnknownGuardedRules(GUARDED_CASES)).toEqual([]);
  });

  describe('基準確認: 各ルールの素直な違反がそれぞれのルール自身に検出される', () => {
    it.each(BASELINE_CASES)(
      '$name ($guardedRule) は期待どおり検出される',
      async (item: ClosedCorpusCase) => {
        const result = await inspectCase(item, oxlintByCase);
        expect(result.allRules).toEqual(expect.arrayContaining([...item.expectedRules]));
      },
    );
  });

  describe('ふさがっている手口: アプリ用プリセット（ESLint + oxlint）で報告される', () => {
    it.each(CLOSED_EVASION_CASES)(
      '$name [$guardedRule / $technique] は期待ルールを含む報告を出す',
      async (item: ClosedCorpusCase) => {
        const result = await inspectCase(item, oxlintByCase);
        expect(result.allRules).toEqual(expect.arrayContaining([...item.expectedRules]));
      },
    );
  });

  describe('fix-kernel-r5 指摘 F26〜F33 の再現コード（直った後の期待で固定）', () => {
    it.each(KERNEL_R5_REGRESSION_CASES)(
      '$name [$technique] は期待ルールを含む報告を出す',
      async (item: ClosedCorpusCase) => {
        const result = await inspectCase(item, oxlintByCase);
        expect(result.allRules).toEqual(expect.arrayContaining([...item.expectedRules]));
      },
    );
  });

  describe('核の「意図した制限」（(D) の 5 行と 3 つの囲い）', () => {
    it('HQ が承認した意図した制限の行数が 5 行で固定されている', () => {
      expect(INTENTIONAL_LIMIT_CASES).toHaveLength(5);
    });

    it.each(INTENTIONAL_LIMIT_CASES)(
      '$name [$rowLabel]: 呼び出し側ファイル単体では核が追わず報告 0 件（前提: 3 つの囲いで書き換え側を塞ぐ）',
      async (item: IntentionalLimitCase) => {
        expect(item.enclosures.length).toBeGreaterThanOrEqual(3);
        const result = await inspectCase(item, oxlintByCase);
        expect(result.allRules).toEqual([]);
      },
    );

    it.each(ENCLOSURE_IMMUTABILITY_CASES)(
      '$name [$technique] は ESLint で書き換え側を禁止する',
      async (item: ClosedCorpusCase) => {
        const result = await inspectCase(item, oxlintByCase);
        expect(result.allRules).toEqual(expect.arrayContaining([...item.expectedRules]));
      },
    );

    it.each(ENCLOSURE_DEPCRUISE_CASES)(
      '$name [$enclosure] は dependency-cruiser で禁止する',
      (item: DepcruiseEnclosureCase) => {
        const violatedRules = runDepcruiseCase(item, workspacesToClean);
        expect(violatedRules).toEqual(expect.arrayContaining([item.expectedRule]));
      },
    );
  });

  describe('テストの層: アプリ用プリセットの dependency-cruiser で報告される', () => {
    it.each(TEST_LAYER_DEPCRUISE_CASES)(
      '$name [$technique] は dependency-cruiser で禁止する',
      (item: DepcruiseTechniqueCase) => {
        const violatedRules = runDepcruiseCase(item, workspacesToClean);
        expect(violatedRules).toEqual(expect.arrayContaining([item.expectedRule]));
      },
    );
  });

  describe('ルールごとの「意図した制限」（ルールの範囲の外と決めた形。3 つの囲いの対象ではない）', () => {
    it('意図した制限の件数が diff で追跡できるよう固定されている', () => {
      expect(RULE_SCOPE_LIMIT_CASES).toHaveLength(12);
    });

    it.each(RULE_SCOPE_LIMIT_CASES)(
      '$name [$guardedRule / $technique] は報告 0 件（理由: $reason）',
      async (item: RuleScopeLimitCase) => {
        const result = await inspectCase(item, oxlintByCase);
        expect(result.allRules).toEqual([]);
      },
    );
  });

  describe('ルールごとの「意図した対象外」（落ちないコードなので、報告しないのが正しい形）', () => {
    it('意図した対象外の件数が diff で追跡できるよう固定されている', () => {
      expect(RULE_OUT_OF_SCOPE_CASES).toHaveLength(1);
    });

    it.each(RULE_OUT_OF_SCOPE_CASES)(
      '$name [$guardedRule / $technique] は報告 0 件（理由: $reason。$measuredWith で実測。$reviewWhen）',
      async (item: RuleOutOfScopeCase) => {
        const result = await inspectCase(item, oxlintByCase);
        expect(result.allRules).toEqual([]);
      },
    );

    it.each(RULE_OUT_OF_SCOPE_CASES)(
      '$name の根拠の実測テスト（$measurementTest.file）が残っている',
      ({ measurementTest, guardedRule }: RuleOutOfScopeCase) => {
        const source = readFileSync(join(repoRoot, measurementTest.file), 'utf8');
        expect(source).toContain(`it('${measurementTest.title}'`);
        expect(source).toContain(guardedRule);
      },
    );
  });

  describe('禁止の候補 2 つ（ビルトイン同名束縛・動的キーメソッド呼び出し）が入る前と後の期待', () => {
    it.each(CANDIDATE_BAN_COMPARISON_CASES)(
      '$name [$candidate]: 導入前は $beforeStatus、導入後は $expectedAfterRule でふさがる',
      async (item: CandidateBanComparisonCase) => {
        const result = await inspectCase(item, oxlintByCase);
        const candidateBanHits = result.eslintMessages.filter(
          (message) =>
            message.ruleId === item.expectedAfterRule &&
            message.message.includes(item.messageFragment),
        );
        expect(candidateBanHits.length).toBeGreaterThan(0);

        const rulesBeforeCandidateBan = [
          ...new Set([
            ...result.eslintMessages
              .filter(
                (message) =>
                  !(
                    message.ruleId === item.expectedAfterRule &&
                    message.message.includes(item.messageFragment)
                  ),
              )
              .flatMap(({ ruleId }) => (ruleId === null ? [] : [ruleId])),
            ...result.oxlintRules,
          ]),
        ].toSorted();

        if (item.beforeStatus === 'open') {
          expect(rulesBeforeCandidateBan).toEqual([]);
        } else {
          expect(rulesBeforeCandidateBan).toEqual(
            expect.arrayContaining([...item.expectedBeforeRules]),
          );
        }
      },
    );
  });

  describe('Lint の外で止まる形（自分で書いた openapi の型にルート設定を渡す。型・createKeelApp・import 禁止が止める）', () => {
    it('Lint の外で止まる形の件数が diff で追跡できるよう固定されている', () => {
      expect(OUTSIDE_LINT_CASES).toHaveLength(8);
    });

    it.each(OUTSIDE_LINT_CASES)(
      '$name [$technique] は型・createKeelApp・import 禁止のすべてが止める',
      ({ stops }: OutsideLintCase) => {
        expect(new Set(stops.map(({ stoppedBy }) => stoppedBy))).toEqual(
          new Set(['型', 'createKeelApp', 'import 禁止']),
        );
      },
    );

    it.each(OUTSIDE_LINT_CASES)(
      '$name [$technique] の Lint の報告は $lintRules だけ（増えたら、Lint で閉じた行へ移す）',
      async (item: OutsideLintCase) => {
        const result = await inspectCase(item, oxlintByCase);
        expect(result.allRules).toEqual(item.lintRules);
      },
    );

    it.each(listOutsideLintStops(OUTSIDE_LINT_CASES))(
      '%s を%sで止める証拠のテスト（%s）が残っている',
      (_name, _stoppedBy, _title, { evidence }) => {
        const source = readFileSync(join(repoRoot, evidence.file), 'utf8');
        if (evidence.row === undefined) {
          expect(source).toContain(`it('${evidence.title}'`);
          return;
        }
        expect(source).toContain(`)('${evidence.title}'`);
        expect(source.split(`'${evidence.row}',`)).toHaveLength(2);
      },
    );
  });

  describe('開いている穴の一覧（アプリ用プリセットを通過するすり抜け）', () => {
    it('開いている穴の件数が diff で追跡できるよう固定されている（必須カテゴリ 10 件 + 広い探索 20 件 + PoC で起きた形 2 件 = 32 件）', () => {
      const requiredCount = OPEN_EVASION_CASES.filter(
        ({ origin }) => origin === 'required-category',
      ).length;
      const wideCount = OPEN_EVASION_CASES.filter(
        ({ origin }) => origin === 'wide-exploration',
      ).length;
      const pocIncidentCount = OPEN_EVASION_CASES.filter(
        ({ origin }) => origin === 'poc-incident',
      ).length;
      expect({
        total: OPEN_EVASION_CASES.length,
        requiredCount,
        wideCount,
        pocIncidentCount,
      }).toEqual({
        total: 32,
        requiredCount: 10,
        wideCount: 20,
        pocIncidentCount: 2,
      });
    });

    it('開いている穴の guardedRule ごとに、同じ filePath の基準確認の行がある', () => {
      const baselineKeys = new Set(
        BASELINE_CASES.map(({ guardedRule, filePath }) => `${guardedRule} @ ${filePath}`),
      );
      expect(
        OPEN_EVASION_CASES.flatMap(({ name, guardedRule, filePath }) =>
          baselineKeys.has(`${guardedRule} @ ${filePath}`)
            ? []
            : [`${name}: ${guardedRule} @ ${filePath}`],
        ),
      ).toEqual([]);
    });

    it.each(OPEN_EVASION_CASES)(
      '$name [$guardedRule / $technique] は現状アプリ用プリセットで報告 0 件（ふさがったら閉塞一覧へ移す）',
      async (item: OpenCorpusCase) => {
        const result = await inspectCase(item, oxlintByCase);
        expect(result.allRules).toEqual([]);
      },
    );
  });
});
