import type { Result } from 'neverthrow';
import type { InvalidArgumentError } from './errors.type.ts';
import { type IdempotencyKey, IdempotencyKeySchema } from './idempotency.type.ts';
import { validateZodSchema } from './validate-zod-schema.ts';

export {
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENCY_REPLAYED_HEADER,
  IdempotencyKeySchema,
  IdempotencyRecordStatusSchema,
  IdempotencyRequestHashSchema,
  IdempotencyResponseBodySchema,
  IdempotencyScopeSchema,
  IdempotencyStatusCodeSchema,
  type IdempotencyAcquireOutcome,
  type IdempotencyCompleteInput,
  type IdempotencyKey,
  type IdempotencyKeyInput,
  type IdempotencyRecordStatus,
  type IdempotencyRequestHash,
  type IdempotencyResponseBody,
  type IdempotencyScope,
  type IdempotencyStatusCode,
  type IdempotencyStore,
  type IdempotencyStoreError,
} from './idempotency.type.ts';

export const parseIdempotencyKey = (value: unknown): Result<IdempotencyKey, InvalidArgumentError> =>
  validateZodSchema(IdempotencyKeySchema, value);
