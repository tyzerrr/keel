import { err, ok } from 'neverthrow';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import { newInvalidArgumentError } from './errors.ts';
import {
  buildPaginatedResponse,
  createPaginatedResponseSchema,
  getPaginationOffset,
  newIntegerQueryParamSchema,
  parsePaginationQuery,
  parseTotalCount,
} from './pagination.ts';
import {
  DEFAULT_PAGE_LIMIT,
  MAX_PAGE_LIMIT,
  MAX_PAGE_NUMBER,
  type PageLimit,
  type PageNumber,
  type PaginatedResponse,
  type PaginatedResponseSchema,
  type PaginationOffset,
  type PaginationQuery,
  type TotalCount,
  type TotalPages,
} from './pagination.type.ts';
import { validateZodSchema } from './validate-zod-schema.ts';

const query = (input: unknown): PaginationQuery => parsePaginationQuery(input)._unsafeUnwrap();
const totalCount = (value: number): TotalCount => parseTotalCount(value)._unsafeUnwrap();

describe('ページネーション定数とブランド型', () => {
  it('既定の件数上限と最大件数上限を定義する', () => {
    expect(DEFAULT_PAGE_LIMIT).toBe(20);
    expect(MAX_PAGE_LIMIT).toBe(100);
  });

  it('ページ番号・件数上限・総件数・総ページ数・オフセットは取り違えられない', () => {
    expectTypeOf<PageNumber>().not.toExtend<PageLimit>();
    expectTypeOf<PageLimit>().not.toExtend<PageNumber>();
    expectTypeOf<TotalCount>().not.toExtend<TotalPages>();
    expectTypeOf<PaginationOffset>().not.toExtend<TotalCount>();
  });
});

describe('parsePaginationQuery', () => {
  it('指定がない場合は page 1・limit 20 を既定値とする', () => {
    expect(parsePaginationQuery({})).toEqual(ok({ page: 1, limit: 20 }));
  });

  it('クエリ文字列の数値を変換して受け入れる', () => {
    expect(parsePaginationQuery({ page: '3', limit: '50' })).toEqual(ok({ page: 3, limit: 50 }));
  });

  it('limit の境界値 1 と 100 を受け入れる', () => {
    expect(parsePaginationQuery({ page: 1, limit: 1 })).toEqual(ok({ page: 1, limit: 1 }));
    expect(parsePaginationQuery({ page: 1, limit: 100 })).toEqual(ok({ page: 1, limit: 100 }));
  });

  it('page が 0 以下のときは InvalidArgument を返す', () => {
    expect(parsePaginationQuery({ page: 0 })).toEqual(
      err(newInvalidArgumentError('ページ番号は1以上の整数で指定してください')),
    );
    expect(parsePaginationQuery({ page: -1 })).toEqual(
      err(newInvalidArgumentError('ページ番号は1以上の整数で指定してください')),
    );
  });

  it('limit が 0 以下または 101 以上のときは InvalidArgument を返す', () => {
    expect(parsePaginationQuery({ limit: 0 })).toEqual(
      err(newInvalidArgumentError('取得件数は1以上100以下の整数で指定してください')),
    );
    expect(parsePaginationQuery({ limit: 101 })).toEqual(
      err(newInvalidArgumentError('取得件数は1以上100以下の整数で指定してください')),
    );
  });

  it('小数の page や limit は InvalidArgument を返す', () => {
    expect(parsePaginationQuery({ page: 1.5 })).toEqual(
      err(newInvalidArgumentError('ページ番号は1以上の整数で指定してください')),
    );
    expect(parsePaginationQuery({ limit: 10.5 })).toEqual(
      err(newInvalidArgumentError('取得件数は1以上100以下の整数で指定してください')),
    );
  });

  it('数値に変換できない文字列は InvalidArgument を返す', () => {
    expect(parsePaginationQuery({ page: 'abc' })).toEqual(
      err(newInvalidArgumentError('ページ番号は1以上の整数で指定してください')),
    );
    expect(parsePaginationQuery({ limit: 'xyz' })).toEqual(
      err(newInvalidArgumentError('取得件数は1以上100以下の整数で指定してください')),
    );
  });
});

