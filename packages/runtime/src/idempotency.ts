import { createHash } from 'node:crypto';
import {
  and,
  eq,
  isNull,
  sql,
  type ExtractTablesWithRelations,
  type SQL,
  type TablesRelationalConfig,
} from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import { err, errAsync, ok, okAsync, type Result, ResultAsync } from 'neverthrow';
import { newInternalError, newUnavailableError } from './errors.ts';
import type { InternalError } from './errors.type.ts';
import {
  type IdempotencyAcquireOutcome,
  type IdempotencyCompleteInput,
  type IdempotencyFencingToken,
  IdempotencyFencingTokenSchema,
  type IdempotencyKeyInput,
  type IdempotencyLeaseDurationMs,
  type IdempotencyLeaseInput,
  type IdempotencyRequestHash,
  IdempotencyRequestHashSchema,
  type IdempotencyResponseBody,
  IdempotencyResponseBodySchema,
  type IdempotencySettleOutcome,
  type IdempotencyStatusCode,
  IdempotencyStatusCodeSchema,
  type IdempotencyStore,
  type IdempotencyStoreError,
  type IdempotencyStoreOptions,
} from './idempotency.type.ts';
import type { AnyTableRecordId } from './record-id.type.ts';
import { mapDatabaseError } from './scoped-repo.ts';
import type { ScopedQueryResultHKT, ScopedRepoDb } from './scoped-repo.type.ts';
import {
  type KeelIdempotencyTable,
  type RecordVersion,
  RecordVersionSchema,
} from './table.type.ts';
import { resolveWritableTx, verifyWritableTx } from './tx-context.ts';
import type { TxExecutor, TxState } from './tx-context.type.ts';

export {
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENCY_REPLAYED_HEADER,
  IdempotencyFencingTokenSchema,
  IdempotencyKeySchema,
  IdempotencyLeaseDurationMsSchema,
  IdempotencyRecordStatusSchema,
  IdempotencyRequestHashSchema,
  IdempotencyResponseBodySchema,
  IdempotencyScopeSchema,
  IdempotencyStatusCodeSchema,
  type IdempotencyAcquireOutcome,
  type IdempotencyCompleteInput,
  type IdempotencyFencingToken,
  type IdempotencyKey,
  type IdempotencyKeyInput,
  type IdempotencyLeaseDurationMs,
  type IdempotencyLeaseInput,
  type IdempotencyRecordStatus,
  type IdempotencyRequestHash,
  type IdempotencyResponseBody,
  type IdempotencyScope,
  type IdempotencySettleOutcome,
  type IdempotencyStatusCode,
  type IdempotencyStore,
  type IdempotencyStoreError,
  type IdempotencyStoreOptions,
} from './idempotency.type.ts';
export { parseIdempotencyKey } from './idempotency.browser.ts';

const INITIAL_VERSION = RecordVersionSchema.parse(1);

const MAX_ACQUIRE_ATTEMPTS = 3;

const defaultNow = (): Date => new Date();

const entryKeyOf = (input: IdempotencyKeyInput): string =>
  `${input.tenantId.length}:${input.tenantId}\0${input.scope.length}:${input.scope}\0${input.key}`;

const newIdempotencyRequestHash = (digestHex: string): IdempotencyRequestHash =>
  IdempotencyRequestHashSchema.parse(digestHex);

export const hashIdempotencyPayload = (input: {
  readonly method: string;
  readonly path: string;
  readonly bodyBytes: Uint8Array;
}): IdempotencyRequestHash => {
  const normalizedMethod = input.method.toUpperCase();
  const hasher = createHash('sha256');
  hasher.update(`${normalizedMethod.length}:${normalizedMethod}\0`);
  hasher.update(`${input.path.length}:${input.path}\0`);
  hasher.update(`${input.bodyBytes.byteLength}:`);
  hasher.update(input.bodyBytes);
  return newIdempotencyRequestHash(hasher.digest('hex'));
};

