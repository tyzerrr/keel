import { describe, expect, it } from 'vitest';
import * as runtime from './index.js';

describe('@keel/runtime public API', () => {
  it('内部専用スキーマを公開しない', () => {
    const internalSymbols = [
      'DatabaseErrorCauseSchema',
      'QuantitySchema',
      'TaxableSchema',
      'TaxRateSchema',
      'PaginationOffsetSchema',
      'TotalPagesSchema',
    ];

    expect(internalSymbols.filter((name) => name in runtime)).toEqual([]);
  });

  it('意図した値シンボルのみを公開する', () => {
    expect(Object.keys(runtime).sort()).toEqual(
      [
        'ApiErrorResponseSchema',
        'DEFAULT_PAGE_LIMIT',
        'DEFAULT_TAX_RATE_PERCENT',
        'ErrorCodeSchema',
        'ErrorMessageSchema',
        'FieldPathSchema',
        'MAX_PAGE_LIMIT',
        'MAX_PAGE_NUMBER',
        'MoneySchema',
        'PageLimitSchema',
        'PageNumberSchema',
        'PaginationMetaSchema',
        'PaginationQuerySchema',
        'RecordIdSchema',
        'RecordVersionSchema',
        'TenantIdSchema',
        'TotalCountSchema',
        'UserIdSchema',
        'addMoney',
        'authorize',
        'buildPaginatedResponse',
        'calcTax',
        'calcTotalWithTax',
        'createPaginatedResponseSchema',
        'createScopedRepo',
        'formatYen',
        'fromZodError',
        'getPaginationOffset',
        'keelBaseColumns',
        'mapDatabaseError',
        'mapWriteDatabaseError',
        'multiplyMoney',
        'newAbortedError',
        'newAlreadyExistsError',
        'newFailedPreconditionError',
        'newInternalError',
        'newInvalidArgumentError',
        'newNotFoundError',
        'newPermissionDeniedError',
        'newUnauthenticatedError',
        'newUnavailableError',
        'parseMoney',
        'parsePaginationQuery',
        'parseRecordId',
        'parseRecordVersion',
        'parseTenantId',
        'parseTotalCount',
        'parseUserId',
        'sumMoney',
        'toHttpResponse',
        'validate',
      ].sort(),
    );
  });
});
