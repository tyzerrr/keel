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

const INTEGER_QUERY_PARAM_MESSAGE = '整数で指定してください';

const DECIMAL_INTEGER_PATTERN = /^-?\d+$/;

const newBoundedIntSchema = (options: {
  readonly min: number;
  readonly max?: number;
}): z.ZodNumber => {
  const boundedMin = z
    .number()
    .int(INTEGER_QUERY_PARAM_MESSAGE)
    .min(options.min, `${options.min}以上の整数で指定してください`)
    .safe(INTEGER_QUERY_PARAM_MESSAGE);
  return options.max !== undefined
    ? boundedMin.max(options.max, `${options.max}以下の整数で指定してください`)
    : boundedMin;
};

const newStrictIntPipe = (options: {
  readonly min: number;
  readonly max?: number;
}): z.ZodType<number, z.ZodTypeDef, string> =>
  z
    .string({
      required_error: INTEGER_QUERY_PARAM_MESSAGE,
      invalid_type_error: INTEGER_QUERY_PARAM_MESSAGE,
    })
    .regex(DECIMAL_INTEGER_PATTERN, INTEGER_QUERY_PARAM_MESSAGE)
    .transform((value) => Number(value))
    .pipe(newBoundedIntSchema(options));

const integerQueryDocSchemas = new WeakMap<z.ZodTypeAny, z.ZodTypeAny>();

const newIntegerQueryDocSchema = (options: {
  readonly min: number;
  readonly max?: number;
  readonly defaultValue?: number;
}): z.ZodTypeAny => {
  const lowerBounded = z.number().int().min(options.min);
  const bounded = options.max === undefined ? lowerBounded : lowerBounded.max(options.max);
  return options.defaultValue === undefined ? bounded : bounded.default(options.defaultValue);
};

export const findIntegerQueryDocSchema = (schema: z.ZodTypeAny): z.ZodTypeAny | undefined =>
  schema instanceof z.ZodOptional
    ? findIntegerQueryDocSchema(schema.unwrap())?.optional()
    : integerQueryDocSchemas.get(schema);

export function newIntegerQueryParamSchema(options: {
  readonly min: number;
  readonly max?: number;
  readonly defaultValue: number;
}): z.ZodType<number, z.ZodTypeDef, string | undefined>;
export function newIntegerQueryParamSchema(options: {
  readonly min: number;
  readonly max?: number;
}): z.ZodType<number, z.ZodTypeDef, string>;
export function newIntegerQueryParamSchema(options: {
  readonly min: number;
  readonly max?: number;
  readonly defaultValue?: number;
}): z.ZodType<number, z.ZodTypeDef, string | undefined> | z.ZodType<number, z.ZodTypeDef, string> {
  const strictIntPipe = newStrictIntPipe(options);
  const schema =
    options.defaultValue !== undefined
      ? z
          .string({ invalid_type_error: INTEGER_QUERY_PARAM_MESSAGE })
          .optional()
          .default(String(options.defaultValue))
          .pipe(strictIntPipe)
      : strictIntPipe;
  integerQueryDocSchemas.set(schema, newIntegerQueryDocSchema(options));
  return schema;
}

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
