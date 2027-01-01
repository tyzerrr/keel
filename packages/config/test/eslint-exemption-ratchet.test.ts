import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { ESLint, type Linter } from 'eslint';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { type Exemption, newExemptionConfigs } from '../presets/eslint-base.mjs';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

const ExemptionSchema = z
  .object({
    files: z.array(z.string()).nonempty(),
    exempt: z.union([
      z.object({ group: z.string() }).strict(),
      z.object({ rule: z.string(), names: z.array(z.string()).nonempty().optional() }).strict(),
    ]),
    reason: z.string().min(1),
  })
  .strict();

const RepositoryConfigModuleSchema = z.object({
  exemptions: z.array(ExemptionSchema).nonempty(),
  newRepositoryEslintConfig: z
    .function()
    .args(z.array(z.custom<Exemption>((value) => ExemptionSchema.safeParse(value).success)))
    .returns(
      z.array(z.custom<Linter.Config>((value) => typeof value === 'object' && value !== null)),
    ),
});

const { exemptions, newRepositoryEslintConfig } = RepositoryConfigModuleSchema.parse(
  await import(pathToFileURL(resolve(repositoryRoot, 'eslint.config.js')).href),
);

const LIST_RULES = [
  'no-restricted-syntax',
  'no-restricted-imports',
  'no-restricted-properties',
  'no-restricted-globals',
];

const newRemovals = (
  exempt: Exemption['exempt'],
): readonly { readonly target: string; readonly rest: readonly Exemption['exempt'][] }[] => {
  if ('group' in exempt) {
    return [{ target: exempt.group, rest: [] }];
  }
  const { rule, names } = exempt;
  if (names === undefined) {
    return [{ target: rule, rest: [] }];
  }
  return names.map((name, index) => ({
    target: `${rule} ${name}`,
    rest: names.length === 1 ? [] : [{ rule, names: names.toSpliced(index, 1) }],
  }));
};

const newCases = (rows: readonly Exemption[]) =>
  rows.flatMap((row, rowIndex) =>
    row.files.flatMap((file, fileIndex) => {
      const otherFiles = row.files.toSpliced(fileIndex, 1);
      return newRemovals(row.exempt).map(({ target, rest }) => ({
        file,
        target,
        remaining: rows.toSpliced(
          rowIndex,
          1,
          ...(otherFiles.length === 0 ? [] : [{ ...row, files: otherFiles }]),
          ...rest.map((exempt) => ({ ...row, files: [file], exempt })),
        ),
      }));
    }),
  );

const ResolvedConfigSchema = z.object({ rules: z.record(z.unknown()) });

const newRepositoryEslint = (rows: readonly Exemption[], options: ESLint.Options = {}): ESLint =>
  new ESLint({
    ...options,
    cwd: repositoryRoot,
    overrideConfigFile: true,
    overrideConfig: newRepositoryEslintConfig([...rows]),
  });

const resolvedRules = async (
  rows: readonly Exemption[],
  file: string,
): Promise<Readonly<Record<string, unknown>>> =>
  ResolvedConfigSchema.parse(await newRepositoryEslint(rows).calculateConfigForFile(file)).rules;

const changedRuleIds = async (
  remaining: readonly Exemption[],
  file: string,
): Promise<ReadonlySet<string>> => {
  const before = await resolvedRules(exemptions, file);
  const after = await resolvedRules(remaining, file);
  return new Set(
    Object.keys(after).filter((ruleId) => !isDeepStrictEqual(before[ruleId], after[ruleId])),
  );
};

const lintViolations = async (
  rows: readonly Exemption[],
  file: string,
  ruleIds: ReadonlySet<string>,
): Promise<readonly string[]> => {
  const eslint = newRepositoryEslint(rows, { ruleFilter: ({ ruleId }) => ruleIds.has(ruleId) });
  const results = await eslint.lintFiles([file]);
  return results.flatMap(({ messages }) =>
    messages.map(({ line, column, ruleId, message }) => [line, column, ruleId, message].join(':')),
  );
};

