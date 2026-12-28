import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { noParallelQueriesInTransactionRule } from './no-parallel-queries-in-transaction.ts';

const ruleTester = newRuleTester();

const INTERACTOR_FILE = '/repo/apps/api/src/usecase/interactors/client-interactor.ts';

const REPOSITORY_FILE =
  '/repo/apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts';

const TX_TYPE_IMPORT = "import type { RoTxContext, RwTxContext } from '@keel/runtime';";

const parallelError: { readonly messageId: 'parallelQueriesInTransaction' } = {
  messageId: 'parallelQueriesInTransaction',
};

ruleTester.run('no-parallel-queries-in-transaction', noParallelQueriesInTransactionRule, {
  valid: [
    ...[
      ['トランザクション外の ctx', '(ctx: AuthContext<Role>) => Promise.all([a, b])'],
      [
        'tx を取る関数を引数に取るだけの関数',
        '(run: (tx: RwTxContext<Role>) => Saved) => Promise.all([a, b])',
      ],
      ['tx の型を戻り値だけに持つ関数', '(): RwTxContext<Role> => Promise.all([a, b])'],
      ['ファイル内で定義した無関係な型', '(tx: Loop) => Promise.all([a, b])'],
    ].map(([label, fn]) => ({
      name: `tx を引数に取らない関数の中の並列実行は許可される: ${label}`,
      filename: INTERACTOR_FILE,
      code: `import type { AuthContext } from '@keel/runtime'; ${TX_TYPE_IMPORT} type Loop = { readonly next: Loop }; export const run = ${fn};`,
    })),
    ...newBypassSnippets({
      target: 'Result.combine',
      args: '[a, b]',
      prelude: "import { Result } from 'neverthrow';",
      use: (call) => `container.db.readWriteTransaction(ctx, () => { ${call}; });`,
      filename: INTERACTOR_FILE,
      covers: ['wrapper', 'branch', 'member', 'invocation'],
    }),
    ...newBypassSnippets({
      target: 'container.queue.runAll',
      args: 'ctx, () => Promise.all([a, b])',
      use: (call) => `${call};`,
      filename: INTERACTOR_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container', 'invocation'],
    }),
    {
      name: '自分自身や互いを呼び続ける関数があっても停止し、トランザクション外なら許可される',
      filename: INTERACTOR_FILE,
      code: 'const ping = () => pong(); const pong = () => ping(); let run = ping; run = run(run); export const outer = (a, b) => { ping(); return Promise.all([a, b]); };',
    },
    {
      name: '__qa 配下と宣言ファイルは対象外',
      filename: '/repo/apps/api/src/usecase/services/__qa/seed.ts',
      code: 'container.db.readWriteTransaction(ctx, () => Promise.all([a, b]));',
    },
    {
      name: 'トランザクション内で .andThen による直列実行は許可される',
      filename: '/repo/apps/api/src/usecase/interactors/client-interactor.ts',
      code: 'export const listClients = (container, ctx, query) => container.db.readOnlyTransaction(ctx, (txCtx) => container.clientRepository.list(txCtx, query).andThen((items) => container.clientRepository.count(txCtx, query).map((total) => ({ items, total }))));',
    },
    {
      name: 'トランザクション内での同期 Result.combine は許可される',
      filename: '/repo/apps/api/src/usecase/interactors/client-interactor.ts',
      code: "import { Result } from 'neverthrow'; export const run = (container, ctx, a, b) => container.db.readWriteTransaction(ctx, (txCtx) => Result.combine([a, b]));",
    },
    {
      name: 'トランザクション外での ResultAsync.combine や Promise.all は許可される',
      filename: '/repo/apps/api/src/usecase/interactors/client-interactor.ts',
      code: "import { ResultAsync } from 'neverthrow'; export const run = (a, b) => ResultAsync.combine([a, b]); export const runP = (a, b) => Promise.all([a, b]);",
    },
    {
      name: 'ローカルでシャドーイングした ResultAsync.combine は誤検知しない',
      filename: '/repo/apps/api/src/usecase/interactors/client-interactor.ts',
      code: 'const ResultAsync = { combine: (xs) => xs }; export const run = (container, ctx, a, b) => container.db.readOnlyTransaction(ctx, (txCtx) => ResultAsync.combine([a, b]));',
    },
    {
      name: 'テストファイルは対象外',
      filename: '/repo/apps/api/src/usecase/interactors/client-interactor.test.ts',
      code: "import { ResultAsync } from 'neverthrow'; export const run = (container, ctx, a, b) => container.db.readOnlyTransaction(ctx, (txCtx) => ResultAsync.combine([a, b]));",
    },
    {
      name: 'TX 外専用ヘルパーおよびローカルシャドーイングされた Promise.all は誤検知しない',
      filename: '/repo/apps/api/src/usecase/interactors/client-interactor.ts',
      code: "import { ResultAsync } from 'neverthrow'; export const outerOnly = (a, b) => ResultAsync.combine([a, b]); export const runOuter = (a, b) => outerOnly(a, b); export const shadowed = (container, ctx, a, b) => { const Promise = { all: (xs) => xs }; return container.db.readOnlyTransaction(ctx, (txCtx) => Promise.all([a, b])); };",
    },
  ],
  invalid: [
    ...newBypassCases({
      target: 'Promise.all',
      args: '[a, b]',
      prelude: TX_TYPE_IMPORT,
      use: (call) => `export const save = async (tx: RwTxContext<Role>) => { ${call}; };`,
      filename: INTERACTOR_FILE,
      covers: ['wrapper', 'branch', 'await', 'alias', 'cycle', 'member', 'container', 'invocation'],
      errors: [parallelError],
    }),
    ...[
      ['読み取り用の tx', '(tx: RoTxContext<Role>) => Promise.all([a, b])'],
      ['2 番目以降の引数の tx', '(container, tx: RwTxContext<Role>) => Promise.all([a, b])'],
      ['既定値つきの引数の tx', '(tx: RwTxContext<Role> = current) => Promise.all([a, b])'],
      ['分割代入した tx', '({ tenantId }: RwTxContext<Role>) => Promise.all([a, b])'],
      [
        'オブジェクトのプロパティの tx',
        '({ tx, input }: { readonly tx: RwTxContext<Role>; readonly input: Input }) => Promise.all([a, b])',
      ],
      ['ユニオン型の tx', '(tx: RoTxContext<Role> | RwTxContext<Role>) => Promise.all([a, b])'],
      ['ユーティリティ型で包んだ tx', '(tx: Readonly<RwTxContext<Role>>) => Promise.all([a, b])'],
      [
        'tx を取る関数の内側の関数',
        '(tx: RwTxContext<Role>) => ids.map(() => Promise.all([a, b]))',
      ],
      ['関数式', 'function (tx: RwTxContext<Role>) { return Promise.all([a, b]); }'],
    ].map(([label, fn]) => ({
      name: `tx を引数に取る関数の中の並列クエリを検出する: ${label}`,
      filename: INTERACTOR_FILE,
      code: `${TX_TYPE_IMPORT} export const save = ${fn};`,
      errors: [parallelError],
    })),
    {
      name: '別名・名前空間・インライン import した tx の型と、ファイル内の型の別名やインターフェースも検出する',
      filename: INTERACTOR_FILE,
      code: "import type { RwTxContext as Tx } from '@keel/runtime'; import type * as keel from '@keel/runtime'; import { type RoTxContext } from '@keel/runtime'; type Local = Tx<Role>; interface Input { readonly tx: Local } export const f1 = (tx: Tx<Role>) => Promise.all([a]); export const f2 = (tx: keel.RwTxContext<Role>) => Promise.all([a]); export const f3 = (tx: RoTxContext<Role>) => Promise.all([a]); export const f4 = (tx: Local) => Promise.all([a]); export const f5 = (input: Input) => Promise.all([a]);",
      errors: [parallelError, parallelError, parallelError, parallelError, parallelError],
    },
    {
      name: '変数の型注釈で tx を受け取ると分かる関数も検出する',
      filename: INTERACTOR_FILE,
      code: `${TX_TYPE_IMPORT} export const save: (tx: RwTxContext<Role>) => Saved = (tx) => Promise.all([a, b]);`,
      errors: [parallelError],
    },
    {
      name: '関数宣言と、tx を取る関数から呼ばれるヘルパーの中も検出する',
      filename: INTERACTOR_FILE,
      code: `import { ResultAsync } from 'neverthrow'; ${TX_TYPE_IMPORT} const fetchPair = (a, b) => ResultAsync.combine([a, b]); export function save(tx: RwTxContext<Role>) { return fetchPair(1, 2); }`,
      errors: [parallelError],
    },
    {
      name: 'リポジトリの実装で、tx を取るメソッドの中の並列クエリも検出する',
      filename: REPOSITORY_FILE,
      code: `import { ResultAsync } from 'neverthrow'; ${TX_TYPE_IMPORT} export const clientRepository = { list: (tx: RoTxContext<Role>) => ResultAsync.combine([a, b]), count(tx: RoTxContext<Role>) { return Promise.all([a, b]); } };`,
      errors: [parallelError, parallelError],
    },
    ...newBypassCases({
      target: 'ResultAsync.combine',
      args: '[a, b]',
      prelude: "import { ResultAsync } from 'neverthrow';",
      use: (call) => `container.db.readWriteTransaction(ctx, async () => { ${call}; });`,
      filename: INTERACTOR_FILE,
      covers: ['wrapper', 'branch', 'await', 'alias', 'cycle', 'member', 'container', 'invocation'],
      errors: [parallelError],
    }),
    ...newBypassCases({
      target: 'Promise.all',
      args: '[a, b]',
      use: (call) => `container.db.readOnlyTransaction(ctx, async () => { ${call}; });`,
      filename: INTERACTOR_FILE,
      covers: ['wrapper', 'branch', 'await', 'alias', 'cycle', 'member', 'container', 'invocation'],
      errors: [parallelError],
    }),
    ...newBypassCases({
      target: 'container.db.readOnlyTransaction',
      args: 'ctx, () => Promise.all([a, b])',
      use: (call) => `const run = async () => { ${call}; };`,
      filename: INTERACTOR_FILE,
      covers: ['wrapper', 'branch', 'await', 'alias', 'cycle', 'member', 'container', 'invocation'],
      errors: [parallelError],
    }),
    ...newBypassCases({
      target: 'body',
      prelude: 'const body = () => Promise.all([a, b]);',
      use: (callback) =>
        `const run = async () => { container.db.readOnlyTransaction(ctx, ${callback}); };`,
      filename: INTERACTOR_FILE,
      covers: ['wrapper', 'branch', 'await', 'alias', 'cycle', 'container'],
      errors: [parallelError],
    }),
    ...newBypassCases({
      target: 'helpers.fetchPair',
      args: 'txCtx',
      prelude: 'const helpers = { fetchPair: (tx) => Promise.all([a, b]) };',
      use: (call) => `container.db.readOnlyTransaction(ctx, async (txCtx) => { ${call}; });`,
      filename: INTERACTOR_FILE,
      covers: ['wrapper', 'branch', 'await', 'alias', 'cycle', 'member', 'container', 'invocation'],
      errors: [parallelError],
    }),
    {
      name: '関数宣言のコールバックと、その中から呼ばれる関数宣言も検出する',
      filename: INTERACTOR_FILE,
      code: 'function fetchPair(a, b) { return Promise.all([a, b]); } function body(txCtx) { return fetchPair(1, 2); } export const run = (container, ctx) => container.db.readOnlyTransaction(ctx, body);',
      errors: [parallelError],
    },
    {
      name: '分割代入したトランザクションの入口と、呼び出さずに束縛だけした並列クエリも検出する',
      filename: INTERACTOR_FILE,
      code: 'export const run = ({ readOnlyTransaction }, ctx, a, b) => readOnlyTransaction(ctx, () => retry(Promise.all.bind(Promise, [a, b])));',
      errors: [parallelError],
    },
    {
      name: 'readOnlyTransaction 内の ResultAsync.combine はエラーになる',
      filename: '/repo/apps/api/src/usecase/interactors/client-interactor.ts',
      code: "import { ResultAsync } from 'neverthrow'; export const listClients = (container, ctx, query) => container.db.readOnlyTransaction(ctx, (txCtx) => ResultAsync.combine([container.clientRepository.list(txCtx, query), container.clientRepository.count(txCtx, query)]));",
      errors: [{ messageId: 'parallelQueriesInTransaction' }],
    },
    {
      name: '別名・名前空間・分割代入・ブラケット・別名代入・.call 経由の ResultAsync.combineWithAllErrors も検出する',
      filename: '/repo/apps/api/src/usecase/services/client-service.ts',
      code: "import { ResultAsync as RA } from 'neverthrow'; import * as nt from 'neverthrow'; export const run = (container, ctx, a, b) => { const { combineWithAllErrors: cwe } = nt.ResultAsync; const c = RA['combine']; return container.db.readWriteTransaction(ctx, (txCtx) => cwe([a, b]).andThen(() => c.call(RA, [a, b]))); };",
      errors: [
        { messageId: 'parallelQueriesInTransaction' },
        { messageId: 'parallelQueriesInTransaction' },
      ],
    },
    {
      name: 'トランザクション内の Promise.all / Promise.allSettled や名前付きコールバック内も検出する',
      filename: '/repo/apps/api/src/usecase/interactors/client-interactor.ts',
      code: 'export const run = (container, ctx, a, b) => { const body = (txCtx) => Promise.all([a, b]).then(() => globalThis.Promise.allSettled([a, b])); return container.db.readOnlyTransaction(ctx, body); };',
      errors: [
        { messageId: 'parallelQueriesInTransaction' },
        { messageId: 'parallelQueriesInTransaction' },
      ],
    },
    {
      name: 'TX 内外共有ヘルパー・2 段ヘルパー・再帰ヘルパー内の並列クエリを検出する',
      filename: '/repo/apps/api/src/usecase/interactors/client-interactor.ts',
      code: "import { ResultAsync } from 'neverthrow'; const fetchPair = (a, b) => ResultAsync.combine([a, b]); const inner = (a, b) => Promise.all([a, b]); const middle = (a, b) => inner(a, b); const walk = (n, a, b) => (n > 0 ? walk(n - 1, a, b) : ResultAsync.combine([a, b])); export const outside = (a, b) => fetchPair(a, b).andThen(() => middle(a, b)); export const inside = (container, ctx, a, b) => container.db.readOnlyTransaction(ctx, () => fetchPair(a, b).andThen(() => middle(a, b)).andThen(() => walk(1, a, b)));",
      errors: [
        { messageId: 'parallelQueriesInTransaction' },
        { messageId: 'parallelQueriesInTransaction' },
        { messageId: 'parallelQueriesInTransaction' },
      ],
    },
    {
      name: 'TX 外で .bind 束縛した ResultAsync.combine / Promise.all 別名と TX 内直接 .bind を二重報告なく検出する',
      filename: '/repo/apps/api/src/usecase/interactors/client-interactor.ts',
      code: "import { ResultAsync } from 'neverthrow'; const combine = ResultAsync.combine.bind(ResultAsync); const all = Promise.all.bind(Promise); export const run = (container, ctx, a, b) => container.db.readOnlyTransaction(ctx, () => combine([a, b]).andThen(() => all([a, b])).andThen(() => ResultAsync.combine.bind(ResultAsync)([a, b])));",
      errors: [
        { messageId: 'parallelQueriesInTransaction' },
        { messageId: 'parallelQueriesInTransaction' },
        { messageId: 'parallelQueriesInTransaction' },
      ],
    },
  ],
});
