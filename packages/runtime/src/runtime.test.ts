import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  AppError,
  buildPaginatedResponse,
  calcTax,
  calcTotalWithTax,
  getPaginationOffset,
  Money,
  PaginationQuerySchema,
  sumYen,
  toApiErrorResponse,
} from './index.js';

describe('@keel/runtime Money & Tax', () => {
  it('truncates tax down to integer yen', () => {
    expect(calcTax(999, 10)).toBe(99);
    expect(calcTax(105, 10)).toBe(10);
    expect(calcTax(0, 10)).toBe(0);
    expect(calcTotalWithTax(999, 10)).toEqual({
      subtotalYen: 999,
      taxYen: 99,
      totalYen: 1098,
    });
  });

  it('rejects non-integer or negative tax inputs', () => {
    expect(() => calcTax(100.5)).toThrow(AppError);
    expect(() => calcTax(-1)).toThrow(AppError);
    expect(() => Money.ofYen(12.3)).toThrow(AppError);
  });

  it('sums integer yen values accurately', () => {
    expect(sumYen([1000, 2500, 333])).toBe(3833);
    expect(Money.ofYen(1200).add(Money.ofYen(300)).tax().yen).toBe(150);
  });
});

describe('@keel/runtime Pagination', () => {
  it('defaults limit to 20 and page to 1', () => {
    const parsed = PaginationQuerySchema.parse({});
    expect(parsed).toEqual({ page: 1, limit: 20 });
    expect(getPaginationOffset(parsed)).toBe(0);
  });

  it('computes pagination meta', () => {
    expect(buildPaginatedResponse({ items: ['a'], page: 2, limit: 20, total: 45 })).toEqual({
      items: ['a'],
      pagination: { page: 2, limit: 20, total: 45, totalPages: 3 },
    });
  });
});

describe('@keel/runtime Error normalization', () => {
  it('maps ZodError to 400 VALIDATION_ERROR with fieldErrors', () => {
    const schema = z.object({ title: z.string().min(1, '必須です') });
    const parsed = schema.safeParse({ title: '' });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      const res = toApiErrorResponse(parsed.error);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(res.body.error.fieldErrors).toEqual([{ field: 'title', message: '必須です' }]);
    }
  });
});
