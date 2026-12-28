import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ESLint, type Linter } from 'eslint';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Exemption } from '../presets/eslint-base.mjs';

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
    .args(z.array(z.custom<Exemption>()))
    .returns(z.array(z.custom<Linter.Config>())),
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

const splitNames = (exempt: Exemption['exempt']): readonly Exemption['exempt'][] =>
  'names' in exempt && exempt.names !== undefined
    ? exempt.names.map((name) => ({ rule: exempt.rule, names: [name] }))
    : [exempt];

const newLabel = (exempt: Exemption['exempt']): string =>
  'group' in exempt ? exempt.group : [exempt.rule, ...(exempt.names ?? [])].join(' ');

const units: readonly Exemption[] = exemptions.flatMap(({ files, exempt, reason }) =>
  files.flatMap((file) =>
    splitNames(exempt).map((single) => ({ files: [file], exempt: single, reason })),
  ),
);

const cases = units.map((unit, index) => ({
  file: unit.files.join(),
  target: newLabel(unit.exempt),
  remaining: units.filter((_, otherIndex) => otherIndex !== index),
}));

const lintViolations = async (
  rows: readonly Exemption[],
  file: string,
): Promise<readonly string[]> => {
  const eslint = new ESLint({
    cwd: repositoryRoot,
    overrideConfigFile: true,
    overrideConfig: newRepositoryEslintConfig([...rows]),
  });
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

  it.each(cases)('$file の $target は、免除を外すと違反が出る', async ({ file, remaining }) => {
    expect({ file, exists: existsSync(resolve(repositoryRoot, file)) }).toEqual({
      file,
      exists: true,
    });
    const allowed = new Set(await lintViolations(units, file));
    const violations = await lintViolations(remaining, file);
    expect(violations.filter((violation) => !allowed.has(violation))).not.toEqual([]);
  });
});