export const createAsyncMutex = (): {
  readonly run: <TValue, TError>(
    task: () => ResultAsync<TValue, TError>,
  ) => ResultAsync<TValue, TError>;
} => {
  const state = new Map<'tail', Promise<void>>();
  return {
    run: (task) => {
      const previous = state.get('tail') ?? Promise.resolve();
      const execution = previous.then(async () => task());
      const nextTail = execution.then(
        () => undefined,
        () => undefined,
      );
      state.set('tail', nextTail);
      return ResultAsync.fromSafePromise(execution).andThen((result) => result);
    },
  };
};

const newFencingToken = (value: string): IdempotencyFencingToken =>
  IdempotencyFencingTokenSchema.parse(value);

const isLeaseExpired = (lease: {
  readonly startedAt: Date;
  readonly durationMs: IdempotencyLeaseDurationMs;
  readonly now: Date;
}): boolean => lease.now.getTime() - lease.startedAt.getTime() >= lease.durationMs;

const requireClaimTenant =
  (input: IdempotencyKeyInput) =>
  <TState extends Pick<TxState, 'tenantId'>>(state: TState): Result<TState, InternalError> =>
    state.tenantId === input.tenantId
      ? ok(state)
      : err(newInternalError(new Error('Idempotency claim belongs to another tenant')));

const SETTLED: IdempotencySettleOutcome = { kind: 'settled' };

const LEASE_LOST: IdempotencySettleOutcome = { kind: 'leaseLost' };

export const createMemoryIdempotencyStore = (
  options: IdempotencyStoreOptions,
): IdempotencyStore => {
  const getNow = options.now ?? defaultNow;
  const sequence = new Map<'last', number>();
  const entries = new Map<
    string,
    | {
        readonly status: 'in_progress';
        readonly requestHash: IdempotencyRequestHash;
        readonly fencingToken: IdempotencyFencingToken;
        readonly leasedAt: Date;
      }
    | {
        readonly status: 'completed';
        readonly requestHash: IdempotencyRequestHash;
        readonly responseStatus: IdempotencyStatusCode;
        readonly responseBody: IdempotencyResponseBody;
      }
  >();

  const startLease = (input: IdempotencyKeyInput, leasedAt: Date): IdempotencyAcquireOutcome => {
    const next = (sequence.get('last') ?? 0) + 1;
    sequence.set('last', next);
    const fencingToken = newFencingToken(`${next}`);
    entries.set(entryKeyOf(input), {
      status: 'in_progress',
      requestHash: input.requestHash,
      fencingToken,
      leasedAt,
    });
    return { kind: 'acquired', claim: { ...input, fencingToken } };
  };

  const holdsLease = (input: IdempotencyLeaseInput): boolean => {
    const existing = entries.get(entryKeyOf(input));
    return (
      existing?.status === 'in_progress' &&
      existing.requestHash === input.requestHash &&
      existing.fencingToken === input.fencingToken
    );
  };

  const settleLease = (input: IdempotencyCompleteInput): IdempotencySettleOutcome => {
    if (!holdsLease(input)) {
      return LEASE_LOST;
    }
    entries.set(entryKeyOf(input), {
      status: 'completed',
      requestHash: input.requestHash,
      responseStatus: input.status,
      responseBody: input.body,
    });
    return SETTLED;
  };

  return {
    acquire: (input) => {
      const now = getNow();
      const existing = entries.get(entryKeyOf(input));
      if (existing === undefined) {
        return okAsync(startLease(input, now));
      }
      if (existing.requestHash !== input.requestHash) {
        return okAsync({ kind: 'conflict' });
      }
      if (existing.status === 'in_progress') {
        return okAsync(
          isLeaseExpired({
            startedAt: existing.leasedAt,
            durationMs: options.leaseDurationMs,
            now,
          })
            ? startLease(input, now)
            : { kind: 'inProgress' },
        );
      }
      return okAsync({
        kind: 'replay',
        status: existing.responseStatus,
        body: existing.responseBody,
      });
    },
    complete: (input) => okAsync(settleLease(input)),
    completeInTx: (tx, input) =>
      verifyWritableTx(tx)
        .andThen(requireClaimTenant(input))
        .asyncAndThen(() => okAsync(settleLease(input))),
    release: (input) => {
      if (!holdsLease(input)) {
        return okAsync(LEASE_LOST);
      }
      entries.delete(entryKeyOf(input));
      return okAsync(SETTLED);
    },
  };
};

