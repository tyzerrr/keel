import tsParser from '@typescript-eslint/parser';
import { RuleTester } from '@typescript-eslint/rule-tester';
import { afterAll, describe, it } from 'vitest';
import { requireReadTransactionForPaginatedReadRule } from './require-read-transaction-for-paginated-read.ts';

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tsParser,
    ecmaVersion: 2023,
    sourceType: 'module',
  },
});

ruleTester.run(
  'require-read-transaction-for-paginated-read',
  requireReadTransactionForPaginatedReadRule,
  {
    valid: [
      {
        name: 'readOnlyTransaction 内で list と count を直列実行する記述は許可される',
        filename: '/repo/apps/api/src/usecase/interactors/client-interactor.ts',
        code: 'export const listClients = (container, ctx, query) => container.db.readOnlyTransaction(ctx, (txCtx) => container.clientRepository.list(txCtx, query).andThen((items) => container.clientRepository.count(txCtx, query).map((total) => ({ items, total }))));',
      },
      {
        name: 'readWriteTransaction 内で findPage と count を実行する記述は許可される',
        filename: '/repo/apps/api/src/usecase/services/client-service.ts',
        code: 'export const syncClients = (container, ctx, query) => container.db.readWriteTransaction(ctx, (txCtx) => container.clientRepo.findPage(txCtx, query).andThen((items) => container.clientRepo.count(txCtx, query).map((total) => ({ items, total }))));',
      },
      {
        name: 'list 単体または count 単体はトランザクション外でも許可される',
        filename: '/repo/apps/api/src/usecase/interactors/client-interactor.ts',
        code: 'export const onlyList = (container, ctx, query) => container.clientRepository.list(ctx, query); export const onlyCount = (container, ctx, query) => container.clientRepository.count(ctx, query);',
      },
      {
        name: 'findAllBounded 単体および readOnlyTransaction 内の findAllBounded と count は許可される',
        filename: '/repo/apps/api/src/usecase/services/client-service.ts',
        code: 'export const readAll = (container, ctx, query) => container.clientRepo.findAllBounded(ctx, query); export const exportClients = (container, ctx, query) => container.db.readOnlyTransaction(ctx, (txCtx) => container.clientRepo.findAllBounded(txCtx, query).andThen((items) => container.clientRepo.count(txCtx, query).map((total) => ({ items, total }))));',
      },
      {
        name: 'テストファイル・__qa 配下・interactors/services 外は対象外',
        filename: '/repo/apps/api/src/usecase/interactors/client-interactor.test.ts',
        code: 'export const run = (container, ctx, query) => container.clientRepository.list(ctx, query).andThen(() => container.clientRepository.count(ctx, query));',
      },
      {
        name: '名前付きトランザクションコールバック内の list と count は許可される',
        filename: '/repo/apps/api/src/usecase/interactors/client-interactor.ts',
        code: 'export const listClients = (container, ctx, query) => { const readAll = (txCtx) => container.clientRepository.list(txCtx, query).andThen((items) => container.clientRepository.count(txCtx, query).map((total) => ({ items, total }))); return container.db.readOnlyTransaction(ctx, readAll); };',
      },
      {
        name: '__qa 配下は対象外',
        filename: '/repo/apps/api/src/usecase/interactors/__qa/seed.ts',
        code: 'export const run = (container, ctx, query) => container.clientRepository.list(ctx, query).andThen(() => container.clientRepository.count(ctx, query));',
      },
      {
        name: 'adapter 層などの interactors/services 外は対象外',
        filename: '/repo/apps/api/src/adapter/infrastructure/db/client-repository.ts',
        code: 'export const run = (container, ctx, query) => container.clientRepository.list(ctx, query).andThen(() => container.clientRepository.count(ctx, query));',
      },
      {
        name: 'リポジトリ以外のオブジェクトの list と count は誤検知しない',
        filename: '/repo/apps/api/src/usecase/interactors/client-interactor.ts',
        code: 'export const inspectCache = (cache, query) => { const items = cache.list(query); const total = cache.count(query); return { items, total }; };',
      },
      {
        name: '分割代入した readOnlyTransaction 内の list と count は許可される',
        filename: '/repo/apps/api/src/usecase/interactors/client-interactor.ts',
        code: 'export const listClients = (container, ctx, query) => { const { readOnlyTransaction: runTx } = container.db; return runTx(ctx, (txCtx) => container.clientRepository.list(txCtx, query).andThen((items) => container.clientRepository.count(txCtx, query).map((total) => ({ items, total })))); };',
      },
      {
        name: '同一 TX 内ローカルヘルパー併用および 2 つの独立完結 TX は許可される',
        filename: '/repo/apps/api/src/usecase/interactors/client-interactor.ts',
        code: 'export const a = (container, ctx, query) => { const fetchList = (t) => container.clientRepository.list(t, query); return container.db.readOnlyTransaction(ctx, (txCtx) => fetchList(txCtx).andThen((items) => container.clientRepository.count(txCtx, query).map((total) => ({ items, total })))); }; export const b = (container, ctx, query) => container.db.readOnlyTransaction(ctx, (t1) => container.clientRepository.list(t1, query).andThen(() => container.clientRepository.count(t1, query))).andThen(() => container.db.readOnlyTransaction(ctx, (t2) => container.clientRepository.list(t2, query).andThen(() => container.clientRepository.count(t2, query))));',
      },
    ],
    invalid: [
      {
        name: 'トランザクション外で list と count を .andThen 連結するとエラーになる',
        filename: '/repo/apps/api/src/usecase/interactors/client-interactor.ts',
        code: 'export const listClients = (container, ctx, query) => container.clientRepository.list(ctx, query).andThen((items) => container.clientRepository.count(ctx, query).map((total) => ({ items, total })));',
        errors: [{ messageId: 'paginatedReadWithoutTransaction' }],
      },
      {
        name: 'count の後に findPage を呼ぶ順序でもエラーになる',
        filename: '/repo/apps/api/src/usecase/services/client-service.ts',
        code: 'export const listClients = (container, ctx, query) => container.clientRepo.count(ctx, query).andThen((total) => container.clientRepo.findPage(ctx, query).map((items) => ({ items, total })));',
        errors: [{ messageId: 'paginatedReadWithoutTransaction' }],
      },
      {
        name: 'トランザクション外の findAllBounded + count も全件と件数がずれるため検出する',
        filename: '/repo/apps/api/src/usecase/services/client-service.ts',
        code: 'export const exportClients = (container, ctx, query) => container.clientRepo.findAllBounded(ctx, query).andThen((items) => container.clientRepo.count(ctx, query).map((total) => ({ items, total })));',
        errors: [{ messageId: 'paginatedReadWithoutTransaction' }],
      },
      {
        name: '非 Repo 名への分割代入・別名代入・ブラケット記法・.call 経由の list + count を検出する',
        filename: '/repo/apps/api/src/usecase/interactors/client-interactor.ts',
        code: "export const listClients = (container, ctx, query) => { const { clientRepository: store } = container; const fetchList = store.list; return fetchList.call(store, ctx, query).andThen(() => store['count'](ctx, query)); };",
        errors: [{ messageId: 'paginatedReadWithoutTransaction' }],
      },
      {
        name: 'トランザクション外のローカルヘルパー経由の list + count も検出する',
        filename: '/repo/apps/api/src/usecase/interactors/client-interactor.ts',
        code: 'export const listClients = (container, ctx, query) => { const fetchCount = () => container.clientRepository.count(ctx, query); return container.clientRepository.list(ctx, query).andThen((items) => fetchCount().map((total) => ({ items, total }))); };',
        errors: [{ messageId: 'paginatedReadWithoutTransaction' }],
      },
      {
        name: '片側のみ TX 内または別々の TX に分割された list + count を検出する',
        filename: '/repo/apps/api/src/usecase/interactors/client-interactor.ts',
        code: 'export const a = (container, ctx, query) => container.db.readOnlyTransaction(ctx, (txCtx) => container.clientRepository.list(txCtx, query)).andThen(() => container.clientRepository.count(ctx, query)); export const b = (container, ctx, query) => container.db.readOnlyTransaction(ctx, (t1) => container.clientRepository.list(t1, query)).andThen(() => container.db.readOnlyTransaction(ctx, (t2) => container.clientRepository.count(t2, query)));',
        errors: [
          { messageId: 'paginatedReadWithoutTransaction' },
          { messageId: 'paginatedReadWithoutTransaction' },
        ],
      },
      {
        name: 'ネスト分割代入・仮引数分割代入の list + count も検出する',
        filename: '/repo/apps/api/src/usecase/interactors/client-interactor.ts',
        code: 'export const a = (container, ctx, query) => { const { clientRepository: { list, count } } = container; return list(ctx, query).andThen(() => count(ctx, query)); }; export const b = ({ clientRepository: { list, count } }, ctx, query) => list(ctx, query).andThen(() => count(ctx, query));',
        errors: [
          { messageId: 'paginatedReadWithoutTransaction' },
          { messageId: 'paginatedReadWithoutTransaction' },
        ],
      },
    ],
  },
);
