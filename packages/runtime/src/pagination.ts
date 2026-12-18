import { z } from 'zod';

export const DEFAULT_PAGE_LIMIT = 20;
export const MAX_PAGE_LIMIT = 100;

export const PaginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_LIMIT).default(DEFAULT_PAGE_LIMIT),
});

export type PaginationQuery = z.infer<typeof PaginationQuerySchema>;

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export const PaginationMetaSchema = z.object({
  page: z.number().int().min(1),
  limit: z.number().int().min(1),
  total: z.number().int().min(0),
  totalPages: z.number().int().min(0),
});

export function createPaginatedResponseSchema<T extends z.ZodTypeAny>(itemSchema: T) {
  return z.object({
    items: z.array(itemSchema),
    pagination: PaginationMetaSchema,
  });
}

export function buildPaginatedResponse<T>(params: {
  items: T[];
  page: number;
  limit: number;
  total: number;
}): { items: T[]; pagination: PaginationMeta } {
  const totalPages = params.total === 0 ? 0 : Math.ceil(params.total / params.limit);
  return {
    items: params.items,
    pagination: {
      page: params.page,
      limit: params.limit,
      total: params.total,
      totalPages,
    },
  };
}

export function getPaginationOffset(query: PaginationQuery): number {
  return (query.page - 1) * query.limit;
}
