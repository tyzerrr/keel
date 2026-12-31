import { describe, expect, it } from 'vitest';
import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { noParallelQueriesInTransactionRule } from './no-parallel-queries-in-transaction.ts';

const ruleTester = newRuleTester();

const INTERACTOR_FILE = '/repo/apps/api/src/usecase/interactors/client-interactor.ts';

const REPOSITORY_FILE =
  '/repo/apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts';

const ARCHIVE_REPOSITORY_FILE =
  '/repo/apps/api/src/adapter/infrastructure/db/repositories/client-archive-repository.ts';

const ROUTE_FILE = '/repo/apps/api/src/adapter/controller/routes/client-route.ts';

const MUTATION_ROUTE_IMPORT = "import { keelMutationRoute } from '@keel/runtime/http';";

const TX_TYPE_IMPORT = "import type { RoTxContext, RwTxContext } from '@keel/runtime';";

const parallelError: { readonly messageId: 'parallelQueriesInTransaction' } = {
  messageId: 'parallelQueriesInTransaction',
};

const SCOPED_IMPORTS =
  "import { createScopedReader, createScopedRepo } from '@keel/runtime'; import { ResultAsync } from 'neverthrow';";

const FUNCTION_FORMS: readonly {
  readonly form: string;
  readonly define: (name: string, params: string, body: string) => string;
  readonly refer: (name: string) => string;
}[] = [
  {
    form: '関数宣言',
    define: (name, params, body) => `function ${name}(${params}) { ${body} }`,
    refer: (name) => name,
  },
  {
    form: '関数式',
    define: (name, params, body) => `const ${name} = function (${params}) { ${body} };`,
    refer: (name) => name,
  },
  {
    form: 'アロー関数',
    define: (name, params, body) => `const ${name} = (${params}) => { ${body} };`,
    refer: (name) => name,
  },
  {
    form: 'メソッド記法',
    define: (name, params, body) => `const ${name}Box = { ${name}(${params}) { ${body} } };`,
    refer: (name) => `${name}Box.${name}`,
  },
  {
    form: 'オブジェクトのプロパティのアロー関数',
    define: (name, params, body) => `const ${name}Box = { ${name}: (${params}) => { ${body} } };`,
    refer: (name) => `${name}Box.${name}`,
  },
];

const newWrapperFormCases = (
  callerParams: string,
  newCallerBody: (open: string) => string,
): readonly { readonly name: string; readonly filename: string; readonly code: string }[] =>
  FUNCTION_FORMS.flatMap((wrapper) =>
    FUNCTION_FORMS.map((caller) => ({
      name: `口を包む${wrapper.form}を、${caller.form}から呼ぶ`,
      filename: REPOSITORY_FILE,
      code: [
        SCOPED_IMPORTS,
        wrapper.define('open', 'tx, table', 'return createScopedReader(tx, table);'),
        caller.define('list', callerParams, newCallerBody(wrapper.refer('open'))),
      ].join(' '),
    })),
  );

const CURRIED_INNER_FORMS = [
  ['アロー関数', 'return (table) => createScopedReader(tx, table);'],
  ['関数式', 'return function (table) { return createScopedReader(tx, table); };'],
] as const;

const newCurriedWrapperFormCases = (
  callerParams: string,
  newCallerBody: (open: string) => string,
): readonly { readonly name: string; readonly filename: string; readonly code: string }[] =>
  FUNCTION_FORMS.flatMap(({ form, define, refer }) =>
    CURRIED_INNER_FORMS.map(([innerForm, body]) => ({
      name: `${innerForm}を返すカリー化した${form}で口を包む`,
      filename: REPOSITORY_FILE,
      code: [
        SCOPED_IMPORTS,
        define('open', 'tx', body),
        `export const list = (${callerParams}) => { ${newCallerBody(refer('open'))} };`,
      ].join(' '),
    })),
  );