const failUnavailableIdempotency = (): ResultAsync<never, IdempotencyStoreError> =>
  errAsync(newUnavailableError('冪等性ストアが設定されていません'));

export const createUnavailableIdempotencyStore = (): IdempotencyStore => ({
  acquire: failUnavailableIdempotency,
  complete: failUnavailableIdempotency,
  completeInTx: failUnavailableIdempotency,
  release: failUnavailableIdempotency,
});

const newRowFencingToken = (row: {
  readonly id: AnyTableRecordId;
  readonly version: RecordVersion;
}): IdempotencyFencingToken => newFencingToken(`${row.id}:${row.version}`);

const newAcquiredOutcome = (
  input: IdempotencyKeyInput,
  row: { readonly id: AnyTableRecordId; readonly version: RecordVersion },
): IdempotencyAcquireOutcome => ({
  kind: 'acquired',
  claim: { ...input, fencingToken: newRowFencingToken(row) },
});

const readCompletedOutcome = (row: {
  readonly responseStatus: unknown;
  readonly responseBody: unknown;
}): ResultAsync<IdempotencyAcquireOutcome, IdempotencyStoreError> => {
  const statusParsed = IdempotencyStatusCodeSchema.safeParse(row.responseStatus);
  const bodyParsed = IdempotencyResponseBodySchema.safeParse(row.responseBody);
  if (!statusParsed.success || !bodyParsed.success) {
    return errAsync(newInternalError(new Error('Stored idempotency response is invalid')));
  }
  return okAsync({ kind: 'replay', status: statusParsed.data, body: bodyParsed.data });
};

export const createPostgresIdempotencyStore = <
  TTable extends KeelIdempotencyTable,
  TQueryResult extends ScopedQueryResultHKT,
  TFullSchema extends Record<string, unknown>,
  TSchema extends TablesRelationalConfig = ExtractTablesWithRelations<TFullSchema>,