describe('parsePaginationQuery の入力境界', () => {
  const invalidPage = err(newInvalidArgumentError('ページ番号は1以上の整数で指定してください'));
  const invalidLimit = err(
    newInvalidArgumentError('取得件数は1以上100以下の整数で指定してください'),
  );

  it('プリミティブに変換できない値でも例外を投げず InvalidArgument を返す', () => {
    expect(parsePaginationQuery({ page: Object.create(null) })).toEqual(invalidPage);
    expect(parsePaginationQuery({ page: Symbol('x') })).toEqual(invalidPage);
    expect(parsePaginationQuery({ limit: Object.create(null) })).toEqual(invalidLimit);
  });

  it('真偽値・配列・空文字・16 進表記・指数表記は数値として扱わない', () => {
    expect(parsePaginationQuery({ page: true })).toEqual(invalidPage);
    expect(parsePaginationQuery({ page: ['3'] })).toEqual(invalidPage);
    expect(parsePaginationQuery({ page: '' })).toEqual(invalidPage);
    expect(parsePaginationQuery({ page: '0x10' })).toEqual(invalidPage);
    expect(parsePaginationQuery({ page: '1e3' })).toEqual(invalidPage);
    expect(parsePaginationQuery({ limit: true })).toEqual(invalidLimit);
    expect(parsePaginationQuery({ limit: ['20'] })).toEqual(invalidLimit);
  });

  it('page の上限は MAX_PAGE_NUMBER で、超過すると InvalidArgument を返す', () => {
    expect(MAX_PAGE_NUMBER).toBe(90071992547409);
    expect(parsePaginationQuery({ page: MAX_PAGE_NUMBER, limit: 20 })).toEqual(
      ok({ page: 90071992547409, limit: 20 }),
    );
    expect(parsePaginationQuery({ page: MAX_PAGE_NUMBER + 1, limit: 20 })).toEqual(invalidPage);
    expect(parsePaginationQuery({ page: '9007199254740990', limit: '3' })).toEqual(invalidPage);
  });
});

describe('parseTotalCount', () => {
  it('0 以上の整数を受け入れる', () => {
    expect(parseTotalCount(0)).toEqual(ok(0));
    expect(parseTotalCount(42)).toEqual(ok(42));
  });

  it('負の数や小数は InvalidArgument を返す', () => {
    expect(parseTotalCount(-1)).toEqual(
      err(newInvalidArgumentError('総件数は0以上の整数で指定してください')),
    );
    expect(parseTotalCount(1.5)).toEqual(
      err(newInvalidArgumentError('総件数は0以上の整数で指定してください')),
    );
    expect(parseTotalCount(Number.NaN)).toEqual(
      err(newInvalidArgumentError('総件数は0以上の整数で指定してください')),
    );
  });
});

describe('getPaginationOffset', () => {
  it('ページ番号と取得件数からオフセットを計算する', () => {
    expect(getPaginationOffset(query({ page: 1, limit: 20 }))).toBe(0);
    expect(getPaginationOffset(query({ page: 3, limit: 20 }))).toBe(40);
    expect(getPaginationOffset(query({ page: 2, limit: 50 }))).toBe(50);
  });

  it('page と limit が上限のときもオフセットは安全整数に収まる', () => {
    const offset = getPaginationOffset(query({ page: MAX_PAGE_NUMBER, limit: MAX_PAGE_LIMIT }));
    expect(offset).toBe(9007199254740800);
    expect(Number.isSafeInteger(offset)).toBe(true);
  });
});

describe('buildPaginatedResponse', () => {
  it('総件数が 0 のとき totalPages は 0 になる', () => {
    const response = buildPaginatedResponse({
      items: [],
      query: query({ page: 1, limit: 20 }),
      total: totalCount(0),
    });

    expect(response).toEqual({
      items: [],
      pagination: { page: 1, limit: 20, total: 0, totalPages: 0 },
    });
  });

  it('総件数が取得件数で割り切れるときその商が totalPages になる', () => {
    const response = buildPaginatedResponse({
      items: ['a', 'b'],
      query: query({ page: 1, limit: 20 }),
      total: totalCount(40),
    });

    expect(response.pagination.totalPages).toBe(2);
  });

  it('総件数に余りがあるとき切り上げて totalPages を計算する', () => {
    const response = buildPaginatedResponse({
      items: ['a'],
      query: query({ page: 3, limit: 20 }),
      total: totalCount(41),
    });

    expect(response).toEqual({
      items: ['a'],
      pagination: { page: 3, limit: 20, total: 41, totalPages: 3 },
    });
  });
});

