import { describe, expect, it } from 'vitest';
import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { requireQueryKeyFactoryRule } from './require-query-key-factory.ts';

const ruleTester = newRuleTester();

const PAGE = '/repo/apps/web/src/features/clients/pages/clients-page.ts';
const ROUTE = '/repo/apps/web/src/routes/index.tsx';
const FEATURE_KEYS = '/repo/apps/web/src/features/clients/query-keys.ts';
const SHARED_KEYS = '/repo/apps/web/src/shared/query-keys.ts';

const IMPORT_KEYS = "import { clientQueryKeys } from '../query-keys.ts';";
const IMPORT_DEFINE = "import { defineQueryKeys, queryParams } from '@keel/ui';";

const OUTSIDE = [{ messageId: 'queryKeyOutsideFactory' }] as const;
const INVALID_FILE = [{ messageId: 'invalidQueryKeysFile' }] as const;

const PREDICATE = [{ messageId: 'predicateFilter' }] as const;

const QUERY_FILTER_METHODS = [
  'isFetching',
  'getQueriesData',
  'setQueriesData',
  'removeQueries',
  'resetQueries',
  'cancelQueries',
  'invalidateQueries',
  'refetchQueries',
] as const;

const POSITIONAL_KEY_METHODS = [
  'getQueryData',
  'setQueryData',
  'getQueryState',
  'getQueryDefaults',
  'setQueryDefaults',
] as const;

