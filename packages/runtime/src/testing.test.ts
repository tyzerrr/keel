import { readFileSync } from 'node:fs';
import { err, errAsync, ok, okAsync, type Result, type ResultAsync } from 'neverthrow';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { parseTenantId, parseUserId } from './auth-context.ts';
import type { AuthContext } from './auth-context.type.ts';
import { newInternalError, newNotFoundError } from './errors.ts';
import type { AppError } from './errors.type.ts';
import { parseRecordId } from './record-id.ts';
import { createScopedReader, createScopedRepo, parseMaxRows } from './scoped-repo.ts';
import { keelTable } from './table.ts';
import * as testingSubpath from './testing.ts';
import { FAKE_TX_UNREACHABLE_MESSAGE, verifyWritableTx, withContextClock } from './tx-context.ts';
import type { KeelDatabase, RoTxContext, RwTxContext } from './tx-context.type.ts';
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
    const unreachable = err(newInternalError(new Error(FAKE_TX_UNREACHABLE_MESSAGE)));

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

describe('createFakeKeelDatabase は、DB を求められた取引全体を失敗にする', () => {
  const countClients = (tx: RoTxContext) => createScopedReader(tx, clientsTable).count();
  const insertClient = (tx: RwTxContext) => createScopedRepo(tx, clientsTable).insert({});

  const readUnreachableError = async (db: KeelDatabase): Promise<AppError> =>
    (await db.readOnlyTransaction(ctx, countClients))._unsafeUnwrapErr();

  const readCauseMessage = (error: AppError): string | undefined =>
    error.kind === 'Internal' && error.cause instanceof Error ? error.cause.message : undefined;

  const newRecorder = () => {
    const seen: Result<unknown, AppError>[] = [];
    const record = <TValue, TError extends AppError>(result: ResultAsync<TValue, TError>) =>
      result.andTee((value) => seen.push(ok(value))).orTee((error) => seen.push(err(error)));
    return { seen, record };
  };

  it('PoC #2 の形: リポジトリが偽 DB のエラーを文言で見分けて空の一覧や 0 件に変えても、取引は Internal になる', async () => {
    const db = newFakeDatabase();
    const unreachable = await readUnreachableError(db);
    const fakeTxMessage = readCauseMessage(unreachable);
    expect(fakeTxMessage).toEqual(expect.any(String));
    const isFakeTxError = (error: AppError): boolean => readCauseMessage(error) === fakeTxMessage;
    const listClients = (tx: RoTxContext) =>
      createScopedReader(tx, clientsTable)
        .findAllBounded({ max: parseMaxRows(10)._unsafeUnwrap() })
        .orElse((error) => (isFakeTxError(error) ? ok([]) : err(error)));
    const countOrZero = (tx: RoTxContext) =>
      countClients(tx).orElse((error) => (isFakeTxError(error) ? ok(0) : err(error)));
    const { seen, record } = newRecorder();

    const listed = await db.readOnlyTransaction(ctx, (tx) => record(listClients(tx)));
    const counted = await db.readOnlyTransaction(ctx, (tx) => record(countOrZero(tx)));

    expect(seen).toEqual([ok([]), ok(0)]);
    expect(listed).toEqual(err(unreachable));
    expect(counted).toEqual(err(unreachable));
  });

  it.each([
    ['何が起きたか', testingSubpath.createFakeKeelDatabase.name],
    ['偽のリポジトリを渡す直し方', 'Pass a fake repository'],
    ['本物のリポジトリを実 DB で動かす直し方', 'PGlite'],
    ['本番のコードで成功に変えないこと', 'Never detect this error in production code'],
  ])('エラーの文言は、%sを伝える', async (_topic, fragment) => {
    const unreachable = await readUnreachableError(newFakeDatabase());

    expect(readCauseMessage(unreachable)).toContain(fragment);
  });

  it('Internal なら何でも成功に変えても、取引は Internal になる', async () => {
    const db = newFakeDatabase();
    const { seen, record } = newRecorder();

    const result = await db.readOnlyTransaction(ctx, (tx) =>
      record(countClients(tx).orElse((error) => (error.kind === 'Internal' ? ok(0) : err(error)))),
    );

    expect(seen).toEqual([ok(0)]);
    expect(result).toEqual(err(await readUnreachableError(db)));
  });

  it('エラーを見ずに成功に変えても、取引は Internal になる', async () => {
    const db = newFakeDatabase();
    const { seen, record } = newRecorder();

    const result = await db.readOnlyTransaction(ctx, (tx) =>
      record(countClients(tx).orElse(() => ok(0))),
    );

    expect(seen).toEqual([ok(0)]);
    expect(result).toEqual(err(await readUnreachableError(db)));
  });

  it('別の種類のエラーに付け替えても、取引は Internal になる', async () => {
    const db = newFakeDatabase();
    const { seen, record } = newRecorder();

    const result = await db.readOnlyTransaction(ctx, (tx) =>
      record(countClients(tx).mapErr(() => newNotFoundError())),
    );

    expect(seen).toEqual([err(newNotFoundError())]);
    expect(result).toEqual(err(await readUnreachableError(db)));
  });

  it('書き込みの失敗を成功に変えても、取引は Internal になる', async () => {
    const db = newFakeDatabase();
    const { seen, record } = newRecorder();

    const result = await db.readWriteTransaction(ctx, (tx) =>
      record(
        insertClient(tx)
          .map(() => 'inserted')
          .orElse(() => ok('skipped')),
      ),
    );

    expect(seen).toEqual([ok('skipped')]);
    expect(result).toEqual(err(await readUnreachableError(db)));
  });

  it('複製してテナントを差し替えた tx で DB を求め、その拒否を成功に変えても、取引は Internal になる', async () => {
    const tenantId = parseTenantId('tenant_b')._unsafeUnwrap();
    const { seen, record } = newRecorder();

    const result = await newFakeDatabase().readOnlyTransaction(ctx, (tx) =>
      record(countClients({ ...tx, tenantId }).orElse(() => ok(0))),
    );

    expect(seen).toEqual([ok(0)]);
    expect(result).toEqual(
      err(newInternalError(new Error('Transaction context tenant was changed'))),
    );
  });

  it('DB を求めた後にコールバックが例外を投げたら、投げられた例外の Internal を返す', async () => {
    const thrown = new Error('callback failure');

    const result = await newFakeDatabase().readOnlyTransaction(ctx, (tx) =>
      countClients(tx).orElse((): Result<number, never> => {
        throw thrown;
      }),
    );

    expect(result).toEqual(err(newInternalError(thrown)));
  });

  it('偽のリポジトリが書き込みの可否と時刻だけを確かめる取引は、結果をそのまま返す', async () => {
    const createFake = (tx: RwTxContext) =>
      verifyWritableTx(tx).asyncAndThen(({ now }) => okAsync(now().toISOString()));

    expect(await newFakeDatabase().readWriteTransaction(ctx, createFake)).toEqual(
      ok('2026-01-01T00:00:00.000Z'),
    );
  });

  it('失敗になった取引の後に同じ偽 DB で開いた取引は、結果をそのまま返す', async () => {
    const db = newFakeDatabase();
    const unreachable = err(await readUnreachableError(db));

    const swallowed = await db.readOnlyTransaction(ctx, (tx) =>
      countClients(tx).orElse(() => ok(0)),
    );
    const next = await db.readOnlyTransaction(ctx, () => okAsync('clean'));

    expect(swallowed).toEqual(unreachable);
    expect(next).toEqual(ok('clean'));
  });

  it('同時に開いている 2 つの取引は、どちらが先に開いても、DB を求めた片方だけが失敗する', async () => {
    const db = newFakeDatabase();
    const swallowCount = (tx: RoTxContext) => countClients(tx).orElse(() => ok(0));
    const unreachable = err(await readUnreachableError(db));
    const { seen, record } = newRecorder();

    const cleanOutside = await db.readOnlyTransaction(ctx, () =>
      record(db.readOnlyTransaction(ctx, swallowCount)).orElse(() => ok('clean')),
    );
    const cleanInside = await db.readOnlyTransaction(ctx, (tx) =>
      swallowCount(tx).andThen(() => record(db.readOnlyTransaction(ctx, () => okAsync('clean')))),
    );

    expect(seen).toEqual([unreachable, ok('clean')]);
    expect(cleanOutside).toEqual(ok('clean'));
    expect(cleanInside).toEqual(unreachable);
  });

  it('止めない形: 取引の外で失敗を成功に変えると、そのまま成功になる（ここは Lint が受け持つ）', async () => {
    const result = await newFakeDatabase()
      .readOnlyTransaction(ctx, countClients)
      .orElse(() => ok(0));

    expect(result).toEqual(ok(0));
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