ruleTester.run('no-parallel-queries-in-transaction', noParallelQueriesInTransactionRule, {
  valid: [
    ...(
      [
        [
          'keelRoute の handler',
          "import { keelRoute } from '@keel/runtime/http'; export const route = keelRoute({ method: 'get', handler: ({ ctx }) => Promise.all([a, b]) });",
        ],
        [
          'keelPublicRoute の handler',
          "import { keelPublicRoute } from '@keel/runtime/http'; import { ResultAsync } from 'neverthrow'; export const route = keelPublicRoute({ method: 'get', handler: () => ResultAsync.combine([a, b]) });",
        ],
        [
          '別モジュールの同名の関数',
          "import { keelMutationRoute } from 'other-pkg'; export const route = keelMutationRoute({ handler: ({ tx }) => Promise.all([a, b]) });",
        ],
        [
          'ファイル内で定義した同名の関数',
          'const keelMutationRoute = (config) => config; export const route = keelMutationRoute({ handler: ({ tx }) => Promise.all([a, b]) });',
        ],
        [
          'handler 以外のプロパティ',
          `${MUTATION_ROUTE_IMPORT} export const route = keelMutationRoute({ describe: () => Promise.all([a, b]), handler: ({ tx }) => save(tx) });`,
        ],
        [
          'handler の直列な処理',
          `${MUTATION_ROUTE_IMPORT} export const warmUp = () => Promise.all([a, b]); export const route = keelMutationRoute({ handler: ({ tx }) => save(tx).andThen(() => log(tx)) });`,
        ],
        [
          '後ろの handler で上書きされて使われない handler',
          `${MUTATION_ROUTE_IMPORT} const base = { handler: () => Promise.all([a, b]) }; export const route = keelMutationRoute({ ...base, handler: ({ tx }) => save(tx) });`,
        ],
        [
          '第 2 引数の handler',
          `${MUTATION_ROUTE_IMPORT} export const route = keelMutationRoute({ handler: ({ tx }) => save(tx) }, { handler: () => Promise.all([a, b]) });`,
        ],
      ] as const
    ).map(([label, code]) => ({
      name: `更新系ルートのトランザクションの外の並列実行は許可される: ${label}`,
      filename: ROUTE_FILE,
      code,
    })),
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
    ...(
      [
        [
          'keyof で取り出した tx のキー',
          "import type { RwTxContext } from '@keel/runtime'; export const run = (key: keyof RwTxContext<Role>) => Promise.all([a, b]);",
        ],
        [
          '別モジュールの同名の型',
          "import type { RwTxContext } from 'other-pkg'; export const run = (tx: RwTxContext) => Promise.all([a, b]);",
        ],
        [
          '別モジュールの入れ子の名前空間にある同名の型',
          "import type * as other from 'other-pkg'; export const run = (tx: other.Nested.RwTxContext) => Promise.all([a, b]);",
        ],
        [
          '@keel/runtime の入れ子の名前空間にある同名の型',
          "import type * as keel from '@keel/runtime'; export const run = (tx: keel.Nested.RwTxContext) => Promise.all([a, b]);",
        ],
        [
          '別モジュールからインライン import した同名の型',
          "export const run = (tx: import('other-pkg').RwTxContext) => Promise.all([a, b]);",
        ],
        [
          '入れ子の名前空間からインライン import した同名の型',
          "export const run = (tx: import('@keel/runtime').Nested.RwTxContext) => Promise.all([a, b]);",
        ],
        [
          'モジュール全体のインライン import',
          "export const run = (keel: import('@keel/runtime')) => Promise.all([a, b]);",
        ],
        [
          '別モジュールの同名の型を継承したインターフェース',
          "import type * as other from 'other-pkg'; interface MyTx extends other.RwTxContext {} export const run = (tx: MyTx) => Promise.all([a, b]);",
        ],
        [
          '互いを継承し続けるインターフェース',
          'interface Ping extends Pong {} interface Pong extends Ping {} export const run = (input: Ping) => Promise.all([a, b]);',
        ],
        [
          '内側の同名の型で隠した tx の型',
          `${TX_TYPE_IMPORT} type Input = RwTxContext<Role>; export const outer = () => { type Input = string; return (input: Input) => Promise.all([a, b]); };`,
        ],
      ] as const
    ).map(([label, code]) => ({
      name: `tx の型を引数に取らない関数の中の並列実行は許可される: ${label}`,
      filename: INTERACTOR_FILE,
      code,
    })),
    ...[
      [
        '自分自身を参照する型別名',
        'type Loop = Loop | Loop; export const run: Loop = (ctx) => Promise.all([a, b]);',
      ],
      [
        'tx を取る関数をプロパティに持つだけの型',
        'interface Handlers { readonly save: (tx: RwTxContext<Role>) => Saved } export const run = ((ctx) => Promise.all([a, b])) satisfies Handlers;',
      ],
      [
        'tx を取る関数を引数に取る関数型の別名',
        'type Run = (save: (tx: RwTxContext<Role>) => Saved) => Saved; export const run: Run = (save) => Promise.all([a, b]);',
      ],
      [
        '論理積の左辺に置いた関数',
        'export const save: (tx: RwTxContext<Role>) => Saved = ((ctx) => Promise.all([a, b])) && other;',
      ],
    ].map(([label, code]) => ({
      name: `型注釈の関数型が tx を取らなければ並列実行は許可される: ${label}`,
      filename: INTERACTOR_FILE,
      code: `${TX_TYPE_IMPORT} ${code}`,
    })),
    ...(
      [
        [
          '内側のコールバックごとに別のトランザクションを開く',
          "import { createScopedReader } from '@keel/runtime'; export const run = (container, ctx, ids) => Promise.all(ids.map((id) => container.db.readOnlyTransaction(ctx, (tx) => createScopedReader(tx, t).findById(id))));",
        ],
        [
          'テーブルだけを外側の引数で受け取る',
          "import { createScopedReader } from '@keel/runtime'; export const run = (container, ctx, table, ids) => Promise.all(ids.map((id) => container.db.readOnlyTransaction(ctx, (tx) => createScopedReader(tx, table).findById(id))));",
        ],
        [
          'ファイル内で定義した同名の関数',
          'const createScopedReader = (source, table) => source.open(table); export const run = (source, q) => { const r = createScopedReader(source, t); return Promise.all([r.findPage(q), r.count(q)]); };',
        ],
        [
          '引数で隠した同名の関数',
          "import { createScopedReader } from '@keel/runtime'; export const run = (createScopedReader, source) => Promise.all([createScopedReader(source, t), b]);",
        ],
        [
          '別モジュールの同名の関数',
          "import { createScopedRepo } from 'other-pkg'; export const run = (source) => Promise.all([createScopedRepo(source, t), b]);",
        ],
        [
          '引数の関数が返した tx を内側の関数だけで使う',
          "import { createScopedReader } from '@keel/runtime'; export const run = (open, ids) => Promise.all(ids.map((id) => { const tx = open(id); return createScopedReader(tx, t).findById(id); }));",
        ],
        [
          '別モジュールの同名のアーカイブの口',
          "import { createScopedArchiveReader } from 'other-pkg'; export const run = (source) => Promise.all([createScopedArchiveReader(source, t), b]);",
        ],
        [
          '内側のコールバックごとに別のトランザクションでアーカイブを読む',
          "import { createScopedArchiveReader } from '@keel/runtime/archive'; export const run = (container, ctx, ids) => Promise.all(ids.map((id) => container.db.readOnlyTransaction(ctx, (tx) => createScopedArchiveReader(tx, t).findByIdWithDeleted(id))));",
        ],
      ] as const
    ).map(([label, code]) => ({
      name: `開かれた tx を受け取らない関数の中の並列実行は許可される: ${label}`,
      filename: REPOSITORY_FILE,
      code,
    })),
    ...newWrapperFormCases(
      'db, ctx, table, ids',
      (open) =>
        `return Promise.all(ids.map((id) => db.readOnlyTransaction(ctx, (tx) => ${open}(tx, table).findById(id))));`,
    ),
    ...newCurriedWrapperFormCases(
      'db, ctx, table, ids',
      (open) =>
        `return Promise.all(ids.map((id) => db.readOnlyTransaction(ctx, (tx) => ${open}(tx)(table).findById(id))));`,
    ),
    ...[
      [
        '別々のトランザクションの中で包む関数を呼ぶ',
        'const open = (tx) => createScopedReader(tx, clientsTable); export const run = (container, ctx, ids) => Promise.all(ids.map((id) => container.db.readOnlyTransaction(ctx, (tx) => open(tx).findById(id))));',
      ],
      [
        '包む関数の tx ではない引数に自分の仮引数を渡す（tx が 2 番目）',
        'const open = (table, tx) => createScopedReader(tx, table); export const run = (container, ctx, table, ids) => Promise.all(ids.map((id) => container.db.readOnlyTransaction(ctx, (tx) => open(table, tx).findById(id))));',
      ],
      [
        '残余引数で tx を受け取る包む関数の、tx ではない位置に自分の仮引数を渡す',
        'const open = (...args) => createScopedReader(args[1], args[0]); export const run = (container, ctx, table, ids) => Promise.all(ids.map((id) => container.db.readOnlyTransaction(ctx, (tx) => open(table, tx).findById(id))));',
      ],
      [
        '口に届かないまま自分自身や互いを呼び合う関数',
        'const walk = (source, n) => walk(source, n - 1); const ping = (source) => pong(source); const pong = (source) => ping(source); const open = (tx) => createScopedReader(tx, t); export const run = (source, a, b) => { walk(source, 1); ping(source); return Promise.all([a, b]); };',
      ],
      [
        '包む関数を呼ばず、参照だけを渡す',
        'const open = (tx) => createScopedReader(tx, t); export const run = (source, a, b) => { register(open, source); return Promise.all([a, b]); };',
      ],
      [
        '仮引数で隠した同名の関数',
        'const open = (tx) => createScopedReader(tx, t); export const run = (open, source) => Promise.all([open(source), open(source)]);',
      ],
    ].map(([label, code]) => ({
      name: `口を包む関数へ自分の tx を渡さない関数の中の並列実行は許可される: ${label}`,
      filename: REPOSITORY_FILE,
      code: `${SCOPED_IMPORTS} ${code}`,
    })),
    ...[
      [
        '別ファイルに置いた包む関数',
        "import { open } from './open.ts'; export const list = (tx, q) => { const r = open(tx); return ResultAsync.combine([r.findPage(q), r.count(q)]); };",
      ],
      [
        'オブジェクトに入れて渡す包む関数',
        'const open = ({ tx }) => createScopedReader(tx, t); export const list = (tx, q) => { const r = open({ tx }); return ResultAsync.combine([r.findPage(q), r.count(q)]); };',
      ],
      [
        '引数の順が逆のカリー化した包む関数',
        'const open = (table) => (tx) => createScopedReader(tx, table); export const list = (tx, q) => { const r = open(t)(tx); return ResultAsync.combine([r.findPage(q), r.count(q)]); };',
      ],
    ].map(([label, code]) => ({
      name: `追わない形: ${label}`,
      filename: REPOSITORY_FILE,
      code: `${SCOPED_IMPORTS} ${code}`,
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
    ...(
      [
        [
          'インラインの関数',
          `${MUTATION_ROUTE_IMPORT} export const route = keelMutationRoute({ handler: ({ tx, input }) => Promise.all([a, b]) });`,
        ],
        [
          'ResultAsync.combine',
          `${MUTATION_ROUTE_IMPORT} import { ResultAsync } from 'neverthrow'; export const route = keelMutationRoute({ handler: ({ tx }) => ResultAsync.combine([a, b]) });`,
        ],
        [
          'ResultAsync.combineWithAllErrors',
          `${MUTATION_ROUTE_IMPORT} import { ResultAsync } from 'neverthrow'; export const route = keelMutationRoute({ handler: ({ tx }) => ResultAsync.combineWithAllErrors([a, b]) });`,
        ],
        [
          'Promise.allSettled',
          `${MUTATION_ROUTE_IMPORT} export const route = keelMutationRoute({ handler: ({ tx }) => Promise.allSettled([a, b]) });`,
        ],
        [
          '@keel/runtime からの import',
          "import { keelMutationRoute } from '@keel/runtime'; export const route = keelMutationRoute({ handler: ({ tx }) => Promise.all([a, b]) });",
        ],
        [
          '別名の import',
          "import { keelMutationRoute as mutate } from '@keel/runtime/http'; export const route = mutate({ handler: ({ tx }) => Promise.all([a, b]) });",
        ],
        [
          '名前空間の import',
          "import * as http from '@keel/runtime/http'; export const route = http.keelMutationRoute({ handler: ({ tx }) => Promise.all([a, b]) });",
        ],
        [
          '.call での呼び出し',
          `${MUTATION_ROUTE_IMPORT} export const route = keelMutationRoute.call(null, { handler: ({ tx }) => Promise.all([a, b]) });`,
        ],
        [
          'bind で設定を先に渡した呼び出し',
          `${MUTATION_ROUTE_IMPORT} const define = keelMutationRoute.bind(null, { handler: ({ tx }) => Promise.all([a, b]) }); export const route = define();`,
        ],
        [
          '変数に入れた設定',
          `${MUTATION_ROUTE_IMPORT} const config = { handler: ({ tx }) => Promise.all([a, b]) }; export const route = keelMutationRoute(config);`,
        ],
        [
          'スプレッドした設定',
          `${MUTATION_ROUTE_IMPORT} const base = { handler: ({ tx }) => Promise.all([a, b]) }; export const route = keelMutationRoute({ ...base, method: 'post' });`,
        ],
        [
          '自分自身を参照するスプレッドを含む設定',
          `${MUTATION_ROUTE_IMPORT} const base = { handler: ({ tx }) => Promise.all([a, b]), ...base }; export const route = keelMutationRoute(base);`,
        ],
        [
          '計算したキーの handler',
          `${MUTATION_ROUTE_IMPORT} const key = 'handler'; export const route = keelMutationRoute({ [key]: ({ tx }) => Promise.all([a, b]) });`,
        ],
        [
          'メソッド記法',
          `${MUTATION_ROUTE_IMPORT} export const route = keelMutationRoute({ handler({ tx }) { return Promise.all([a, b]); } });`,
        ],
        [
          '関数宣言',
          `${MUTATION_ROUTE_IMPORT} function create({ tx }) { return Promise.all([a, b]); } export const route = keelMutationRoute({ handler: create });`,
        ],
        [
          '省略記法で渡した関数の変数',
          `${MUTATION_ROUTE_IMPORT} const handler = ({ tx }) => Promise.all([a, b]); export const route = keelMutationRoute({ handler });`,
        ],
        [
          'handler から呼ばれる 2 段のヘルパー関数',
          `${MUTATION_ROUTE_IMPORT} const pair = () => Promise.all([a, b]); function saveAll() { return pair(); } export const route = keelMutationRoute({ handler: ({ tx }) => saveAll() });`,
        ],
      ] as const
    ).map(([label, code]) => ({
      name: `keelMutationRoute の handler の中の並列実行を検出する: ${label}`,
      filename: ROUTE_FILE,
      code,
      errors: [parallelError],
    })),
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
    ...[
      [
        '引数と同名の型別名',
        'type Input = { readonly tx: RwTxContext<Role> }; export const save = (Input: Input) => Promise.all([a, b]);',
      ],
      [
        '内側の変数と同名の型別名',
        'type Local = RwTxContext<Role>; export const outer = () => { const Local = 1; return (tx: Local) => Promise.all([a, b]); };',
      ],
      [
        'tx を継承したインターフェース',
        'interface MyTx extends RwTxContext<Role> {} export const save = (tx: MyTx) => Promise.all([a, b]);',
      ],
      [
        '名前空間の tx を継承したインターフェース',
        "import type * as keel from '@keel/runtime'; interface MyTx extends keel.RwTxContext<Role> {} export const save = (tx: MyTx) => Promise.all([a, b]);",
      ],
      [
        'tx を持つインターフェースの継承',
        'interface Base { readonly tx: RwTxContext<Role> } interface Input extends Base { readonly id: string } export const save = (input: Input) => Promise.all([a, b]);',
      ],
      [
        '継承元の型引数の tx',
        'interface Input extends Holder<RwTxContext<Role>> {} export const save = (input: Input) => Promise.all([a, b]);',
      ],
      [
        'readonly タプルの rest 引数',
        'export const save = (...args: readonly [RwTxContext<Role>, Input]) => Promise.all([a, b]);',
      ],
      [
        '分割代入したタプル',
        'export const save = ([tx, input]: [RwTxContext<Role>, Input]) => Promise.all([a, b]);',
      ],
      [
        '名前つきタプルの要素',
        'export const save = (...args: [tx: RwTxContext<Role>, input: Input]) => Promise.all([a, b]);',
      ],
      [
        '省略できるタプルの要素',
        'export const save = (...args: [Input, RwTxContext<Role>?]) => Promise.all([a, b]);',
      ],
      [
        'タプルの残余要素',
        'export const save = (...args: [Input, ...RwTxContext<Role>[]]) => Promise.all([a, b]);',
      ],
      ['配列の要素', 'export const save = (...txs: RwTxContext<Role>[]) => Promise.all([a, b]);'],
      [
        'インライン import した tx',
        "export const save = (tx: import('@keel/runtime').RwTxContext<Role>) => Promise.all([a, b]);",
      ],
      [
        'インライン import した型の型引数の tx',
        "export const save = (input: import('./holder.ts').Holder<RwTxContext<Role>>) => Promise.all([a, b]);",
      ],
    ].map(([label, code]) => ({
      name: `引数の型をたどって tx を見つける: ${label}`,
      filename: INTERACTOR_FILE,
      code: `${TX_TYPE_IMPORT} ${code}`,
      errors: [parallelError],
    })),
    ...[
      [
        '関数型の別名',
        'type SaveFn = (tx: RwTxContext<Role>) => Saved; export const save: SaveFn = (tx) => Promise.all([a, b]);',
      ],
      [
        '呼び出しシグネチャを持つインターフェース',
        'interface SaveFn { (tx: RwTxContext<Role>): Saved } export const save: SaveFn = (tx) => Promise.all([a, b]);',
      ],
      [
        '呼び出しシグネチャを継承したインターフェース',
        'interface Base { (tx: RwTxContext<Role>): Saved } interface SaveFn extends Base {} export const save: SaveFn = (tx) => Promise.all([a, b]);',
      ],
      [
        '呼び出しシグネチャを持つオブジェクト型',
        'export const save: { (tx: RwTxContext<Role>): Saved } = (tx) => Promise.all([a, b]);',
      ],
      [
        '関数型のユニオンと交差',
        'type SaveFn = undefined | (Named & ((tx: RwTxContext<Role>) => Saved)); export const save: SaveFn = (tx) => Promise.all([a, b]);',
      ],
      [
        'satisfies の関数型',
        'export const save = ((tx) => Promise.all([a, b])) satisfies (tx: RwTxContext<Role>) => Saved;',
      ],
      [
        'as の関数型',
        'export const save = ((tx) => Promise.all([a, b])) as (tx: RwTxContext<Role>) => Saved;',
      ],
      [
        '山括弧の型アサーションの関数型',
        'export const save = <(tx: RwTxContext<Role>) => Saved>((tx) => Promise.all([a, b]));',
      ],
      [
        '呼び出しの引数に置いた satisfies の関数型',
        'type SaveFn = (tx: RwTxContext<Role>) => Saved; export const save = register(((tx) => Promise.all([a, b])) satisfies SaveFn);',
      ],
      [
        '条件分岐の内側の関数',
        'export const save: (tx: RwTxContext<Role>) => Saved = cond ? (tx) => Promise.all([a, b]) : (tx) => okAsync(tx);',
      ],
      [
        '論理分岐の内側の関数',
        'export const save: (tx: RwTxContext<Role>) => Saved = custom ?? ((tx) => Promise.all([a, b]));',
      ],
      [
        '条件分岐の外側に付けた satisfies',
        'export const save = (cond ? (tx) => Promise.all([a, b]) : other) satisfies (tx: RwTxContext<Role>) => Saved;',
      ],
    ].map(([label, code]) => ({
      name: `関数に付いた型から tx を見つける: ${label}`,
      filename: INTERACTOR_FILE,
      code: `${TX_TYPE_IMPORT} ${code}`,
      errors: [parallelError],
    })),
    ...newBypassCases({
      target: 'keel.createScopedReader',
      args: 'tx, clientsTable',
      prelude: "import * as keel from '@keel/runtime';",
      use: (call) => `export const list = async (tx) => { ${call}; return Promise.all([a, b]); };`,
      filename: REPOSITORY_FILE,
      covers: ['wrapper', 'branch', 'await', 'alias', 'cycle', 'member', 'container', 'invocation'],
      errors: [parallelError],
    }),
    ...newBypassCases({
      target: 'archive.createScopedArchiveReader',
      args: 'tx, clientsTable',
      prelude: "import * as archive from '@keel/runtime/archive';",
      use: (call) => `export const list = async (tx) => { ${call}; return Promise.all([a, b]); };`,
      filename: ARCHIVE_REPOSITORY_FILE,
      covers: ['wrapper', 'branch', 'await', 'alias', 'cycle', 'member', 'container', 'invocation'],
      errors: [parallelError],
    }),
    ...['ResultAsync.combine', 'ResultAsync.combineWithAllErrors', 'Promise.all'].map((method) => ({
      name: `アーカイブの口を呼ぶリポジトリのメソッドの中の並列クエリを検出する: ${method}`,
      filename: ARCHIVE_REPOSITORY_FILE,
      code: `import { createScopedArchiveReader } from '@keel/runtime/archive'; import { ResultAsync } from 'neverthrow'; export const clientArchiveRepository: ClientArchiveRepository = { list: (tx, q) => { const r = createScopedArchiveReader(tx, t); return ${method}([r.findPageWithDeleted(q), r.countWithDeleted(q)]); } };`,
      errors: [parallelError],
    })),
    ...newBypassCases({
      target: 'tx',
      prelude: "import { createScopedRepo } from '@keel/runtime';",
      use: (value) =>
        `export const bulkCreate = async (tx, items) => Promise.all(items.map(async (item) => createScopedRepo(${value}, clientsTable).insert(item)));`,
      filename: REPOSITORY_FILE,
      covers: ['wrapper', 'branch', 'await'],
      errors: [parallelError],
    }),
    ...[
      [
        '別ファイルの型だけを付けたリポジトリのメソッド',
        'export const clientRepository: ClientRepository = { list: (tx, q) => { const r = createScopedReader(tx, t); return ResultAsync.combine([r.findPage(q), r.count(q)]); } };',
      ],
      [
        '内側のコールバックで外側の tx を使うメソッド',
        'export const clientRepository: ClientRepository = { bulkCreate: (tx, items) => Promise.all(items.map((item) => createScopedRepo(tx, t).insert(item))) };',
      ],
      [
        '分割代入した外側の tx',
        'export const bulkCreate = ({ tx, items }) => Promise.all(items.map((item) => createScopedRepo(tx, t).insert(item)));',
      ],
      [
        '既定値つきの外側の tx',
        'export const bulkCreate = (items, tx = current) => Promise.all(items.map((item) => createScopedRepo(tx, t).insert(item)));',
      ],
      [
        '変数に代入し直した外側の tx',
        'export const bulkCreate = (tx, items) => { const active = tx; return Promise.all(items.map((item) => createScopedRepo(active, t).insert(item))); };',
      ],
      [
        '外側の引数のプロパティの tx',
        'export const bulkCreate = (input) => Promise.all(input.items.map((item) => createScopedRepo(input.tx, t).insert(item)));',
      ],
      [
        '.call で渡した外側の tx',
        'export const bulkCreate = (tx, items) => Promise.all(items.map((item) => createScopedRepo.call(undefined, tx, t).insert(item)));',
      ],
    ].map(([label, code]) => ({
      name: `型注釈のない tx を createScopedReader / createScopedRepo の呼び出しから見つける: ${label}`,
      filename: REPOSITORY_FILE,
      code: `import { createScopedReader, createScopedRepo } from '@keel/runtime'; import { ResultAsync } from 'neverthrow'; ${code}`,
      errors: [parallelError],
    })),
    ...newWrapperFormCases(
      'tx, table, q',
      (open) =>
        `const r = ${open}(tx, table); return ResultAsync.combine([r.findPage(q), r.count(q)]);`,
    ).map((snippet) => ({ ...snippet, errors: [parallelError] })),
    ...newCurriedWrapperFormCases(
      'tx, table, q',
      (open) =>
        `const r = ${open}(tx)(table); return ResultAsync.combine([r.findPage(q), r.count(q)]);`,
    ).map((snippet) => ({ ...snippet, errors: [parallelError] })),
    {
      name: 'アーカイブの口を包む関数を呼ぶリポジトリのメソッドの中の並列クエリを検出する',
      filename: ARCHIVE_REPOSITORY_FILE,
      code: "import { createScopedArchiveReader } from '@keel/runtime/archive'; import { ResultAsync } from 'neverthrow'; const open = (tx) => createScopedArchiveReader(tx, clientsTable); export const clientArchiveRepository: ClientArchiveRepository = { list: (tx, q) => { const r = open(tx); return ResultAsync.combine([r.findPageWithDeleted(q), r.countWithDeleted()]); } };",
      errors: [parallelError],
    },
    ...newBypassCases({
      target: 'lib.open',
      args: 'tx',
      prelude: `${SCOPED_IMPORTS} const lib = { open: (tx) => createScopedReader(tx, clientsTable) };`,
      use: (call) => `export const list = async (tx) => { ${call}; return Promise.all([a, b]); };`,
      filename: REPOSITORY_FILE,
      covers: ['wrapper', 'branch', 'await', 'alias', 'cycle', 'member', 'container', 'invocation'],
      except: ['boundAliasArguments'],
      errors: [parallelError],
    }),
    ...[
      [
        '2 段の包む関数',
        'const open = (tx) => createScopedReader(tx, t); const openClients = (tx) => open(tx); export const list = (tx, q) => { const r = openClients(tx); return Promise.all([r.findPage(q), r.count(q)]); };',
      ],
      [
        '後ろの行で定義した 3 段の包む関数',
        'export const list = (tx, q) => { const r = third(tx); return Promise.all([r.findPage(q), r.count(q)]); }; function third(tx) { return second(tx); } function second(tx) { return first(tx); } function first(tx) { return createScopedReader(tx, t); }',
      ],
      [
        '自分自身を呼ぶ包む関数',
        'const open = (tx, n) => (n > 0 ? open(tx, n - 1) : createScopedReader(tx, t)); export const list = (tx, q) => { const r = open(tx, 1); return Promise.all([r.findPage(q), r.count(q)]); };',
      ],
      [
        '互いに呼び合う包む関数',
        'function even(tx, n) { return n > 0 ? odd(tx, n - 1) : createScopedReader(tx, t); } function odd(tx, n) { return even(tx, n - 1); } export const list = (tx, q) => { const r = odd(tx, 1); return Promise.all([r.findPage(q), r.count(q)]); };',
      ],
      [
        '2 番目の引数で tx を受け取る包む関数',
        'const open = (table, tx) => createScopedReader(tx, table); export const list = (tx, q) => { const r = open(t, tx); return Promise.all([r.findPage(q), r.count(q)]); };',
      ],
      [
        '別名にした tx',
        'const open = (tx) => createScopedReader(tx, t); export const list = (tx, q) => { const active = tx; const r = open(active); return Promise.all([r.findPage(q), r.count(q)]); };',
      ],
      [
        '引数のプロパティの tx',
        'const open = (tx) => createScopedReader(tx, t); export const list = (input) => { const r = open(input.tx); return Promise.all([r.findPage(input.q), r.count(input.q)]); };',
      ],
      [
        '分割代入した tx',
        'const open = (tx) => createScopedReader(tx, t); export const list = ({ tx, q }) => { const r = open(tx); return Promise.all([r.findPage(q), r.count(q)]); };',
      ],
      [
        '既定値つきの tx',
        'const open = (tx = current) => createScopedReader(tx, t); export const list = (q, tx = current) => { const r = open(tx); return Promise.all([r.findPage(q), r.count(q)]); };',
      ],
      [
        '内側のコールバックで使う外側の tx',
        'const open = (tx) => createScopedRepo(tx, t); export const bulkCreate = (tx, items) => Promise.all(items.map((item) => open(tx).insert(item)));',
      ],
      [
        '内側のコールバックで口を呼ぶ関数を呼ぶ関数',
        'const insertAll = (tx, items) => items.map((item) => createScopedRepo(tx, t).insert(item)); export const bulkCreate = (tx, a, b) => Promise.all([...insertAll(tx, a), ...insertAll(tx, b)]);',
      ],
      [
        'bind で tx を先に渡した包む関数',
        'const open = (tx) => createScopedReader(tx, t); export const list = (tx, q) => { const bound = open.bind(undefined, tx); const r = bound(); return Promise.all([r.findPage(q), r.count(q)]); };',
      ],
      [
        '包む関数を呼ぶカリー化した関数',
        'const open = (tx) => createScopedReader(tx, t); export const list = (tx) => (q) => { const r = open(tx); return Promise.all([r.findPage(q), r.count(q)]); };',
      ],
      [
        'カリー化した包む関数',
        'const open = (tx) => (table) => createScopedReader(tx, table); export const list = (tx, q) => { const r = open(tx)(t); return ResultAsync.combine([r.findPage(q), r.count(q)]); };',
      ],
    ].map(([label, code]) => ({
      name: `口をファイル内の関数で包んでも、tx を渡す関数の中の並列クエリを検出する: ${label}`,
      filename: REPOSITORY_FILE,
      code: `${SCOPED_IMPORTS} ${code}`,
      errors: [parallelError],
    })),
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

describe('no-parallel-queries-in-transaction の案内文', () => {
  it('tx を受け取ってクエリを組み立てる 3 つの口を、すべて名前で挙げる', () => {
    const { docs, messages } = noParallelQueriesInTransactionRule.meta;

    expect(messages.parallelQueriesInTransaction).toContain(
      'createScopedReader / createScopedRepo / createScopedArchiveReader を呼ぶ関数',
    );
    expect(docs?.description).toContain(
      'call createScopedReader, createScopedRepo, or createScopedArchiveReader',
    );
  });
});
