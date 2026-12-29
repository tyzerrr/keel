import { newBypassCases } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { staticWebApiCallRule } from './static-web-api-call.ts';

const ruleTester = newRuleTester();

const FILE = '/repo/apps/web/src/features/clients/api.ts';
const VIEW = '/repo/apps/web/src/features/clients/components/ClientsList.tsx';
const IMPORTS = "import { apiGet, apiMutation } from '@keel/ui';";
const GET_ARGS = "{ path: '/api/clients', schema }";

const indirect = (name: string) => ({ messageId: 'indirectReference', data: { name } }) as const;
const request = (name: string) => ({ messageId: 'invalidRequest', data: { name } }) as const;
const dynamicKey = (name: string) => ({ messageId: 'dynamicRequestKey', data: { name } }) as const;
const property = (name: string, key: string) =>
  ({ messageId: 'invalidProperty', data: { name, key } }) as const;
const NAMESPACE_UI = { messageId: 'namespaceUi' } as const;

const listClients = (args: string) =>
  `${IMPORTS} export const listClients = ({ q, id }: Query): ResultAsync<Clients, ApiError> => apiGet(${args});`;
const saveClient = (args: string) =>
  `${IMPORTS} export const saveClient = ({ id, name }: Client): ApiMutationRequest<Client> => apiMutation(${args});`;

