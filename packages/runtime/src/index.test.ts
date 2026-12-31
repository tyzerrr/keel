import { err, ok } from 'neverthrow';
import { describe, expect, expectTypeOf, it } from 'vitest';
import type { StateConflictError } from './errors.type.ts';
import type {
  IdempotencyFencingToken,
  IdempotencyLeaseDurationMs,
  IdempotencyLeaseInput,
  IdempotencySettleOutcome,
  IdempotencyStoreOptions,
} from './idempotency.type.ts';
import * as runtime from './index.ts';
import type {
  KeelQaResetRequest,
  QaBrowserCookieTarget,
  QaInputSource,
  QaKeelEnv,
} from './qa-protocol.type.ts';
import type { AnyTableRecordId, RecordId, SingleRecordTableName } from './record-id.type.ts';
import type { ScopedQueryResultHKT } from './scoped-repo.type.ts';
import type { KeelReadOnlyDatabase } from './tx-context.type.ts';

describe('@keel/runtime public API', () => {
  it('内部専用スキーマを公開しない', () => {
    const internalSymbols = [
      'DatabaseErrorCauseSchema',
      'InternalErrorCauseSchema',
      'KeelEnvRecordSchema',
      'SeedManifestShapeSchema',
      'SeedTenantSchema',
      'SeedEntityCollectionsSchema',
      'SeedEntityCountsMapSchema',
      'RecordIdSchema',
      'RecordIdValueSchema',
      'newQaRecordId',
      'inheritContextClock',
      'resolveContextClock',
      'resolveWritableTx',
      'verifyWritableTx',
      'withContextClock',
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
        'CanaryTokenSchema',
        'KEEL_ENV_VALUES',
        'KeelEnvSchema',
        'KeelEnvValueSchema',
        'KeelQaResetRequestSchema',
        'KeelQaResetResponseSchema',
        'LineQuantitySchema',
        'MAX_LINE_QUANTITY',
        'MAX_UNIT_PRICE',
        'QA_KEEL_ENVS',
        'QA_NOW_COOKIE',
        'QA_NOW_HEADER',
        'QA_NOW_SOURCE',
        'QA_RESET_PATH',
        'QA_ROLE_COOKIE',
        'QA_ROLE_HEADER',
        'QA_ROLE_SOURCE',
        'QA_RUN_ID_HEADER',
        'QA_TENANT_COOKIE',
        'QA_TENANT_HEADER',
        'QA_TENANT_SOURCE',
        'QA_USER_COOKIE',
        'QA_USER_HEADER',
        'QA_USER_SOURCE',
        'QaTenantKeySchema',
        'SeedCountSchema',
        'SeedEntityCountsSchema',
        'SeedEntityLabelSchema',
        'SeedEntityRefSchema',
        'SeedEntityStateSchema',
        'SeedEpochSchema',
        'SeedRecordIdSchema',
        'SeedScenarioNameSchema',
        'UnitPriceSchema',
        'defineSeedScenarios',
        'optionalTenantRef',
        'optionalTenantSelfRef',
        'parseAllowedKeelEnv',
        'parseCanaryToken',
        'parseKeelEnv',
        'qaId',
        'validateSeedManifest',
        'DEFAULT_PAGE_LIMIT',
        'DEFAULT_TAX_RATE_PERCENT',
        'ErrorCodeSchema',
        'ErrorMessageSchema',
        'FieldPathSchema',
        'HTTP_ERROR_MAPPING',
        'IDEMPOTENCY_KEY_HEADER',
        'IDEMPOTENCY_REPLAYED_HEADER',
        'IdempotencyFencingTokenSchema',
        'IdempotencyKeySchema',
        'IdempotencyLeaseDurationMsSchema',
        'IdempotencyRecordStatusSchema',
        'IdempotencyRequestHashSchema',
        'IdempotencyResponseBodySchema',
        'IdempotencyScopeSchema',
        'IdempotencyStatusCodeSchema',
        'MAX_PAGE_LIMIT',
        'MaxRowsSchema',
        'MAX_PAGE_NUMBER',
        'MoneySchema',
        'PageLimitSchema',
        'PageNumberSchema',
        'PaginationMetaSchema',
        'PaginationQuerySchema',
        'RecordVersionSchema',
        'TenantIdSchema',
        'TotalCountSchema',
        'UserIdSchema',
        'addMoney',
        'authorize',
        'buildPaginatedResponse',
        'calcTax',
        'calcTotalWithTax',
        'clearQaBrowserSessionCookies',
        'createAsyncMutex',
        'createKeelDatabase',
        'createMemoryIdempotencyStore',
        'createPaginatedResponseSchema',
        'createPostgresIdempotencyStore',
        'createScopedReader',
        'createScopedRepo',
        'createUnavailableIdempotencyStore',
        'createUnavailableKeelDatabase',
        'escapeLikePattern',
        'formatYen',
        'fromZodError',
        'getPaginationOffset',
        'hashIdempotencyPayload',
        'keelBaseColumns',
        'keelIdempotencyColumns',
        'keelIdempotencyTable',
        'keelTable',
        'mapDatabaseError',
        'mapTransactionError',
        'mapWriteDatabaseError',
        'moneyFromUnitPrice',
        'multiplyMoney',
        'newAbortedError',
        'newAlreadyExistsError',
        'newFailedPreconditionError',
        'newInternalError',
        'newIntegerQueryParamSchema',
        'newInvalidArgumentError',
        'newNotFoundError',
        'newPermissionDeniedError',
        'newStateConflictError',
        'newUnauthenticatedError',
        'newRecordIdSchema',
        'newUnavailableError',
        'parseIdempotencyKey',
        'parseMaxRows',
        'parseMoney',
        'parsePaginationQuery',
        'parseRecordId',
        'parseRecordVersion',
        'parseTenantId',
        'parseTotalCount',
        'parseUserId',
        'readQaBrowserSessionCookies',
        'sumMoney',
        'tenantRef',
        'toHttpResponse',
        'validateZodSchema',
        'writeQaBrowserSessionCookies',
        'yenOf',
      ].sort(),
    );
  });

  it('QA プロトコルの型をルートからも公開する', () => {
    expectTypeOf<runtime.KeelQaResetRequest>().toEqualTypeOf<KeelQaResetRequest>();
    expectTypeOf<runtime.QaBrowserCookieTarget>().toEqualTypeOf<QaBrowserCookieTarget>();
    expectTypeOf<runtime.QaInputSource>().toEqualTypeOf<QaInputSource>();
    expectTypeOf<runtime.QaKeelEnv>().toEqualTypeOf<QaKeelEnv>();
  });
});