describe('createPaginatedResponseSchema', () => {
  it('要素スキーマに対応したページネーションレスポンスを検証できる', () => {
    const itemSchema = z.object({ id: z.string() }).readonly();
    const responseSchema = createPaginatedResponseSchema(itemSchema);
    expectTypeOf(responseSchema).toEqualTypeOf<PaginatedResponseSchema<typeof itemSchema>>();

    const valid = responseSchema.safeParse({
      items: [{ id: '1' }],
      pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
    });
    expect(valid.success).toBe(true);
    if (valid.success) {
      expectTypeOf(valid.data).toExtend<PaginatedResponse<{ readonly id: string }>>();
    }

    const invalid = responseSchema.safeParse({
      items: [{ id: 123 }],
      pagination: { page: 0, limit: 20, total: 1, totalPages: 1 },
    });
    expect(invalid.success).toBe(false);
  });
});

describe('newIntegerQueryParamSchema', () => {
  const pageSchema = newIntegerQueryParamSchema({ min: 1, max: 100, defaultValue: 20 });
  const offsetSchema = newIntegerQueryParamSchema({ min: 0 });

  it('10 進整数の文字列を数値に変換して受け入れる', () => {
    expect(validateZodSchema(pageSchema, '50')).toEqual(ok(50));
    expect(validateZodSchema(offsetSchema, '0')).toEqual(ok(0));
    expect(validateZodSchema(offsetSchema, '123456')).toEqual(ok(123456));
  });

  it('min と max の境界値を受け入れる', () => {
    expect(validateZodSchema(pageSchema, '1')).toEqual(ok(1));
    expect(validateZodSchema(pageSchema, '100')).toEqual(ok(100));
  });

  it('defaultValue を指定した場合は値の省略を既定値で補う', () => {
    expect(validateZodSchema(pageSchema, undefined)).toEqual(ok(20));
    expectTypeOf<z.input<typeof pageSchema>>().toEqualTypeOf<string | undefined>();
    expectTypeOf<z.output<typeof pageSchema>>().toEqualTypeOf<number>();
  });

  it('defaultValue を指定しない場合は値を必須とする', () => {
    expect(validateZodSchema(offsetSchema, undefined)).toEqual(
      err(newInvalidArgumentError('整数で指定してください')),
    );
    expectTypeOf<z.input<typeof offsetSchema>>().toEqualTypeOf<string>();
    expectTypeOf<z.output<typeof offsetSchema>>().toEqualTypeOf<number>();
  });

  it('max を省略した場合は上限なしで min のみ検証する', () => {
    expect(validateZodSchema(offsetSchema, '9007199254740991')).toEqual(ok(9007199254740991));
    expect(validateZodSchema(offsetSchema, '-1')).toEqual(
      err(newInvalidArgumentError('0以上の整数で指定してください')),
    );
  });

  it('安全な整数を超える値は InvalidArgument を返す', () => {
    expect(validateZodSchema(offsetSchema, '9007199254740992')).toEqual(
      err(newInvalidArgumentError('整数で指定してください')),
    );
    expect(validateZodSchema(offsetSchema, '9007199254740993')).toEqual(
      err(newInvalidArgumentError('整数で指定してください')),
    );
    expect(validateZodSchema(offsetSchema, '99999999999999999999')).toEqual(
      err(newInvalidArgumentError('整数で指定してください')),
    );
  });

  it('負の整数も min 以上であれば受け入れる', () => {
    const signedSchema = newIntegerQueryParamSchema({ min: -10, max: 10 });
    expect(validateZodSchema(signedSchema, '-10')).toEqual(ok(-10));
    expect(validateZodSchema(signedSchema, '-11')).toEqual(
      err(newInvalidArgumentError('-10以上の整数で指定してください')),
    );
  });

  it.each(['0x10', '1e2', ' 1 ', '', '1.5', '+1', '1_000', 'abc', '١'])(
    '10 進整数でない文字列 %j は InvalidArgument を返す',
    (value) => {
      expect(validateZodSchema(pageSchema, value)).toEqual(
        err(newInvalidArgumentError('整数で指定してください')),
      );
      expect(validateZodSchema(offsetSchema, value)).toEqual(
        err(newInvalidArgumentError('整数で指定してください')),
      );
    },
  );

  it('min 未満と max 超過は InvalidArgument を返す', () => {
    expect(validateZodSchema(pageSchema, '0')).toEqual(
      err(newInvalidArgumentError('1以上の整数で指定してください')),
    );
    expect(validateZodSchema(pageSchema, '101')).toEqual(
      err(newInvalidArgumentError('100以下の整数で指定してください')),
    );
  });

  it('文字列以外の入力は InvalidArgument を返す', () => {
    expect(validateZodSchema(pageSchema, 5)).toEqual(
      err(newInvalidArgumentError('整数で指定してください')),
    );
    expect(validateZodSchema(offsetSchema, null)).toEqual(
      err(newInvalidArgumentError('整数で指定してください')),
    );
  });
});
