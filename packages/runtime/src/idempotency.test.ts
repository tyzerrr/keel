import { PGlite } from '@electric-sql/pglite';
import { isNull } from 'drizzle-orm';
import { pgTable, uniqueIndex } from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/pglite';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';
import { afterAll, beforeAll, beforeEach, describe, expect, expectTypeOf, it } from 'vitest';
import { parseTenantId } from './auth-context.ts';
import { newInvalidArgumentError } from './errors.ts';
import {
  createAsyncMutex,
  createMemoryIdempotencyStore,
  createPostgresIdempotencyStore,
  createUnavailableIdempotencyStore,
  hashIdempotencyPayload,
} from './idempotency.ts';
import {
  IdempotencyFencingTokenSchema,
  IdempotencyKeySchema,
  IdempotencyLeaseDurationMsSchema,
  IdempotencyResponseBodySchema,
  IdempotencyScopeSchema,
  IdempotencyStatusCodeSchema,
  type IdempotencyKeyInput,
  type IdempotencyLeaseDurationMs,
  type IdempotencyLeaseInput,
  type IdempotencyStore,
  type IdempotencyStoreOptions,
} from './idempotency.type.ts';
import { keelBaseColumns, keelIdempotencyColumns } from './table.ts';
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
    expect(
      (await store.complete({ ...lease, ...createdResponse('{}') }))._unsafeUnwrapErr().kind,
    ).toBe('Unavailable');
    expect((await store.release(lease))._unsafeUnwrapErr().kind).toBe('Unavailable');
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

describe('IdempotencyStore の共通仕様', () => {
  let client: PGlite;

  beforeAll(async () => {
    client = new PGlite();
    await client.waitReady;
  }, PGLITE_STARTUP_TIMEOUT_MS);

  beforeEach(async () => {
    await client.exec(createIdempotencyTableSql);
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

  describe.each([
    { name: 'memory', newStore: newMemoryStore },
    { name: 'postgres', newStore: newPostgresStore },
  ])('$name', ({ newStore }) => {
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
        (await store.complete({ ...lease, ...createdResponse('{"id":"c1"}') }))._unsafeUnwrap(),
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
      (await store.complete({ ...lease, ...createdResponse('{"id":"c1"}') }))._unsafeUnwrap();

      expect((await store.release(lease))._unsafeUnwrap()).toEqual({ kind: 'leaseLost' });

      expect((await store.acquire(keyInput()))._unsafeUnwrap().kind).toBe('replay');
    });

    it('release 後に別の保持者が再取得したら、以前のトークンの complete と release は leaseLost になり記録を変えない', async () => {
      const store = newStore(newManualClock().now);
      const stale = await acquireLease(store, keyInput());
      (await store.release(stale))._unsafeUnwrap();
      const current = await acquireLease(store, keyInput());

      expect(
        (await store.complete({ ...stale, ...createdResponse('{"id":"stale"}') }))._unsafeUnwrap(),
      ).toEqual({ kind: 'leaseLost' });
      expect((await store.release(stale))._unsafeUnwrap()).toEqual({ kind: 'leaseLost' });
      expect((await store.acquire(keyInput()))._unsafeUnwrap()).toEqual({ kind: 'inProgress' });

      expect(
        (
          await store.complete({ ...current, ...createdResponse('{"id":"current"}') })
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
          await store.complete({ ...successor, ...createdResponse('{"id":"successor"}') })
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
        (await store.complete({ ...stale, ...createdResponse('{"id":"stale"}') }))._unsafeUnwrap(),
      ).toEqual({ kind: 'leaseLost' });
      expect((await store.release(stale))._unsafeUnwrap()).toEqual({ kind: 'leaseLost' });
      expect((await store.acquire(keyInput()))._unsafeUnwrap()).toEqual({ kind: 'inProgress' });

      (
        await store.complete({ ...successor, ...createdResponse('{"id":"successor"}') })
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
        (await store.complete({ ...lease, ...createdResponse('{"id":"late"}') }))._unsafeUnwrap(),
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
      (await store.complete({ ...lease, ...createdResponse('{"id":"c1"}') }))._unsafeUnwrap();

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
          await store.complete({ ...firstLease, ...createdResponse('{"scope":"post"}') })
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
          await store.complete({ ...secondLease, ...createdResponse('{"scope":"put"}') })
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

      (await store.complete({ ...firstLease, ...createdResponse('{"id":"c1"}') }))._unsafeUnwrap();

      expect((await store.acquire(completedOtherScope))._unsafeUnwrap()).toEqual({
        kind: 'acquired',
        claim: { ...completedOtherScope, fencingToken: expect.any(String) },
      });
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
