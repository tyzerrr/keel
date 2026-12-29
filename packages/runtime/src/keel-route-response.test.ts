import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { z as foreignZod } from '../node_modules/zod/index.cjs';
import { listResponseFindings } from './keel-route-response.ts';
import { LineQuantitySchema, MoneySchema, UnitPriceSchema } from './money.type.ts';
import { createPaginatedResponseSchema, newIntegerQueryParamSchema } from './pagination.ts';
import { PaginationQuerySchema } from './pagination.type.ts';
import { newRecordIdSchema } from './record-id.ts';

describe('listResponseFindings', () => {
  const listResponseProblems = (schema: unknown): readonly string[] =>
    listResponseFindings(schema).map(({ problem }) => problem);
  const toNumber = z.string().transform(Number);

  it.each<readonly [string, z.ZodTypeAny]>([
    [
      '配列・列挙・union・日時',
      z
        .object({
          rows: z.array(z.enum(['a', 'b'])).readonly(),
          note: z.union([z.literal('none'), z.string().trim()]).optional(),
          at: z.date().nullable(),
        })
        .strict()
        .readonly(),
    ],
    [
      'keel の金額と数量',
      z.object({
        total: MoneySchema,
        discount: MoneySchema.nullable(),
        described: MoneySchema.describe('税込'),
        price: UnitPriceSchema,
        quantity: LineQuantitySchema,
      }),
    ],
    [
      'ID を含むページネーション',
      createPaginatedResponseSchema(z.object({ id: newRecordIdSchema('clients') })),
    ],
    ['refine', z.string().refine((value) => value !== '')],
    ['z.custom', z.custom<string>((value) => typeof value === 'string')],
    ['default と catch', z.object({ a: z.string().default('x'), b: z.string().catch('x') })],
    ['変換のない pipe', z.string().pipe(z.string().min(1))],
    ['intersection', z.object({ a: z.string() }).and(z.object({ b: z.number() }))],
    ['record と tuple', z.object({ r: z.record(z.number()), t: z.tuple([z.string()]) })],
    [
      '判別できる union',
      z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('a') }),
        z.object({ kind: z.literal('b') }),
      ]),
    ],
    ['別インスタンスの Zod', foreignZod.object({ a: foreignZod.array(foreignZod.number()) })],
  ])('%sは問題にしない', (_name, schema) => {
    expect(listResponseProblems(schema)).toEqual([]);
  });

  it.each<readonly [string, z.ZodTypeAny, readonly string[]]>([
    ['transform', z.object({ a: z.array(toNumber) }), ['a.[] に ZodEffects']],
    [
      'MoneySchema と同じ内容の transform',
      z.number().transform((value) => (value === 0 ? 0 : value)),
      ['全体 に ZodEffects'],
    ],
    [
      'coerce',
      z.object({ n: z.number({ coerce: true }), at: z.date({ coerce: true }) }),
      ['n に ZodNumber', 'at に ZodDate'],
    ],
    ['pipe の出力側の transform', z.string().pipe(toNumber), ['全体 に ZodEffects']],
    ['pipe の入力側の transform', toNumber.pipe(z.number()), ['全体 に ZodEffects']],
    ['union の選択肢', z.union([z.number(), toNumber]), ['全体 に ZodEffects']],
    ['intersection の右側', z.string().and(toNumber), ['全体 に ZodEffects']],
    ['record の値', z.record(toNumber), ['{value} に ZodEffects']],
    [
      'tuple の要素と残り',
      z.tuple([z.string(), toNumber]).rest(toNumber),
      ['[1] に ZodEffects', '[2] に ZodEffects'],
    ],
    ['catchall', z.object({}).catchall(toNumber), ['{catchall} に ZodEffects']],
    ['brand と nullable の内側', toNumber.brand<'N'>().nullable(), ['全体 に ZodEffects']],
    [
      'preprocess などを含む keel のクエリ用スキーマ',
      z.object({ page: newIntegerQueryParamSchema({ min: 1 }), query: PaginationQuerySchema }),
      ['page に ZodEffects', 'query.page に ZodEffects', 'query.limit に ZodEffects'],
    ],
    ['z.lazy', z.object({ a: z.lazy(() => z.string()) }), ['a に ZodLazy']],
    ['z.set', z.object({ a: z.set(z.string()) }), ['a に ZodSet']],
    ['z.nan', z.nan(), ['全体 に ZodNaN']],
  ])('%sを、場所を示して報告する', (_name, schema, places) => {
    expect(listResponseProblems(schema)).toEqual(
      places.map(
        (place) =>
          `応答スキーマの ${place}（値を変換するか、JSON にそのまま書けないスキーマ）があります`,
      ),
    );
  });

  it('変換と bigint に、それぞれの直し方を付けて、入れ子の場所の順に並べる', () => {
    expect(
      listResponseFindings(
        z.object({ rows: z.array(z.object({ n: toNumber, total: z.bigint().nullable() })) }),
      ),
    ).toEqual([
      {
        problem:
          '応答スキーマの rows.[].n に ZodEffects（値を変換するか、JSON にそのまま書けないスキーマ）があります',
        remedy: '変換は handler で済ませ、応答スキーマには変換後の形だけを書いてください',
      },
      {
        problem: '応答スキーマの rows.[].total に、JSON にできない bigint があります',
        remedy: 'z.number() か z.string() にして、handler で変換してください',
      },
    ]);
  });

  it('スキーマでない値は、不明な型として報告する', () => {
    expect(listResponseProblems(undefined)).toEqual([
      '応答スキーマの 全体 に 不明な型（値を変換するか、JSON にそのまま書けないスキーマ）があります',
    ]);
  });
});
