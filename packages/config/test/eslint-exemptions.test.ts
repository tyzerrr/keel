import { ESLint } from 'eslint';
import { defineConfig } from 'eslint/config';
import { describe, expect, it } from 'vitest';
import {
  crossCuttingConfigs,
  type Exemption,
  newExemptionConfigs,
} from '../presets/eslint-base.mjs';

const lintMessages = async (
  exemptions: readonly Exemption[],
  filePath: string,
  code: string,
): Promise<readonly string[]> => {
  const eslint = new ESLint({
    cwd: '/repo',
    overrideConfigFile: true,
    overrideConfig: defineConfig(crossCuttingConfigs, newExemptionConfigs(exemptions)),
  });
  const results = await eslint.lintText(code, { filePath: `/repo/${filePath}` });
  return results.flatMap(({ messages }) =>
    messages.map(({ ruleId, message }) =>
      ruleId === 'no-restricted-syntax' ? message : `${ruleId}`,
    ),
  );
};

const PASSTHROUGH =
  '.passthrough() は未知のキーを素通しするため禁止です。.strict() を使ってください。';
const ZOD_ANY =
  'z.any() は型検証を無効化するため禁止です。具体的なスキーマか z.unknown() を使ってください。';
const BRANDED =
  'プロパティにプリミティブ型を直接使わず、zod の .brand() でブランド化した型を使ってください。';

describe('newExemptionConfigs', () => {
  it('グループの免除は、指定したファイルの指定したグループだけを外す', async () => {
    const exemptions = [
      { files: ['src/a.type.ts'], exempt: { group: 'no-zod-passthrough' }, reason: '検証用' },
    ];
    const code = [
      'export const a = z.any();',
      'export const b = schema.passthrough();',
      'export type C = { readonly name: string };',
      '',
    ].join('\n');

    expect(await lintMessages(exemptions, 'src/a.type.ts', code)).toEqual([ZOD_ANY, BRANDED]);
    expect(await lintMessages(exemptions, 'src/b.type.ts', code)).toEqual([
      ZOD_ANY,
      PASSTHROUGH,
      BRANDED,
    ]);
  });

  it('同じファイルに対する複数のグループの免除をすべて反映する', async () => {
    const exemptions = [
      {
        files: ['src/a.ts', 'src/b.ts'],
        exempt: { group: 'no-zod-passthrough' },
        reason: '検証用',
      },
      { files: ['src/a.ts'], exempt: { group: 'no-zod-any' }, reason: '検証用' },
      { files: ['src/a.ts'], exempt: { group: 'no-classes' }, reason: '検証用' },
    ];
    const code =
      'export const a = z.any();\nexport const b = schema.passthrough();\nexport class C {}\n';

    expect(await lintMessages(exemptions, 'src/a.ts', code)).toEqual([]);
    expect(await lintMessages(exemptions, 'src/b.ts', code)).toEqual([
      ZOD_ANY,
      'functional/no-classes',
    ]);
  });

  it('テストでは元から対象外のグループを、別グループの免除で復活させない', async () => {
    const exemptions = [
      { files: ['src/a.test.ts'], exempt: { group: 'no-classes' }, reason: '検証用' },
    ];
    const code = 'export const a = result._unsafeUnwrap();\nexport class C {}\n';

    expect(await lintMessages(exemptions, 'src/a.test.ts', code)).toEqual([]);
    expect(await lintMessages(exemptions, 'src/a.ts', code)).toEqual([
      'no-restricted-properties',
      'functional/no-classes',
    ]);
  });

  it('ルールの免除は、指定したファイルの指定したルールだけを外す', async () => {
    const exemptions = [
      { files: ['src/a.ts'], exempt: { rule: '@keel/no-ambient-inputs' }, reason: '検証用' },
    ];
    const code = 'export const now = Date.now();\nexport default now;\n';

    expect(await lintMessages(exemptions, 'src/a.ts', code)).toEqual(['@keel/no-default-export']);
    expect(await lintMessages(exemptions, 'src/b.ts', code)).toEqual([
      '@keel/no-ambient-inputs',
      '@keel/no-default-export',
    ]);
  });

  it('名前つきの免除は、指定した名前だけを許可して残りを禁止し続ける', async () => {
    const exemptions = [
      {
        files: ['src/a.ts'],
        exempt: { rule: '@keel/no-to-prefix-functions', names: ['toHttpResponse'] },
        reason: '検証用',
      },
    ];

    expect(
      await lintMessages(exemptions, 'src/a.ts', 'export const toHttpResponse = () => 1;\n'),
    ).toEqual([]);
    expect(await lintMessages(exemptions, 'src/a.ts', 'export const toJson = () => 1;\n')).toEqual([
      '@keel/no-to-prefix-functions',
    ]);
  });
});
