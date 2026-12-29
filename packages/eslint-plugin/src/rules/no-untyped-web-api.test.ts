import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { noUntypedWebApiRule } from './no-untyped-web-api.ts';

const ruleTester = newRuleTester();

const API = '/repo/apps/web/src/features/clients/api.ts';
const IMPORTS =
  "import type { ApiError } from '@keel/ui';\nimport { ResultAsync } from 'neverthrow';\nimport { apiClient } from '../../shared/api-client';\n";
const untyped = (name: string) => ({ messageId: 'noUntypedWebApi', data: { name } }) as const;

ruleTester.run('no-untyped-web-api', noUntypedWebApiRule, {
  valid: [
    ...newBypassSnippets({
      target: 'impl',
      prelude: `${IMPORTS}const impl = (): ResultAsync<Client, ApiError> => apiClient.get();`,
      use: (x) => `export const fetchClients = ${x}; export default ${x};`,
      filename: API,
      covers: ['wrapper', 'alias'],
      except: [
        'sequence',
        'instantiation',
        'nestedWrappers',
        'wrappedAlias',
        'branchedAlias',
        'reassignedAlias',
      ],
    }),
    {
      name: 'アロー関数に ResultAsync<T, ApiError> の戻り値型を付けたエクスポートは通す',
      filename: API,
      code: `${IMPORTS}export const fetchClients = (): ResultAsync<readonly Client[], ApiError> => apiClient.get('/api/clients');`,
    },
    {
      name: '更新の記述を返す関数は ApiMutationRequest<T> か ApiMutationRequest<T, メソッド> で通す',
      filename: API,
      code: "import { apiMutation, type ApiMutationRequest } from '@keel/ui';\nexport const createClient = (input: Input): ApiMutationRequest<Client> => apiMutation({ method: 'POST', path: '/api/clients', body: input, schema: ClientSchema });\nexport const deleteClient = (id: ClientId): ApiMutationRequest<Client, 'DELETE'> => apiMutation({ method: 'DELETE', path: '/api/clients/{id}', params: { id }, schema: ClientSchema });",
    },
    {
      name: 'function 宣言・関数式・複数宣言子でも通す',
      filename: API,
      code: `${IMPORTS}export function fetchClient(id: ClientId): ResultAsync<Client, ApiError> { return apiClient.get(id); }\nexport const a = function (): ResultAsync<void, ApiError> { return apiClient.post(); }, b = (): ResultAsync<Client | null, ApiError> => apiClient.get();`,
    },
    {
      name: '変数側の関数型注釈で ResultAsync<T, ApiError> を宣言しても通す',
      filename: API,
      code: `${IMPORTS}export const fetchClients: (signal: AbortSignal) => ResultAsync<readonly Client[], ApiError> = (signal) => apiClient.get('/api/clients', signal);\nconst impl = () => apiClient.get();\nexport const fetchAll: () => ResultAsync<Client, ApiError> = impl;`,
    },
    {
      name: 'export { impl as fetchClients } はローカル束縛を解決して通す',
      filename: API,
      code: `${IMPORTS}const impl = (): ResultAsync<Client, ApiError> => apiClient.get();\nfunction remove(id: ClientId): ResultAsync<void, ApiError> { return apiClient.delete(id); }\nconst alias = impl;\nexport { impl as fetchClients, remove, alias };`,
    },
    {
      name: '別名 import の ResultAsync / ApiError を解決する',
      filename: API,
      code: "import { type ApiError as UiError } from '@keel/ui';\nimport type { ResultAsync as RA } from 'neverthrow';\nexport const fetchClients = (): RA<Client, UiError> => apiClient.get();",
    },
    {
      name: '名前空間 import の nt.ResultAsync / ui.ApiError を解決する',
      filename: API,
      code: "import type * as ui from '@keel/ui';\nimport * as nt from 'neverthrow';\nexport const fetchClients = (): nt.ResultAsync<Client, ui.ApiError> => apiClient.get();",
    },
    {
      name: 'satisfies / as / export default で包んだ注釈付き関数も通す',
      filename: API,
      code: `${IMPORTS}export const a = ((): ResultAsync<Client, ApiError> => apiClient.get()) satisfies Fn;\nexport const b = ((): ResultAsync<Client, ApiError> => apiClient.get()) as Fn;\nexport default function (): ResultAsync<Client, ApiError> { return apiClient.get(); }`,
    },
    {
      name: '型だけのエクスポートは検査しない',
      filename: API,
      code: `${IMPORTS}export type Client = { readonly id: string };\nexport interface ClientQuery { readonly page: number }\ntype ClientId = string;\ntype Local = number;\nexport { type ClientId };\nexport type { Local };\nexport type { Remote } from './api.type';\nexport type * from './api.type';`,
    },
    {
      name: '型エイリアスだけを指す export { X } は検査しない',
      filename: API,
      code: `${IMPORTS}type ClientList = readonly Client[];\nexport { ClientList };`,
    },
    {
      name: 'エクスポートしないヘルパー関数は検査しない',
      filename: API,
      code: `${IMPORTS}const toPath = (id: string) => \`/api/clients/\${id}\`;\nfunction helper() { return 1; }\nexport const fetchClient = (id: string): ResultAsync<Client, ApiError> => apiClient.get(toPath(id), helper());`,
    },
    {
      name: 'features/*/api.* 以外のファイルは対象外',
      filename: '/repo/apps/web/src/features/clients/hooks.ts',
      code: 'export const fetchClients = () => apiClient.get();',
    },
    {
      name: 'shared/api-client.ts や features/*/api/ 配下は対象外',
      filename: '/repo/apps/web/src/shared/api-client.ts',
      code: 'export const apiClient = { get: () => fetch("/") };',
    },
    {
      name: 'api.test.ts / api.type.ts は対象外',
      filename: '/repo/apps/web/src/features/clients/api.test.ts',
      code: 'export const stub = () => 1;',
    },
    {
      name: 'packages 配下は対象外',
      filename: '/repo/packages/ui/src/features/x/api.ts',
      code: 'export const stub = () => 1;',
    },
  ],
  invalid: [
    {
      name: '型引数のない ApiMutationRequest と、@keel/ui 以外の同名の型は検出する',
      filename: API,
      code: "import { apiMutation, type ApiMutationRequest } from '@keel/ui';\nimport type { ApiMutationRequest as Local } from './local.type.ts';\nexport const a = (): ApiMutationRequest => apiMutation({});\nexport const b = (): Local<Client> => apiMutation({});",
      errors: [untyped('a'), untyped('b')],
    },
    ...newBypassCases({
      target: 'impl',
      prelude: `${IMPORTS}const impl = () => apiClient.get();`,
      use: (x) => `export const fetchClients = ${x};`,
      filename: API,
      covers: ['wrapper', 'branch', 'await', 'alias', 'cycle', 'container'],
      errors: [untyped('fetchClients')],
    }),
    ...newBypassCases({
      target: 'impl',
      prelude: `${IMPORTS}const impl = (): ResultAsync<Client, ApiError> => apiClient.get();`,
      use: (x) => `export const fetchClients = ${x};`,
      filename: API,
      covers: ['branch', 'await', 'container', 'copy'],
      errors: [untyped('fetchClients')],
    }),
    {
      name: '注釈付きの関数でも、カンマ式や型引数の指定で包んだエクスポートは報告する',
      filename: API,
      code: `${IMPORTS}const impl = (): ResultAsync<Client, ApiError> => apiClient.get();\nexport const a = (0, impl);\nexport const b = impl<unknown>;`,
      errors: [untyped('a'), untyped('b')],
    },
    {
      name: '型引数やローカルの型で ResultAsync / ApiError を隠した戻り値型は報告する',
      filename: API,
      code: `${IMPORTS}export const a = <ApiError,>(): ResultAsync<Client, ApiError> => apiClient.get();\nexport function b<ResultAsync>(): ResultAsync<Client, ApiError> { return apiClient.get(); }`,
      errors: [untyped('a'), untyped('b')],
    },
    {
      name: '戻り値型の注釈がないエクスポートを報告する',
      filename: API,
      code: `${IMPORTS}export const fetchClients = () => apiClient.get('/api/clients');`,
      errors: [untyped('fetchClients')],
    },
    {
      name: 'ResultAsync<Client, Error> のようにエラー型が ApiError でなければ報告する',
      filename: API,
      code: `${IMPORTS}export const a = (): ResultAsync<Client, Error> => apiClient.get();\nexport const b = (): ResultAsync<Client, unknown> => apiClient.get();\nexport const c = (): ResultAsync<Client, any> => apiClient.get();\nexport const d = (): ResultAsync<Client, ApiError | Error> => apiClient.get();\nexport const e = (): ResultAsync<Client, ApiError<Client>> => apiClient.get();`,
      errors: [untyped('a'), untyped('b'), untyped('c'), untyped('d'), untyped('e')],
    },
    {
      name: 'Promise や Result、型引数の数が違う ResultAsync を報告する',
      filename: API,
      code: `${IMPORTS}export const a = (): Promise<Client> => apiClient.get();\nexport function b(): Result<Client, ApiError> { return apiClient.get(); }\nexport const c = (): ResultAsync<Client> => apiClient.get();\nexport const d = (): ResultAsync<Client, ApiError, never> => apiClient.get();\nexport const e = (): ResultAsync => apiClient.get();`,
      errors: [untyped('a'), untyped('b'), untyped('c'), untyped('d'), untyped('e')],
    },
    {
      name: "'neverthrow' / '@keel/ui' 以外から import した ResultAsync / ApiError は報告する",
      filename: API,
      code: "import type { ApiError } from '../../shared/errors';\nimport { ResultAsync } from 'neverthrow';\nexport const a = (): ResultAsync<Client, ApiError> => apiClient.get();",
      errors: [untyped('a')],
    },
    {
      name: '未 import の ResultAsync やローカル定義の型は報告する',
      filename: API,
      code: "import type { ApiError } from '@keel/ui';\nimport { ResultAsync as Other } from './result';\ntype ResultAsync<T, E> = Other<T, E>;\nexport const a = (): ResultAsync<Client, ApiError> => apiClient.get();",
      errors: [untyped('a')],
    },
    {
      name: '名前空間 import の別メンバーや別の名前空間は報告する',
      filename: API,
      code: "import * as ui from '@keel/ui';\nimport * as nt from 'neverthrow';\nimport * as other from './other';\nexport const a = (): nt.Result<Client, ui.ApiError> => apiClient.get();\nexport const b = (): nt.ResultAsync<Client, ui.ApiFieldError> => apiClient.get();\nexport const c = (): other.ResultAsync<Client, ui.ApiError> => apiClient.get();",
      errors: [untyped('a'), untyped('b'), untyped('c')],
    },
    {
      name: 'export { impl as fetchClients } で解決した先が未注釈なら報告する',
      filename: API,
      code: `${IMPORTS}const impl = () => apiClient.get();\nfunction remove() { return apiClient.delete(); }\nexport { impl as fetchClients, remove };`,
      errors: [untyped('fetchClients'), untyped('remove')],
    },
    {
      name: '複数宣言子のうち未注釈のものだけを報告する',
      filename: API,
      code: `${IMPORTS}export const a = (): ResultAsync<Client, ApiError> => apiClient.get(), b = () => apiClient.get();`,
      errors: [untyped('b')],
    },
    {
      name: '関数ではない値のエクスポートや分割代入を報告する',
      filename: API,
      code: `${IMPORTS}export const BASE_PATH = '/api/clients';\nexport const { get } = apiClient;\nexport let later;\nexport enum Kind { A }\nexport function* gen() { yield 1; }`,
      errors: [
        untyped('BASE_PATH'),
        untyped('{ get }'),
        untyped('later'),
        untyped('Kind'),
        untyped('gen'),
      ],
    },
    {
      name: 'export default の未注釈関数・識別子を報告する',
      filename: API,
      code: `${IMPORTS}const impl = () => apiClient.get();\nexport default impl;`,
      errors: [untyped('default')],
    },
    {
      name: 'export default の未注釈アロー関数を報告する',
      filename: API,
      code: `${IMPORTS}export default () => apiClient.get();`,
      errors: [untyped('default')],
    },
    {
      name: '未注釈の関数を指す識別子の初期化子を報告する',
      filename: API,
      code: `${IMPORTS}const impl = () => apiClient.get();\nexport const fetchClients = impl;`,
      errors: [untyped('fetchClients')],
    },
    {
      name: 'satisfies / as で型を後付けしても関数自体に戻り値型がなければ報告する',
      filename: API,
      code: `${IMPORTS}export const a = (() => apiClient.get()) satisfies () => ResultAsync<Client, ApiError>;\nexport const b = (() => apiClient.get()) as () => ResultAsync<Client, ApiError>;`,
      errors: [untyped('a'), untyped('b')],
    },
    {
      name: '変数側の注釈が関数型でない・戻り値が違う場合は報告する',
      filename: API,
      code: `${IMPORTS}export const a: FetchClients = () => apiClient.get();\nexport const b: () => Promise<Client> = () => apiClient.get();`,
      errors: [untyped('a'), untyped('b')],
    },
    {
      name: '検査できない再エクスポートと import の再公開を報告する',
      filename: API,
      code: `${IMPORTS}import { fetchRemote } from './remote';\nexport { fetchRemote };\nexport { fetchOther } from './other';\nexport * from './more';`,
      errors: [untyped('fetchRemote'), untyped('fetchOther'), untyped('*')],
    },
    {
      name: 'api.tsx / api.mts でも報告する',
      filename: '/repo/apps/web/src/features/invoices/api.mts',
      code: 'export const fetchInvoices = () => apiClient.get();',
      errors: [untyped('fetchInvoices')],
    },
    {
      name: 'Windows 区切りのパスでも報告する',
      filename: 'C:\\repo\\apps\\web\\src\\features\\invoices\\api.ts',
      code: 'export function fetchInvoices() { return apiClient.get(); }',
      errors: [untyped('fetchInvoices')],
    },
  ],
});