describe('@keel/runtime の公開ヘルパー', () => {
  it('escapeLikePattern は LIKE のワイルドカードとエスケープ文字をエスケープする', () => {
    expect(runtime.escapeLikePattern('100%_off\\')).toBe('100\\%\\_off\\\\');
    expect(runtime.escapeLikePattern('plain')).toBe('plain');
  });

  it('newIntegerQueryParamSchema で検証した結果を validateZodSchema で Result として受け取れる', () => {
    const quantitySchema = runtime.newIntegerQueryParamSchema({
      min: 1,
      max: 100,
      defaultValue: 20,
    });

    expect(runtime.validateZodSchema(quantitySchema, undefined)).toEqual(ok(20));
    expect(runtime.validateZodSchema(quantitySchema, '42')).toEqual(ok(42));
    expect(runtime.validateZodSchema(quantitySchema, '1e2')).toEqual(
      err(runtime.newInvalidArgumentError('整数で指定してください')),
    );
  });

  it('冪等性ストアの実装と生成に必要な型を公開する', () => {
    expectTypeOf<runtime.IdempotencyStoreOptions>().toEqualTypeOf<IdempotencyStoreOptions>();
    expectTypeOf<runtime.IdempotencyLeaseDurationMs>().toEqualTypeOf<IdempotencyLeaseDurationMs>();
    expectTypeOf<runtime.IdempotencyLeaseInput>().toEqualTypeOf<IdempotencyLeaseInput>();
    expectTypeOf<runtime.IdempotencyFencingToken>().toEqualTypeOf<IdempotencyFencingToken>();
    expectTypeOf<runtime.IdempotencySettleOutcome>().toEqualTypeOf<IdempotencySettleOutcome>();
  });

  it('読み取り専用の入口だけを持つ KeelReadOnlyDatabase を型として公開する', () => {
    expectTypeOf<runtime.KeelReadOnlyDatabase>().toEqualTypeOf<KeelReadOnlyDatabase>();
  });

  it('ScopedQueryResultHKT を型として公開する', () => {
    expectTypeOf<runtime.ScopedQueryResultHKT>().toEqualTypeOf<ScopedQueryResultHKT>();
  });

  it('StateConflictError と newStateConflictError をルートから公開する', () => {
    expectTypeOf<runtime.StateConflictError>().toEqualTypeOf<StateConflictError>();
    expect(runtime.newStateConflictError('下書きの請求書だけ編集できます')).toEqual({
      kind: 'StateConflict',
      message: '下書きの請求書だけ編集できます',
    });
  });

  it('ルートの parseRecordId は、テーブル別の ID を返す', () => {
    const id = '550e8400-e29b-41d4-a716-446655440000';
    const parsed = runtime.parseRecordId('clients', id);

    expect(parsed).toEqual(ok(id));
    expectTypeOf(parsed._unsafeUnwrap()).toEqualTypeOf<runtime.RecordId<'clients'>>();
    expectTypeOf<runtime.RecordId<'clients'>>().toEqualTypeOf<RecordId<'clients'>>();
    expectTypeOf<runtime.AnyTableRecordId>().toEqualTypeOf<AnyTableRecordId>();
    expectTypeOf<runtime.SingleRecordTableName<'clients'>>().toEqualTypeOf<
      SingleRecordTableName<'clients'>
    >();
    expectTypeOf<runtime.SingleRecordTableName<'clients' | 'invoices'>>().toBeNever();
  });
});
