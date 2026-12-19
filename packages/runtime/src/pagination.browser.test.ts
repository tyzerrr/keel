import { describe, expect, it } from 'vitest';
import * as paginationBrowser from './pagination.browser.js';

describe('@keel/runtime/pagination public API', () => {
  it('内部専用スキーマを公開しない', () => {
    const internalSymbols = ['PaginationOffsetSchema', 'TotalPagesSchema'];

    expect(internalSymbols.filter((name) => name in paginationBrowser)).toEqual([]);
  });

  it('意図した値シンボルのみを公開する', () => {
    expect(Object.keys(paginationBrowser).sort()).toEqual(
      [
        'DEFAULT_PAGE_LIMIT',
        'MAX_PAGE_LIMIT',
        'MAX_PAGE_NUMBER',
        'PageLimitSchema',
        'PageNumberSchema',
        'PaginationMetaSchema',
        'PaginationQuerySchema',
        'TotalCountSchema',
      ].sort(),
    );
  });
});
