import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repositoryRoot = resolve(packageDir, '../..');
const workspace = join(tmpdir(), `keel-oxlint-ratchet-${randomUUID()}`);
const TEST_FILES_PATTERN = '**/*.{test,spec}.{ts,tsx,mts,cts,js,jsx,mjs,cjs}';

const OxlintOverrideSchema = z
  .object({
    files: z.array(z.string()),
    rules: z.record(z.string(), z.literal('off')),
  })
  .strict();

const OxlintConfigSchema = z
  .object({
    extends: z.array(z.string()),
    overrides: z.array(OxlintOverrideSchema),
  })
  .catchall(z.unknown());

const OxlintReportSchema = z.object({ diagnostics: z.array(z.object({ code: z.string() })) });

const { overrides, ...baseConfig } = OxlintConfigSchema.parse(
  JSON.parse(readFileSync(join(repositoryRoot, 'oxlint.json'), 'utf8')),
);

const extractExemptionCases = (
  entries: readonly z.infer<typeof OxlintOverrideSchema>[],
): readonly { readonly target: string; readonly rule: string }[] =>
  entries.flatMap(({ files, rules }) =>
    files
      .filter((pattern) => pattern !== TEST_FILES_PATTERN)
      .flatMap((pattern) =>
        Object.keys(rules).map((rule) => ({ target: pattern.replace(/\/\*\*$/, ''), rule })),
      ),
  );

const cases = extractExemptionCases(overrides);

const runWithoutOverrides = ({
  target,
  rule,
}: {
  readonly target: string;
  readonly rule: string;
}) => {
  const configPath = join(workspace, 'oxlint.json');
  writeFileSync(
    configPath,
    JSON.stringify({
      ...baseConfig,
      extends: baseConfig.extends.map((path) => resolve(repositoryRoot, path)),
    }),
  );
  const { stdout } = spawnSync(
    join(packageDir, 'node_modules', '.bin', 'oxlint'),
    ['-c', configPath, '-f', 'json', target],
    { cwd: repositoryRoot, encoding: 'utf8' },
  );
  const { diagnostics } = OxlintReportSchema.parse(JSON.parse(stdout));
  const ruleName = rule.split('/').at(-1);
  return diagnostics.filter(({ code }) => code.endsWith(`(${ruleName})`));
};

describe('keel 自身の oxlint 免除', () => {
  beforeAll(() => {
    mkdirSync(workspace, { mode: 0o700 });
  });

  afterAll(() => {
    rmSync(workspace, { recursive: true, force: true });
  });

  it('ファイル単位の免除を 1 件以上検査している', () => {
    expect(cases.length).toBeGreaterThan(0);
  });

  it.each(cases)('$target の $rule は、免除を外すと違反が出る', ({ target, rule }) => {
    expect(runWithoutOverrides({ target, rule })).not.toEqual([]);
  });

  it.each([
    [
      '"allow" 表記',
      { files: ['packages/runtime/src/scoped-repo.ts'], rules: { 'eslint/no-shadow': 'allow' } },
    ],
    [
      '数値 0 表記',
      { files: ['packages/runtime/src/scoped-repo.ts'], rules: { 'eslint/no-shadow': 0 } },
    ],
    [
      '配列 ["off"] 表記',
      { files: ['packages/runtime/src/scoped-repo.ts'], rules: { 'eslint/no-shadow': ['off'] } },
    ],
    [
      '未知プロパティを含む override',
      {
        files: ['packages/runtime/src/scoped-repo.ts'],
        rules: { 'eslint/no-shadow': 'off' },
        extra: true,
      },
    ],
  ])('免除スキーマは %s を拒否する', (_label, overrideEntry) => {
    const result = OxlintConfigSchema.safeParse({
      ...baseConfig,
      overrides: [...overrides, overrideEntry],
    });
    expect(result.success).toBe(false);
  });

  it('不要な免除（通常パス）は抽出対象に含まれ、違反 0 件として検出できる', () => {
    const filePattern = 'packages/runtime/src/scoped-repo.ts';
    const parsed = OxlintConfigSchema.parse({
      ...baseConfig,
      overrides: [{ files: [filePattern], rules: { 'eslint/no-shadow': 'off' } }],
    });
    expect(extractExemptionCases(parsed.overrides)).toEqual([
      { target: filePattern, rule: 'eslint/no-shadow' },
    ]);
    expect(runWithoutOverrides({ target: filePattern, rule: 'eslint/no-shadow' })).toEqual([]);
  });

  it('**/ 始まりの glob はテスト用 1 件を除き除外されず、検査で失敗する', () => {
    const filePattern = '**/runtime/src/scoped-repo.ts';
    const parsed = OxlintConfigSchema.parse({
      ...baseConfig,
      overrides: [{ files: [filePattern], rules: { 'eslint/no-shadow': 'off' } }],
    });
    expect(extractExemptionCases(parsed.overrides)).toEqual([
      { target: filePattern, rule: 'eslint/no-shadow' },
    ]);
    expect(() => runWithoutOverrides({ target: filePattern, rule: 'eslint/no-shadow' })).toThrow();
  });
});
