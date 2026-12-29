import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { noApiCallOutsideQueryRule } from './no-api-call-outside-query.ts';

const ruleTester = newRuleTester();

const COMPONENT = '/repo/apps/web/src/features/clients/components/ClientsList.tsx';
const PAGE = '/repo/apps/web/src/features/invoices/pages/InvoicesPage.tsx';
const BARREL = '/repo/apps/web/src/features/clients/index.ts';
const CLIENTS_API =
  "import { createClient, deleteClient, fetchClient, fetchClients, updateClient } from '../api';\n";
const outside = [{ messageId: 'noApiCallOutsideQuery' }] as const;

ruleTester.run('no-api-call-outside-query', noApiCallOutsideQueryRule, {
  valid: [
    ...newBypassSnippets({
      target: "'./other'",
      use: (x) => `export const load = () => import(${x});`,
      filename: BARREL,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container'],
    }),
    ...newBypassSnippets({
      target: 'capitalize',
      prelude: "import { capitalize } from '../../../shared/capitalize';",
      use: (x) => `export const run = () => ${x}('a');`,
      filename: COMPONENT,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container'],
    }),
    {
      name: 'useQuery の queryFn に渡したアロー関数の中で API 関数を呼べる',
      filename: COMPONENT,
      code: `${CLIENTS_API}export const useClients = () => useQuery({ queryKey: ['clients'], queryFn: () => fetchClients() });`,
    },
    {
      name: 'queryFn に API 関数をそのまま渡せる',
      filename: COMPONENT,
      code: `${CLIENTS_API}export const useClients = () => useSuspenseQuery({ queryKey: ['clients'], queryFn: fetchClients });`,
    },
    {
      name: '名前空間 import の API 関数を queryFn で参照できる',
      filename: COMPONENT,
      code: "import * as api from '../api';\nexport const a = () => useQuery({ queryKey: ['c'], queryFn: api.fetchClients });\nexport const b = () => useQuery({ queryKey: ['c'], queryFn: ({ signal }) => api.fetchClients({ signal }) });",
    },
    {
      name: 'useInfiniteQuery / useSuspenseInfiniteQuery の queryFn で参照できる',
      filename: COMPONENT,
      code: `${CLIENTS_API}export const a = () => useInfiniteQuery({ queryKey: ['c'], queryFn: ({ pageParam }) => fetchClients(pageParam), initialPageParam: 1, getNextPageParam: () => null });\nexport const b = () => useSuspenseInfiniteQuery({ queryKey: ['c'], queryFn: async function load({ pageParam }) { return fetchClients(pageParam); } });`,
    },
    {
      name: 'useQueries の queries 配列と .map の戻り値オブジェクトの queryFn で参照できる',
      filename: COMPONENT,
      code: `${CLIENTS_API}export const a = (ids: readonly string[]) => useQueries({ queries: ids.map((id) => ({ queryKey: ['c', id], queryFn: () => fetchClient(id) })) });\nexport const b = () => useQueries({ queries: [{ queryKey: ['c'], queryFn: fetchClients }] });\nexport const c = (ids: readonly string[]) => useQueries({ queries: ids.map((id) => { return { queryKey: ['c', id], queryFn: () => fetchClient(id) }; }) });`,
    },
    {
      name: 'queryOptions / infiniteQueryOptions / resultQueryOptions の queryFn で参照できる',
      filename: COMPONENT,
      code: `${CLIENTS_API}export const a = queryOptions({ queryKey: ['c'], queryFn: () => fetchClients() });\nexport const b = infiniteQueryOptions({ queryKey: ['c'], queryFn: ({ pageParam }) => fetchClients(pageParam) });\nexport const c = resultQueryOptions({ queryKey: ['c'], queryFn: fetchClients });`,
    },
    {
      name: 'QueryClient の prefetchQuery / fetchQuery / ensureQueryData の queryFn で参照できる',
      filename: '/repo/apps/web/src/routes/clients/index.tsx',
      code: "import { fetchClients } from '../../features/clients/api';\nexport const loader = ({ context }: { context: { queryClient: QueryClient } }) => Promise.all([context.queryClient.prefetchQuery({ queryKey: ['c'], queryFn: fetchClients }), context.queryClient.fetchQuery({ queryKey: ['c'], queryFn: () => fetchClients() }), context.queryClient.ensureQueryData({ queryKey: ['c'], queryFn: () => fetchClients() })]);",
    },
    {
      name: 'useAppMutation の request で 1 つの API 関数を参照できる',
      filename: COMPONENT,
      code: `${CLIENTS_API}export const a = () => useAppMutation({ request: deleteClient, affectedQueries });\nexport const b = () => useAppMutation({ request: (input: Input) => createClient(input), affectedQueries });`,
    },
    {
      name: 'useAppMutation の mutationFn で 1 つの API 関数を参照できる',
      filename: COMPONENT,
      code: `${CLIENTS_API}export const a = () => useAppMutation({ mutationFn: (input: Input) => createClient(input) });\nexport const b = () => useAppMutation({ mutationFn: deleteClient });\nexport const c = () => useAppMutation({ mutationFn: (id: string) => deleteClient(id).orElse(() => deleteClient(id)) });`,
    },
    {
      name: 'satisfies を挟んだオプションオブジェクトでも参照できる',
      filename: COMPONENT,
      code: `${CLIENTS_API}export const a = () => useQuery({ queryKey: ['c'], queryFn: () => fetchClients() } satisfies Options);`,
    },
    {
      name: 'typeof による型参照と type import は許可される',
      filename: COMPONENT,
      code: "import { fetchClients } from '../api';\nimport type { Client } from '../api';\nimport { type ClientId } from '../api';\nexport const loader: typeof fetchClients | null = null;\nexport const pick = (client: Client, id: ClientId) => [client, id];",
    },
    {
      name: 'エイリアスパスからの import も queryFn の中なら参照できる',
      filename: PAGE,
      code: "import { fetchInvoices } from '@/features/invoices/api';\nexport const useInvoices = () => useQuery({ queryKey: ['i'], queryFn: () => fetchInvoices() });",
    },
    {
      name: 'API ではない shared モジュールは自由に呼べる',
      filename: COMPONENT,
      code: "import { capitalize } from '../../../shared/capitalize';\nimport { formatRapidly } from '../../../shared/rapid-format';\nexport const label = capitalize(formatRapidly('x'));",
    },
    {
      name: 'features/*/api.ts と shared/*api*.ts 自身は API 関数を自由に使える',
      filename: '/repo/apps/web/src/features/clients/api.ts',
      code: "import { apiFetch } from '../../shared/api-client';\nexport const fetchClients = () => apiFetch('/api/clients');\nexport { apiFetch };",
    },
    {
      name: 'shared/session-api.ts は shared/api-client を自由に使える',
      filename: '/repo/apps/web/src/shared/session-api.ts',
      code: "import { apiFetch } from './api-client';\nexport const fetchMe = () => apiFetch('/api/me');",
    },
    {
      name: 'テストファイルでは API 関数を直接呼べる',
      filename: '/repo/apps/web/src/features/clients/api.test.ts',
      code: "import { fetchClients } from './api';\nit('a', async () => { await fetchClients(); });",
    },
    {
      name: 'apps/web/src 以外は対象外',
      filename: '/repo/apps/api/src/adapter/presentation/routes/clients.ts',
      code: "import { fetchClients } from '../../features/clients/api';\nexport const run = () => fetchClients();",
    },
    {
      name: 'API モジュールからの型の再エクスポートは許可される',
      filename: BARREL,
      code: "export type { Client } from './api';\nexport { type ClientId } from './api';",
    },
    {
      name: '値として import した型名を型注釈で使っても API 関数として報告しない',
      filename: COMPONENT,
      code: "import { fetchClients, Client } from '../api';\nexport const pick = (c: Client) => c;\nexport const useClients = () => useQuery({ queryKey: ['c'], queryFn: fetchClients });",
    },
    {
      name: 'queryFn の三項演算子で skipToken と API を呼ぶ関数を切り替えられる',
      filename: COMPONENT,
      code: `import { skipToken } from '@tanstack/react-query';\n${CLIENTS_API}export const a = (id: string | null) => useQuery({ queryKey: ['c', id], queryFn: id === null ? skipToken : () => fetchClient(id) });\nexport const b = (id: string | null) => useQuery({ queryKey: ['c', id], queryFn: id !== null ? () => fetchClient(id) : skipToken });\nexport const c = (enabled: boolean) => useQuery({ queryKey: ['c'], queryFn: enabled ? fetchClients : skipToken });`,
    },
  ],
  invalid: [
    ...newBypassCases({
      target: "'./api'",
      use: (x) => `export const load = () => import(${x});`,
      filename: BARREL,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container'],
      errors: [{ messageId: 'noDynamicApiImport' }],
    }),
    ...newBypassCases({
      target: 'fetchClients',
      prelude: "import { fetchClients } from './api';",
      use: (x) => `export const run = () => ${x}();`,
      filename: BARREL,
      covers: ['wrapper', 'branch', 'alias', 'container'],
      except: ['nullishSelf'],
      errors: [{ messageId: 'noApiCallOutsideQuery' }],
    }),
    {
      name: '型表明・非 null 表明・コンマ演算子で包んだ queryFn / オプションオブジェクトは許可しない',
      filename: COMPONENT,
      code: `${CLIENTS_API}export const a = () => useQuery({ queryKey: ['c'], queryFn: fetchClients as unknown }); export const b = () => useQuery({ queryKey: ['c'], queryFn: fetchClients! }); export const c = () => useQuery(({ queryKey: ['c'], queryFn: () => fetchClients() }) as unknown);`,
      errors: [
        { messageId: 'noApiCallOutsideQuery' },
        { messageId: 'noApiCallOutsideQuery' },
        { messageId: 'noApiCallOutsideQuery' },
      ],
    },
    {
      name: 'ラッパーで包んだ名前空間 import による mutationFn 内の呼び分けも検出する',
      filename: COMPONENT,
      code: "import * as api from '../api';\nexport const useSave = (id: string | null) => useAppMutation({ mutationFn: (input: Input) => (id === null ? (0, api).createClient(input) : (api as typeof api).updateClient(id, input)) });",
      errors: [{ messageId: 'noBranchingMutationFn' }],
    },
    {
      name: 'useEffect の中で API 関数を直接呼ぶと検出する',
      filename: PAGE,
      code: "import { fetchInvoices } from '../api';\nexport const Page = () => { const [s, setS] = useState(null); useEffect(() => { void fetchInvoices().map(setS); }, []); return s; };",
      errors: outside,
    },
    {
      name: 'queryFn キーを持つだけの偽オブジェクトによる迂回を検出する',
      filename: COMPONENT,
      code: `${CLIENTS_API}export const List = ({ q }: Props) => { const [s, setS] = useState(null); useEffect(() => { void { queryFn: fetchClients(q).map(setS) }; }, [q]); return s; };`,
      errors: outside,
    },
    {
      name: 'queryFn に API 関数の呼び出し結果を渡すとレンダー中に実行されるため検出する',
      filename: COMPONENT,
      code: `${CLIENTS_API}export const useClients = () => useQuery({ queryKey: ['clients'], queryFn: fetchClients() });`,
      errors: outside,
    },
    {
      name: 'イベントハンドラから API 関数を直接呼ぶと検出する',
      filename: PAGE,
      code: "import { deleteInvoice } from '../api';\nexport const Row = () => <button type='button' onClick={() => deleteInvoice('1')}>削除</button>;",
      errors: outside,
    },
    {
      name: 'ローカル変数に退避したオプションオブジェクトの queryFn は検出する',
      filename: COMPONENT,
      code: `${CLIENTS_API}export const useClients = () => { const options = { queryKey: ['c'], queryFn: () => fetchClients() }; return useQuery(options); };`,
      errors: outside,
    },
    {
      name: 'クエリ以外の関数に渡した queryFn は検出する',
      filename: COMPONENT,
      code: `${CLIENTS_API}export const run = () => schedule({ queryFn: () => fetchClients() });`,
      errors: outside,
    },
    {
      name: 'useQuery に渡した mutationFn は検出する',
      filename: COMPONENT,
      code: `${CLIENTS_API}export const run = () => useQuery({ queryKey: ['c'], mutationFn: () => deleteClient('1') });`,
      errors: outside,
    },
    {
      name: 'Grok #28: mutationFn の中で createClient と updateClient を呼び分けると検出する',
      filename: '/repo/apps/web/src/features/clients/components/ClientFormModal.tsx',
      code: `${CLIENTS_API}export const ClientFormModal = ({ client }: Props) => { const mutation = useAppMutation({ mutationFn: (input: Input) => (client === null ? createClient(input) : updateClient(client.id, input)) }); return mutation; };`,
      errors: [{ messageId: 'noBranchingMutationFn' }],
    },
    {
      name: '名前空間 import でも mutationFn の呼び分けを検出する',
      filename: COMPONENT,
      code: "import * as api from '../api';\nexport const useSave = (id: string | null) => useAppMutation({ mutationFn: (input: Input) => { if (id === null) { return api.createClient(input); } return api.updateClient(id, input); } });",
      errors: [{ messageId: 'noBranchingMutationFn' }],
    },
    {
      name: 'API モジュールの名前付き再エクスポートを検出する',
      filename: BARREL,
      code: "export { fetchClients } from './api';",
      errors: [{ messageId: 'noApiReexport' }],
    },
    {
      name: 'API モジュールの export * を検出する',
      filename: BARREL,
      code: "export * from './api';",
      errors: [{ messageId: 'noApiReexport' }],
    },
    {
      name: 'import した API 関数の再エクスポートを検出する',
      filename: BARREL,
      code: "import { fetchClients } from './api';\nexport { fetchClients };",
      errors: outside,
    },
    {
      name: 'API モジュールの動的 import を検出する',
      filename: COMPONENT,
      code: "export const load = () => import('../api').then((m) => m.fetchClients());",
      errors: [{ messageId: 'noDynamicApiImport' }],
    },
    {
      name: '名前空間 import の API 関数を queryFn の外で呼ぶと検出する',
      filename: COMPONENT,
      code: "import * as api from '../api';\nexport const run = () => api.deleteClient('1');",
      errors: outside,
    },
    {
      name: 'デフォルト import の API モジュールを queryFn の外で呼ぶと検出する',
      filename: COMPONENT,
      code: "import api from '../api';\nexport const run = () => api.deleteClient('1');",
      errors: outside,
    },
    {
      name: 'API 関数を別名の変数に退避すると検出する',
      filename: COMPONENT,
      code: `${CLIENTS_API}const g = fetchClients;\nexport const useClients = () => useQuery({ queryKey: ['c'], queryFn: g });`,
      errors: outside,
    },
    {
      name: 'エイリアスパスと shared の API モジュールも検出する',
      filename: PAGE,
      code: "import { fetchInvoices } from '@/features/invoices/api';\nimport { fetchMe } from '../../../shared/session-api';\nexport const run = () => [fetchInvoices(), fetchMe()];",
      errors: [{ messageId: 'noApiCallOutsideQuery' }, { messageId: 'noApiCallOutsideQuery' }],
    },
    {
      name: '同名のローカル mutationOptions はキャリアとして扱わず検出する',
      filename: COMPONENT,
      code: "import { deleteClient } from '../api';\nconst mutationOptions = <T,>(options: T) => options;\nexport const run = () => mutationOptions({ mutationFn: () => deleteClient('1') }).mutationFn();",
      errors: outside,
    },
    {
      name: 'ルート以外の useEffect から qc.fetchQuery の queryFn で API を呼ぶと検出する',
      filename: COMPONENT,
      code: "import { deleteClient, fetchClients } from '../api';\nexport const List = () => { const qc = useQueryClient(); const [s, setS] = useState(null); useEffect(() => { void qc.fetchQuery({ queryKey: ['c'], queryFn: () => fetchClients() }).then(setS); }, [qc]); return s; };",
      errors: outside,
    },
    {
      name: 'ルート以外の onClick から qc.fetchQuery の queryFn で API を呼ぶと検出する',
      filename: COMPONENT,
      code: "import { deleteClient } from '../api';\nexport const Row = () => { const qc = useQueryClient(); return <button type='button' onClick={() => { void qc.fetchQuery({ queryKey: ['d'], queryFn: () => deleteClient('1') }); }}>x</button>; };",
      errors: outside,
    },
    {
      name: '@ / # で始まるエイリアスパスの API モジュールも検出する',
      filename: COMPONENT,
      code: "import { fetchClients } from '@features/clients/api';\nimport { fetchClient } from '#features/clients/api';\nimport { apiFetch } from '@shared/api-client';\nexport const run = () => [fetchClients(), fetchClient('1'), apiFetch('/x')];",
      errors: [
        { messageId: 'noApiCallOutsideQuery' },
        { messageId: 'noApiCallOutsideQuery' },
        { messageId: 'noApiCallOutsideQuery' },
      ],
    },
    {
      name: 'request の中で複数の API 関数を呼び分けると検出する',
      filename: COMPONENT,
      code: `${CLIENTS_API}export const useSave = (id: string | null) => useAppMutation({ request: (input: Input) => (id === null ? createClient(input) : updateClient(id, input)), affectedQueries });`,
      errors: [{ messageId: 'noBranchingRequest', data: { names: 'createClient, updateClient' } }],
    },
    {
      name: 'request でも名前空間 import の動的なキーは検出する',
      filename: COMPONENT,
      code: "import * as api from '../api';\nexport const useSave = (key: string) => useAppMutation({ request: (input: Input) => api[key](input), affectedQueries });",
      errors: [{ messageId: 'noApiCallOutsideQuery' }],
    },
    {
      name: 'useAppMutation 以外に渡した request は検出する',
      filename: COMPONENT,
      code: `${CLIENTS_API}export const a = () => useQuery({ queryKey: ['c'], request: deleteClient });\nexport const b = () => send({ request: deleteClient });`,
      errors: [{ messageId: 'noApiCallOutsideQuery' }, { messageId: 'noApiCallOutsideQuery' }],
    },
    {
      name: 'skipToken との三項演算子と、request に渡す前の別名は request でも許可しない',
      filename: COMPONENT,
      code: `import { skipToken } from '@tanstack/react-query';\n${CLIENTS_API}export const a = (on: boolean) => useAppMutation({ request: on ? deleteClient : skipToken, affectedQueries });\nconst alias = deleteClient;\nexport const b = () => useAppMutation({ request: alias, affectedQueries });`,
      errors: [{ messageId: 'noApiCallOutsideQuery' }, { messageId: 'noApiCallOutsideQuery' }],
    },
    {
      name: 'mutationFn の中で名前空間 import を動的なキーで呼び分けると検出する',
      filename: COMPONENT,
      code: "import * as api from '../api';\nexport const useSave = (id: string | null) => useAppMutation({ mutationFn: (input: Input) => api[id === null ? 'createClient' : 'updateClient'](input) });",
      errors: outside,
    },
    {
      name: 'skipToken との三項演算子で API 関数をその場で呼ぶと検出する',
      filename: COMPONENT,
      code: `import { skipToken } from '@tanstack/react-query';\n${CLIENTS_API}export const a = (id: string | null) => useQuery({ queryKey: ['c', id], queryFn: id === null ? skipToken : fetchClient(id) });\nexport const b = (id: string | null) => useQuery({ queryKey: ['c', id], queryFn: id !== null ? fetchClient(id) : skipToken });`,
      errors: [{ messageId: 'noApiCallOutsideQuery' }, { messageId: 'noApiCallOutsideQuery' }],
    },
    {
      name: 'skipToken との三項演算子は mutationFn では許可しない',
      filename: COMPONENT,
      code: `import { skipToken } from '@tanstack/react-query';\n${CLIENTS_API}export const a = (on: boolean) => useAppMutation({ mutationFn: on ? () => deleteClient('1') : skipToken });`,
      errors: outside,
    },
  ],
});