ruleTester.run('require-query-key-factory (キーの利用)', requireQueryKeyFactoryRule, {
  valid: [
    ...newBypassSnippets({
      target: 'qc.setQueryData',
      args: 'clientQueryKeys.detail.key(id), client',
      prelude: IMPORT_KEYS,
      use: (call) => `${call};`,
      filename: PAGE,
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
      except: ['cyclicCall'],
    }),
    ...newBypassSnippets({
      target: 'cache.set',
      args: "['clients'], client",
      use: (call) => `${call};`,
      filename: PAGE,
      covers: ['wrapper', 'alias', 'member', 'container', 'invocation', 'receiver'],
    }),
    {
      name: '機能全体・スコープの接頭辞と個別のキーを渡せる',
      filename: PAGE,
      code: `${IMPORT_KEYS} useQuery({ queryKey: clientQueryKeys.list.key(page, q), queryFn }); qc.invalidateQueries({ queryKey: clientQueryKeys.list.all }); qc.invalidateQueries({ queryKey: clientQueryKeys.all });`,
    },
    {
      name: '条件分岐の両側がファクトリのキーなら渡せる',
      filename: PAGE,
      code: `${IMPORT_KEYS} useQuery({ queryKey: open ? clientQueryKeys.detail.key(id) : clientQueryKeys.detail.all, queryFn });`,
    },
    {
      name: '入れ子の条件分岐と ?? / || でも、すべての枝がファクトリのキーなら渡せる',
      filename: PAGE,
      code: `${IMPORT_KEYS} useQuery({ queryKey: open ? (clientQueryKeys.list.all ?? clientQueryKeys.all) : (clientQueryKeys['detail'].key(id) || clientQueryKeys.detail['all']), queryFn });`,
    },
    {
      name: '別名 import と名前空間 import でも、起点が query-keys.ts なら渡せる',
      filename: PAGE,
      code: "import { clientQueryKeys as keys } from '../query-keys.ts'; import * as shared from '../../../shared/query-keys.ts'; useQuery({ queryKey: keys['list'].key(1) }); useQuery({ queryKey: shared.sessionQueryKeys.me.key() });",
    },
    {
      name: 'as const と satisfies はキーを変えないので渡せる',
      filename: PAGE,
      code: `${IMPORT_KEYS} useQuery({ queryKey: clientQueryKeys.list.all satisfies QueryKey }); useQuery({ queryKey: clientQueryKeys.list.all as const });`,
    },
    {
      name: 'routes から機能と shared の query-keys.ts を使える',
      filename: ROUTE,
      code: "import { clientQueryKeys } from '../features/clients/query-keys.ts'; import { sessionQueryKeys } from '../shared/session/query-keys.ts'; useQueries({ queries: [{ queryKey: clientQueryKeys.list.all }, { queryKey: sessionQueryKeys.me.key() }] });",
    },
    {
      name: 'queryKey を指定しない無効化や、分割代入で受け取る queryKey は対象外',
      filename: PAGE,
      code: 'qc.resetQueries(); qc.removeQueries({ type: "inactive" }); const queryFn = ({ queryKey }) => load(queryKey); const { queryKey: key } = query;',
    },
    {
      name: '静的に決まらない計算プロパティ名は対象外',
      filename: PAGE,
      code: "const values = { [name]: ['clients'] };",
    },
    ...[
      '/repo/apps/web/src/features/clients/clients.test.ts',
      '/repo/apps/web/src/features/clients/clients.type.ts',
      '/repo/packages/ui/src/query-client.ts',
      '/repo/my-apps/web/src/main.ts',
    ].map((filename) => ({
      name: `対象外のファイル ${filename}`,
      filename,
      code: "client.fetchQuery({ queryKey: ['clients'] }); client.setQueryData(['clients'], 1);",
    })),
  ],
  invalid: [
    ...newBypassCases({
      target: "['clients', page]",
      use: (x) => `useQuery({ queryKey: ${x}, queryFn });`,
      filename: PAGE,
      covers: ['wrapper', 'branch', 'await', 'alias', 'container'],
      errors: OUTSIDE,
    }),
    ...newBypassCases({
      target: 'clientQueryKeys.list.all',
      prelude: IMPORT_KEYS,
      use: (x) => `useQuery({ queryKey: ${x}, queryFn });`,
      filename: PAGE,
      covers: ['branch', 'await', 'alias', 'container', 'copy'],
      except: ['nullishSelf'],
      errors: OUTSIDE,
    }),
    ...newBypassCases({
      target: 'qc.setQueryData',
      args: "['clients', id], client",
      use: (call) => `${call};`,
      filename: PAGE,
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
      except: ['cyclicCall'],
      errors: OUTSIDE,
    }),
    ...POSITIONAL_KEY_METHODS.map((method) => ({
      name: `${method} の第 1 引数に配列を渡せない`,
      filename: PAGE,
      code: `queryClient.${method}(['clients']);`,
      errors: OUTSIDE,
    })),
    ...[
      ['as const 付きの配列', "['clients'] as const"],
      ['テンプレートリテラルを含む配列', '[`clients-${page}`]'],
      ['ファクトリのキーを展開した配列', "[...clientQueryKeys.all, 'list', page]"],
      ['ファクトリのキーに連結した配列', "clientQueryKeys.all.concat(['list'])"],
      ['個別のキーを切り詰めた配列', 'clientQueryKeys.list.key(1).slice(0, 1)'],
      ['スコープの関数そのもの', 'clientQueryKeys.list.key'],
      ['スコープのオブジェクトそのもの', 'clientQueryKeys.list'],
      ['ほかの関数で組み立てたキー', 'newClientKey(page)'],
      ['undefined（すべてのクエリに一致する）', 'undefined'],
    ].map(([label, key]) => ({
      name: `${label} は渡せない`,
      filename: PAGE,
      code: `${IMPORT_KEYS} qc.invalidateQueries({ queryKey: ${key} });`,
      errors: OUTSIDE,
    })),
    ...[
      ['&& の左辺が undefined になるキー', 'undefined && clientQueryKeys.list.all'],
      ['&& で個別のキーを出し分ける式', 'id && clientQueryKeys.detail.key(id)'],
      ['両辺がファクトリのキーの &&', 'clientQueryKeys.list.all && clientQueryKeys.detail.all'],
      ['&&= の結果', '(held &&= clientQueryKeys.list.all)'],
      ['??= の結果', '(held ??= clientQueryKeys.list.all)'],
      ['代入式の結果', '(held = clientQueryKeys.list.all)'],
      ['条件分岐の枝にある &&', 'open ? clientQueryKeys.all : id && clientQueryKeys.list.all'],
      ['?? の枝にある &&', '(id && clientQueryKeys.list.all) ?? clientQueryKeys.all'],
      ['|| の右側の配列', "clientQueryKeys.list.all || ['clients']"],
      ['変数で選んだスコープの接頭辞', 'clientQueryKeys[scope].all'],
      ['変数で選んだスコープの個別のキー', 'clientQueryKeys[scope].key(id)'],
      ['変数で選んだメンバー', 'clientQueryKeys.list[member]'],
      ['変数で選んだメンバーの呼び出し', 'clientQueryKeys.list[member](id)'],
      ['名前空間から変数で選んだファクトリ', 'shared[name].all'],
      ['名前空間から変数で選んだファクトリとスコープ', 'shared[name][scope].key(id)'],
      ['機能全体の接頭辞の all', 'clientQueryKeys.all.all'],
      ['機能全体の接頭辞の key', 'clientQueryKeys.all.key(id)'],
      ['機能全体の接頭辞のほかのメンバー', 'clientQueryKeys.all.detail(id)'],
    ].map(([label, key]) => ({
      name: `${label} は渡せない: ${key}`,
      filename: PAGE,
      code: `${IMPORT_KEYS} import * as shared from '../../../shared/query-keys.ts'; let held; qc.invalidateQueries({ queryKey: ${key} });`,
      errors: OUTSIDE,
    })),
    {
      name: '&& と変数で選んだスコープは、setQueryData の第 1 引数にも渡せない',
      filename: PAGE,
      code: `${IMPORT_KEYS} qc.setQueryData(id && clientQueryKeys.detail.key(id), client); qc.getQueryData(clientQueryKeys[scope].all);`,
      errors: [...OUTSIDE, ...OUTSIDE],
    },
    ...[
      ["'queryKey'", ''],
      ["['queryKey']", ''],
      ['[`queryKey`]', ''],
      ['[KEY]', "const KEY = 'queryKey';"],
    ].map(([property, setup]) => ({
      name: `プロパティ名を ${property} と書いても配列は渡せない`,
      filename: PAGE,
      code: `${setup} useQuery({ ${property}: ['clients'], queryFn });`,
      errors: OUTSIDE,
    })),
    {
      name: '省略記法・getter・メソッドで queryKey を渡せない',
      filename: PAGE,
      code: "const load = (queryKey) => useQuery({ queryKey }); useQuery({ get queryKey() { return ['a']; } }); useQuery({ queryKey() {} });",
      errors: [...OUTSIDE, ...OUTSIDE, ...OUTSIDE],
    },
    {
      name: 'オブジェクトのスプレッドや Object.assign、代入で queryKey を持ち込めない',
      filename: PAGE,
      code: "const base = { queryKey: ['clients'] }; useQuery({ ...base, queryFn }); useQuery(Object.assign({}, { queryKey: ['a'] })); options.queryKey = ['b']; options['queryKey'] = ['c'];",
      errors: [...OUTSIDE, ...OUTSIDE, ...OUTSIDE, ...OUTSIDE],
    },
    {
      name: 'useQueries の要素や queryOptions、useIsFetching の配列も報告する',
      filename: PAGE,
      code: "useQueries({ queries: ids.map((id) => ({ queryKey: ['clients', id], queryFn })) }); queryOptions({ queryKey: ['a'] }); useIsFetching({ queryKey: ['b'] });",
      errors: [...OUTSIDE, ...OUTSIDE, ...OUTSIDE],
    },
    {
      name: '別の関数の戻り値で再代入された setQueryData は、再代入の中の呼び出しも報告する',
      filename: PAGE,
      code: "let set = qc.setQueryData; set = set(input); set(['clients'], client);",
      errors: [...OUTSIDE, ...OUTSIDE],
    },
    {
      name: '展開した引数では、キーの出どころを確かめられない',
      filename: PAGE,
      code: 'qc.setQueryData(...args);',
      errors: OUTSIDE,
    },
    ...[
      "import { clientQueryKeys } from '../index.ts';",
      "import { clientQueryKeys } from '../components/query-keys.ts';",
      "import { clientQueryKeys } from '../client-query-keys.ts';",
      "import { clientQueryKeys } from '../../../../../api/src/features/clients/query-keys.ts';",
      "import { clientQueryKeys } from '@poc/shared/query-keys.ts';",
      "import clientQueryKeys from '../query-keys.ts';",
      "import { defineQueryKeys } from '@keel/ui'; const clientQueryKeys = defineQueryKeys('clients', { list: () => [] });",
      "const { clientQueryKeys } = await import('../query-keys.ts');",
      `${IMPORT_KEYS} const run = (clientQueryKeys) => qc.invalidateQueries({ queryKey: clientQueryKeys.all }); const held = clientQueryKeys.all; const`,
    ].map((setup) => ({
      name: `query-keys.ts からの静的な import でなければ使えない: ${setup}`,
      filename: PAGE,
      code: setup.endsWith('const')
        ? `${setup} unused = 1;`
        : `${setup} qc.invalidateQueries({ queryKey: clientQueryKeys.list.all });`,
      errors: OUTSIDE,
    })),
    {
      name: 'JSX のあるファイルで React から得た値を通しても見逃さない',
      filename: '/repo/apps/web/src/features/invoices/InvoicePage.tsx',
      code: "import React from 'react'; const queryClient = React.useContext(QueryClientContext); queryClient.setQueryData(['invoices'], next); export const View = () => <i />;",
      errors: [{ messageId: 'queryKeyOutsideFactory' }],
    },
  ],
});

