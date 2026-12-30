import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { noQueryCacheCallInRenderRule } from './no-query-cache-call-in-render.ts';

const ruleTester = newRuleTester();

const PAGE = '/repo/apps/web/src/features/clients/pages/ClientsPage.tsx';
const HOOK = '/repo/apps/web/src/features/clients/hooks/use-clients.ts';
const QC = 'const qc = useQueryClient();';
const inRender = (method: string) =>
  [{ messageId: 'noQueryCacheCallInRender', data: { method } }] as const;

ruleTester.run('no-query-cache-call-in-render', noQueryCacheCallInRenderRule, {
  valid: [
    ...newBypassSnippets({
      target: 'qc.invalidateQueries',
      args: '{}',
      use: (call) =>
        `export const useReload = () => { useEffect(() => { void ${call}; }, []); return null; };`,
      filename: HOOK,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container', 'invocation'],
    }),
    ...newBypassSnippets({
      target: 'qc.getQueryData',
      args: "['clients']",
      use: (call) => `export const useCached = () => ${call};`,
      filename: HOOK,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container', 'invocation'],
    }),
    {
      name: 'レンダー中に bind しただけで呼び出さなければ報告しない',
      filename: HOOK,
      code: `export const useReload = () => { ${QC} const reload = qc.invalidateQueries.bind(qc); return reload; };`,
    },
    {
      name: '型ファイル (.type.ts) は対象外',
      filename: '/repo/apps/web/src/features/clients/hooks/use-clients.type.ts',
      code: `export const useHarness = () => { ${QC} qc.setQueryData(['c'], 1); };`,
    },
    {
      name: 'useEffect / useLayoutEffect / useInsertionEffect のコールバックでは呼べる',
      filename: PAGE,
      code: `export const ClientsPage = () => { ${QC} useEffect(() => { void qc.invalidateQueries({ queryKey: ['clients'] }); }, [qc]); useLayoutEffect(() => { qc.removeQueries({ queryKey: ['a'] }); }); React.useInsertionEffect(() => { qc.cancelQueries(); }); return <div />; };`,
    },
    {
      name: 'useAppMutation の onSuccess / onError / onSettled / mutationFn では呼べる',
      filename: PAGE,
      code: `export const ClientsPage = () => { ${QC} const m = useAppMutation({ mutationFn: (v: number) => { qc.setQueryData(['c'], v); return save(v); }, onSuccess: () => { void qc.invalidateQueries({ queryKey: ['clients'] }); }, onError: () => { void qc.refetchQueries(); }, onSettled() { qc.resetQueries(); } }); return <div>{m.status}</div>; };`,
    },
    {
      name: 'useQuery の queryFn では呼べる',
      filename: HOOK,
      code: `export const useClients = () => { ${QC} return useQuery({ queryKey: ['c'], queryFn: () => { qc.setQueriesData({ queryKey: ['d'] }, null); return fetchClients(); } }); };`,
    },
    {
      name: 'JSX のイベントハンドラ属性では呼べる',
      filename: PAGE,
      code: `export const ClientsPage = () => { ${QC} return <button onClick={() => { void qc.invalidateQueries({ queryKey: ['clients'] }); }} onKeyDown={function () { qc['refetchQueries'](); }}>reload</button>; };`,
    },
    {
      name: 'コンポーネント内で定義したイベントハンドラ関数では呼べる',
      filename: PAGE,
      code: `export function ClientsPage() { ${QC} const { refetch } = useClients(); const handleReload = () => { void qc.invalidateQueries({ queryKey: ['clients'] }); void refetch(); }; function handleReset() { qc.resetQueries(); } const onSave = useCallback(() => qc.cancelQueries(), [qc]); return <Button testId="clients.reload" onClick={handleReload} onReset={handleReset} onSave={onSave} />; }`,
    },
    {
      name: 'イベントハンドラ内の配列イテレーションでは呼べる',
      filename: PAGE,
      code: `export const ClientsPage = ({ ids }: { readonly ids: readonly string[] }) => { ${QC} const handleReload = () => ids.forEach((id) => { void qc.invalidateQueries({ queryKey: [id] }); }); return <Button testId="clients.reload" onClick={handleReload} />; };`,
    },
    {
      name: 'イベントハンドラ内の IIFE では呼べる',
      filename: PAGE,
      code: `export const ClientsPage = () => { ${QC} const handleReload = () => { (() => { qc.removeQueries(); })(); }; return <Button testId="clients.reload" onClick={handleReload} />; };`,
    },
    {
      name: 'レンダー中でも対象外のメソッドは呼べる',
      filename: PAGE,
      code: `export const ClientsPage = () => { ${QC} const cached = qc.getQueryData(['clients']); const state = qc.getQueryState(['clients']); return <div>{String(cached)}{String(state)}</div>; };`,
    },
    {
      name: 'コンポーネントでもフックでもない関数では呼べる',
      filename: '/repo/apps/web/src/shared/query-cache.ts',
      code: "export const resetClients = (qc: QueryClient) => qc.resetQueries({ queryKey: ['clients'] });\nexport function reload(qc: QueryClient) { [1].forEach(() => qc.refetchQueries()); }",
    },
    {
      name: 'コンポーネント外のモジュールスコープでは報告しない',
      filename: '/repo/apps/web/src/shared/query-client.ts',
      code: "export const queryClient = createKeelQueryClient();\nvoid queryClient.invalidateQueries({ queryKey: ['clients'] });",
    },
    {
      name: 'apps/web/src 以外のファイルは対象外',
      filename: '/repo/packages/ui/src/use-app-mutation.ts',
      code: `export const useAppMutation = () => { ${QC} void qc.invalidateQueries(); return null; };`,
    },
    {
      name: 'テストファイルは対象外',
      filename: '/repo/apps/web/src/features/clients/pages/ClientsPage.test.tsx',
      code: `export const Harness = () => { ${QC} void qc.invalidateQueries(); return <div />; };`,
    },
    {
      name: 'spec / 型ファイルは対象外',
      filename: '/repo/apps/web/src/features/clients/hooks/use-clients.spec.ts',
      code: `export const useHarness = () => { ${QC} qc.setQueryData(['c'], 1); };`,
    },
    {
      name: 'Windows 区切りのパスでも対象外判定が効く',
      filename: 'C:\\repo\\packages\\ui\\src\\toast.tsx',
      code: `export const Toast = () => { ${QC} void qc.invalidateQueries(); return <div />; };`,
    },
    {
      name: '名前を特定できない算出キーで呼び出す refetch のメンバーは報告しない',
      filename: HOOK,
      code: 'export const useReload = (refetch: () => void, key: string) => { refetch[key](); refetch.call[key](); };',
    },
    {
      name: '関数を bind しただけでイベントハンドラに渡すなら、その中で呼べる',
      filename: PAGE,
      code: `export const ClientsPage = () => { ${QC} return <button onClick={(() => { void qc.resetQueries(); }).bind(undefined)} onBlur={enabled ? () => { void qc.resetQueries(); } : undefined}>reload</button>; };`,
    },
  ],
  invalid: [
    ...newBypassCases({
      target: 'qc.invalidateQueries',
      args: '{}',
      use: (call) => `export const useReload = () => { void ${call}; return null; };`,
      filename: HOOK,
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
      errors: inRender('invalidateQueries'),
    }),
    ...newBypassCases({
      target: '(() => { void qc.resetQueries(); })',
      use: (x) => `export const useReload = () => { ${x}(); return null; };`,
      filename: HOOK,
      covers: ['wrapper', 'branch'],
      except: ['nullishSelf'],
      errors: inRender('resetQueries'),
    }),
    ...newBypassCases({
      target: "createElement('div')",
      use: (x) => `export default () => { void qc.resetQueries(); return ${x}; };`,
      filename: PAGE,
      covers: ['wrapper', 'branch'],
      errors: inRender('resetQueries'),
    }),
    {
      name: '別名で取り出した refetch や、let へ入れ直した操作、入れ子の call でも元のメソッド名で報告する',
      filename: PAGE,
      code: `export const ClientsPage = () => { ${QC} const { refetch: reload } = useClients(); let run = noop; run = qc.removeQueries; void reload(); run(); qc.cancelQueries.call.call(qc.cancelQueries, qc); return <div />; };`,
      errors: [...inRender('refetch'), ...inRender('removeQueries'), ...inRender('cancelQueries')],
    },
    {
      name: '.type.js は型ファイルではないため対象になる',
      filename: '/repo/apps/web/src/features/clients/hooks/use-clients.type.js',
      code: 'export const useReset = () => { qc.resetQueries(); };',
      errors: inRender('resetQueries'),
    },
    {
      name: 'コンポーネント本体で invalidateQueries を呼ぶと報告する',
      filename: PAGE,
      code: `export const ClientsPage = () => { ${QC} void qc.invalidateQueries({ queryKey: ['clients'] }); return <div />; };`,
      errors: inRender('invalidateQueries'),
    },
    {
      name: 'ブラケット記法やテンプレートリテラルのキーでも報告する',
      filename: PAGE,
      code: `export const ClientsPage = () => { ${QC} void qc['invalidateQueries'](); void qc[\`refetchQueries\`](); return <div />; };`,
      errors: [...inRender('invalidateQueries'), ...inRender('refetchQueries')],
    },
    {
      name: 'オプショナルチェーン・型アサーション・call / apply でも報告する',
      filename: PAGE,
      code: `export const ClientsPage = () => { ${QC} void qc?.invalidateQueries(); void qc.resetQueries?.(); void (qc.cancelQueries satisfies Fn)(); void qc.removeQueries.call(qc); qc.setQueryData.apply(qc, [['c'], 1]); return <div />; };`,
      errors: [
        ...inRender('invalidateQueries'),
        ...inRender('resetQueries'),
        ...inRender('cancelQueries'),
        ...inRender('removeQueries'),
        ...inRender('setQueryData'),
      ],
    },
    {
      name: 'if / switch / 三項演算子 / 論理演算子 / for / while / try の中でも報告する',
      filename: PAGE,
      code: `export function ClientsPage({ stale, mode, ids }: Props) { ${QC} if (stale) { void qc.invalidateQueries(); } switch (mode) { case 'reset': qc.resetQueries(); break; } const r = stale ? qc.refetchQueries() : null; stale && qc.removeQueries(); for (const id of ids) { qc.cancelQueries({ queryKey: [id] }); } while (stale) { qc.setQueryData(['c'], 1); } try { qc.setQueriesData({}, null); } finally { void r; } return <div />; }`,
      errors: [
        ...inRender('invalidateQueries'),
        ...inRender('resetQueries'),
        ...inRender('refetchQueries'),
        ...inRender('removeQueries'),
        ...inRender('cancelQueries'),
        ...inRender('setQueryData'),
        ...inRender('setQueriesData'),
      ],
    },
    {
      name: 'レンダー中の IIFE の中でも報告する',
      filename: PAGE,
      code: `export const ClientsPage = () => { ${QC} (() => { qc.resetQueries(); })(); (function () { void qc.refetchQueries(); })(); void (async () => { await qc.invalidateQueries(); })(); return <div />; };`,
      errors: [
        ...inRender('resetQueries'),
        ...inRender('refetchQueries'),
        ...inRender('invalidateQueries'),
      ],
    },
    {
      name: 'JSX 内の .map コールバックでも報告する',
      filename: PAGE,
      code: `export const ClientsPage = ({ ids }: { readonly ids: readonly string[] }) => { ${QC} return <ul>{ids.map((id) => { qc.removeQueries({ queryKey: [id] }); return <li key={id} />; })}</ul>; };`,
      errors: inRender('removeQueries'),
    },
    {
      name: '同期的な配列イテレーションのコールバックでも報告する',
      filename: PAGE,
      code: `export const ClientsPage = ({ ids }: { readonly ids: readonly string[] }) => { ${QC} ids.forEach((id) => qc.invalidateQueries({ queryKey: [id] })); ids.filter(() => qc.refetchQueries()); ids.reduce((acc) => { qc.resetQueries(); return acc; }, 0); [...ids].sort(() => { qc.cancelQueries(); return 0; }); ids?.flatMap(() => [qc.removeQueries()]); ids.some(function () { return qc.setQueryData(['c'], 1); }); ids.find(() => ids.toSorted(() => { qc.setQueriesData({}, null); return 0; })); return <div />; };`,
      errors: [
        ...inRender('invalidateQueries'),
        ...inRender('refetchQueries'),
        ...inRender('resetQueries'),
        ...inRender('cancelQueries'),
        ...inRender('removeQueries'),
        ...inRender('setQueryData'),
        ...inRender('setQueriesData'),
      ],
    },
    {
      name: 'カスタムフックの本体で呼ぶと報告する',
      filename: HOOK,
      code: `export const useClients = () => { ${QC} qc.setQueryData(['clients'], []); return useQuery({ queryKey: ['clients'], queryFn: fetchClients }); };\nexport function useReset() { ${QC} void qc.resetQueries(); }\nexport const use2fa = function () { ${QC} void qc.refetchQueries(); };`,
      errors: [
        ...inRender('setQueryData'),
        ...inRender('resetQueries'),
        ...inRender('refetchQueries'),
      ],
    },
    {
      name: 'useQuery から取り出した refetch をレンダー中に呼ぶと報告する',
      filename: PAGE,
      code: `export const ClientsPage = () => { const { data, refetch } = useClients(); const query = useClients(); if (!data) { void refetch(); void query.refetch(); } return <div />; };`,
      errors: [...inRender('refetch'), ...inRender('refetch')],
    },
    {
      name: 'useMemo / useState / useReducer の同期コールバックでも報告する',
      filename: PAGE,
      code: `export const ClientsPage = () => { ${QC} const a = useMemo(() => qc.setQueryData(['a'], 1), [qc]); const [b] = useState(() => qc.setQueriesData({}, null)); const [c] = React.useReducer(() => qc.removeQueries(), 0); return <div>{String(a)}{String(b)}{String(c)}</div>; };`,
      errors: [
        ...inRender('setQueryData'),
        ...inRender('setQueriesData'),
        ...inRender('removeQueries'),
      ],
    },
    {
      name: 'memo / forwardRef で包んだコンポーネントや関数宣言でも報告する',
      filename: PAGE,
      code: `export const ClientsList = memo(() => { ${QC} void qc.invalidateQueries(); return <div />; });\nexport const ClientsInput = React.forwardRef((props: Props, ref: Ref) => { ${QC} void qc.refetchQueries(); return <input ref={ref} />; });\nexport function ClientsPage() { ${QC} qc.resetQueries(); return null; }`,
      errors: [
        ...inRender('invalidateQueries'),
        ...inRender('refetchQueries'),
        ...inRender('resetQueries'),
      ],
    },
    {
      name: '名前のない関数でも JSX / createElement を返すなら報告する',
      filename: PAGE,
      code: `export default () => { ${QC} void qc.invalidateQueries(); return <div />; };\nexport const routes = { list: function () { ${QC} qc.resetQueries(); return createElement('div'); } };\nexport const View = ({ rows }: Props) => <Table rows={rows} renderRow={(row) => { qc.removeQueries(); return row.ok ? <tr /> : null; }} />;`,
      errors: [
        ...inRender('invalidateQueries'),
        ...inRender('resetQueries'),
        ...inRender('removeQueries'),
      ],
    },
    {
      name: 'コンポーネント内で定義した別コンポーネントの本体でも報告する',
      filename: PAGE,
      code: `export const ClientsPage = () => { ${QC} const Row = () => { qc.cancelQueries(); return <tr />; }; return <Row />; };`,
      errors: inRender('cancelQueries'),
    },
    {
      name: 'メッセージにメソッド名と推奨する呼び出し場所を含める',
      filename: '/repo/apps/web/src/routes/clients.tsx',
      code: `export const ClientsRoute = () => { ${QC} qc.setQueryData(['c'], 1); return <div />; };`,
      errors: [
        {
          messageId: 'noQueryCacheCallInRender',
          data: { method: 'setQueryData' },
          line: 1,
          column: 66,
        },
      ],
    },
    {
      name: '仮引数で受け取った refetch への入れ子の call / apply や const のキー、call の bind でも報告する',
      filename: HOOK,
      code: "export const useReload = (refetch: () => void) => { const CALL = 'call'; refetch.call.call(refetch); refetch.apply.call(refetch, undefined, []); refetch[CALL](undefined); refetch.call.bind(refetch)(undefined); };",
      errors: [
        ...inRender('refetch'),
        ...inRender('refetch'),
        ...inRender('refetch'),
        ...inRender('refetch'),
      ],
    },
    {
      name: 'call / apply / bind / Reflect.apply でその場で実行する関数の中でも報告する',
      filename: HOOK,
      code: `export const useReload = () => { ${QC} (() => { void qc.resetQueries(); }).call(undefined); (() => { void qc.removeQueries(); }).apply(undefined, []); (() => { void qc.cancelQueries(); }).bind(undefined)(); Reflect.apply(() => { void qc.refetchQueries(); }, undefined, []); ((() => { void qc.invalidateQueries(); }).call satisfies Fn)(undefined); (enabled ? (() => { qc.setQueryData(['c'], 1); }).bind(undefined) : noop)(); };`,
      errors: [
        ...inRender('resetQueries'),
        ...inRender('removeQueries'),
        ...inRender('cancelQueries'),
        ...inRender('refetchQueries'),
        ...inRender('invalidateQueries'),
        ...inRender('setQueryData'),
      ],
    },
    {
      name: 'レンダー中に実行されるコールバックを分岐で選んでも報告する',
      filename: HOOK,
      code: `export const useReload = (ids: readonly string[], enabled: boolean) => { ${QC} useMemo(enabled ? () => qc.resetQueries() : noop, []); ids.forEach(enabled ? () => qc.removeQueries() : noop); };`,
      errors: [...inRender('resetQueries'), ...inRender('removeQueries')],
    },
  ],
});
