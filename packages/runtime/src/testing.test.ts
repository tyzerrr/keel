import { readFileSync } from 'node:fs';
import { err, errAsync, ok, okAsync } from 'neverthrow';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { parseTenantId, parseUserId } from './auth-context.ts';
import type { AuthContext } from './auth-context.type.ts';
import { newInternalError, newNotFoundError } from './errors.ts';
import { parseRecordId } from './record-id.ts';
import { createScopedReader, createScopedRepo } from './scoped-repo.ts';
import { keelTable } from './table.ts';
import * as testingSubpath from './testing.ts';
import { withContextClock } from './tx-context.ts';
import type { RoTxContext, RwTxContext } from './tx-context.type.ts';
import { validateZodSchema } from './validate-zod-schema.ts';

const ctx: AuthContext<'admin'> = {
  tenantId: parseTenantId('tenant_a')._unsafeUnwrap(),
  userId: parseUserId('user_1')._unsafeUnwrap(),
  role: 'admin',
};
const clientsTable = keelTable('clients', {});
const recordId = parseRecordId('clients', '11111111-1111-4111-8111-111111111111')._unsafeUnwrap();

const newFakeDatabase = () =>
  testingSubpath.createFakeKeelDatabase({ now: () => new Date('2026-01-01T00:00:00.000Z') });

describe('createFakeKeelDatabase', () => {
  it('モックのリポジトリに、認証情報を引き継いだ tx を渡して結果を返す', async () => {
    const readTenant = (tx: RoTxContext<'admin'>) => okAsync(tx.tenantId);
    const readRole = (tx: RwTxContext<'admin'>) => okAsync(tx.role);
    const db = newFakeDatabase();

    expect(await db.readOnlyTransaction(ctx, readTenant)).toEqual(ok('tenant_a'));
    expect(await db.readWriteTransaction(ctx, readRole)).toEqual(ok('admin'));
  });

  it('コールバックの Err をそのまま返す', async () => {
    const result = await newFakeDatabase().readOnlyTransaction(ctx, () =>
      errAsync(newNotFoundError()),
    );

    expect(result).toEqual(err(newNotFoundError()));
  });

  it('コールバックが例外を投げたら、本物と同じく Internal を返す', async () => {
    const thrown = new Error('callback failure');

    const result = await newFakeDatabase().readWriteTransaction(ctx, () => {
      throw thrown;
    });

    expect(result).toEqual(err(newInternalError(thrown)));
  });

  it('本物のリポジトリを混ぜると、DB に届かず Internal を返す', async () => {
    const db = newFakeDatabase();
    const unreachable = err(
      newInternalError(new Error('Fake transaction context cannot reach a database')),
    );

    expect(
      await db.readOnlyTransaction(ctx, (tx) =>
        createScopedReader(tx, clientsTable).findById(recordId),
      ),
    ).toEqual(unreachable);
    expect(
      await db.readWriteTransaction(ctx, (tx) => createScopedRepo(tx, clientsTable).insert({})),
    ).toEqual(unreachable);
  });

  it('終了後に持ち出した tx は、本物と同じく終了済みとして拒否する', async () => {
    const escaped = await newFakeDatabase().readOnlyTransaction(ctx, (tx) => okAsync(tx));

    expect(
      await createScopedReader(escaped._unsafeUnwrap(), clientsTable).findById(recordId),
    ).toEqual(
      err(newInternalError(new Error('Transaction context is unknown or has already settled'))),
    );
  });

  it('型をすり抜けたネストは、本物と同じく Internal で拒否する', async () => {
    const db = newFakeDatabase();

    const result = await db.readOnlyTransaction(ctx, (tx) =>
      db.readWriteTransaction(
        validateZodSchema(
          z.custom<AuthContext<'admin'>>(() => true),
          tx,
        )._unsafeUnwrap(),
        () => okAsync('never'),
      ),
    );

    expect(result).toEqual(err(newInternalError(new Error('Nested transactions are not allowed'))));
  });
});

describe('@keel/runtime/testing subpath', () => {
  it('createFakeKeelDatabase と readTxNow だけを公開する', () => {
    expect(Object.keys(testingSubpath)).toEqual(['createFakeKeelDatabase', 'readTxNow']);
  });

  it('package.json の exports に default 条件付きで ./testing を宣言する', () => {
    const { exports } = validateZodSchema(
      z.object({ exports: z.record(z.string(), z.unknown()) }),
      JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')),
    )._unsafeUnwrap();

    expect(exports['./testing']).toEqual({
      types: './dist/testing.d.ts',
      import: './dist/testing.js',
      default: './dist/testing.js',
    });
  });
});

describe('readTxNow', () => {
  it.each(['readOnlyTransaction', 'readWriteTransaction'] as const)(
    '%s の中では、DB の時計の時刻を返す',
    async (transaction) => {
      const now = await newFakeDatabase()[transaction](ctx, (tx) =>
        okAsync(testingSubpath.readTxNow(tx)),
      );

      expect(now).toEqual(ok(ok(new Date('2026-01-01T00:00:00.000Z'))));
    },
  );

  it('コンテキストに時計が付いていれば、その時刻を返す', async () => {
    const frozen = new Date('2030-04-01T00:00:00.000Z');

    const now = await newFakeDatabase().readWriteTransaction(
      withContextClock(ctx, () => frozen),
      (tx) => okAsync(testingSubpath.readTxNow(tx)),
    );

    expect(now).toEqual(ok(ok(frozen)));
  });

  it('終了した tx からは読めない', async () => {
    const escaped = await newFakeDatabase().readOnlyTransaction(ctx, (tx) => okAsync(tx));

    expect(testingSubpath.readTxNow(escaped._unsafeUnwrap())).toEqual(
      err(newInternalError(new Error('Transaction context is unknown or has already settled'))),
    );
  });
});
