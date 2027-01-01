import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { err, errAsync, ok, okAsync, type Result, type ResultAsync } from 'neverthrow';
import ts from 'typescript';
import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import { z } from 'zod';
import { parseTenantId, parseUserId } from './auth-context.ts';
import type { AuthContext } from './auth-context.type.ts';
import { newInternalError, newNotFoundError, newUnavailableError } from './errors.ts';
import type { AppError, InternalError, NotFoundError } from './errors.type.ts';
import { parseRecordId } from './record-id.ts';
import { createScopedReader, createScopedRepo, parseMaxRows } from './scoped-repo.ts';
import { keelTable } from './table.ts';
import * as testingSubpath from './testing.ts';
import {
  FAKE_TX_UNREACHABLE_MESSAGE,
  openTx,
  verifyFakeTxUnreached,
  verifyWritableTx,
  withContextClock,
} from './tx-context.ts';
import type { KeelDatabase, RoTxContext, RwTxContext, TxExecutor } from './tx-context.type.ts';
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

describe('createFakeRepositories', () => {
  type ClientRepository = {
    readonly list: (tx: RoTxContext) => ResultAsync<readonly string[], AppError>;
    readonly count: (tx: RoTxContext, keyword: string) => ResultAsync<number, InternalError>;
    readonly create: (tx: RwTxContext, name: string) => ResultAsync<string, AppError>;
  };
  type InvoiceRepository = {
    readonly count: (tx: RoTxContext) => ResultAsync<number, AppError>;
  };
  type Repositories = {
    readonly clientRepository: ClientRepository;
    readonly invoiceRepository: InvoiceRepository;
  };

  const unavailable = () => errAsync(newUnavailableError());
  const newBase = () => ({
    clientRepository: {
      list: vi.fn<ClientRepository['list']>(unavailable),
      count: vi.fn<ClientRepository['count']>(() => okAsync(999)),
      create: vi.fn<ClientRepository['create']>(unavailable),
    },
    invoiceRepository: { count: vi.fn<InvoiceRepository['count']>(unavailable) },
  });
  const newRepositories = (
    overrides: Parameters<typeof testingSubpath.createFakeRepositories<Repositories>>[1],
  ) => testingSubpath.createFakeRepositories<Repositories>(newBase(), overrides);
  const unprepared = (method: string): InternalError =>
    newInternalError(
      new Error(
        `${method} was called, but this test did not prepare it; pass it in the overrides of createFakeRepositories.`,
      ),
    );

  it.each<
    readonly [
      string,
      (counted: ResultAsync<number, AppError>) => ResultAsync<number, AppError>,
      Result<number, AppError>,
    ]
  >([
    [
      'Internal なら何でも成功に変える',
      (counted) =>
        counted.orElse((error) => (error.kind === 'Internal' ? okAsync(0) : errAsync(error))),
      ok(0),
    ],
    ['エラーを見ずに成功に変える', (counted) => counted.orElse(() => okAsync(0)), ok(0)],
    [
      '別の種類のエラーに付け替える',
      (counted) => counted.mapErr(() => newNotFoundError()),
      err(newNotFoundError()),
    ],
  ])(
    '用意していないメソッドの失敗を本番コードが変えても、取引は名前つきの Internal になる: %s',
    async (_label, recover, recovered) => {
      const { clientRepository } = newRepositories({
        clientRepository: { list: () => okAsync(['a']) },
      });
      const inner: Result<number, AppError>[] = [];

      const result = await newFakeDatabase().readOnlyTransaction(ctx, (tx) =>
        recover(clientRepository.count(tx, 'a'))
          .andTee((value) => inner.push(ok(value)))
          .orTee((error) => inner.push(err(error))),
      );

      expect(inner).toEqual([recovered]);
      expect(result).toEqual(err(unprepared('clientRepository.count')));
    },
  );

  it('書き込みの取引でも、用意していないメソッドの失敗を成功に変えられない', async () => {
    const { clientRepository } = newRepositories({});

    const result = await newFakeDatabase().readWriteTransaction(ctx, (tx) =>
      clientRepository.create(tx, 'a').orElse(() => okAsync('skipped')),
    );

    expect(result).toEqual(err(unprepared('clientRepository.create')));
  });

  it('用意していないメソッドを続けて呼んだ取引は、最初に呼んだメソッドの名前を返す', async () => {
    const { clientRepository, invoiceRepository } = newRepositories({});

    const result = await newFakeDatabase().readOnlyTransaction(ctx, (tx) =>
      invoiceRepository
        .count(tx)
        .orElse(() => clientRepository.count(tx, 'a'))
        .orElse(() => okAsync(0)),
    );

    expect(result).toEqual(err(unprepared('invoiceRepository.count')));
  });

  it('用意したメソッドは、渡した関数そのものが呼ばれ、その結果が返る', async () => {
    const count = vi.fn<ClientRepository['count']>(() => okAsync(3));
    const { clientRepository } = newRepositories({ clientRepository: { count } });

    const result = await newFakeDatabase().readOnlyTransaction(ctx, (tx) =>
      clientRepository.count(tx, 'acme'),
    );

    expect(result).toEqual(ok(3));
    expect(clientRepository.count).toBe(count);
    expect(count).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ tenantId: 'tenant_a' }),
      'acme',
    );
  });

  it('土台のメソッドは呼ばれず、土台が成功や Unavailable を返しても、名前つきの Internal になる', async () => {
    const base = newBase();
    const { clientRepository } = testingSubpath.createFakeRepositories<Repositories>(base, {});
    const db = newFakeDatabase();

    expect(await db.readOnlyTransaction(ctx, (tx) => clientRepository.count(tx, 'a'))).toEqual(
      err(unprepared('clientRepository.count')),
    );
    expect(await db.readOnlyTransaction(ctx, clientRepository.list)).toEqual(
      err(unprepared('clientRepository.list')),
    );
    expect(base.clientRepository.count).not.toHaveBeenCalled();
    expect(base.clientRepository.list).not.toHaveBeenCalled();
  });

  it('土台を書き換えず、同じ土台から 2 回作っても互いに影響しない', async () => {
    const base = newBase();
    const before = {
      clientRepository: { ...base.clientRepository },
      invoiceRepository: { ...base.invoiceRepository },
    };
    const list: ClientRepository['list'] = () => okAsync(['a']);

    const first = testingSubpath.createFakeRepositories<Repositories>(base, {
      clientRepository: { list },
    });
    const second = testingSubpath.createFakeRepositories<Repositories>(base, {});
    const db = newFakeDatabase();

    expect(await db.readOnlyTransaction(ctx, first.clientRepository.list)).toEqual(ok(['a']));
    expect(await db.readOnlyTransaction(ctx, second.clientRepository.list)).toEqual(
      err(unprepared('clientRepository.list')),
    );
    expect(base).toEqual(before);
    expect(base.clientRepository.list).toBe(before.clientRepository.list);
  });

  it.each([
    ['上書きが空', {}],
    ['ほかのリポジトリだけを上書き', { clientRepository: { list: () => okAsync([]) } }],
  ])('上書きに無いリポジトリは、名前つきの Internal になる: %s', async (_label, overrides) => {
    const { invoiceRepository } = newRepositories(overrides);

    expect(await newFakeDatabase().readOnlyTransaction(ctx, invoiceRepository.count)).toEqual(
      err(unprepared('invoiceRepository.count')),
    );
  });

  it.each([
    ['メソッド', { clientRepository: { list: undefined } }],
    ['リポジトリ', { clientRepository: undefined }],
  ])(
    '型をすり抜けて undefined の%sを渡しても、名前つきの Internal になる',
    async (_label, value) => {
      const { clientRepository } = newRepositories(
        validateZodSchema(
          z.custom<Parameters<typeof newRepositories>[0]>(() => true),
          value,
        )._unsafeUnwrap(),
      );

      expect(await newFakeDatabase().readOnlyTransaction(ctx, clientRepository.list)).toEqual(
        err(unprepared('clientRepository.list')),
      );
    },
  );

  it('終了した tx で用意していないメソッドを呼ぶと名前つきの Internal が返り、終わった取引の結果は変わらない', async () => {
    const { clientRepository } = newRepositories({});
    const db = newFakeDatabase();
    const escaped = await db.readOnlyTransaction(ctx, (tx) => okAsync(tx));

    expect(await clientRepository.list(escaped._unsafeUnwrap())).toEqual(
      err(unprepared('clientRepository.list')),
    );
    expect(escaped.isOk()).toBe(true);
    expect(await db.readOnlyTransaction(ctx, () => okAsync('clean'))).toEqual(ok('clean'));
  });

  it('止めない形: 本物の DB の取引では名前つきの Internal が返るだけで、取引の失敗としては記録しない', async () => {
    const executor = validateZodSchema(
      z.custom<TxExecutor>(() => true),
      {},
    )._unsafeUnwrap();
    const { tx } = openTx(ctx, 'readOnly', { executor, now: () => new Date(0) });
    const { clientRepository } = newRepositories({});

    expect(await clientRepository.list(tx)).toEqual(err(unprepared('clientRepository.list')));
    expect(verifyFakeTxUnreached(tx)).toEqual(ok(undefined));
  });

  describe('型', () => {
    type Call<TBase, TOverrides> = (base: TBase, overrides: TOverrides) => TBase;
    type OverrideClient<TMethods> = Call<Repositories, { readonly clientRepository: TMethods }>;
    const create = testingSubpath.createFakeRepositories;
    const compileSnippet = (lines: readonly string[], compilerOptions: object) => {
      const root = fileURLToPath(new URL('..', import.meta.url));
      const snippetPath = `${root}src/create-fake-repositories-snippet.ts`;
      const { options } = ts.parseJsonConfigFileContent(
        { extends: './tsconfig.json', compilerOptions: { ...compilerOptions, noEmit: true } },
        ts.sys,
        root,
      );
      const host = ts.createCompilerHost(options);
      const program = ts.createProgram([snippetPath], options, {
        ...host,
        fileExists: (path) => path === snippetPath || host.fileExists(path),
        readFile: (path) => (path === snippetPath ? lines.join('\n') : host.readFile(path)),
        getSourceFile: (path, languageVersion) =>
          path === snippetPath
            ? ts.createSourceFile(path, lines.join('\n'), languageVersion)
            : host.getSourceFile(path, languageVersion),
      });
      const snippet = program.getSourceFile(snippetPath);
      return program.getSemanticDiagnostics(snippet).map(({ code, start, messageText }) => ({
        code,
        line: snippet?.getLineAndCharacterOfPosition(start ?? 0).line,
        message: ts.flattenDiagnosticMessageText(messageText, '\n'),
      }));
    };

    it('上書きなし・一部だけの上書き・独自のリポジトリを受け取り、土台の型をそのまま返す', () => {
      type Custom = {
        readonly clock: {
          readonly read: (tx: RoTxContext) => ResultAsync<number, InternalError>;
        };
      };

      expectTypeOf(create<Repositories>).returns.toEqualTypeOf<Repositories>();
      expectTypeOf(create).toExtend<Call<Repositories, Record<never, never>>>();
      expectTypeOf(create).toExtend<OverrideClient<Pick<ClientRepository, 'list'>>>();
      expectTypeOf(create).toExtend<Call<Custom, { readonly clock: Custom['clock'] }>>();
    });

    it('メソッド名の誤字・リポジトリ名の誤字・戻り値の型違いを受け取らない', () => {
      expectTypeOf(create).not.toExtend<
        OverrideClient<{ readonly lits: ClientRepository['list'] }>
      >();
      expectTypeOf(create).not.toExtend<
        Call<Repositories, { readonly clientsRepository: ClientRepository }>
      >();
      expectTypeOf(create).not.toExtend<
        OverrideClient<{
          readonly count: (tx: RoTxContext) => ResultAsync<string, InternalError>;
        }>
      >();
    });

    it('用意していないときの Internal を返せないメソッドを持つ土台を受け取らない', () => {
      type Sync = { readonly clock: { readonly now: (tx: RoTxContext) => Date } };
      type WithoutInternal = {
        readonly clock: {
          readonly read: (tx: RoTxContext) => ResultAsync<number, NotFoundError>;
        };
      };
      type WithoutTx = {
        readonly clock: { readonly read: () => ResultAsync<number, InternalError> };
      };

      expectTypeOf(create).not.toExtend<Call<Sync, Record<never, never>>>();
      expectTypeOf(create).not.toExtend<Call<WithoutInternal, Record<never, never>>>();
      expectTypeOf(create).not.toExtend<Call<WithoutTx, Record<never, never>>>();
    });

    it('メソッドの集まりでない値を最上位に持つ土台を受け取らない', () => {
      type Read = (tx: RoTxContext) => ResultAsync<number, InternalError>;
      type TopLevelMethod = { readonly read: Read };
      type TopLevelFunction = { readonly now: () => Date };
      type TopLevelConstructor = { readonly clock: new () => Date };
      type TopLevelPrimitive = { readonly version: number };
      type TopLevelArray = { readonly readers: readonly Read[] };
      type MaybeMissing = { readonly clock: { readonly read: Read } | undefined };
      type OptionalRepository = { readonly clock?: { readonly read: Read } };

      expectTypeOf(create).not.toExtend<Call<TopLevelMethod, Record<never, never>>>();
      expectTypeOf(create).not.toExtend<Call<TopLevelFunction, Record<never, never>>>();
      expectTypeOf(create).not.toExtend<Call<TopLevelConstructor, Record<never, never>>>();
      expectTypeOf(create).not.toExtend<Call<TopLevelPrimitive, Record<never, never>>>();
      expectTypeOf(create).not.toExtend<Call<TopLevelArray, Record<never, never>>>();
      expectTypeOf(create).not.toExtend<Call<MaybeMissing, Record<never, never>>>();
      expectTypeOf(create).not.toExtend<Call<OptionalRepository, Record<never, never>>>();
    });

    it('関数・コンストラクタ・配列・プリミティブ・null・undefined の土台を受け取らない', () => {
      type Base = {
        readonly clock: { readonly read: (tx: RoTxContext) => ResultAsync<number, InternalError> };
      };

      expectTypeOf(create).not.toExtend<Call<() => number, never>>();
      expectTypeOf(create).not.toExtend<Call<new () => Date, never>>();
      expectTypeOf(create).not.toExtend<Call<undefined, never>>();
      expectTypeOf(create).not.toExtend<Call<null, never>>();
      expectTypeOf(create).not.toExtend<Call<Base | undefined, never>>();
      expectTypeOf(create).not.toExtend<Call<Base | null, never>>();
      expectTypeOf(create).not.toExtend<Call<readonly Base['clock'][], never>>();
      expectTypeOf(create).not.toExtend<Call<number, never>>();
      expectTypeOf(create).not.toExtend<Call<string, never>>();
    });

    it('シンボルのキーを持つ土台を受け取らない', () => {
      type Read = (tx: RoTxContext) => ResultAsync<number, InternalError>;
      type SymbolMethod = { readonly clock: { readonly [Symbol.iterator]: Read } };
      type SymbolRepository = { readonly [Symbol.iterator]: { readonly read: Read } };

      expectTypeOf(create).not.toExtend<Call<SymbolMethod, never>>();
      expectTypeOf(create).not.toExtend<Call<SymbolRepository, never>>();
    });

    it('interface で書いた土台とリポジトリ、省略可能なメソッド、RwTxContext を取るメソッドを受け取る', () => {
      type Read = (tx: RoTxContext) => ResultAsync<number, InternalError>;
      interface ClockRepository {
        readonly read: Read;
      }
      interface InterfaceBase {
        readonly clock: ClockRepository;
      }
      type InterfaceRepository = { readonly clock: ClockRepository };
      type OptionalMethod = { readonly clock: { readonly read?: Read } };
      type WriteMethod = {
        readonly clock: {
          readonly write: (tx: RwTxContext) => ResultAsync<number, InternalError>;
        };
      };

      expectTypeOf(create).toExtend<Call<InterfaceBase, Record<never, never>>>();
      expectTypeOf(create).toExtend<Call<InterfaceRepository, Record<never, never>>>();
      expectTypeOf(create).toExtend<Call<OptionalMethod, Record<never, never>>>();
      expectTypeOf(create).toExtend<Call<WriteMethod, Record<never, never>>>();
    });

    it('関数や配列の土台を渡すと、渡すべきものを伝える文がコンパイルエラーに出る', () => {
      const lines = [
        "import type { ResultAsync } from 'neverthrow';",
        "import type { InternalError } from './errors.type.ts';",
        "import { createFakeRepositories } from './testing.ts';",
        "import type { RoTxContext } from './tx-context.type.ts';",
        'declare const count: (tx: RoTxContext) => ResultAsync<number, InternalError>;',
        'createFakeRepositories(() => 1, {});',
        'createFakeRepositories([{ count }], {});',
      ];
      const message = expect.stringContaining(
        'base には、リポジトリを並べたオブジェクトを渡してください',
      );

      expect(compileSnippet(lines, {})).toEqual([
        { code: 2345, line: 5, message },
        { code: 2345, line: 6, message },
      ]);
    }, 60_000);

    it('案件と同じ exactOptionalPropertyTypes では、正しい上書きに混ぜた誤字と undefined もコンパイルエラーになる', () => {
      const lines = [
        "import type { ResultAsync } from 'neverthrow';",
        "import type { InternalError } from './errors.type.ts';",
        "import { createFakeRepositories } from './testing.ts';",
        "import type { RoTxContext } from './tx-context.type.ts';",
        'type Count = (tx: RoTxContext) => ResultAsync<number, InternalError>;',
        'declare const base: { readonly client: { readonly count: Count; readonly total: Count } };',
        'declare const count: Count;',
        'createFakeRepositories(base, { client: { count } });',
        'createFakeRepositories(base, { client: { count, totl: count } });',
        'createFakeRepositories(base, { client: { count }, clients: {} });',
        'createFakeRepositories(base, { client: { count: undefined } });',
      ];

      expect(
        compileSnippet(lines, { exactOptionalPropertyTypes: true }).map(({ code, line }) => ({
          code,
          line,
        })),
      ).toEqual([
        { code: 2561, line: 8 },
        { code: 2561, line: 9 },
        { code: 2375, line: 10 },
      ]);
    }, 60_000);
  });
});

describe('@keel/runtime/testing subpath', () => {
  it('createFakeKeelDatabase・createFakeRepositories・readTxNow だけを公開する', () => {
    expect(Object.keys(testingSubpath)).toEqual([
      'createFakeKeelDatabase',
      'createFakeRepositories',
      'readTxNow',
    ]);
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