ruleTester.run('require-query-key-factory (query-keys.ts の中身)', requireQueryKeyFactoryRule, {
  valid: [
    {
      name: 'defineQueryKeys の呼び出しと型の import・export だけを書ける',
      filename: FEATURE_KEYS,
      code: `${IMPORT_DEFINE} import type { ClientId } from './clients.type.ts'; import { type Page } from './page.type.ts'; export const clientQueryKeys = defineQueryKeys('clients', { list: queryParams<[page: Page]>(), detail: queryParams<[id: ClientId]>() }); export type ClientQueryKeys = typeof clientQueryKeys; export type { ClientId }; export { type Page }; export interface Held { readonly keys: ClientQueryKeys }`,
    },
    {
      name: '別名 import した関数で、複数の機能を定義できる',
      filename: SHARED_KEYS,
      code: "import { defineQueryKeys as define, queryParams as params } from '@keel/ui'; export const sessionQueryKeys = define('session', { me: params<[]>() }), masterQueryKeys = define(`master`, { 'tax-rates': params<[on: string]>() });",
    },
    {
      name: '許可された置き場所にない同名のファイルは、定義の検査の対象外',
      filename: '/repo/apps/api/src/features/clients/query-keys.ts',
      code: "export const clientQueryKeys = { all: ['clients'] };",
    },
  ],
  invalid: [
    ...newBypassCases({
      target: 'defineQueryKeys',
      args: "'clients', { list: queryParams<[]>() }",
      prelude: IMPORT_DEFINE,
      use: (call) => `export const clientQueryKeys = ${call};`,
      filename: FEATURE_KEYS,
      covers: ['branch', 'await', 'invocation'],
      except: ['assignmentResult', 'boundAliasArguments'],
      errors: INVALID_FILE,
    }),
    ...newBypassCases({
      target: 'queryParams<[page: number]>()',
      prelude: IMPORT_DEFINE,
      use: (x) => `export const clientQueryKeys = defineQueryKeys('clients', { list: ${x} });`,
      filename: FEATURE_KEYS,
      covers: ['wrapper', 'branch', 'await'],
      except: ['satisfiesExpression', 'assignmentResult'],
      errors: INVALID_FILE,
    }),
    ...[
      'list: (page: number, q: string) => [page]',
      'list: () => []',
      'list() { return []; }',
      'get list() { return queryParams<[]>(); }',
      'list: queryParams()',
      'list: queryParams',
      'list: queryParams<[]>(1)',
      'list: queryParams<[]>?.()',
      'list: queryParams.call(undefined)',
      'list: ui.queryParams<[]>()',
      'list: newParams<[]>()',
      "list: { kind: 'QueryParams' }",
      "['list']: queryParams<[]>()",
      '[scope]: queryParams<[]>()',
      'queryParams',
      '...{ list: queryParams<[]>() }',
      'me: queryParams<[]>(), list: (page: number) => [page]',
    ].map((scopes) => ({
      name: `スコープの定義に書けない: ${scopes}`,
      filename: FEATURE_KEYS,
      code: `${IMPORT_DEFINE} export const clientQueryKeys = defineQueryKeys('clients', { ${scopes} });`,
      errors: INVALID_FILE,
    })),
    ...[
      "{ all: ['clients'] }",
      "['clients'] as const",
      'defineQueryKeys(FEATURE, { list: queryParams<[]>() })',
      'defineQueryKeys(`clients-${suffix}`, { list: queryParams<[]>() })',
      "defineQueryKeys('', { list: queryParams<[]>() })",
      'defineQueryKeys(...args)',
      'defineQueryKeys()',
      "defineQueryKeys('clients')",
      "defineQueryKeys('clients', scopes)",
      "defineQueryKeys('clients', { list: queryParams<[]>() }, extra)",
      "Object.assign(defineQueryKeys('clients', { list: queryParams<[]>() }), { extra: ['x'] })",
      "{ ...defineQueryKeys('clients', { list: queryParams<[]>() }) }",
      "defineQueryKeys('clients', { list: queryParams<[]>() }) as never",
    ].map((init) => ({
      name: `export const の値に書けない: ${init}`,
      filename: FEATURE_KEYS,
      code: `${IMPORT_DEFINE} export const clientQueryKeys = ${init};`,
      errors: INVALID_FILE,
    })),
    ...[
      "export let clientQueryKeys = defineQueryKeys('clients', { list: queryParams<[]>() });",
      "export const { list } = defineQueryKeys('clients', { list: queryParams<[]>() });",
      "const clientQueryKeys = defineQueryKeys('clients', { list: queryParams<[]>() });",
      "export default defineQueryKeys('clients', { list: queryParams<[]>() });",
      'export const newClientKey = (id) => [id];',
      'export function newClientKey(id) { return [id]; }',
      'export declare const clientQueryKeys: object;',
      "export { otherQueryKeys } from '../other/query-keys.ts';",
      "export * from '../other/query-keys.ts';",
      "import { FEATURE } from './constants.ts';",
      "import { Button } from '@keel/ui';",
      "import * as ui from '@keel/ui';",
      "import './setup.ts';",
      'register();',
    ].map((statement) => ({
      name: `書けない文: ${statement}`,
      filename: FEATURE_KEYS,
      code: `${IMPORT_DEFINE} ${statement}`,
      errors: INVALID_FILE,
    })),
    ...[
      "import { defineQueryKeys, queryParams } from './define-query-keys.ts';",
      "import { defineQueryKeys, queryParams } from '@poc/shared';",
      "import { queryParams } from '@keel/ui'; import { defineQueryKeys } from '@poc/shared';",
      "import { defineQueryKeys } from '@keel/ui'; import { queryParams } from '@poc/shared';",
      "import { defineQueryKeys } from '@keel/ui'; import { Button as queryParams } from '@keel/ui';",
      "import { defineQueryKeys } from '@keel/ui'; const queryParams = () => ({});",
    ].map((importStatement) => ({
      name: `@keel/ui から直接 import しない関数は使えない: ${importStatement}`,
      filename: SHARED_KEYS,
      code: `${importStatement} export const sessionQueryKeys = defineQueryKeys('session', { me: queryParams<[]>() });`,
      errors: [...INVALID_FILE, ...INVALID_FILE],
    })),
    {
      name: 'import のない関数は使えない',
      filename: SHARED_KEYS,
      code: "export const sessionQueryKeys = defineQueryKeys('session', { me: queryParams<[]>() });",
      errors: INVALID_FILE,
    },
  ],
});

