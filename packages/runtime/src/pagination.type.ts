import { z } from 'zod';

export const DEFAULT_PAGE_LIMIT = 20;
export const MAX_PAGE_LIMIT = 100;
export const MAX_PAGE_NUMBER = Math.floor(Number.MAX_SAFE_INTEGER / MAX_PAGE_LIMIT);

const INVALID_PAGE = 'ページ番号は1以上の整数で指定してください';
const INVALID_LIMIT = '取得件数は1以上100以下の整数で指定してください';
const INVALID_TOTAL = '総件数は0以上の整数で指定してください';
const INVALID_TOTAL_PAGES = '総ページ数は0以上の整数で指定してください';
const INVALID_OFFSET = 'オフセットは0以上の整数で指定してください';

export const PageNumberSchema = z
  .number({ invalid_type_error: INVALID_PAGE })
  .int(INVALID_PAGE)
  .min(1, INVALID_PAGE)
  .max(MAX_PAGE_NUMBER, INVALID_PAGE)
  .safe(INVALID_PAGE)
  .brand<'PageNumber'>();

export type PageNumber = z.infer<typeof PageNumberSchema>;

export const PageLimitSchema = z
  .number({ invalid_type_error: INVALID_LIMIT })
  .int(INVALID_LIMIT)
  .min(1, INVALID_LIMIT)
  .max(MAX_PAGE_LIMIT, INVALID_LIMIT)
  .brand<'PageLimit'>();

export type PageLimit = z.infer<typeof PageLimitSchema>;

export const TotalCountSchema = z
  .number({ invalid_type_error: INVALID_TOTAL })
  .int(INVALID_TOTAL)
  .min(0, INVALID_TOTAL)
  .safe(INVALID_TOTAL)
  .brand<'TotalCount'>();

export type TotalCount = z.infer<typeof TotalCountSchema>;

export const TotalPagesSchema = z
  .number({ invalid_type_error: INVALID_TOTAL_PAGES })
  .int(INVALID_TOTAL_PAGES)
  .min(0, INVALID_TOTAL_PAGES)
  .safe(INVALID_TOTAL_PAGES)
  .brand<'TotalPages'>();

export type TotalPages = z.infer<typeof TotalPagesSchema>;

export const PaginationOffsetSchema = z
  .number({ invalid_type_error: INVALID_OFFSET })
  .int(INVALID_OFFSET)
  .min(0, INVALID_OFFSET)
  .safe(INVALID_OFFSET)
  .brand<'PaginationOffset'>();

export type PaginationOffset = z.infer<typeof PaginationOffsetSchema>;

const INTEGER_STRING = /^-?\d+$/;

export const PaginationQuerySchema = z
  .object({
    page: z
      .union(
        [
          z.number({ invalid_type_error: INVALID_PAGE }),
          z.string({ invalid_type_error: INVALID_PAGE }).regex(INTEGER_STRING, INVALID_PAGE).transform(Number),
        ],
        { errorMap: () => ({ message: INVALID_PAGE }) },
      )
      .default(1)
      .pipe(PageNumberSchema),
    limit: z
      .union(
        [
          z.number({ invalid_type_error: INVALID_LIMIT }),
          z.string({ invalid_type_error: INVALID_LIMIT }).regex(INTEGER_STRING, INVALID_LIMIT).transform(Number),
        ],
        { errorMap: () => ({ message: INVALID_LIMIT }) },
      )
      .default(DEFAULT_PAGE_LIMIT)
      .pipe(PageLimitSchema),
  })
  .readonly();

export type PaginationQuery = z.infer<typeof PaginationQuerySchema>;

export const PaginationMetaSchema = z
  .object({
    page: PageNumberSchema,
    limit: PageLimitSchema,
    total: TotalCountSchema,
    totalPages: TotalPagesSchema,
  })
  .readonly();

export type PaginationMeta = z.infer<typeof PaginationMetaSchema>;

export type PaginatedResponse<T> = {
  readonly items: readonly T[];
  readonly pagination: PaginationMeta;
};

export type PaginatedResponseSchema<T extends z.ZodTypeAny> = z.ZodReadonly<
  z.ZodObject<{
    items: z.ZodReadonly<z.ZodArray<T>>;
    pagination: typeof PaginationMetaSchema;
  }>
>;
