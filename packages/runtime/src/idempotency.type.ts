import type { ResultAsync } from 'neverthrow';
import { z } from 'zod';
import type { AuthClaims, TenantId } from './auth-context.type.ts';
import type { InternalError, UnavailableError } from './errors.type.ts';
import type { KEEL_TX, TxHandle } from './tx-handle.type.ts';

export const IDEMPOTENCY_KEY_HEADER = 'idempotency-key';

export const IDEMPOTENCY_REPLAYED_HEADER = 'x-keel-idempotent-replayed';

const INVALID_IDEMPOTENCY_KEY =
  'Idempotency-Key は 1〜128 文字の半角英数字または . _ : - で指定してください';

const INVALID_IDEMPOTENCY_SCOPE = '冪等キーのスコープは 1〜256 文字で指定してください';

const INVALID_IDEMPOTENCY_HASH = 'リクエストハッシュは 64 桁の小文字 16 進数で指定してください';

const INVALID_IDEMPOTENCY_FENCING_TOKEN = 'フェンシングトークンは 1 文字以上で指定してください';

const MIN_IDEMPOTENCY_LEASE_DURATION_MS = 60_000;

const MAX_IDEMPOTENCY_LEASE_DURATION_MS = 86_400_000;

const INVALID_IDEMPOTENCY_LEASE_DURATION = `リース長は ${MIN_IDEMPOTENCY_LEASE_DURATION_MS}〜${MAX_IDEMPOTENCY_LEASE_DURATION_MS} ミリ秒（1 分〜24 時間）の整数で指定してください`;

const INVALID_IDEMPOTENCY_STATUS = 'HTTP ステータスコードは 200〜299 の整数で指定してください';

const INVALID_IDEMPOTENCY_BODY = 'レスポンス本文は文字列で指定してください';

export const IdempotencyKeySchema = z
  .string({ invalid_type_error: INVALID_IDEMPOTENCY_KEY })
  .trim()
  .min(1, INVALID_IDEMPOTENCY_KEY)
  .max(128, INVALID_IDEMPOTENCY_KEY)
  .regex(/^[A-Za-z0-9._:-]+$/, INVALID_IDEMPOTENCY_KEY)
  .brand<'IdempotencyKey'>();

export type IdempotencyKey = z.infer<typeof IdempotencyKeySchema>;

export const IdempotencyScopeSchema = z
  .string({ invalid_type_error: INVALID_IDEMPOTENCY_SCOPE })
  .trim()
  .min(1, INVALID_IDEMPOTENCY_SCOPE)
  .max(256, INVALID_IDEMPOTENCY_SCOPE)
  .brand<'IdempotencyScope'>();

export type IdempotencyScope = z.infer<typeof IdempotencyScopeSchema>;

export const IdempotencyRequestHashSchema = z
  .string({ invalid_type_error: INVALID_IDEMPOTENCY_HASH })
  .regex(/^[0-9a-f]{64}$/, INVALID_IDEMPOTENCY_HASH)
  .brand<'IdempotencyRequestHash'>();

export type IdempotencyRequestHash = z.infer<typeof IdempotencyRequestHashSchema>;

export const IdempotencyFencingTokenSchema = z
  .string({ invalid_type_error: INVALID_IDEMPOTENCY_FENCING_TOKEN })
  .min(1, INVALID_IDEMPOTENCY_FENCING_TOKEN)
  .brand<'IdempotencyFencingToken'>();

export type IdempotencyFencingToken = z.infer<typeof IdempotencyFencingTokenSchema>;

export const IdempotencyLeaseDurationMsSchema = z
  .number({ invalid_type_error: INVALID_IDEMPOTENCY_LEASE_DURATION })
  .int(INVALID_IDEMPOTENCY_LEASE_DURATION)
  .min(MIN_IDEMPOTENCY_LEASE_DURATION_MS, INVALID_IDEMPOTENCY_LEASE_DURATION)
  .max(MAX_IDEMPOTENCY_LEASE_DURATION_MS, INVALID_IDEMPOTENCY_LEASE_DURATION)
  .brand<'IdempotencyLeaseDurationMs'>();

export type IdempotencyLeaseDurationMs = z.infer<typeof IdempotencyLeaseDurationMsSchema>;

export const IdempotencyStatusCodeSchema = z
  .number({ invalid_type_error: INVALID_IDEMPOTENCY_STATUS })
  .int(INVALID_IDEMPOTENCY_STATUS)
  .min(200, INVALID_IDEMPOTENCY_STATUS)
  .max(299, INVALID_IDEMPOTENCY_STATUS)
  .brand<'IdempotencyStatusCode'>();

export type IdempotencyStatusCode = z.infer<typeof IdempotencyStatusCodeSchema>;

export const IdempotencyResponseBodySchema = z
  .string({ invalid_type_error: INVALID_IDEMPOTENCY_BODY })
  .brand<'IdempotencyResponseBody'>();

export type IdempotencyResponseBody = z.infer<typeof IdempotencyResponseBodySchema>;

export const IdempotencyRecordStatusSchema = z.enum(['in_progress', 'completed']);

export type IdempotencyRecordStatus = z.infer<typeof IdempotencyRecordStatusSchema>;

export type IdempotencyKeyInput = {
  readonly tenantId: TenantId;
  readonly scope: IdempotencyScope;
  readonly key: IdempotencyKey;
  readonly requestHash: IdempotencyRequestHash;
};

export type IdempotencyLeaseInput = IdempotencyKeyInput & {
  readonly fencingToken: IdempotencyFencingToken;
};

export type IdempotencyCompleteInput = IdempotencyLeaseInput & {
  readonly status: IdempotencyStatusCode;
  readonly body: IdempotencyResponseBody;
};

export type IdempotencyAcquireOutcome =
  | { readonly kind: 'acquired'; readonly claim: IdempotencyLeaseInput }
  | {
      readonly kind: 'replay';
      readonly status: IdempotencyStatusCode;
      readonly body: IdempotencyResponseBody;
    }
  | { readonly kind: 'conflict' }
  | { readonly kind: 'inProgress' };

export type IdempotencySettleOutcome =
  { readonly kind: 'settled' } | { readonly kind: 'leaseLost' };

export type IdempotencyStoreError = UnavailableError | InternalError;

export type IdempotencyStoreOptions = {
  readonly leaseDurationMs: IdempotencyLeaseDurationMs;
  readonly now?: () => Date;
};

type WritableTxContext = AuthClaims & {
  readonly [KEEL_TX]: TxHandle<'readWrite'>;
};

export type IdempotencyStore = {
  readonly acquire: (
    input: IdempotencyKeyInput,
  ) => ResultAsync<IdempotencyAcquireOutcome, IdempotencyStoreError>;
  readonly complete: (
    input: IdempotencyCompleteInput,
  ) => ResultAsync<IdempotencySettleOutcome, IdempotencyStoreError>;
  readonly completeInTx: (
    tx: WritableTxContext,
    input: IdempotencyCompleteInput,
  ) => ResultAsync<IdempotencySettleOutcome, IdempotencyStoreError>;
  readonly release: (
    input: IdempotencyLeaseInput,
  ) => ResultAsync<IdempotencySettleOutcome, IdempotencyStoreError>;
};
