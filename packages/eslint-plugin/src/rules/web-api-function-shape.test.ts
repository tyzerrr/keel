import { newRuleTester } from '../testing/rule-tester.ts';
import { webApiFunctionShapeRule } from './web-api-function-shape.ts';

const ruleTester = newRuleTester();

const FILE = '/repo/apps/web/src/features/clients/api.ts';
const IMPORTS = "import { apiGet, apiMutation } from '@keel/ui';";
const GET = "apiGet({ path: '/api/clients', schema })";
const POST = "apiMutation({ method: 'POST', path: '/api/clients', body, schema })";

const misplaced = (name: string) => ({ messageId: 'misplacedCall', data: { name } }) as const;
const unexported = (name: string) => ({ messageId: 'unexportedCall', data: { name } }) as const;
const invalidExport = (name: string) =>
  ({ messageId: 'invalidApiExport', data: { name } }) as const;

ruleTester.run('web-api-function-shape', webApiFunctionShapeRule, {
  valid: [
    {
      name: '呼び出し 1 つをそのまま返す関数を export する',
      filename: FILE,
      code: `${IMPORTS} export const listClients = (query: Query): ResultAsync<Clients, ApiError> => ${GET}; export const createClient = (body: Input): ApiMutationRequest<Client> => (${POST}); export const a = () => ${GET}, b = () => ${POST};`,
    },
    {
      name: '型の export と、export しない補助の値',
      filename: FILE,
      code: `${IMPORTS} export type Query = { q: string }; export interface Input { name: string } export type { Client } from './model.type.ts'; export { type Clients } from './model.type.ts'; export type * from './model.type.ts'; const MAX = 10; export const listClients = () => apiGet({ path: '/api/clients', query: { limit: MAX }, schema });`,
    },
    {
      name: '@keel/ui 以外の同名の関数は、置き場所を問わない',
      filename: '/repo/apps/web/src/routes/index.tsx',
      code: "import { apiGet } from './local.ts'; export const a = () => apiGet(url); export const b = (apiMutation: Send) => apiMutation(url);",
    },
    {
      name: 'テストは対象外',
      filename: '/repo/apps/web/src/features/clients/components/ClientsList.test.tsx',
      code: `${IMPORTS} export const a = () => ${GET};`,
    },
    {
      name: 'web の src の外は対象外',
      filename: '/repo/packages/e2e/src/api.ts',
      code: `${IMPORTS} export const a = () => ${GET};`,
    },
    {
      name: 'API 関数のファイル以外の export は対象外',
      filename: '/repo/apps/web/src/features/clients/model.ts',
      code: 'export const MAX = 10; export default MAX;',
    },
  ],
  invalid: [
    ...[
      '/repo/apps/web/src/routes/index.tsx',
      '/repo/apps/web/src/features/clients/components/ClientsList.tsx',
      '/repo/apps/web/src/features/clients/components/api.ts',
      '/repo/apps/web/src/shared/api.ts',
      '/repo/apps/web/src/shared/api-client.ts',
    ].map((filename) => ({
      name: `API 関数のファイルの外での呼び出し: ${filename}`,
      filename,
      code: `${IMPORTS} export const a = () => ${GET}; export const b = () => ${POST};`,
      errors: [misplaced('apiGet'), misplaced('apiMutation')],
    })),
    {
      name: '別名で import しても検出する',
      filename: '/repo/apps/web/src/routes/index.tsx',
      code: "import { apiGet as load } from '@keel/ui'; export const a = () => load(request);",
      errors: [misplaced('apiGet')],
    },
    {
      name: 'export しない関数の中の呼び出し',
      filename: FILE,
      code: `${IMPORTS} const load = () => ${GET};`,
      errors: [unexported('apiGet')],
    },
    {
      name: '補助関数を通した export は、両方を検出する',
      filename: FILE,
      code: `${IMPORTS} const load = () => ${GET}; export const listClients = () => load();`,
      errors: [unexported('apiGet'), invalidExport('listClients')],
    },
    ...[
      `() => { return ${GET}; }`,
      `() => ${GET}.map(toRows)`,
      `() => (q ? ${GET} : fallback)`,
      `async () => ${GET}`,
      `() => [${GET}]`,
      `() => (0, ${GET})`,
      `() => ${GET} as Loaded`,
      `() => () => ${GET}`,
      `function () { return ${GET}; }`,
      `(() => ${GET}) satisfies Load`,
      GET,
    ].map((init) => ({
      name: `呼び出しをそのまま返さない: ${init}`,
      filename: FILE,
      code: `${IMPORTS} export const listClients = ${init};`,
      errors: [invalidExport('listClients'), unexported('apiGet')],
    })),
    {
      name: '1 つの関数の中の 2 つの呼び出し',
      filename: FILE,
      code: `${IMPORTS} export const listClients = () => apiGet({ path: '/api/clients', query: ${GET}, schema });`,
      errors: [unexported('apiGet')],
    },
    {
      name: '引数の既定値の中の呼び出し',
      filename: FILE,
      code: `${IMPORTS} export const listClients = (first = ${GET}) => ${GET};`,
      errors: [unexported('apiGet')],
    },
    {
      name: 'let と分割代入の export',
      filename: FILE,
      code: `${IMPORTS} export let listClients = () => ${GET}; export const { a } = box;`,
      errors: [invalidExport('listClients'), unexported('apiGet'), invalidExport('{ a }')],
    },
    {
      name: '関数宣言の export',
      filename: FILE,
      code: `${IMPORTS} export function listClients() { return ${GET}; }`,
      errors: [invalidExport('listClients'), unexported('apiGet')],
    },
    {
      name: '呼び出しではない値の export',
      filename: FILE,
      code: "export const MAX = 10; export const listClients = () => apiFetch('/clients'); export class Client {} export enum Status { Active }",
      errors: [
        invalidExport('MAX'),
        invalidExport('listClients'),
        invalidExport('Client'),
        invalidExport('Status'),
      ],
    },
    {
      name: '後からの export・再エクスポート・default export',
      filename: FILE,
      code: `${IMPORTS} const load = () => ${GET}; export { load as listClients }; export { getHome } from '../home/api.ts'; export * from '../home/api.ts'; export * as home from '../home/api.ts'; export default load;`,
      errors: [
        unexported('apiGet'),
        invalidExport('listClients'),
        invalidExport('getHome'),
        invalidExport('*'),
        invalidExport('home'),
        invalidExport('default'),
      ],
    },
  ],
});
