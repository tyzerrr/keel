import { PGlite } from '@electric-sql/pglite';
import { isNull } from 'drizzle-orm';
import { pgTable, uniqueIndex } from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/pglite';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
  IdempotencyKeySchema,
  IdempotencyResponseBodySchema,
  IdempotencyScopeSchema,
  IdempotencyStatusCodeSchema,
  type IdempotencyKeyInput,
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

describe('createMemoryIdempotencyStore', () => {
  it('acquire・inProgress・conflict・replay・release を正しく遷移させる', async () => {
    const store = createMemoryIdempotencyStore();
    const base = keyInput();
    const diffBody = keyInput({ body: '{"name":"Other"}' });
    const otherTenant = keyInput({ tenant: 'tenant-b' });

    expect((await store.acquire(base))._unsafeUnwrap()).toEqual({ kind: 'acquired' });
    expect((await store.acquire(base))._unsafeUnwrap()).toEqual({ kind: 'inProgress' });
    expect((await store.acquire(diffBody))._unsafeUnwrap()).toEqual({ kind: 'conflict' });
    expect((await store.acquire(otherTenant))._unsafeUnwrap()).toEqual({ kind: 'acquired' });

    expect((await store.release(diffBody))._unsafeUnwrap()).toBeUndefined();
    expect((await store.acquire(base))._unsafeUnwrap()).toEqual({ kind: 'inProgress' });

    expect(
      (
        await store.complete({
          ...base,
          status: IdempotencyStatusCodeSchema.parse(201),
          body: IdempotencyResponseBodySchema.parse('{"id":"1"}'),
        })
      )._unsafeUnwrap(),
    ).toBeUndefined();

    expect((await store.acquire(base))._unsafeUnwrap()).toEqual({
      kind: 'replay',
      status: 201,
      body: '{"id":"1"}',
    });
    expect((await store.acquire(diffBody))._unsafeUnwrap()).toEqual({ kind: 'conflict' });

    expect((await store.release(base))._unsafeUnwrap()).toBeUndefined();
    expect((await store.acquire(base))._unsafeUnwrap()).toEqual({
      kind: 'replay',
      status: 201,
      body: '{"id":"1"}',
    });
  });

  it('release された in_progress キーは再取得できる', async () => {
    const store = createMemoryIdempotencyStore();
    const input = keyInput();

    expect((await store.acquire(input))._unsafeUnwrap()).toEqual({ kind: 'acquired' });
    expect((await store.release(input))._unsafeUnwrap()).toBeUndefined();
    expect((await store.acquire(input))._unsafeUnwrap()).toEqual({ kind: 'acquired' });
  });
});

describe('createUnavailableIdempotencyStore', () => {
  it('すべての操作で Unavailable を返す', async () => {
    const store = createUnavailableIdempotencyStore();
    const input = keyInput();

    expect((await store.acquire(input))._unsafeUnwrapErr().kind).toBe('Unavailable');
    expect(
      (
        await store.complete({
          ...input,
          status: IdempotencyStatusCodeSchema.parse(200),
          body: IdempotencyResponseBodySchema.parse('{}'),
        })
      )._unsafeUnwrapErr().kind,
    ).toBe('Unavailable');
    expect((await store.release(input))._unsafeUnwrapErr().kind).toBe('Unavailable');
  });
});

describe('createPostgresIdempotencyStore', () => {
  let client: PGlite;

  beforeEach(async () => {
    client = new PGlite();
    await client.exec(createIdempotencyTableSql);
  });

  afterEach(async () => {
    if (!client.closed) {
      await client.close();
    }
  });

  it('並列 acquire で 1 件のみ acquired になり残りは inProgress になる', async () => {
    const db = drizzle(client);
    const store = createPostgresIdempotencyStore(db, idempotencyKeysTable, fixedClock);
    const input = keyInput();

    const outcomes = await Promise.all([
      store.acquire(input),
      store.acquire(input),
      store.acquire(input),
    ]);
    const kinds = outcomes.map((outcome) => outcome._unsafeUnwrap().kind).sort();

    expect(kinds).toEqual(['acquired', 'inProgress', 'inProgress']);
  });

  it('complete 後に replay を返し、別本文は conflict、別テナントは独立する', async () => {
    const db = drizzle(client);
    const store = createPostgresIdempotencyStore(db, idempotencyKeysTable, fixedClock);
    const input = keyInput();
    const diffBody = keyInput({ body: '{"name":"Other"}' });
    const otherTenant = keyInput({ tenant: 'tenant-b' });

    expect((await store.acquire(input))._unsafeUnwrap()).toEqual({ kind: 'acquired' });
    expect((await store.acquire(otherTenant))._unsafeUnwrap()).toEqual({ kind: 'acquired' });
    expect(
      (
        await store.complete({
          ...input,
          status: IdempotencyStatusCodeSchema.parse(201),
          body: IdempotencyResponseBodySchema.parse('{"id":"c1"}'),
        })
      )._unsafeUnwrap(),
    ).toBeUndefined();

    expect((await store.acquire(input))._unsafeUnwrap()).toEqual({
      kind: 'replay',
      status: 201,
      body: '{"id":"c1"}',
    });
    expect((await store.acquire(diffBody))._unsafeUnwrap()).toEqual({ kind: 'conflict' });
  });

  it('release は論理削除を行い同一キーの再取得を許可する', async () => {
    const db = drizzle(client);
    const store = createPostgresIdempotencyStore(db, idempotencyKeysTable, fixedClock);
    const input = keyInput();

    expect((await store.acquire(input))._unsafeUnwrap()).toEqual({ kind: 'acquired' });
    expect((await store.release(input))._unsafeUnwrap()).toBeUndefined();

    const rows = await db.select().from(idempotencyKeysTable);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.deletedAt).not.toBeNull();

    expect((await store.acquire(input))._unsafeUnwrap()).toEqual({ kind: 'acquired' });
    const rowsAfter = await db.select().from(idempotencyKeysTable);
    expect(rowsAfter).toHaveLength(2);
  });
});