ruleTester.run(
  'require-query-key-factory (機能名とディレクトリ名の一致)',
  requireQueryKeyFactoryRule,
  {
    valid: [
      {
        name: '機能名がディレクトリ名と一致していれば許可される',
        filename: '/repo/apps/web/src/features/billing-plans/query-keys.ts',
        code: `${IMPORT_DEFINE} export const planQueryKeys = defineQueryKeys('billing-plans', { list: queryParams<[]>() });`,
      },
      {
        name: 'Windows パス区切りでもディレクトリ名と比べる',
        filename: 'C:\\repo\\apps\\web\\src\\features\\clients\\query-keys.ts',
        code: `${IMPORT_DEFINE} export const clientQueryKeys = defineQueryKeys('clients', { list: queryParams<[]>() });`,
      },
      {
        name: 'shared の下は機能の置き場所ではないので、名前を自由に決められる',
        filename: '/repo/apps/web/src/shared/features/clients/query-keys.ts',
        code: `${IMPORT_DEFINE} export const sessionQueryKeys = defineQueryKeys('session', { me: queryParams<[]>() });`,
      },
    ],
    invalid: [
      ...[
        ["'client'", 'client'],
        ["'Clients'", 'Clients'],
        ["'invoices'", 'invoices'],
        ['`invoices`', 'invoices'],
      ].map(([argument, feature]) => ({
        name: `features/clients で ${argument} は使えない`,
        filename: FEATURE_KEYS,
        code: `${IMPORT_DEFINE} export const clientQueryKeys = defineQueryKeys(${argument}, { list: queryParams<[]>() });`,
        errors: [
          {
            messageId: 'featureNameMismatch' as const,
            data: { directory: 'clients', feature },
          },
        ],
      })),
      {
        name: '別名 import や satisfies、2 つ目の宣言でも、一致しない定義だけを報告する',
        filename: FEATURE_KEYS,
        code: "import { defineQueryKeys as define, queryParams } from '@keel/ui'; export const clientQueryKeys = define('clients', { list: queryParams<[]>() }), invoiceQueryKeys = define('invoices', { list: queryParams<[]>() }) satisfies object;",
        errors: [
          {
            messageId: 'featureNameMismatch',
            data: { directory: 'clients', feature: 'invoices' },
          },
        ],
      },
    ],
  },
);

