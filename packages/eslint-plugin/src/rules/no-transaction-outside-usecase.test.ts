import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { noTransactionOutsideUsecaseRule } from './no-transaction-outside-usecase.ts';

const ruleTester = newRuleTester();

const REPOSITORY_FILE = '/repo/apps/api/src/adapter/infrastructure/db/invoice-repository.ts';

const INTERACTOR_FILE = '/repo/apps/api/src/usecase/interactors/invoice-interactor.ts';

ruleTester.run('no-transaction-outside-usecase', noTransactionOutsideUsecaseRule, {
  valid: [
    ...newBypassSnippets({
      target: 'db.readWriteTransaction',
      args: 'ctx, run',
      use: (call) => `${call};`,
      filename: INTERACTOR_FILE,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container', 'invocation', 'receiver'],
    }),
    ...newBypassSnippets({
      target: 'db.transaction',
      args: 'ctx, run',
      use: (call) => `${call};`,
      filename: REPOSITORY_FILE,
      covers: [
        'wrapper',
        'branch',
        'alias',
        'cycle',
        'member',
        'container',
        'invocation',
        'receiver',
      ],
    }),
    {
      name: '別のキーから取り出した同名の変数や、別の関数へ再束縛した const は誤検知しない',
      filename: REPOSITORY_FILE,
      code: 'export const run = ({ helper: readWriteTransaction }) => readWriteTransaction(1); const readOnlyTransaction = tools.helper; export const value = readOnlyTransaction(1);',
    },
    {
      name: 'トランザクションの参照を渡すだけで呼び出さないコードは対象外',
      filename: REPOSITORY_FILE,
      code: 'export const newContainer = (db) => ({ run: db.readWriteTransaction, read: (0, db.readOnlyTransaction) });',
    },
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
    {
      name: '反復変数を const のキーで別のメソッドから取り出したなら、同名でも誤検知しない',
      filename: REPOSITORY_FILE,
      code: "const KEY = 'helper'; for (const { [KEY]: readWriteTransaction } of items) { readWriteTransaction(); }",
    },
  ],
  invalid: [
    ...newBypassCases({
      target: 'db.readWriteTransaction',
      args: 'ctx, run',
      use: (call) => `${call};`,
      filename: REPOSITORY_FILE,
      covers: [
        'wrapper',
        'branch',
        'await',
        'alias',
        'cycle',
        'member',
        'container',
        'invocation',
        'receiver',
      ],
      except: ['cyclicCall'],
      errors: [{ messageId: 'transactionOutsideUsecase' }],
    }),
    ...newBypassCases({
      target: 'rw',
      args: 'ctx, run',
      prelude: "import { readOnlyTransaction as rw } from '../di/tx.ts';",
      use: (call) => `${call};`,
      filename: REPOSITORY_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container', 'invocation'],
      except: ['cyclicCall'],
      errors: [{ messageId: 'transactionOutsideUsecase' }],
    }),
    {
      name: '呼び出した結果を同じ変数へ再代入しても停止し、どちらの呼び出しもエラーになる',
      filename: REPOSITORY_FILE,
      code: 'let run = db.readWriteTransaction; run = run(ctx, work); run(ctx, work);',
      errors: [
        { messageId: 'transactionOutsideUsecase' },
        { messageId: 'transactionOutsideUsecase' },
      ],
    },
    {
      name: '反復変数・catch 節・配列の分割代入で受け取ったトランザクションの呼び出しもエラーになる',
      filename: REPOSITORY_FILE,
      code: 'for (const { readWriteTransaction } of dbs) { readWriteTransaction(ctx, run); } for (const { readOnlyTransaction: read = fallback } of dbs) { read(ctx, run); } try { load(); } catch ({ readOnlyTransaction }) { readOnlyTransaction(ctx, run); } const [readWriteTransaction] = tools; readWriteTransaction(ctx, run);',
      errors: [
        { messageId: 'transactionOutsideUsecase' },
        { messageId: 'transactionOutsideUsecase' },
        { messageId: 'transactionOutsideUsecase' },
        { messageId: 'transactionOutsideUsecase' },
      ],
    },
    {
      name: '片方の分岐だけを bind した変数の呼び出しは、bind した場所と呼び出した場所の両方がエラーになる',
      filename: REPOSITORY_FILE,
      code: 'const run = cached ? db.readOnlyTransaction : db.readWriteTransaction.bind(db); run(ctx, work);',
      errors: [
        { messageId: 'transactionOutsideUsecase' },
        { messageId: 'transactionOutsideUsecase' },
      ],
    },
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
    {
      name: 'トランザクション以外の bind と同じ変数に入れても、呼び出した場所がエラーになる',
      filename: REPOSITORY_FILE,
      code: 'const rw = db.readWriteTransaction; const fn = rw || rw.toString.bind(rw); fn(ctx, work);',
      errors: [{ messageId: 'transactionOutsideUsecase' }],
    },
    {
      name: 'import した関数をトランザクション以外の bind と同じ変数に入れても、呼び出した場所がエラーになる',
      filename: REPOSITORY_FILE,
      code: "import { readWriteTransaction as rw } from '../di/tx.ts'; const fn = rw || rw.toString.bind(rw); fn(ctx, work);",
      errors: [{ messageId: 'transactionOutsideUsecase' }],
    },
    {
      name: 'トランザクション以外の bind を再代入や Reflect.apply の分岐に混ぜてもエラーになる',
      filename: REPOSITORY_FILE,
      code: 'const rw = db.readWriteTransaction; let fn = rw.toString.bind(rw); fn = rw; fn(ctx, work); const bound = rw.toString.bind(rw); Reflect.apply(cond ? rw : bound, db, [ctx, work]);',
      errors: [
        { messageId: 'transactionOutsideUsecase' },
        { messageId: 'transactionOutsideUsecase' },
      ],
    },
    {
      name: 'bind した関数をさらに bind しても、最初に bind した場所で 1 件だけ報告する',
      filename: REPOSITORY_FILE,
      code: 'const run = db.readWriteTransaction.bind(db); const bound = run.bind(null, ctx); bound(work); export const read = db.readOnlyTransaction.bind(db).bind(null, ctx);',
      errors: [
        { messageId: 'transactionOutsideUsecase' },
        { messageId: 'transactionOutsideUsecase' },
      ],
    },
    {
      name: '同じ変数の片側だけを bind した分岐は、bind した場所と呼び出した場所の両方がエラーになる',
      filename: REPOSITORY_FILE,
      code: 'const rw = db.readWriteTransaction; const fn = cond ? rw : rw.bind(db); fn(ctx, work);',
      errors: [
        { messageId: 'transactionOutsideUsecase' },
        { messageId: 'transactionOutsideUsecase' },
      ],
    },
    {
      name: '反復変数や catch 節から const のキーで取り出した呼び出しと、反復変数そのものの呼び出しもエラーになる',
      filename: REPOSITORY_FILE,
      code: "const WRITE = 'readWriteTransaction'; const READ = 'readOnlyTransaction'; for (const { [WRITE]: run } of dbs) { run(ctx, work); } try { load(); } catch ({ [READ]: run }) { run(ctx, work); } for (const readWriteTransaction of fns) { readWriteTransaction(ctx, work); }",
      errors: [
        { messageId: 'transactionOutsideUsecase' },
        { messageId: 'transactionOutsideUsecase' },
        { messageId: 'transactionOutsideUsecase' },
      ],
    },
  ],
});
