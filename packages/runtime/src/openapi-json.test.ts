import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { err, ok } from 'neverthrow';
import { describe, expect, it } from 'vitest';
import { formatOpenApiJson } from './openapi-json.ts';

const formatWithPresetBiome = (json: string): string => {
  const repoRoot = resolve(import.meta.dirname, '../../..');
  return execFileSync(
    resolve(repoRoot, 'packages/cli/node_modules/.bin/biome'),
    ['format', '--config-path', resolve(repoRoot, 'biome.json'), '--stdin-file-path=openapi.json'],
    { cwd: repoRoot, input: json, encoding: 'utf8' },
  );
};

const newDocument = (schemas: Readonly<Record<string, unknown>>) => ({
  openapi: '3.0.0',
  info: { title: 'format check', version: '0.1.0' },
  components: { schemas: { FormatCheck: { type: 'object', properties: schemas } } },
});

const format = (doc: unknown): string => formatOpenApiJson(doc)._unsafeUnwrap();

describe('formatOpenApiJson', () => {
  it('キーを再帰的に並べ替え、配列の順は保ち、末尾に改行を 1 つ付ける', () => {
    expect(formatOpenApiJson({ b: { d: 1, c: ['z', 'a'] }, a: {}, e: [] })).toEqual(
      ok('{\n  "a": {},\n  "b": {\n    "c": ["z", "a"],\n    "d": 1\n  },\n  "e": []\n}\n'),
    );
  });

  it('JSON にならない undefined の項目は出力しない', () => {
    expect(formatOpenApiJson({ a: undefined, b: null })).toEqual(ok('{\n  "b": null\n}\n'));
  });

  it('JSON にできない値は InternalError を返す', () => {
    expect(formatOpenApiJson({ total: 1n }).mapErr(({ kind }) => kind)).toEqual(err('Internal'));
    expect(formatOpenApiJson(undefined).mapErr(({ kind }) => kind)).toEqual(err('Internal'));
  });

  it('短いプリミティブ配列は 1 行にまとめ、100 列を超える配列や全角文字で溢れる配列は複数行に展開する', () => {
    const rendered = format(
      newDocument({
        shortStatus: { enum: ['active', 'archived'] },
        longStatus: {
          enum: [
            'status_value_alpha_001',
            'status_value_beta_002',
            'status_value_gamma_003',
            'status_value_delta_004',
          ],
        },
        japaneseStatus: {
          enum: [
            'あいうえおかきくけこさしすせそたちつてと',
            'なにぬねのはひふへほまみむめもやゆよらり',
          ],
        },
      }),
    );

    expect(rendered).toContain('"enum": ["active", "archived"]\n');
    expect(rendered).toContain(
      [
        '"enum": [',
        '              "status_value_alpha_001",',
        '              "status_value_beta_002",',
        '              "status_value_gamma_003",',
        '              "status_value_delta_004"',
        '            ]',
      ].join('\n'),
    );
    expect(rendered).toContain(
      [
        '"enum": [',
        '              "あいうえおかきくけこさしすせそたちつてと",',
        '              "なにぬねのはひふへほまみむめもやゆよらり"',
        '            ]',
      ].join('\n'),
    );
    expect(rendered).toBe(formatWithPresetBiome(rendered));
  });

  it('100 列を超える数値配列と正の指数表記の数値をプリセット Biome と 1 バイトも違わず整形する', () => {
    const rendered = format(
      newDocument({
        numericCode: { enum: Array.from({ length: 30 }, (_, index) => 1000 + index) },
        limit: { maximum: 1e21 },
        maxAmount: { maximum: Number.MAX_VALUE },
        smallStep: { minimum: 1e-7 },
      }),
    );

    expect(rendered).toMatch(/"enum": \[\n +1000, 1001, 1002,(?: \d{4},)+\n +\d{4},/);
    expect(rendered).toContain('"maximum": 1e21\n');
    expect(rendered).toContain('"maximum": 1.7976931348623157e308\n');
    expect(rendered).toContain('"minimum": 1e-7\n');
    expect(rendered).not.toContain('e+');
    expect(rendered).toBe(formatWithPresetBiome(rendered));
  });

  it.each(['✅', '⭐', '⚡'])(
    'BMP の絵文字 %s を含む配列の 100 列境界の折り返しがプリセット Biome と 1 バイトも違わず一致する',
    (emoji) => {
      const lengths = Array.from({ length: 12 }, (_, index) => 30 + index);
      const rendered = format(
        newDocument(
          Object.fromEntries(
            lengths.map((length) => [`w${length}`, { enum: [emoji.repeat(length), 'x'] }]),
          ),
        ),
      );

      expect(rendered).toMatch(/"enum": \["/);
      expect(rendered).toMatch(/"enum": \[\n/);
      expect(rendered).toBe(formatWithPresetBiome(rendered));
    },
  );
});