>(
  db: ScopedRepoDb<TQueryResult, TFullSchema, TSchema>,
  table: TTable,
  options: IdempotencyStoreOptions,
): IdempotencyStore => {
  const baseTable: PgTable = table;
  const getNow = options.now ?? defaultNow;

  const activeKeyWhere = (input: IdempotencyKeyInput): SQL | undefined =>
    and(
      eq(table.tenantId, input.tenantId),
      eq(table.idempotencyScope, input.scope),
      eq(table.idempotencyKey, input.key),
      isNull(table.deletedAt),
    );

  const updateHeldLease = (
    executor: Pick<TxExecutor, 'update'>,
    input: IdempotencyLeaseInput,
    values: Record<string, unknown>,
  ) =>
    ResultAsync.fromPromise(
      executor
        .update(baseTable)
        .set({ ...values, version: sql`${table.version} + 1` })
        .where(
          and(
            activeKeyWhere(input),
            eq(table.requestHash, input.requestHash),
            eq(table.status, 'in_progress'),
            sql`${table.id}::text || ':' || ${table.version}::text = ${input.fencingToken}`,
          ),
        )
        .returning({ id: table.id, version: table.version }),
      mapDatabaseError,
    ).map((updatedRows) => updatedRows[0] ?? null);

  const settleHeldLease = (
    executor: Pick<TxExecutor, 'update'>,
    input: IdempotencyLeaseInput,
    values: Record<string, unknown>,
  ): ResultAsync<IdempotencySettleOutcome, IdempotencyStoreError> =>
    updateHeldLease(executor, input, values).map((updated) =>
      updated === null ? LEASE_LOST : SETTLED,
    );

  const retryAcquire = (
    input: IdempotencyKeyInput,
    remainingAttempts: number,
  ): ResultAsync<IdempotencyAcquireOutcome, IdempotencyStoreError> =>
    remainingAttempts > 1
      ? attemptAcquire(input, remainingAttempts - 1)
      : okAsync({ kind: 'inProgress' });

  const attemptAcquire = (
    input: IdempotencyKeyInput,
    remainingAttempts: number,
  ): ResultAsync<IdempotencyAcquireOutcome, IdempotencyStoreError> => {
    const now = getNow();
    const insertValues: Record<string, unknown> = {
      tenantId: input.tenantId,
      idempotencyScope: input.scope,
      idempotencyKey: input.key,
      requestHash: input.requestHash,
      status: 'in_progress',
      responseStatus: null,
      responseBody: null,
      version: INITIAL_VERSION,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };

    return ResultAsync.fromPromise(
      db
        .insert(baseTable)
        .values(insertValues)
        .onConflictDoNothing({
          target: [table.tenantId, table.idempotencyScope, table.idempotencyKey],
          where: isNull(table.deletedAt),
        })
        .returning({ id: table.id, version: table.version }),
      mapDatabaseError,
    ).andThen((insertedRows) => {
      const inserted = insertedRows[0];
      if (inserted !== undefined) {
        return okAsync<IdempotencyAcquireOutcome, IdempotencyStoreError>(
          newAcquiredOutcome(input, inserted),
        );
      }
      return ResultAsync.fromPromise(
        db
          .select({
            id: table.id,
            version: table.version,
            updatedAt: table.updatedAt,
            requestHash: table.requestHash,
            status: table.status,
            responseStatus: table.responseStatus,
            responseBody: table.responseBody,
          })
          .from(baseTable)
          .where(activeKeyWhere(input))
          .limit(1),
        mapDatabaseError,
      ).andThen((rows) => {
        const existing = rows[0];
        if (existing === undefined) {
          return retryAcquire(input, remainingAttempts);
        }
        if (existing.requestHash !== input.requestHash) {
          return okAsync<IdempotencyAcquireOutcome, IdempotencyStoreError>({ kind: 'conflict' });
        }
        if (existing.status === 'in_progress') {
          return isLeaseExpired({
            startedAt: existing.updatedAt,
            durationMs: options.leaseDurationMs,
            now,
          })
            ? updateHeldLease(
                db,
                { ...input, fencingToken: newRowFencingToken(existing) },
                { updatedAt: now },
              ).andThen((takenOver) =>
                takenOver === null
                  ? retryAcquire(input, remainingAttempts)
                  : okAsync(newAcquiredOutcome(input, takenOver)),
              )
            : okAsync<IdempotencyAcquireOutcome, IdempotencyStoreError>({ kind: 'inProgress' });
        }
        return readCompletedOutcome(existing);
      });
    });
  };

  const completeHeldLease = (
    executor: Pick<TxExecutor, 'update'>,
    input: IdempotencyCompleteInput,
  ): ResultAsync<IdempotencySettleOutcome, IdempotencyStoreError> =>
    settleHeldLease(executor, input, {
      status: 'completed',
      responseStatus: input.status,
      responseBody: input.body,
      updatedAt: getNow(),
    });

  return {
    acquire: (input) => attemptAcquire(input, MAX_ACQUIRE_ATTEMPTS),
    complete: (input) => completeHeldLease(db, input),
    completeInTx: (tx, input) =>
      resolveWritableTx(tx)
        .andThen(requireClaimTenant(input))
        .asyncAndThen(({ executor }) => completeHeldLease(executor, input)),
    release: (input) => {
      const now = getNow();
      return settleHeldLease(db, input, { deletedAt: now, updatedAt: now });
    },
  };
};