ruleTester.run('require-query-key-factory (predicate の禁止)', requireQueryKeyFactoryRule, {
  valid: [
    ...newBypassSnippets({
      target: '{ queryKey: clientQueryKeys.list.all, exact: true }',
      prelude: IMPORT_KEYS,
      use: (x) => `void qc.invalidateQueries(${x});`,
      filename: PAGE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container', 'copy'],
    }),
    {
      name: 'QueryClient のフィルタではない predicate は対象外',
      filename: PAGE,
      code: 'const rule = { predicate: (value) => value > 0 }; rows.filterBy({ predicate: isOpen }); select(rule);',
    },
    {
      name: '静的に決まらない計算プロパティ名と、第 2 引数の predicate は対象外',
      filename: PAGE,
      code: 'qc.resetQueries({ [name]: isOpen }); qc.refetchQueries({ type: "active" }, { predicate: isOpen });',
    },
    ...[
      "qc.refetchQueries(...[{ type: 'active' }, { predicate: isOpen }]);",
      "const args = [{ type: 'active' }, { predicate: isOpen }]; qc.refetchQueries(...args);",
      "qc.refetchQueries(...[...[{ type: 'active' }, { predicate: isOpen }]]);",
      'qc.refetchQueries(...[, { predicate: isOpen }]);',
      'qc.refetchQueries({ queryKey: clientQueryKeys.all }, ...[{ predicate: isOpen }]);',
      'qc.refetchQueries(...[]); qc.refetchQueries(...args); qc.refetchQueries(...{ predicate: isOpen });',
      'const pages = [{ predicate: isOpen }]; qc.refetchQueries(...pages.items);',
      'rows.filterBy(...[{ predicate: isOpen }]);',
    ].map((statements) => ({
      name: `展開した引数でも、第 1 引数のフィルタに predicate がなければ対象外: ${statements}`,
      filename: PAGE,
      code: `${IMPORT_KEYS} ${statements}`,
    })),
    {
      name: '自分自身や互いを展開して再代入する引数の配列でも停止する',
      filename: PAGE,
      code: `let a = [{ type: 'active' }]; let b = [...a]; ${Array.from({ length: 12 }, () => 'a = [...a, ...b, ...a]; b = [...b, ...a, ...b];').join(' ')} qc.refetchQueries(...a);`,
    },
    ...[
      "{ ['__proto__']: { predicate: isClientQuery } }",
      '{ __proto__ }',
      '{ __proto__() { return { predicate: isClientQuery }; } }',
      '{ get __proto__() { return { predicate: isClientQuery }; } }',
      "{ __proto__: { type: 'active' } }",
      '{ __proto__: null }',
      '{ meta: { predicate: isClientQuery } }',
    ].map((filters) => ({
      name: `プロトタイプに predicate を設定しない書き方は対象外: ${filters}`,
      filename: PAGE,
      code: `const __proto__ = { predicate: isClientQuery }; qc.invalidateQueries(${filters});`,
    })),
    {
      name: '自分自身をプロトタイプに設定して再代入するフィルタでも停止する',
      filename: PAGE,
      code: 'let filters = { type: "active" }; filters = { __proto__: filters, stale: true }; qc.refetchQueries(filters);',
    },
    {
      name: '自分自身を展開して再代入するフィルタでも停止する',
      filename: PAGE,
      code: 'let filters = { type: "active" }; filters = { ...filters, stale: true }; qc.refetchQueries(filters);',
    },
    {
      name: 'テストファイルは対象外',
      filename: '/repo/apps/web/src/features/clients/clients.test.ts',
      code: 'qc.invalidateQueries({ predicate: isClientQuery });',
    },
  ],
  invalid: [
    ...newBypassCases({
      target: 'qc.invalidateQueries',
      args: '{ predicate: isClientQuery }',
      use: (call) => `void ${call};`,
      filename: PAGE,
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
      errors: PREDICATE,
    }),
    ...newBypassCases({
      target: '{ predicate: isClientQuery }',
      use: (x) => `void qc.invalidateQueries(${x});`,
      filename: PAGE,
      covers: ['wrapper', 'branch', 'await', 'alias', 'cycle', 'container'],
      errors: PREDICATE,
    }),
    ...QUERY_FILTER_METHODS.map((method) => ({
      name: `${method} に predicate を渡せない`,
      filename: PAGE,
      code: `queryClient.${method}({ predicate: isClientQuery });`,
      errors: PREDICATE,
    })),
    ...[
      'predicate',
      'predicate(query) { return query.queryKey[0] === "clients"; }',
      "'predicate': isClientQuery",
      "['predicate']: isClientQuery",
      '[`predicate`]: isClientQuery',
      '[KEY]: isClientQuery',
      '...{ predicate: isClientQuery }',
      '...base',
      '...{ ...base }',
      'queryKey: clientQueryKeys.list.all, predicate: isClientQuery',
    ].map((filters) => ({
      name: `フィルタに書けない: ${filters}`,
      filename: PAGE,
      code: `${IMPORT_KEYS} const KEY = 'predicate'; const base = { predicate: isClientQuery }; qc.removeQueries({ ${filters} });`,
      errors: PREDICATE,
    })),
    ...QUERY_FILTER_METHODS.map((method) => ({
      name: `${method} に predicate を展開した引数で渡せない`,
      filename: PAGE,
      code: `queryClient.${method}(...[{ predicate: isClientQuery }]);`,
      errors: PREDICATE,
    })),
    ...[
      'const args = [{ predicate: isClientQuery }]; qc.invalidateQueries(...args);',
      'const args = [{ predicate: isClientQuery }] as const; qc.invalidateQueries(...args);',
      'const filters = { predicate: isClientQuery }; qc.invalidateQueries(...[filters, options]);',
      'qc.invalidateQueries(...(enabled ? [{ predicate: isClientQuery }] : []));',
      'let args = []; args = [{ predicate: isClientQuery }]; qc.invalidateQueries(...args);',
      'const base = [{ predicate: isClientQuery }]; qc.invalidateQueries(...[...base]);',
      'qc.invalidateQueries(...[...[], { predicate: isClientQuery }]);',
      'qc.invalidateQueries(...[{ ...{ predicate: isClientQuery } }]);',
      'let args = [{ predicate: isClientQuery }]; args = [...args]; qc.invalidateQueries(...args);',
      'const invalidate = qc.invalidateQueries; invalidate(...[{ predicate: isClientQuery }]);',
    ].map((code) => ({
      name: `引数の展開で predicate を渡せない: ${code}`,
      filename: PAGE,
      code,
      errors: PREDICATE,
    })),
    ...[
      '{ __proto__: { predicate: isClientQuery } }',
      "{ '__proto__': { predicate: isClientQuery } }",
      "{ type: 'active' as const, __proto__: { predicate: isClientQuery } }",
      '{ __proto__: proto }',
      '{ __proto__: enabled ? proto : null }',
      '{ __proto__: { __proto__: proto } }',
      '{ __proto__: { ...proto } }',
      '...[{ __proto__: proto }]',
    ].map((filters) => ({
      name: `プロトタイプで predicate を渡せない: ${filters}`,
      filename: PAGE,
      code: `const proto = { predicate: isClientQuery }; qc.invalidateQueries(${filters});`,
      errors: PREDICATE,
    })),
    {
      name: 'JSX のあるファイルで React から得た値を通しても見逃さない',
      filename: '/repo/apps/web/src/features/invoices/InvoicePage.tsx',
      code: "import React from 'react'; const queryClient = React.useContext(QueryClientContext); queryClient.invalidateQueries({ predicate: isInvoiceQuery }); export const View = () => <i />;",
      errors: [{ messageId: 'predicateFilter' }],
    },
  ],
});

describe('require-query-key-factory のメッセージ', () => {
  it('代わりに書く形を案内する', () => {
    const { messages } = requireQueryKeyFactoryRule.meta;

    expect(messages.queryKeyOutsideFactory).toContain('clientQueryKeys.list.key(page, q)');
    expect(messages.queryKeyOutsideFactory).toContain('query-keys.ts');
    expect(messages.predicateFilter).toContain('{ queryKey: clientQueryKeys.list.all }');
    expect(messages.featureNameMismatch).toContain('shared/query-keys.ts');
    expect(messages.invalidQueryKeysFile).toContain(
      "export const clientQueryKeys = defineQueryKeys('clients', { list: queryParams<[page: number]>() })",
    );
  });
});
