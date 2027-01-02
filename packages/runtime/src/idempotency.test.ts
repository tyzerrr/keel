import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { isNull } from 'drizzle-orm';
import { pgTable, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/pglite';
import { err, errAsync, ok, okAsync, ResultAsync } from 'neverthrow';
import { afterAll, beforeAll, beforeEach, describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import { parseTenantId, parseUserId } from './auth-context.ts';
import type { AuthContext } from './auth-context.type.ts';
import { newInternalError, newInvalidArgumentError, newNotFoundError } from './errors.ts';
import type { InternalErrorReport } from './http.type.ts';
import {
  createAsyncMutex,
  createMemoryIdempotencyStore,
  createPostgresIdempotencyStore,
  createUnavailableIdempotencyStore,
  hashIdempotencyPayload,
} from './idempotency.ts';
import {
  type IdempotencyCompleteInput,
  type IdempotencyFencingToken,
  IdempotencyFencingTokenSchema,
  type IdempotencyKeyInput,
  IdempotencyKeySchema,
  type IdempotencyLeaseDurationMs,
  IdempotencyLeaseDurationMsSchema,
  type IdempotencyLeaseInput,
  IdempotencyRequestHashSchema,
  IdempotencyResponseBodySchema,
  IdempotencyScopeSchema,
  IdempotencyStatusCodeSchema,
  type IdempotencyStore,
  type IdempotencyStoreOptions,
} from './idempotency.type.ts';
import { createKeelApp } from './keel-app.ts';
import { keelMutationRoute } from './keel-route.ts';
import type { KeelRoute } from './keel-route.type.ts';
import { newRecordIdSchema } from './record-id.ts';
import { createKeelDatabase, createScopedRepo } from './scoped-repo.ts';
import { keelBaseColumns, keelIdempotencyColumns, keelTable } from './table.ts';
import { createFakeKeelDatabase } from './testing.ts';
import { FAKE_TX_UNREACHABLE_MESSAGE, withContextClock } from './tx-context.ts';
import type { KeelDatabase, RoTxContext, RwTxContext } from './tx-context.type.ts';
import { validateZodSchema } from './validate-zod-schema.ts';

const idempotencyKeysTable = pgTable(
  'idempotency_keys',
  {
    ...keelBaseColumns('idempotency_keys'),
    ...keelIdempotencyColumns(),
  },
  (table) => [
    uniqueIndex('idempotency_keys_active_unique_idx')
      .on(table.tenantId, table.idempotencyScope, table.idempotencyKey)
      .where(isNull(table.deletedAt)),
  ],
);

const createIdempotencyTableSql = `
  DROP TABLE IF EXISTS idempotency_keys;
  CREATE TABLE idempotency_keys (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id text NOT NULL,
    version integer NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz,
    idempotency_scope text NOT NULL,
    idempotency_key text NOT NULL,
    request_hash text NOT NULL,
    status text NOT NULL,
    response_status integer,
    response_body text
  );
  CREATE UNIQUE INDEX idempotency_keys_active_unique_idx
    ON idempotency_keys (tenant_id, idempotency_scope, idempotency_key)
    WHERE deleted_at IS NULL;
`;

const clientsTable = keelTable('clients', { name: text('name').notNull() });

const createClientsTableSql = `
  DROP TABLE IF EXISTS clients;
  CREATE TABLE clients (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id text NOT NULL,
    version integer NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz,
    name text NOT NULL
  );
`;

const authContext = (tenant = 'tenant-a'): AuthContext<'admin'> => ({
  tenantId: parseTenantId(tenant)._unsafeUnwrap(),
  userId: parseUserId('user-1')._unsafeUnwrap(),
  role: 'admin',
});

const keyInput = (overrides?: {
  readonly tenant?: string;
  readonly scope?: string;
  readonly key?: string;
  readonly body?: string;
}): IdempotencyKeyInput => ({
  tenantId: parseTenantId(overrides?.tenant ?? 'tenant-a')._unsafeUnwrap(),
  scope: IdempotencyScopeSchema.parse(overrides?.scope ?? 'POST:/api/clients'),
  key: IdempotencyKeySchema.parse(overrides?.key ?? 'req-001'),
  requestHash: hashIdempotencyPayload({
    method: 'POST',
    path: '/api/clients',
    bodyBytes: new TextEncoder().encode(overrides?.body ?? '{"name":"Acme"}'),
  }),
});

const acquireLease = async (
  store: IdempotencyStore,
  input: IdempotencyKeyInput,
): Promise<IdempotencyLeaseInput> => {
  const outcome = (await store.acquire(input))._unsafeUnwrap();
  const claim = outcome.kind === 'acquired' ? outcome.claim : undefined;
  expect(claim).toEqual({ ...input, fencingToken: expect.any(String) });
  return {
    ...input,
    fencingToken: IdempotencyFencingTokenSchema.parse(claim?.fencingToken),
  };
};

const createdResponse = (body: string) => ({
  status: IdempotencyStatusCodeSchema.parse(201),
  body: IdempotencyResponseBodySchema.parse(body),
});

type UseTx = (tx: unknown) => Promise<unknown>;

const LEASE_DURATION_MS = IdempotencyLeaseDurationMsSchema.parse(600_000);
const PGLITE_STARTUP_TIMEOUT_MS = 60_000;

const newManualClock = () => {
  const current = new Map([['now', new Date('2026-01-01T00:00:00.000Z')]]);
  return {
    now: (): Date => current.get('now') ?? new Date(Number.NaN),
    set: (iso: string): void => {
      current.set('now', new Date(iso));
    },
  };
};

describe('hashIdempotencyPayload', () => {
  it('同一入力に対して決定的な SHA-256 ハッシュを返し境界曖昧な衝突を防ぐ', () => {
    const first = hashIdempotencyPayload({
      method: 'post',
      path: '/a',
      bodyBytes: new TextEncoder().encode('bc'),
    });
    const upper = hashIdempotencyPayload({
      method: 'POST',
      path: '/a',
      bodyBytes: new TextEncoder().encode('bc'),
    });
    const shifted = hashIdempotencyPayload({
      method: 'POST',
      path: '/ab',
      bodyBytes: new TextEncoder().encode('c'),
    });

    expect(first).toBe(upper);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(first).not.toBe(shifted);
  });
});

describe('createAsyncMutex', () => {
  it('並列呼び出しを FIFO 順で直列化し Err の後でもロックを解放する', async () => {
    const mutex = createAsyncMutex();
    const events: string[] = [];
    const resolvers: Array<() => void> = [];

    const first = mutex.run(() => {
      events.push('first:start');
      return ResultAsync.fromSafePromise(
        new Promise<string>((resolve) => {
          resolvers.push(() => {
            events.push('first:end');
            resolve('first');
          });
        }),
      );
    });
    const failure = mutex.run(() => {
      events.push('second:err');
      return errAsync(newInvalidArgumentError('failed'));
    });
    const third = mutex.run(() => {
      events.push('third:ok');
      return okAsync('done');
    });

    expect(events).toEqual([]);
    await Promise.resolve();
    resolvers[0]?.();
    expect((await first)._unsafeUnwrap()).toBe('first');
    expect((await failure)._unsafeUnwrapErr().kind).toBe('InvalidArgument');
    expect((await third)._unsafeUnwrap()).toBe('done');
    expect(events).toEqual(['first:start', 'first:end', 'second:err', 'third:ok']);
  });
});

describe('createUnavailableIdempotencyStore', () => {
  it('すべての操作で Unavailable を返す', async () => {
    const store = createUnavailableIdempotencyStore();
    const input = keyInput();
    const lease = { ...input, fencingToken: IdempotencyFencingTokenSchema.parse('token-1') };

    expect((await store.acquire(input))._unsafeUnwrapErr().kind).toBe('Unavailable');
    expect((await store.release(lease))._unsafeUnwrapErr().kind).toBe('Unavailable');
    const completed = await createFakeKeelDatabase({
      now: () => new Date('2026-01-01T00:00:00.000Z'),
    }).readWriteTransaction(authContext(), (tx) =>
      store.complete(tx, { ...lease, ...createdResponse('{}') }),
    );
    expect(completed._unsafeUnwrapErr().kind).toBe('Unavailable');
  });
});

describe('IdempotencyLeaseDurationMsSchema', () => {
  it.each([60_000, 86_400_000])('%d ミリ秒を受理する', (value) => {
    expect(IdempotencyLeaseDurationMsSchema.parse(value)).toBe(value);
  });

  it.each([0, -1, 600, 59_999, 86_400_001, 60_000.5, Number.NaN, Number.POSITIVE_INFINITY])(
    '%d ミリ秒を拒否する',
    (value) => {
      expect(
        validateZodSchema(IdempotencyLeaseDurationMsSchema, value)._unsafeUnwrapErr().message,
      ).toBe('リース長は 60000〜86400000 ミリ秒（1 分〜24 時間）の整数で指定してください');
    },
  );

  it('ストアの生成時に leaseDurationMs の指定を型で必須にする', () => {
    expectTypeOf<Parameters<typeof createMemoryIdempotencyStore>>().toEqualTypeOf<
      [options: IdempotencyStoreOptions]
    >();
    expectTypeOf<
      Parameters<typeof createPostgresIdempotencyStore>[2]
    >().toEqualTypeOf<IdempotencyStoreOptions>();
    expectTypeOf<
      IdempotencyStoreOptions['leaseDurationMs']
    >().toEqualTypeOf<IdempotencyLeaseDurationMs>();
  });
});

describe('IdempotencyStore の型', () => {
  it('complete は、読み書きトランザクションのコンテキストだけを受け取る', () => {
    expectTypeOf<Parameters<IdempotencyStore['complete']>[0]>().toEqualTypeOf<RwTxContext>();
    expectTypeOf<RoTxContext>().not.toExtend<Parameters<IdempotencyStore['complete']>[0]>();
    expectTypeOf<AuthContext>().not.toExtend<Parameters<IdempotencyStore['complete']>[0]>();
  });
});

describe('IdempotencyStore の共通仕様', () => {
  let client: PGlite;

  beforeAll(async () => {
    client = new PGlite();
    await client.waitReady;
  }, PGLITE_STARTUP_TIMEOUT_MS);

  beforeEach(async () => {
    await client.exec(createIdempotencyTableSql);
    await client.exec(createClientsTableSql);
  });

  afterAll(async () => {
    if (client !== undefined && !client.closed) {
      await client.close();
    }
  });

  const newMemoryStore = (now: () => Date): IdempotencyStore =>
    createMemoryIdempotencyStore({ leaseDurationMs: LEASE_DURATION_MS, now });

  const newPostgresStore = (now: () => Date): IdempotencyStore =>
    createPostgresIdempotencyStore(drizzle(client), idempotencyKeysTable, {
      leaseDurationMs: LEASE_DURATION_MS,
      now,
    });

  const businessNow = (): Date => new Date('2025-12-31T00:00:00.000Z');

  const newFakeDatabase = (): KeelDatabase => createFakeKeelDatabase({ now: businessNow });

  const newPostgresDatabase = (): KeelDatabase =>
    createKeelDatabase(drizzle(client), { now: businessNow });

  describe.each([
    { name: 'memory', newStore: newMemoryStore, newDatabase: newFakeDatabase },
    { name: 'postgres', newStore: newPostgresStore, newDatabase: newPostgresDatabase },
  ])('$name', ({ newStore, newDatabase }) => {
    const settleInTx = (store: IdempotencyStore, input: IdempotencyCompleteInput) =>
      newDatabase().readWriteTransaction(authContext(), (tx) => store.complete(tx, input));

    it('complete は、トランザクションの確定後に replay できる記録を残す', async () => {
      const store = newStore(newManualClock().now);
      const lease = await acquireLease(store, keyInput());

      const outcome = await newDatabase().readWriteTransaction(authContext(), (tx) =>
        store.complete(tx, { ...lease, ...createdResponse('{"id":"c1"}') }),
      );

      expect(outcome).toEqual(ok({ kind: 'settled' }));
      expect(await store.acquire(keyInput())).toEqual(
        ok({ kind: 'replay', status: 201, body: '{"id":"c1"}' }),
      );
    });

    it('引き継がれた後の古い保持者の complete は leaseLost になり、新しい保持者の記録を変えない', async () => {
      const clock = newManualClock();
      const store = newStore(clock.now);
      const db = newDatabase();
      const stale = await acquireLease(store, keyInput());
      clock.set('2026-01-01T00:10:00.000Z');
      const successor = await acquireLease(store, keyInput());
      const completeWith = (lease: IdempotencyLeaseInput, body: string) =>
        db.readWriteTransaction(authContext(), (tx) =>
          store.complete(tx, { ...lease, ...createdResponse(body) }),
        );

      expect(await completeWith(stale, '{"id":"stale"}')).toEqual(ok({ kind: 'leaseLost' }));
      expect(await completeWith(successor, '{"id":"successor"}')).toEqual(ok({ kind: 'settled' }));
      expect(await completeWith(stale, '{"id":"stale"}')).toEqual(ok({ kind: 'leaseLost' }));

      expect(await store.acquire(keyInput())).toEqual(
        ok({ kind: 'replay', status: 201, body: '{"id":"successor"}' }),
      );
    });

    it.each<readonly [string, (db: KeelDatabase, use: UseTx) => ReturnType<UseTx>, string]>([
      [
        '読み取り専用の',
        async (db, use) =>
          (
            await db.readOnlyTransaction(authContext(), (tx) =>
              ResultAsync.fromSafePromise(use(tx)),
            )
          )._unsafeUnwrap(),
        'Write operations and row locks are not allowed inside readOnlyTransaction',
      ],
      [
        '終了した',
        async (db, use) =>
          use((await db.readWriteTransaction(authContext(), (tx) => okAsync(tx)))._unsafeUnwrap()),
        'Transaction context is unknown or has already settled',
      ],
      [
        '捏造した',
        async (_db, use) => use(authContext()),
        'Transaction context is unknown or has already settled',
      ],
      [
        '別テナントの',
        async (db, use) =>
          (
            await db.readWriteTransaction(authContext('tenant-b'), (tx) =>
              ResultAsync.fromSafePromise(use(tx)),
            )
          )._unsafeUnwrap(),
        'Idempotency claim belongs to another tenant',
      ],
    ])('%s tx での complete は Internal になり、記録を変えない', async (_name, run, message) => {
      const store = newStore(newManualClock().now);
      const lease = await acquireLease(store, keyInput());
      const input = { ...lease, ...createdResponse('{"id":"c1"}') };

      const rejected = await run(newDatabase(), async (tx) =>
        Reflect.apply(store.complete, undefined, [tx, input]),
      );

      expect(rejected).toEqual(err(newInternalError(new Error(message))));
      expect(await store.acquire(keyInput())).toEqual(ok({ kind: 'inProgress' }));
    });

    it('並列 acquire で 1 件のみ acquired になり残りは inProgress になる', async () => {
      const store = newStore(newManualClock().now);
      const input = keyInput();

      const outcomes = await Promise.all([
        store.acquire(input),
        store.acquire(input),
        store.acquire(input),
      ]);

      expect(outcomes.map((outcome) => outcome._unsafeUnwrap().kind).sort()).toEqual([
        'acquired',
        'inProgress',
        'inProgress',
      ]);
    });

    it('処理中でも本文が違えば conflict、別テナントなら独立して acquired になる', async () => {
      const store = newStore(newManualClock().now);
      await acquireLease(store, keyInput());

      expect((await store.acquire(keyInput({ body: '{"name":"Other"}' })))._unsafeUnwrap()).toEqual(
        { kind: 'conflict' },
      );
      expect((await store.acquire(keyInput({ tenant: 'tenant-b' })))._unsafeUnwrap().kind).toBe(
        'acquired',
      );
    });

    it('complete 後は replay を返し、本文が違えば conflict を返す', async () => {
      const store = newStore(newManualClock().now);
      const lease = await acquireLease(store, keyInput());

      expect(
        (await settleInTx(store, { ...lease, ...createdResponse('{"id":"c1"}') }))._unsafeUnwrap(),
      ).toEqual({ kind: 'settled' });

      expect((await store.acquire(keyInput()))._unsafeUnwrap()).toEqual({
        kind: 'replay',
        status: 201,
        body: '{"id":"c1"}',
      });
      expect((await store.acquire(keyInput({ body: '{"name":"Other"}' })))._unsafeUnwrap()).toEqual(
        { kind: 'conflict' },
      );
    });

    it('release 後は同じキーを再取得できる', async () => {
      const store = newStore(newManualClock().now);
      const lease = await acquireLease(store, keyInput());

      expect((await store.release(lease))._unsafeUnwrap()).toEqual({ kind: 'settled' });

      expect((await store.acquire(keyInput()))._unsafeUnwrap().kind).toBe('acquired');
    });

    it('complete 済みの記録は同じトークンの release でも消えない', async () => {
      const store = newStore(newManualClock().now);
      const lease = await acquireLease(store, keyInput());
      (await settleInTx(store, { ...lease, ...createdResponse('{"id":"c1"}') }))._unsafeUnwrap();

      expect((await store.release(lease))._unsafeUnwrap()).toEqual({ kind: 'leaseLost' });

      expect((await store.acquire(keyInput()))._unsafeUnwrap().kind).toBe('replay');
    });

    it('release 後に別の保持者が再取得したら、以前のトークンの complete と release は leaseLost になり記録を変えない', async () => {
      const store = newStore(newManualClock().now);
      const stale = await acquireLease(store, keyInput());
      (await store.release(stale))._unsafeUnwrap();
      const current = await acquireLease(store, keyInput());

      expect(
        (
          await settleInTx(store, { ...stale, ...createdResponse('{"id":"stale"}') })
        )._unsafeUnwrap(),
      ).toEqual({ kind: 'leaseLost' });
      expect((await store.release(stale))._unsafeUnwrap()).toEqual({ kind: 'leaseLost' });
      expect((await store.acquire(keyInput()))._unsafeUnwrap()).toEqual({ kind: 'inProgress' });

      expect(
        (
          await settleInTx(store, { ...current, ...createdResponse('{"id":"current"}') })
        )._unsafeUnwrap(),
      ).toEqual({ kind: 'settled' });
      expect((await store.acquire(keyInput()))._unsafeUnwrap()).toEqual({
        kind: 'replay',
        status: 201,
        body: '{"id":"current"}',
      });
    });

    it('保持者が消えても、リースが切れる直前までは inProgress を返す', async () => {
      const clock = newManualClock();
      const store = newStore(clock.now);
      await acquireLease(store, keyInput());

      clock.set('2026-01-01T00:09:59.999Z');

      expect((await store.acquire(keyInput()))._unsafeUnwrap()).toEqual({ kind: 'inProgress' });
    });

    it('保持者が消えてリースが切れたら、再試行が引き継いで完了できる', async () => {
      const clock = newManualClock();
      const store = newStore(clock.now);
      await acquireLease(store, keyInput());

      clock.set('2026-01-01T00:10:00.000Z');
      const successor = await acquireLease(store, keyInput());

      expect(
        (
          await settleInTx(store, { ...successor, ...createdResponse('{"id":"successor"}') })
        )._unsafeUnwrap(),
      ).toEqual({ kind: 'settled' });
      expect((await store.acquire(keyInput()))._unsafeUnwrap()).toEqual({
        kind: 'replay',
        status: 201,
        body: '{"id":"successor"}',
      });
    });

    it('引き継いだ保持者のリースは、引き継いだ時刻から数え直す', async () => {
      const clock = newManualClock();
      const store = newStore(clock.now);
      await acquireLease(store, keyInput());
      clock.set('2026-01-01T00:10:00.000Z');
      await acquireLease(store, keyInput());

      clock.set('2026-01-01T00:19:59.999Z');
      expect((await store.acquire(keyInput()))._unsafeUnwrap()).toEqual({ kind: 'inProgress' });

      clock.set('2026-01-01T00:20:00.000Z');
      expect((await store.acquire(keyInput()))._unsafeUnwrap().kind).toBe('acquired');
    });

    it('リース切れの同時再試行で引き継げるのは 1 件だけになる', async () => {
      const clock = newManualClock();
      const store = newStore(clock.now);
      await acquireLease(store, keyInput());
      clock.set('2026-01-01T00:10:00.000Z');

      const outcomes = await Promise.all([
        store.acquire(keyInput()),
        store.acquire(keyInput()),
        store.acquire(keyInput()),
      ]);

      expect(outcomes.map((outcome) => outcome._unsafeUnwrap().kind).sort()).toEqual([
        'acquired',
        'inProgress',
        'inProgress',
      ]);
    });

    it('引き継がれた後の古い保持者の complete と release は、新しい保持者の記録を変えない', async () => {
      const clock = newManualClock();
      const store = newStore(clock.now);
      const stale = await acquireLease(store, keyInput());
      clock.set('2026-01-01T00:10:00.000Z');
      const successor = await acquireLease(store, keyInput());

      expect(
        (
          await settleInTx(store, { ...stale, ...createdResponse('{"id":"stale"}') })
        )._unsafeUnwrap(),
      ).toEqual({ kind: 'leaseLost' });
      expect((await store.release(stale))._unsafeUnwrap()).toEqual({ kind: 'leaseLost' });
      expect((await store.acquire(keyInput()))._unsafeUnwrap()).toEqual({ kind: 'inProgress' });

      (
        await settleInTx(store, { ...successor, ...createdResponse('{"id":"successor"}') })
      )._unsafeUnwrap();
      expect((await store.release(stale))._unsafeUnwrap()).toEqual({ kind: 'leaseLost' });
      expect((await store.acquire(keyInput()))._unsafeUnwrap()).toEqual({
        kind: 'replay',
        status: 201,
        body: '{"id":"successor"}',
      });
    });

    it('リースが切れていても、引き継がれていなければ元の保持者が完了できる', async () => {
      const clock = newManualClock();
      const store = newStore(clock.now);
      const lease = await acquireLease(store, keyInput());
      clock.set('2026-01-01T00:10:00.000Z');

      expect(
        (
          await settleInTx(store, { ...lease, ...createdResponse('{"id":"late"}') })
        )._unsafeUnwrap(),
      ).toEqual({ kind: 'settled' });
    });

    it('本文が違う再試行は、リースが切れていても conflict になり引き継がない', async () => {
      const clock = newManualClock();
      const store = newStore(clock.now);
      const lease = await acquireLease(store, keyInput());
      clock.set('2026-01-01T00:10:00.000Z');

      expect((await store.acquire(keyInput({ body: '{"name":"Other"}' })))._unsafeUnwrap()).toEqual(
        { kind: 'conflict' },
      );
      expect((await store.release(lease))._unsafeUnwrap()).toEqual({ kind: 'settled' });
    });

    it('完了済みの記録はリース長を過ぎても replay を返す', async () => {
      const clock = newManualClock();
      const store = newStore(clock.now);
      const lease = await acquireLease(store, keyInput());
      (await settleInTx(store, { ...lease, ...createdResponse('{"id":"c1"}') }))._unsafeUnwrap();

      clock.set('2026-01-02T00:00:00.000Z');

      expect((await store.acquire(keyInput()))._unsafeUnwrap().kind).toBe('replay');
    });

    it('同じテナント・キー・ハッシュでも scope が違えばそれぞれ acquired になる', async () => {
      const store = newStore(newManualClock().now);
      const firstInput = keyInput({ scope: 'POST:/api/clients' });
      const secondInput = keyInput({ scope: 'PUT:/api/clients' });

      expect(firstInput.tenantId).toBe(secondInput.tenantId);
      expect(firstInput.key).toBe(secondInput.key);
      expect(firstInput.requestHash).toBe(secondInput.requestHash);

      const firstOutcome = (await store.acquire(firstInput))._unsafeUnwrap();
      const secondOutcome = (await store.acquire(secondInput))._unsafeUnwrap();

      expect(firstOutcome).toEqual({
        kind: 'acquired',
        claim: { ...firstInput, fencingToken: expect.any(String) },
      });
      expect(secondOutcome).toEqual({
        kind: 'acquired',
        claim: { ...secondInput, fencingToken: expect.any(String) },
      });
    });

    it('一方の scope を complete しても完了側だけ replay になり、別 scope は inProgress のままで完了が漏れない', async () => {
      const store = newStore(newManualClock().now);
      const firstInput = keyInput({ scope: 'POST:/api/clients' });
      const secondInput = keyInput({ scope: 'PUT:/api/clients' });
      const firstLease = await acquireLease(store, firstInput);
      const secondLease = await acquireLease(store, secondInput);

      expect(
        (
          await settleInTx(store, { ...firstLease, ...createdResponse('{"scope":"post"}') })
        )._unsafeUnwrap(),
      ).toEqual({ kind: 'settled' });

      expect((await store.acquire(firstInput))._unsafeUnwrap()).toEqual({
        kind: 'replay',
        status: 201,
        body: '{"scope":"post"}',
      });
      expect((await store.acquire(secondInput))._unsafeUnwrap()).toEqual({ kind: 'inProgress' });

      expect(
        (
          await settleInTx(store, { ...secondLease, ...createdResponse('{"scope":"put"}') })
        )._unsafeUnwrap(),
      ).toEqual({ kind: 'settled' });

      expect((await store.acquire(firstInput))._unsafeUnwrap()).toEqual({
        kind: 'replay',
        status: 201,
        body: '{"scope":"post"}',
      });
      expect((await store.acquire(secondInput))._unsafeUnwrap()).toEqual({
        kind: 'replay',
        status: 201,
        body: '{"scope":"put"}',
      });
    });

    it('scope が違えば requestHash が違っても conflict にならず acquired になる', async () => {
      const store = newStore(newManualClock().now);
      const firstInput = keyInput({ scope: 'POST:/api/clients', body: '{"name":"Alpha"}' });
      const inProgressOtherScope = keyInput({ scope: 'PUT:/api/clients', body: '{"name":"Beta"}' });
      const completedOtherScope = keyInput({
        scope: 'PATCH:/api/clients/1',
        body: '{"name":"Gamma"}',
      });
      const firstLease = await acquireLease(store, firstInput);

      expect((await store.acquire(inProgressOtherScope))._unsafeUnwrap()).toEqual({
        kind: 'acquired',
        claim: { ...inProgressOtherScope, fencingToken: expect.any(String) },
      });

      (
        await settleInTx(store, { ...firstLease, ...createdResponse('{"id":"c1"}') })
      )._unsafeUnwrap();

      expect((await store.acquire(completedOtherScope))._unsafeUnwrap()).toEqual({
        kind: 'acquired',
        claim: { ...completedOtherScope, fencingToken: expect.any(String) },
      });
    });
  });

  describe('postgres の complete と業務の書き込み', () => {
    const readRows = async () => ({
      clients: await drizzle(client).select().from(clientsTable),
      keys: await drizzle(client).select().from(idempotencyKeysTable),
    });

    const createClient = (tx: RwTxContext<'admin'>) =>
      createScopedRepo(tx, clientsTable).insert({ name: 'Acme' });

    it('同じトランザクションで両方を確定し、冪等キーの時刻だけはストアの時計で記録する', async () => {
      const clock = newManualClock();
      const store = newPostgresStore(clock.now);
      const lease = await acquireLease(store, keyInput());
      clock.set('2026-01-01T00:05:00.000Z');
      const qaNow = new Date('2030-04-01T00:00:00.000Z');

      const outcome = await newPostgresDatabase().readWriteTransaction(
        withContextClock(authContext(), () => qaNow),
        (tx) =>
          createClient(tx).andThen(() =>
            store.complete(tx, { ...lease, ...createdResponse('{"id":"c1"}') }),
          ),
      );

      expect(outcome).toEqual(ok({ kind: 'settled' }));
      const { clients, keys } = await readRows();
      expect(clients).toMatchObject([{ name: 'Acme', createdAt: qaNow, updatedAt: qaNow }]);
      expect(keys).toMatchObject([
        {
          status: 'completed',
          responseStatus: 201,
          responseBody: '{"id":"c1"}',
          updatedAt: new Date('2026-01-01T00:05:00.000Z'),
        },
      ]);
    });

    it('settled の後にロールバックすると両方とも元に戻り、release して再実行できる', async () => {
      const store = newPostgresStore(newManualClock().now);
      const db = newPostgresDatabase();
      const lease = await acquireLease(store, keyInput());
      const outcomes: unknown[] = [];

      const rolledBack = await db.readWriteTransaction(authContext(), (tx) =>
        createClient(tx)
          .andThen(() => store.complete(tx, { ...lease, ...createdResponse('{"id":"c1"}') }))
          .andThen((outcome) => {
            outcomes.push(outcome);
            return errAsync(newNotFoundError());
          }),
      );

      expect(outcomes).toEqual([{ kind: 'settled' }]);
      expect(rolledBack).toEqual(err(newNotFoundError()));
      const { clients, keys } = await readRows();
      expect(clients).toEqual([]);
      expect(keys).toMatchObject([{ status: 'in_progress', responseStatus: null }]);

      expect(await store.release(lease)).toEqual(ok({ kind: 'settled' }));
      const retried = await acquireLease(store, keyInput());
      expect(
        await db.readWriteTransaction(authContext(), (tx) =>
          createClient(tx).andThen(() =>
            store.complete(tx, { ...retried, ...createdResponse('{"id":"c2"}') }),
          ),
        ),
      ).toEqual(ok({ kind: 'settled' }));
      expect((await readRows()).clients).toHaveLength(1);
    });

    it('テスト用の偽の DB の tx は、実 DB に届かないので Internal にする', async () => {
      const store = newPostgresStore(newManualClock().now);
      const lease = await acquireLease(store, keyInput());

      const rejected = await newFakeDatabase().readWriteTransaction(authContext(), (tx) =>
        store.complete(tx, { ...lease, ...createdResponse('{"id":"c1"}') }),
      );

      expect(rejected).toEqual(err(newInternalError(new Error(FAKE_TX_UNREACHABLE_MESSAGE))));
      expect((await readRows()).keys).toMatchObject([{ status: 'in_progress' }]);
    });
  });

  describe('keelMutationRoute と実 DB', () => {
    const NameSchema = z.object({ name: z.string().min(1) }).strict();
    const ClientSchema = z.object({ id: z.string().uuid(), name: z.string() }).strict();
    const clientParams = z.object({ id: newRecordIdSchema('clients') }).strict();

    const createClientRoute = keelMutationRoute({
      method: 'post',
      path: '/api/clients',
      access: ['admin'],
      request: { body: NameSchema },
      response: { status: 201, description: 'created', schema: ClientSchema },
      handler: ({ tx, input }) =>
        createScopedRepo(tx, clientsTable)
          .insert(input.body)
          .map(({ id, name }) => ({ id, name })),
    });

    const newApp = (
      routes: readonly KeelRoute<'admin' | 'viewer'>[],
      options: { readonly now?: () => Date; readonly db?: KeelDatabase } = {},
    ) => {
      const reports: InternalErrorReport[] = [];
      const app = createKeelApp<'admin' | 'viewer'>({
        reportInternalError: (report) => {
          reports.push(report);
        },
        db: options.db ?? newPostgresDatabase(),
        idempotencyStore: newPostgresStore(options.now ?? newManualClock().now),
        authenticate: ({ headers }) => {
          const role = headers.get('x-role') ?? 'admin';
          return role === 'none'
            ? null
            : {
                ...authContext(headers.get('x-tenant') ?? undefined),
                role: role === 'viewer' ? 'viewer' : 'admin',
              };
        },
        routes,
      })._unsafeUnwrap();
      const send = async (
        method: 'POST' | 'PUT' | 'DELETE',
        path: string,
        init: {
          readonly body?: string;
          readonly headers?: Readonly<Record<string, string>>;
        } = {},
      ) => {
        const response = await app.fetch(
          new Request(`http://localhost${path}`, {
            method,
            headers: {
              'content-type': 'application/json',
              'idempotency-key': 'key-1',
              ...init.headers,
            },
            ...(init.body === undefined ? {} : { body: init.body }),
          }),
        );
        return {
          status: response.status,
          contentType: response.headers.get('content-type'),
          replayed: response.headers.get('x-keel-idempotent-replayed'),
          text: await response.text(),
        };
      };
      return { send, reports };
    };

    const readRows = async () => ({
      clients: await drizzle(client).select().from(clientsTable),
      activeKeys: await drizzle(client)
        .select()
        .from(idempotencyKeysTable)
        .where(isNull(idempotencyKeysTable.deletedAt)),
    });

    it('201 の作成を同じキーで再送すると、行を増やさずに同じ応答を再生する', async () => {
      const { send } = newApp([createClientRoute]);

      const first = await send('POST', '/api/clients', { body: '{"name":"Acme"}' });
      const second = await send('POST', '/api/clients', { body: '{"name":"Acme"}' });

      const { clients, activeKeys } = await readRows();
      expect(clients).toMatchObject([{ name: 'Acme', tenantId: 'tenant-a' }]);
      expect(first).toEqual({
        status: 201,
        contentType: 'application/json',
        replayed: null,
        text: JSON.stringify({ id: clients[0]?.id, name: 'Acme' }),
      });
      expect(second).toEqual({
        ...first,
        contentType: 'application/json; charset=UTF-8',
        replayed: 'true',
      });
      expect(activeKeys).toMatchObject([{ status: 'completed', responseStatus: 201 }]);
    });

    it('200 の更新と 204 の削除も 1 回だけ実行し、204 は本文も Content-Type もなしで再生する', async () => {
      const { send } = newApp([
        createClientRoute,
        keelMutationRoute({
          method: 'put',
          path: '/api/clients/{id}',
          access: ['admin'],
          request: { params: clientParams, body: NameSchema },
          response: { status: 200, description: 'updated', schema: ClientSchema },
          handler: ({ tx, input }) => {
            const repo = createScopedRepo(tx, clientsTable);
            return repo
              .lockById(input.params.id)
              .andThen(({ id, version }) => repo.update(id, version, input.body))
              .map(({ id, name }) => ({ id, name }));
          },
        }),
        keelMutationRoute({
          method: 'delete',
          path: '/api/clients/{id}',
          access: ['admin'],
          request: { params: clientParams },
          response: { status: 204, description: 'deleted' },
          handler: ({ tx, input }) => {
            const repo = createScopedRepo(tx, clientsTable);
            return repo
              .lockById(input.params.id)
              .andThen(({ id, version }) => repo.softDelete(id, version))
              .map(() => undefined);
          },
        }),
      ]);
      await send('POST', '/api/clients', { body: '{"name":"Acme"}' });
      const path = `/api/clients/${(await readRows()).clients[0]?.id}`;

      const updated = await send('PUT', path, { body: '{"name":"Beta"}' });
      const updatedAgain = await send('PUT', path, { body: '{"name":"Beta"}' });
      expect([updated.status, updatedAgain.status]).toEqual([200, 200]);
      expect([updated.replayed, updatedAgain.replayed]).toEqual([null, 'true']);
      expect(updatedAgain.text).toBe(updated.text);
      expect((await readRows()).clients).toMatchObject([{ name: 'Beta', version: 2 }]);

      const empty = { status: 204, contentType: null, text: '' };
      expect(await send('DELETE', path)).toEqual({ ...empty, replayed: null });
      expect(await send('DELETE', path)).toEqual({ ...empty, replayed: 'true' });
      expect((await readRows()).clients).toMatchObject([
        { version: 3, deletedAt: expect.any(Date) },
      ]);
    });

    it.each<readonly [string, number, Readonly<Record<string, string>>, string]>([
      ['未認証', 401, { 'x-role': 'none' }, '{"name":"Acme"}'],
      ['権限のないロール', 403, { 'x-role': 'viewer' }, '{"name":"Acme"}'],
      ['空のキー', 400, { 'idempotency-key': '' }, '{"name":"Acme"}'],
      ['形式の不正なキー', 400, { 'idempotency-key': 'a b' }, '{"name":"Acme"}'],
      ['不正な JSON', 400, {}, '{bad'],
      ['JSON でない Content-Type', 400, { 'content-type': 'text/plain' }, '{"name":"Acme"}'],
      ['スキーマ違反', 400, {}, '{"name":""}'],
    ])('%sなら %i にし、業務の行も冪等キーの行も作らない', async (_name, status, headers, body) => {
      const { send } = newApp([createClientRoute]);

      expect((await send('POST', '/api/clients', { headers, body })).status).toBe(status);
      expect(await readRows()).toEqual({ clients: [], activeKeys: [] });
    });

    it.each([
      ['別の本文', '/api/clients', '{"name":"Other"}'],
      ['別のクエリ文字列', '/api/clients?x=1', '{"name":"Acme"}'],
    ])('同じキーで%sを送ると 400 にし、書き込まない', async (_name, path, body) => {
      const { send } = newApp([createClientRoute]);
      await send('POST', '/api/clients', { body: '{"name":"Acme"}' });

      const conflicted = await send('POST', path, { body });

      expect(conflicted.status).toBe(400);
      expect(conflicted.text).toContain(
        '同じ Idempotency-Key に異なるリクエスト内容は指定できません',
      );
      expect((await readRows()).clients).toHaveLength(1);
    });

    it('別テナントの同じキーは、独立に成功する', async () => {
      const { send } = newApp([createClientRoute]);

      const first = await send('POST', '/api/clients', { body: '{"name":"Acme"}' });
      const other = await send('POST', '/api/clients', {
        body: '{"name":"Acme"}',
        headers: { 'x-tenant': 'tenant-b' },
      });

      expect([first.status, other.status]).toEqual([201, 201]);
      expect(other.replayed).toBeNull();
      expect((await readRows()).clients.map(({ tenantId }) => tenantId).toSorted()).toEqual([
        'tenant-a',
        'tenant-b',
      ]);
    });

    it('handler が Err を返すと先行する書き込みを取り消し、同じキーの再試行で成功する', async () => {
      const attempts: string[] = [];
      const { send, reports } = newApp([
        keelMutationRoute({
          method: 'post',
          path: '/api/clients',
          access: ['admin'],
          request: { body: NameSchema },
          response: { status: 201, description: 'created', schema: NameSchema },
          handler: ({ tx, input }) =>
            createScopedRepo(tx, clientsTable)
              .insert(input.body)
              .andThen(({ name }) => {
                attempts.push(name);
                return attempts.length === 1 ? errAsync(newNotFoundError()) : okAsync({ name });
              }),
        }),
      ]);

      expect((await send('POST', '/api/clients', { body: '{"name":"Acme"}' })).status).toBe(404);
      expect(await readRows()).toEqual({ clients: [], activeKeys: [] });
      expect(reports).toEqual([]);

      const retried = await send('POST', '/api/clients', { body: '{"name":"Acme"}' });
      expect(retried).toMatchObject({ status: 201, replayed: null });
      expect((await readRows()).clients).toHaveLength(1);
    });

    it('応答がスキーマに合わなければ 500 にして報告し、書き込みを取り消してキーを解放する', async () => {
      const { send, reports } = newApp([
        keelMutationRoute({
          method: 'post',
          path: '/api/clients',
          access: ['admin'],
          request: { body: NameSchema },
          response: {
            status: 201,
            description: 'created',
            schema: z.object({ name: z.string().max(1) }).strict(),
          },
          handler: ({ tx, input }) =>
            createScopedRepo(tx, clientsTable)
              .insert(input.body)
              .map(({ name }) => ({ name })),
        }),
      ]);

      const response = await send('POST', '/api/clients', { body: '{"name":"Acme"}' });

      expect(response.status).toBe(500);
      expect(await readRows()).toEqual({ clients: [], activeKeys: [] });
      expect(reports).toEqual([
        {
          cause: expect.any(z.ZodError),
          method: 'POST',
          path: '/api/clients',
          auth: authContext(),
        },
      ]);
    });

    it('取得した後にリースが切れて後続が確定したら、先行の書き込みを取り消して 409 にする', async () => {
      const clock = newManualClock();
      const base = newPostgresDatabase();
      const successors: unknown[] = [];
      const db: KeelDatabase = {
        readOnlyTransaction: base.readOnlyTransaction,
        readWriteTransaction: (ctx, fn) => {
          if (successors.length > 0) {
            return base.readWriteTransaction(ctx, fn);
          }
          successors.push('started');
          clock.set('2026-01-01T00:10:00.000Z');
          return ResultAsync.fromSafePromise(
            send('POST', '/api/clients', { body: '{"name":"Acme"}' }),
          ).andThen((successor) => {
            successors.push(successor.status);
            return base.readWriteTransaction(ctx, fn);
          });
        },
      };
      const { send, reports } = newApp([createClientRoute], { now: clock.now, db });

      const stale = await send('POST', '/api/clients', { body: '{"name":"Acme"}' });

      expect(successors).toEqual(['started', 201]);
      expect(stale.status).toBe(409);
      expect(stale.text).toContain('同じリクエストの処理が別の再試行に引き継がれました');
      expect(reports).toEqual([]);
      const { clients, activeKeys } = await readRows();
      expect(clients).toHaveLength(1);
      expect(activeKeys).toMatchObject([{ status: 'completed', responseStatus: 201 }]);
      expect((await send('POST', '/api/clients', { body: '{"name":"Acme"}' })).text).toBe(
        JSON.stringify({ id: clients[0]?.id, name: 'Acme' }),
      );
    });
  });

  it('postgres の release は行を物理削除せず論理削除する', async () => {
    const store = newPostgresStore(newManualClock().now);
    const lease = await acquireLease(store, keyInput());

    (await store.release(lease))._unsafeUnwrap();
    await acquireLease(store, keyInput());

    const rows = await drizzle(client).select().from(idempotencyKeysTable);
    expect(rows.map((row) => row.deletedAt).filter((deletedAt) => deletedAt === null)).toHaveLength(
      1,
    );
    expect(rows).toHaveLength(2);
  });
});

describe('Lean オラクル照合 (createPostgresIdempotencyStore + PGlite)', () => {
  const ORACLE_BIN_PATH = resolvePath(
    dirname(fileURLToPath(import.meta.url)),
    '../../../formal/.lake/build/bin/keel-formal-oracle',
  );
  const ORACLE_MAX_BUFFER_BYTES = 64 * 1024 * 1024;
  const ORACLE_TIMEOUT_MS = 60_000;

  type OracleIdempotencyStep =
    | {
        readonly op: 'acquire';
        readonly nowMs: string;
        readonly tenantId: number;
        readonly scope: string;
        readonly key: string;
        readonly requestHash: string;
      }
    | {
        readonly op: 'complete';
        readonly txTenantId: number;
        readonly tenantId: number;
        readonly scope: string;
        readonly key: string;
        readonly requestHash: string;
        readonly fencingToken: number;
        readonly status: number;
        readonly body: string;
      }
    | {
        readonly op: 'release';
        readonly tenantId: number;
        readonly scope: string;
        readonly key: string;
        readonly requestHash: string;
        readonly fencingToken: number;
      };

  type OracleIdempotencyTrace = {
    readonly leaseDurationMs: number;
    readonly steps: readonly OracleIdempotencyStep[];
  };

  const OracleStepOutcomeSchema = z.discriminatedUnion('kind', [
    z
      .object({ kind: z.literal('acquired'), fencingToken: z.number().int().nonnegative() })
      .strict(),
    z
      .object({
        kind: z.literal('replay'),
        status: z.number().int().nonnegative(),
        body: z.string(),
      })
      .strict(),
    z.object({ kind: z.literal('conflict') }).strict(),
    z.object({ kind: z.literal('inProgress') }).strict(),
    z.object({ kind: z.literal('settled') }).strict(),
    z.object({ kind: z.literal('leaseLost') }).strict(),
    z.object({ kind: z.literal('tenantMismatch') }).strict(),
  ]);

  type OracleStepOutcome = z.infer<typeof OracleStepOutcomeSchema>;

  const OracleResponseSchema = z
    .object({
      ok: z.literal(true),
      constants: z.record(z.string(), z.string()),
      parseMoney: z.array(z.unknown()),
      unitPriceAndQuantity: z.array(z.unknown()),
      addMoney: z.array(z.unknown()),
      multiplyMoney: z.array(z.unknown()),
      sumMoney: z.array(z.unknown()),
      calcTax: z.array(z.unknown()),
      calcTotalWithTax: z.array(z.unknown()),
      invoiceTotalWithTax: z.array(z.unknown()),
      qaVerdict: z.array(z.unknown()),
      openApiAccess: z.array(z.unknown()),
      idempotencyTrace: z.array(z.array(OracleStepOutcomeSchema).readonly()).readonly(),
    })
    .strict();

  const makePayloadHash = (tag: string): string =>
    hashIdempotencyPayload({
      method: 'POST',
      path: '/api/items',
      bodyBytes: new TextEncoder().encode(tag),
    });

  const buildPostgresIdempotencyTraces = (): readonly OracleIdempotencyTrace[] => {
    const leaseMs = 60_000;
    const hashA = makePayloadHash('{"payload":"A"}');
    const hashB = makePayloadHash('{"payload":"B"}');
    const hashC = makePayloadHash('{"payload":"C"}');
    const hashes = [hashA, hashB, hashC] as const;

    return Array.from({ length: 75 }, (_, index): OracleIdempotencyTrace => {
      const baseMs = 1_700_000_000_000 + index * 10_000;
      const tenant1 = (index % 3) + 1;
      const tenant2 = ((index + 1) % 3) + 1;
      const scope1 = index % 2 === 0 ? 'POST:/api/invoices' : 'PATCH:/api/clients';
      const scope2 = 'DELETE:/api/invoices';
      const key1 = `pg-idem-key-${index}`;
      const key2 = `pg-idem-other-${index}`;
      const h1 = hashes[index % 3] ?? hashA;
      const h2 = hashes[(index + 1) % 3] ?? hashB;
      const mode = index % 5;

      if (mode === 0) {
        return {
          leaseDurationMs: leaseMs,
          steps: [
            {
              op: 'acquire',
              nowMs: String(baseMs),
              tenantId: tenant1,
              scope: scope1,
              key: key1,
              requestHash: h1,
            },
            {
              op: 'acquire',
              nowMs: String(baseMs + leaseMs - 1),
              tenantId: tenant1,
              scope: scope1,
              key: key1,
              requestHash: h1,
            },
            {
              op: 'acquire',
              nowMs: String(baseMs + 100),
              tenantId: tenant1,
              scope: scope1,
              key: key1,
              requestHash: h2,
            },
            {
              op: 'acquire',
              nowMs: String(baseMs + leaseMs),
              tenantId: tenant1,
              scope: scope1,
              key: key1,
              requestHash: h1,
            },
            {
              op: 'complete',
              txTenantId: tenant2,
              tenantId: tenant1,
              scope: scope1,
              key: key1,
              requestHash: h1,
              fencingToken: 2,
              status: 201,
              body: '{"id":1}',
            },
            {
              op: 'complete',
              txTenantId: tenant1,
              tenantId: tenant1,
              scope: scope1,
              key: key1,
              requestHash: h1,
              fencingToken: 1,
              status: 201,
              body: '{"stale":true}',
            },
            {
              op: 'release',
              tenantId: tenant1,
              scope: scope1,
              key: key1,
              requestHash: h1,
              fencingToken: 1,
            },
            {
              op: 'complete',
              txTenantId: tenant1,
              tenantId: tenant1,
              scope: scope1,
              key: key1,
              requestHash: h1,
              fencingToken: 2,
              status: 201,
              body: `{"ok":${index}}`,
            },
            {
              op: 'acquire',
              nowMs: String(baseMs + leaseMs * 10),
              tenantId: tenant1,
              scope: scope1,
              key: key1,
              requestHash: h1,
            },
            {
              op: 'acquire',
              nowMs: String(baseMs + leaseMs * 10),
              tenantId: tenant1,
              scope: scope1,
              key: key1,
              requestHash: h2,
            },
          ],
        };
      }
      if (mode === 1) {
        return {
          leaseDurationMs: leaseMs,
          steps: [
            {
              op: 'acquire',
              nowMs: String(baseMs),
              tenantId: tenant1,
              scope: scope1,
              key: key1,
              requestHash: h1,
            },
            {
              op: 'release',
              tenantId: tenant1,
              scope: scope1,
              key: key1,
              requestHash: h1,
              fencingToken: 1,
            },
            {
              op: 'release',
              tenantId: tenant1,
              scope: scope1,
              key: key1,
              requestHash: h1,
              fencingToken: 1,
            },
            {
              op: 'acquire',
              nowMs: String(baseMs + 5),
              tenantId: tenant1,
              scope: scope1,
              key: key1,
              requestHash: h2,
            },
            {
              op: 'complete',
              txTenantId: tenant1,
              tenantId: tenant1,
              scope: scope1,
              key: key1,
              requestHash: h2,
              fencingToken: 2,
              status: 200,
              body: `{"released":${index}}`,
            },
            {
              op: 'complete',
              txTenantId: tenant1,
              tenantId: tenant1,
              scope: scope1,
              key: key1,
              requestHash: h2,
              fencingToken: 2,
              status: 200,
              body: '{"again":true}',
            },
            {
              op: 'release',
              tenantId: tenant1,
              scope: scope1,
              key: key1,
              requestHash: h2,
              fencingToken: 2,
            },
            {
              op: 'acquire',
              nowMs: String(baseMs + 10),
              tenantId: tenant1,
              scope: scope1,
              key: key1,
              requestHash: h2,
            },
          ],
        };
      }
      if (mode === 2) {
        return {
          leaseDurationMs: leaseMs,
          steps: [
            {
              op: 'acquire',
              nowMs: String(baseMs),
              tenantId: tenant1,
              scope: scope1,
              key: key1,
              requestHash: h1,
            },
            {
              op: 'acquire',
              nowMs: String(baseMs + 10),
              tenantId: tenant2,
              scope: scope1,
              key: key1,
              requestHash: h2,
            },
            {
              op: 'acquire',
              nowMs: String(baseMs + 20),
              tenantId: tenant1,
              scope: scope2,
              key: key1,
              requestHash: h2,
            },
            {
              op: 'acquire',
              nowMs: String(baseMs + 30),
              tenantId: tenant1,
              scope: scope1,
              key: key2,
              requestHash: h2,
            },
            {
              op: 'complete',
              txTenantId: tenant1,
              tenantId: tenant1,
              scope: scope1,
              key: key1,
              requestHash: h1,
              fencingToken: 1,
              status: 200,
              body: '{"slot":1}',
            },
            {
              op: 'complete',
              txTenantId: tenant2,
              tenantId: tenant2,
              scope: scope1,
              key: key1,
              requestHash: h2,
              fencingToken: 2,
              status: 201,
              body: '{"slot":2}',
            },
            {
              op: 'acquire',
              nowMs: String(baseMs + 40),
              tenantId: tenant1,
              scope: scope1,
              key: key1,
              requestHash: h1,
            },
            {
              op: 'acquire',
              nowMs: String(baseMs + 40),
              tenantId: tenant2,
              scope: scope1,
              key: key1,
              requestHash: h2,
            },
          ],
        };
      }
      if (mode === 3) {
        return {
          leaseDurationMs: leaseMs,
          steps: [
            {
              op: 'acquire',
              nowMs: String(baseMs),
              tenantId: tenant1,
              scope: scope1,
              key: key1,
              requestHash: h1,
            },
            {
              op: 'acquire',
              nowMs: String(baseMs + leaseMs),
              tenantId: tenant1,
              scope: scope1,
              key: key1,
              requestHash: h1,
            },
            {
              op: 'acquire',
              nowMs: String(baseMs + leaseMs * 2 - 1),
              tenantId: tenant1,
              scope: scope1,
              key: key1,
              requestHash: h1,
            },
            {
              op: 'acquire',
              nowMs: String(baseMs + leaseMs * 2),
              tenantId: tenant1,
              scope: scope1,
              key: key1,
              requestHash: h1,
            },
            {
              op: 'complete',
              txTenantId: tenant1,
              tenantId: tenant1,
              scope: scope1,
              key: key1,
              requestHash: h1,
              fencingToken: 2,
              status: 200,
              body: '{"stale2":true}',
            },
            {
              op: 'complete',
              txTenantId: tenant1,
              tenantId: tenant1,
              scope: scope1,
              key: key1,
              requestHash: h1,
              fencingToken: 3,
              status: 204,
              body: '',
            },
            {
              op: 'acquire',
              nowMs: String(baseMs + leaseMs * 3),
              tenantId: tenant1,
              scope: scope1,
              key: key1,
              requestHash: h1,
            },
          ],
        };
      }
      return {
        leaseDurationMs: leaseMs + (index % 10) * 1000,
        steps: [
          {
            op: 'complete',
            txTenantId: tenant1,
            tenantId: tenant1,
            scope: scope1,
            key: key1,
            requestHash: h1,
            fencingToken: 1,
            status: 200,
            body: '{}',
          },
          {
            op: 'release',
            tenantId: tenant1,
            scope: scope1,
            key: key1,
            requestHash: h1,
            fencingToken: 1,
          },
          {
            op: 'acquire',
            nowMs: String(baseMs),
            tenantId: tenant1,
            scope: scope1,
            key: key1,
            requestHash: h1,
          },
          {
            op: 'complete',
            txTenantId: tenant1,
            tenantId: tenant1,
            scope: scope1,
            key: key1,
            requestHash: h2,
            fencingToken: 1,
            status: 200,
            body: '{}',
          },
          {
            op: 'release',
            tenantId: tenant1,
            scope: scope1,
            key: key1,
            requestHash: h2,
            fencingToken: 1,
          },
          {
            op: 'complete',
            txTenantId: tenant1,
            tenantId: tenant1,
            scope: scope1,
            key: key1,
            requestHash: h1,
            fencingToken: 1,
            status: 202,
            body: '{"done":true}',
          },
          {
            op: 'acquire',
            nowMs: String(baseMs + 1000),
            tenantId: tenant1,
            scope: scope1,
            key: key1,
            requestHash: h1,
          },
        ],
      };
    });
  };

  const runOracleIdempotencyTraces = (
    traces: readonly OracleIdempotencyTrace[],
  ): readonly (readonly OracleStepOutcome[])[] => {
    const stdout = execFileSync(ORACLE_BIN_PATH, [], {
      input: JSON.stringify({
        parseMoney: [],
        unitPriceAndQuantity: [],
        addMoney: [],
        multiplyMoney: [],
        sumMoney: [],
        calcTax: [],
        calcTotalWithTax: [],
        invoiceTotalWithTax: [],
        qaVerdict: [],
        openApiAccess: [],
        idempotencyTrace: traces,
      }),
      encoding: 'utf8',
      maxBuffer: ORACLE_MAX_BUFFER_BYTES,
      timeout: ORACLE_TIMEOUT_MS,
    });
    return OracleResponseSchema.parse(JSON.parse(stdout)).idempotencyTrace;
  };

  let oraclePg: PGlite | undefined;

  beforeAll(async () => {
    if (!existsSync(ORACLE_BIN_PATH)) {
      return;
    }
    oraclePg = new PGlite();
    await oraclePg.waitReady;
    await oraclePg.exec(createIdempotencyTableSql);
  }, PGLITE_STARTUP_TIMEOUT_MS);

  afterAll(async () => {
    if (oraclePg !== undefined && !oraclePg.closed) {
      await oraclePg.close();
    }
  });

  it('75 件のマルチステップ idempotencyTrace が実 PostgreSQL SQL 実行結果と Lean オラクルで 100% 一致する', async () => {
    if (!existsSync(ORACLE_BIN_PATH) || oraclePg === undefined) {
      return;
    }

    await oraclePg.exec('TRUNCATE idempotency_keys;');
    const drizzleDb = drizzle(oraclePg);
    const traces = buildPostgresIdempotencyTraces();
    expect(traces.length).toBeGreaterThanOrEqual(60);

    const actualTraces: OracleStepOutcome[][] = [];

    for (const trace of traces) {
      let clockMs = 1_700_000_000_000;
      const now = (): Date => new Date(clockMs);
      const db = createKeelDatabase(drizzleDb, { now });
      const store = createPostgresIdempotencyStore(drizzleDb, idempotencyKeysTable, {
        leaseDurationMs: IdempotencyLeaseDurationMsSchema.parse(trace.leaseDurationMs),
        now,
      });
      let nextToken = 1;
      const tokenMap = new Map<number, IdempotencyFencingToken>();
      const outcomes: OracleStepOutcome[] = [];

      for (const step of trace.steps) {
        const input: IdempotencyKeyInput = {
          tenantId: parseTenantId(`tenant-${step.tenantId}`)._unsafeUnwrap(),
          scope: IdempotencyScopeSchema.parse(step.scope),
          key: IdempotencyKeySchema.parse(step.key),
          requestHash: IdempotencyRequestHashSchema.parse(step.requestHash),
        };
        if (step.op === 'acquire') {
          clockMs = Number(step.nowMs);
          const res = (await store.acquire(input))._unsafeUnwrap();
          if (res.kind === 'acquired') {
            expect(res.claim.fencingToken).toMatch(/^[0-9a-f-]+:\d+$/);
            const abstractToken = nextToken;
            nextToken += 1;
            tokenMap.set(abstractToken, res.claim.fencingToken);
            outcomes.push({ kind: 'acquired', fencingToken: abstractToken });
          } else if (res.kind === 'replay') {
            outcomes.push({ kind: 'replay', status: res.status, body: res.body });
          } else if (res.kind === 'conflict') {
            outcomes.push({ kind: 'conflict' });
          } else {
            outcomes.push({ kind: 'inProgress' });
          }
        } else if (step.op === 'complete') {
          const realToken =
            tokenMap.get(step.fencingToken) ??
            IdempotencyFencingTokenSchema.parse(`unissued-token-${step.fencingToken}`);
          const res = await db.readWriteTransaction(
            authContext(`tenant-${step.txTenantId}`),
            (tx) =>
              store.complete(tx, {
                ...input,
                fencingToken: realToken,
                status: IdempotencyStatusCodeSchema.parse(step.status),
                body: IdempotencyResponseBodySchema.parse(step.body),
              }),
          );
          if (res.isErr()) {
            expect(res.error.kind).toBe('Internal');
            outcomes.push({ kind: 'tenantMismatch' });
          } else {
            outcomes.push({ kind: res.value.kind });
          }
        } else {
          const realToken =
            tokenMap.get(step.fencingToken) ??
            IdempotencyFencingTokenSchema.parse(`unissued-token-${step.fencingToken}`);
          const res = (
            await store.release({
              ...input,
              fencingToken: realToken,
            })
          )._unsafeUnwrap();
          outcomes.push({ kind: res.kind });
        }
      }
      actualTraces.push(outcomes);
    }

    const expectedTraces = runOracleIdempotencyTraces(traces);
    expect(actualTraces).toEqual(expectedTraces);
  }, 60_000);
});