ruleTester.run('static-web-api-call', staticWebApiCallRule, {
  valid: [
    {
      name: '文字列リテラルの path と method を直接渡す',
      filename: FILE,
      code: `${IMPORTS} export const listClients = ({ q }: Query): ResultAsync<Clients, ApiError> => apiGet({ path: '/api/clients', query: { q: q.length > 0 ? q : undefined, ...rest }, schema }); export const updateClient = ({ id, name }: Client): ApiMutationRequest<Client> => apiMutation({ 'method': 'PUT', "path": '/api/clients/{id}', params: { id }, body: { name }, schema });`,
    },
    {
      name: '型引数と、型の位置の参照',
      filename: FILE,
      code: `${IMPORTS} type Get = typeof apiGet; export const listClients = () => apiGet<'/api/clients', Schema>(${GET_ARGS});`,
    },
    {
      name: '@keel/ui のほかの部品・型の import と再エクスポート',
      filename: VIEW,
      code: "import { Button as KeelButton, type apiGet as Get } from '@keel/ui'; import type * as Ui from '@keel/ui'; export { Button } from '@keel/ui'; export type { apiGet } from '@keel/ui'; export { type apiMutation } from '@keel/ui'; export const Save = KeelButton;",
    },
    {
      name: 'API 関数の名前つき import と、型だけの名前空間 import',
      filename: VIEW,
      code: "import { listClients as list } from '../api.ts'; import type * as Api from '../api.ts'; import * as model from '../model.ts'; export const options = { queryFn: () => list(), model };",
    },
    {
      name: '@keel/ui 以外から import した同名の関数とローカル変数は対象外',
      filename: FILE,
      code: "import { apiGet } from './local.ts'; const send = apiGet; export const a = () => send(url); export const b = (apiMutation: Send) => apiMutation(url);",
    },
    {
      name: 'テストは対象外',
      filename: '/repo/apps/web/src/features/clients/api.test.ts',
      code: "import * as ui from '@keel/ui'; import * as api from './api.ts'; ui.apiGet(request); api.listClients();",
    },
    {
      name: 'web の src の外は対象外',
      filename: '/repo/packages/ui/src/api-request.ts',
      code: `${IMPORTS} export const send = apiGet; apiGet(request);`,
    },
  ],
  invalid: [
    ...['apiGet', 'apiMutation'].flatMap((name) =>
      newBypassCases({
        target: name,
        prelude: IMPORTS,
        use: (x) => `export const load = async () => ${x};`,
        args: "{ method: 'POST', path: '/api/clients', schema }",
        filename: FILE,
        covers: ['wrapper', 'branch', 'await', 'alias', 'cycle', 'container', 'invocation', 'copy'],
        except: ['nullishSelf'],
        errors: [indirect(name)],
      }),
    ),
    {
      name: '値として渡す・返す・オブジェクトに入れる・export する',
      filename: FILE,
      code: `${IMPORTS} export const a = newClient(apiGet); export const b = () => apiMutation; export const c = { apiGet }; export { apiGet }; export default apiMutation;`,
      errors: [
        indirect('apiGet'),
        indirect('apiMutation'),
        indirect('apiGet'),
        indirect('apiGet'),
        indirect('apiMutation'),
      ],
    },
    {
      name: '別名の import は、正しい引数で呼んでいても検出する',
      filename: FILE,
      code: `import { apiGet as get, 'apiMutation' as send } from '@keel/ui'; export const listClients = () => get(${GET_ARGS});`,
      errors: [indirect('apiGet'), indirect('apiMutation')],
    },
    {
      name: '@keel/ui の名前空間 import・default import・動的 import・export *',
      filename: VIEW,
      code: "import * as ui from '@keel/ui'; import Ui from '@keel/ui'; const load = () => import('@keel/ui'); const NAME = '@keel/ui'; const again = () => import(NAME); export * from '@keel/ui'; export * as kit from '@keel/ui';",
      errors: [NAMESPACE_UI, NAMESPACE_UI, NAMESPACE_UI, NAMESPACE_UI, NAMESPACE_UI, NAMESPACE_UI],
    },
    {
      name: '@keel/ui からの直接の再エクスポート',
      filename: VIEW,
      code: "export { apiGet, apiMutation as send, Button } from '@keel/ui';",
      errors: [indirect('apiGet'), indirect('apiMutation')],
    },
    ...[
      '',
      'request',
      '...args',
      `${GET_ARGS}, extra`,
      `${GET_ARGS} as const`,
      `${GET_ARGS} satisfies Request`,
      `q ? ${GET_ARGS} : other`,
      'newRequest()',
    ].map((args) => ({
      name: `引数がその場のオブジェクトリテラル 1 つではない: apiGet(${args})`,
      filename: FILE,
      code: listClients(args),
      errors: [request('apiGet')],
    })),
    ...[
      `{ ...base, path: '/api/clients', schema }`,
      `{ path: '/api/clients', schema, ...base }`,
      `{ ['path']: '/api/clients', schema }`,
      `{ path: '/api/clients', [key]: '/api/other', schema }`,
    ].map((args) => ({
      name: `スプレッドと算出キー: apiGet(${args})`,
      filename: FILE,
      code: listClients(args),
      errors: [dynamicKey('apiGet')],
    })),
    ...[
      '{ schema }',
      '{ path, schema }',
      '{ path: PATH, schema }',
      '{ path: `/api/clients`, schema }',
      '{ path: `/api/clients/${id}`, schema }',
      "{ path: '/api/' + id, schema }",
      "{ path: q ? '/api/clients' : '/api/home', schema }",
      "{ path: '/api/clients' as const, schema }",
      "{ path() { return '/api/clients'; }, schema }",
      "{ get path() { return '/api/clients'; }, schema }",
      '{ path: 1, schema }',
      "{ path: '/api/clients', path: '/api/home', schema }",
    ].map((args) => ({
      name: `path が文字列リテラルではない: apiGet(${args})`,
      filename: FILE,
      code: listClients(args),
      errors: [property('apiGet', 'path')],
    })),
    ...[
      "{ path: '/api/clients', schema }",
      "{ method, path: '/api/clients', schema }",
      "{ method: id ? 'PUT' : 'POST', path: '/api/clients', schema }",
      "{ method: `POST`, path: '/api/clients', schema }",
      "{ method: 'POST' as const, path: '/api/clients', schema }",
    ].map((args) => ({
      name: `method が文字列リテラルではない: apiMutation(${args})`,
      filename: FILE,
      code: saveClient(args),
      errors: [property('apiMutation', 'method')],
    })),
    {
      name: 'path と method の両方が読めないときは両方を検出する',
      filename: FILE,
      code: saveClient('{ path, method, schema }'),
      errors: [property('apiMutation', 'path'), property('apiMutation', 'method')],
    },
    ...["'../api.ts'", "'../../home/api'", "'@/features/clients/api'"].map((source) => ({
      name: `API モジュールの名前空間 import: ${source}`,
      filename: VIEW,
      code: `import * as api from ${source}; export const options = { queryFn: () => api.listClients() };`,
      errors: [{ messageId: 'namespaceApi', data: { source: source.slice(1, -1) } } as const],
    })),
  ],
});
