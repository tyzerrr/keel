import type { Result } from 'neverthrow';
import { z } from 'zod';
import type { InvalidArgumentError } from './errors.type.ts';
import {
  PaginationMetaSchema,
  PaginationOffsetSchema,
  PaginationQuerySchema,
  TotalCountSchema,
  TotalPagesSchema,
  type PaginatedResponse,
  type PaginatedResponseSchema,
  type PaginationOffset,
  type PaginationQuery,
  type TotalCount,
  type TotalPages,
} from './pagination.type.ts';
import { validateZodSchema } from './validate-zod-schema.ts';

export const parsePaginationQuery = (
  input: unknown,
): Result<PaginationQuery, InvalidArgumentError> => validateZodSchema(PaginationQuerySchema, input);

export const parseTotalCount = (value: number): Result<TotalCount, InvalidArgumentError> =>
  validateZodSchema(TotalCountSchema, value);

const newPaginationOffset = (query: PaginationQuery): PaginationOffset =>
  PaginationOffsetSchema.parse((query.page - 1) * query.limit);

const newTotalPages = (total: TotalCount, limit: PaginationQuery['limit']): TotalPages =>
  TotalPagesSchema.parse(total === 0 ? 0 : Math.ceil(total / limit));

export const getPaginationOffset = (query: PaginationQuery): PaginationOffset =>
  newPaginationOffset(query);

export const buildPaginatedResponse = <T>(params: {
  readonly items: readonly T[];
  readonly query: PaginationQuery;
  readonly total: TotalCount;
}): PaginatedResponse<T> => ({
  items: params.items,
  pagination: {
    page: params.query.page,
    limit: params.query.limit,
    total: params.total,
    totalPages: newTotalPages(params.total, params.query.limit),
  },
});

export const createPaginatedResponseSchema = <T extends z.ZodTypeAny>(
  itemSchema: T,
): PaginatedResponseSchema<T> =>
  z
    .object({
      items: z.array(itemSchema).readonly(),
      pagination: PaginationMetaSchema,
    })
    .readonly();
