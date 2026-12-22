import tsParser from '@typescript-eslint/parser';
import { RuleTester } from '@typescript-eslint/rule-tester';
import { afterAll, describe, it } from 'vitest';
import { noTransactionOutsideUsecaseRule } from './no-transaction-outside-usecase.ts';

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

ruleTester.run('no-transaction-outside-usecase', noTransactionOutsideUsecaseRule, {
  valid: [
    {
      name: 'usecase/interactors 配下でのトランザクション呼び出しは許可される',
      filename: '/repo/apps/api/src/usecase/interactors/invoice-interactor.ts',
      code: 'export const createInvoice = (container, ctx, input) => container.db.readWriteTransaction(ctx, (txCtx) => container.invoiceRepository.insert(txCtx, input));',
    },
    {
      name: 'usecase/services 配下での readOnlyTransaction 呼び出しは許可される',
      filename: '/repo/apps/api/src/usecase/services/invoice-service.ts',
      code: 'export const loadInvoices = (container, ctx) => container.db.readOnlyTransaction(ctx, (txCtx) => container.invoiceRepository.list(txCtx));',
    },
    {
      name: 'テストファイル・型ファイル・__qa 配下は対象外',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/invoice-repository.test.ts',
      code: 'export const run = (db, ctx) => db.readWriteTransaction(ctx, (txCtx) => txCtx);',
    },
    {
      name: '__qa 配下は対象外',
      filename: '/repo/apps/api/src/__qa/seed.ts',
      code: 'export const run = (db, ctx) => db.readWriteTransaction(ctx, (txCtx) => txCtx);',
    },
    {
      name: 'DI コンテナでメソッドを定義するだけのオブジェクトリテラルは許可される',
      filename: '/repo/apps/api/src/adapter/di/container.ts',
      code: 'export const make = (run) => ({ readOnlyTransaction: run, readWriteTransaction: run });',
    },
    {
      name: '同名でも別関数に束縛されたローカル変数の呼び出しは誤検知しない',
      filename: '/repo/apps/api/src/domain/invoice.ts',
      code: 'const readOnlyTransaction = () => 1; export const x = readOnlyTransaction();',
    },
    {
      name: '同名 function 宣言および無関係な別名 import は誤検知しない',
      filename: '/repo/apps/api/src/domain/invoice.ts',
      code: "import { helper as readWriteTransaction } from './helper.ts'; function readOnlyTransaction() { return 1; } export const x = readOnlyTransaction() + readWriteTransaction();",
    },
    {
      name: '名前付き function 式の自己参照呼び出しは誤検知しない',
      filename: '/repo/apps/api/src/domain/invoice.ts',
      code: 'export const run = function readOnlyTransaction() { return readOnlyTransaction(); };',
    },
  ],
  invalid: [
    {
      name: 'repository 層での readWriteTransaction 呼び出しはエラーになる',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/invoice-repository.ts',
      code: 'export const saveInvoice = (db, ctx, input) => db.readWriteTransaction(ctx, (txCtx) => createScopedRepo(db(txCtx), txCtx, invoices).insert(input));',
      errors: [{ messageId: 'transactionOutsideUsecase' }],
    },
    {
      name: 'presentation 層でのブラケット記法 readOnlyTransaction 呼び出しはエラーになる',
      filename: '/repo/apps/api/src/adapter/presentation/routes/invoices.ts',
      code: "export const list = (container, ctx) => container.db['readOnlyTransaction'](ctx, (txCtx) => txCtx);",
      errors: [{ messageId: 'transactionOutsideUsecase' }],
    },
    {
      name: 'domain 層での分割代入とネスト分割代入・別名代入の呼び出しはエラーになる',
      filename: '/repo/apps/api/src/domain/invoice.ts',
      code: 'export const a = (db, ctx) => { const { readWriteTransaction: rw } = db; return rw(ctx, (t) => t); }; export const b = ({ db: { readOnlyTransaction } }, ctx) => readOnlyTransaction(ctx, (t) => t); export const c = (db, ctx) => { const run = db.readWriteTransaction; return run(ctx, (t) => t); };',
      errors: [
        { messageId: 'transactionOutsideUsecase' },
        { messageId: 'transactionOutsideUsecase' },
        { messageId: 'transactionOutsideUsecase' },
      ],
    },
    {
      name: '.call / .apply / .bind による間接呼び出しもエラーになる',
      filename: '/repo/apps/api/src/adapter/presentation/routes/invoices.ts',
      code: 'export const a = (db, ctx) => db.readWriteTransaction.call(db, ctx, (t) => t); export const b = (db, ctx) => db.readOnlyTransaction.apply(db, [ctx, (t) => t]); export const c = (db) => db.readWriteTransaction.bind(db);',
      errors: [
        { messageId: 'transactionOutsideUsecase' },
        { messageId: 'transactionOutsideUsecase' },
        { messageId: 'transactionOutsideUsecase' },
      ],
    },
    {
      name: '別名 import された readWriteTransaction の呼び出しもエラーになる',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/invoice-repository.ts',
      code: "import { readWriteTransaction as rw } from '../di/tx.ts'; export const save = (ctx) => rw(ctx, (t) => t);",
      errors: [{ messageId: 'transactionOutsideUsecase' }],
    },
    {
      name: '三項演算子・論理演算子・カンマ演算子経由の TX 呼び出しもエラーになる',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/invoice-repository.ts',
      code: 'export const a = (db, ctx, ro) => { const runTx = ro ? db.readOnlyTransaction : db.readWriteTransaction; return runTx(ctx, (t) => t); }; export const b = (db, ctx, ro) => (ro ? db.readOnlyTransaction : db.readWriteTransaction)(ctx, (t) => t); export const c = (db, ctx, fallback) => (db.readWriteTransaction ?? fallback)(ctx, (t) => t); export const d = (db, ctx) => (0, db.readWriteTransaction)(ctx, (t) => t);',
      errors: [
        { messageId: 'transactionOutsideUsecase' },
        { messageId: 'transactionOutsideUsecase' },
        { messageId: 'transactionOutsideUsecase' },
        { messageId: 'transactionOutsideUsecase' },
      ],
    },
    {
      name: 'usecase/repositories 配下での readOnlyTransaction 呼び出しはエラーになる',
      filename: '/repo/apps/api/src/usecase/repositories/invoice-repository.ts',
      code: 'export const load = (db, ctx) => db.readOnlyTransaction(ctx, (t) => t);',
      errors: [{ messageId: 'transactionOutsideUsecase' }],
    },
    {
      name: 'function 宣言の仮引数として受け取った readWriteTransaction 呼び出しもエラーになる',
      filename: '/repo/apps/api/src/adapter/infrastructure/db/invoice-repository.ts',
      code: 'export function save(readWriteTransaction, ctx) { return readWriteTransaction(ctx, (t) => t); }',
      errors: [{ messageId: 'transactionOutsideUsecase' }],
    },
  ],
});