describe('keel 自身の ESLint 免除表', () => {
  it('リスト型ルールは丸ごと免除せず、グループ単位で免除する', () => {
    const ruleIds = exemptions.flatMap(({ exempt }) => ('rule' in exempt ? [exempt.rule] : []));
    expect(ruleIds.filter((ruleId) => LIST_RULES.includes(ruleId))).toEqual([]);
  });

  it.each(newCases(exemptions))(
    '$file の $target は、免除を外すと違反が出る',
    async ({ file, remaining }) => {
      expect({ file, exists: existsSync(resolve(repositoryRoot, file)) }).toEqual({
        file,
        exists: true,
      });
      const ruleIds = await changedRuleIds(remaining, file);
      const allowed = new Set(await lintViolations(exemptions, file, ruleIds));
      const violations = await lintViolations(remaining, file, ruleIds);
      expect(violations.filter((violation) => !allowed.has(violation))).not.toEqual([]);
    },
  );

  it.each([
    ['z.coerce.number()', 'export const S = z.coerce.number();\n'],
    ['分割代入 const { coerce } = z', 'const { coerce } = z;\nexport const S = coerce;\n'],
    ['再 export', "export { coerce } from 'zod';\n"],
  ])(
    'keel-route-response.ts の no-zod-coerce-option 免除でも既存の z.coerce 禁止 (%s) は有効のまま残る',
    async (_label, code) => {
      const eslint = new ESLint({
        cwd: repositoryRoot,
        overrideConfigFile: true,
        overrideConfig: newRepositoryEslintConfig([...exemptions]),
      });
      const [result] = await eslint.lintText(code, {
        filePath: resolve(repositoryRoot, 'packages/runtime/src/keel-route-response.ts'),
      });
      const hits = (result?.messages ?? []).filter(
        ({ ruleId, message }) =>
          ruleId === 'no-restricted-syntax' && message.startsWith('z.coerce は'),
      );
      expect(hits).toHaveLength(1);
    },
  );
});

describe('newCases', () => {
  it('名前を 1 つ外しても、残りの名前を 1 つの行にまとめたまま保つ', () => {
    const rows = [
      {
        files: ['src/a.ts', 'src/b.ts'],
        exempt: { rule: 'no-console', names: ['warn', 'info', 'error'] },
        reason: '検証用',
      },
    ];
    const cases = newCases(rows).filter(({ file }) => file === 'src/a.ts');

    expect(cases.map(({ target }) => target)).toEqual([
      'no-console warn',
      'no-console info',
      'no-console error',
    ]);
    expect(
      cases.map(({ remaining }) => remaining.filter(({ files }) => files.includes('src/a.ts'))),
    ).toEqual([
      [
        {
          files: ['src/a.ts'],
          exempt: { rule: 'no-console', names: ['info', 'error'] },
          reason: '検証用',
        },
      ],
      [
        {
          files: ['src/a.ts'],
          exempt: { rule: 'no-console', names: ['warn', 'error'] },
          reason: '検証用',
        },
      ],
      [
        {
          files: ['src/a.ts'],
          exempt: { rule: 'no-console', names: ['warn', 'info'] },
          reason: '検証用',
        },
      ],
    ]);
    expect(cases.map(({ remaining }) => newExemptionConfigs(remaining))).toEqual(
      [
        ['info', 'error'],
        ['warn', 'error'],
        ['warn', 'info'],
      ].map((allow) => [
        {
          files: ['src/b.ts'],
          rules: { 'no-console': ['error', { allow: ['warn', 'info', 'error'] }] },
        },
        { files: ['src/a.ts'], rules: { 'no-console': ['error', { allow }] } },
      ]),
    );
  });

  it('重複した名前は 1 つだけ外し、もう 1 つを残す', () => {
    const rows = [
      {
        files: ['src/a.ts'],
        exempt: { rule: 'no-console', names: ['warn', 'warn'] },
        reason: '検証用',
      },
    ];

    expect(newCases(rows).map(({ remaining }) => remaining)).toEqual([
      [{ files: ['src/a.ts'], exempt: { rule: 'no-console', names: ['warn'] }, reason: '検証用' }],
      [{ files: ['src/a.ts'], exempt: { rule: 'no-console', names: ['warn'] }, reason: '検証用' }],
    ]);
  });

  it('ほかの行・ほかのファイルを残し、唯一の名前とグループの免除は行ごと外す', () => {
    const group = {
      files: ['src/a.ts', 'src/b.ts'],
      exempt: { group: 'no-classes' },
      reason: '検証用',
    };
    const named = {
      files: ['src/a.ts'],
      exempt: { rule: 'no-console', names: ['warn'] },
      reason: '検証用',
    };

    expect(newCases([group, named])).toEqual([
      {
        file: 'src/a.ts',
        target: 'no-classes',
        remaining: [{ ...group, files: ['src/b.ts'] }, named],
      },
      {
        file: 'src/b.ts',
        target: 'no-classes',
        remaining: [{ ...group, files: ['src/a.ts'] }, named],
      },
      { file: 'src/a.ts', target: 'no-console warn', remaining: [group] },
    ]);
  });
});
