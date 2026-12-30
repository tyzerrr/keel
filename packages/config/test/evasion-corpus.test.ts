import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint, type Linter } from 'eslint';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { newKeelEslintConfig } from '../presets/eslint.config.mjs';
import {
  BASELINE_CASES,
  CLOSED_EVASION_CASES,
  KERNEL_R5_REGRESSION_CASES,
} from './evasion-corpus/closed-cases.ts';

type GuardedRule =
  | '@keel/no-raw-db'
  | '@keel/no-physical-delete'
  | '@keel/no-unparameterized-sql'
  | '@keel/require-route-auth-middleware';

type CorpusCase = {
  readonly name: string;
  readonly guardedRule: GuardedRule;
  readonly technique: string;
  readonly filePath: string;
  readonly code: string;
};

type ClosedCorpusCase = CorpusCase & {
  readonly expectedRules: readonly string[];
};

type PresetInspection = {
  readonly eslintMessages: readonly Linter.LintMessage[];
  readonly oxlintRules: readonly string[];
  readonly allRules: readonly string[];
};

const configPackageDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const presetsDir = join(configPackageDir, 'presets');
const oxlintBin = join(configPackageDir, 'node_modules', '.bin', 'oxlint');

const OxlintReportSchema = z.object({
  diagnostics: z.array(
    z.object({
      code: z.string(),
      filename: z.string(),
      severity: z.string(),
    }),
  ),
});

const appEslint = new ESLint({
  cwd: '/repo',
  overrideConfigFile: true,
  overrideConfig: newKeelEslintConfig(),
});

const ALL_CLOSED_CASES: readonly ClosedCorpusCase[] = [
  ...BASELINE_CASES,
  ...CLOSED_EVASION_CASES,
  ...KERNEL_R5_REGRESSION_CASES,
];

const runOxlintBatch = (
  cases: readonly CorpusCase[],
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

const inspectCase = async (
  item: CorpusCase,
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
    const batch = runOxlintBatch(ALL_CLOSED_CASES);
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
    const names = ALL_CLOSED_CASES.map(({ name }) => name);
    expect(new Set(names).size).toBe(names.length);
  });

  describe('基準確認: 4 ルールの素直な違反がそれぞれのルール自身に検出される', () => {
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
});
