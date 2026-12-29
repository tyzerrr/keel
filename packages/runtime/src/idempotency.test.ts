import { PGlite } from '@electric-sql/pglite';
import { isNull } from 'drizzle-orm';
import { pgTable, uniqueIndex } from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/pglite';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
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
  IdempotencyResponseBodySchema,
  IdempotencyScopeSchema,
  IdempotencyStatusCodeSchema,
  type IdempotencyKeyInput,
  type IdempotencyLeaseInput,
  type IdempotencyStore,
} from './idempotency.type.ts';
import { keelBaseColumns, keelIdempotencyColumns } from './table.ts';

const idempotencyKeysTable = pgTable(
  'idempotency_keys',
  {
    ...keelBaseColumns(),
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
  expect(outcome.kind).toBe('acquired');
  return {
    ...input,
    fencingToken: IdempotencyFencingTokenSchema.parse(
      outcome.kind === 'acquired' ? outcome.fencingToken : undefined,
    ),
  };
};

const createdResponse = (body: string) => ({
  status: IdempotencyStatusCodeSchema.parse(201),
  body: IdempotencyResponseBodySchema.parse(body),
});

const FIXED_NOW = new Date('2026-01-01T00:00:00.000Z');
const fixedClock = { now: () => FIXED_NOW };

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

describe('IdempotencyStore の共通仕様', () => {
  const client = new PGlite();

  beforeEach(async () => {
    await client.exec(createIdempotencyTableSql);
  });

  afterAll(async () => {
    await client.close();
  });

  const newMemoryStore = (): IdempotencyStore => createMemoryIdempotencyStore();

  const newPostgresStore = (): IdempotencyStore =>
    createPostgresIdempotencyStore(drizzle(client), idempotencyKeysTable, fixedClock);

  describe.each([
    { name: 'memory', newStore: newMemoryStore },
    { name: 'postgres', newStore: newPostgresStore },
  ])('$name', ({ newStore }) => {
    it('並列 acquire で 1 件のみ acquired になり残りは inProgress になる', async () => {
      const store = newStore();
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
      const store = newStore();
      await acquireLease(store, keyInput());

      expect((await store.acquire(keyInput({ body: '{"name":"Other"}' })))._unsafeUnwrap()).toEqual(
        { kind: 'conflict' },
      );
      expect((await store.acquire(keyInput({ tenant: 'tenant-b' })))._unsafeUnwrap().kind).toBe(
        'acquired',
      );
    });

    it('complete 後は replay を返し、本文が違えば conflict を返す', async () => {
      const store = newStore();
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
      const store = newStore();
      const lease = await acquireLease(store, keyInput());

      expect((await store.release(lease))._unsafeUnwrap()).toEqual({ kind: 'settled' });

      expect((await store.acquire(keyInput()))._unsafeUnwrap().kind).toBe('acquired');
    });

    it('complete 済みの記録は同じトークンの release でも消えない', async () => {
      const store = newStore();
      const lease = await acquireLease(store, keyInput());
      (await store.complete({ ...lease, ...createdResponse('{"id":"c1"}') }))._unsafeUnwrap();

      expect((await store.release(lease))._unsafeUnwrap()).toEqual({ kind: 'leaseLost' });

      expect((await store.acquire(keyInput()))._unsafeUnwrap().kind).toBe('replay');
    });

    it('release 後に別の保持者が再取得したら、以前のトークンの complete と release は leaseLost になり記録を変えない', async () => {
      const store = newStore();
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
  });

  it('postgres の release は行を物理削除せず論理削除する', async () => {
    const store = newPostgresStore();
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
