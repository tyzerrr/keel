import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { noReactDataMutationRule } from './no-react-data-mutation.ts';

const ruleTester = newRuleTester();

const FILE = '/repo/apps/web/src/features/invoices/components/InvoiceList.tsx';
const one = [{ messageId: 'noReactDataMutation' }] as const;
const two = [{ messageId: 'noReactDataMutation' }, { messageId: 'noReactDataMutation' }] as const;

const HOOK_FILE = '/repo/apps/web/src/features/invoices/hooks/use-invoices.ts';

ruleTester.run('no-react-data-mutation', noReactDataMutationRule, {
  valid: [
    ...newBypassSnippets({
      target: 'copy',
      prelude: 'export const useList = (items: number[]) => { const copy = [...items];',
      use: (x) => `${x}.push(1); delete ${x}.total; };`,
      filename: HOOK_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container'],
    }),
    ...newBypassSnippets({
      target: 'items.concat',
      args: '1',
      prelude: 'export const useList = (items: number[]) => {',
      use: (call) => `return ${call}; };`,
      filename: HOOK_FILE,
      covers: ['wrapper', 'branch', 'member', 'invocation', 'receiver'],
    }),
    {
      name: '追跡対象を引数に渡すだけの push や、束縛しただけの push は報告しない',
      filename: HOOK_FILE,
      code: 'export const useList = (items: number[]) => { const copy = [...items]; copy.push.apply(copy, items); Reflect.apply(copy.push, copy, items); Object.assign({}, items); return items.push.bind(items); };',
    },
    {
      name: 'router.push を束縛して呼び出すのは画面遷移なので許可される',
      filename: HOOK_FILE,
      code: "export const useOpen = (router: Router) => { const push = router.push.bind(router); push('/x'); router.push.bind(router)('/y'); };",
    },
    {
      name: 'ローカルで定義した Object の assign は対象外',
      filename: HOOK_FILE,
      code: 'export const useList = (items: number[]) => { const Object = newRegistry(); Object.assign(items); };',
    },
    {
      name: 'スプレッド・slice・Array.from・structuredClone で作ったローカルコピーは変更できる',
      filename: FILE,
      code: 'export const List = ({ items }: Props) => { const copy = [...items]; copy.push(1); [...items].push(2); items.slice().splice(0, 1); Array.from(items).pop(); structuredClone(items).shift(); return copy; };',
    },
    {
      name: 'useRef の current 配列は変更できる',
      filename: FILE,
      code: 'export const View = () => { const buffer = useRef([]); buffer.current.push(1); useRef([]).current.push(2); return null; };',
    },
    {
      name: 'props の Map / Set API (.set / .add / .delete / .clear) は報告しない',
      filename: FILE,
      code: "export const View = ({ selection, cache }: Props) => { selection.clear(); selection.add(1); cache.set('a', 1); cache.delete('a'); return null; };",
    },
    {
      name: 'router / history / toast とその派生名の push は許可される',
      filename: FILE,
      code: "export const View = ({ router, history, toast, appRouter, browserHistory, errorToast }: Props) => { router.push('/x'); history.push('/y'); toast.push('info', 'z'); appRouter.push('/'); browserHistory.push('/'); errorToast.push('error', 'e'); return null; };\nexport const useNavigate = (navRouter: Router) => () => navRouter.push('/');",
    },
    {
      name: 'props や hook 引数の ref.current への代入は許可される',
      filename: FILE,
      code: 'export const Input = ({ inputRef }: Props) => { inputRef.current = null; return null; };\nexport const useMeasure = (ref: Ref, props: Props) => { ref.current = 1; props.boxRef.current = 2; };',
    },
    {
      name: 'forwardRef の第 2 引数 ref は props として扱わない',
      filename: FILE,
      code: 'export const Field = forwardRef((props: Props, ref) => { ref.current = 1; return null; });',
    },
    {
      name: 'コンポーネントでも hook でもない関数の引数は対象外',
      filename: FILE,
      code: 'export const appendAll = (items: number[]) => { items.push(1); items.sort(); return items; };\nconst rows = list.map((row) => { row.push(1); return row; });',
    },
    {
      name: '非破壊メソッドでの並べ替えは許可される',
      filename: FILE,
      code: 'export const List = ({ items }: Props) => { const [rows] = useState([]); return [items.toSorted(), rows.toReversed(), rows.with(0, 1)]; };',
    },
    {
      name: 'state のプロパティ代入は oxlint react/immutability に任せて報告しない',
      filename: FILE,
      code: "export const Form = () => { const [form] = useState({ name: '' }); form.name = 'x'; return null; };",
    },
    {
      name: 'クエリ結果の data 以外のプロパティは対象外',
      filename: FILE,
      code: 'export const View = () => { const query = useQuery(options); query.refetch(); const { status } = query; return status; };',
    },
    {
      name: 'モジュールスコープの配列は対象外',
      filename: FILE,
      code: 'const LOG: number[] = []; export const View = () => { LOG.push(1); return null; };',
    },
    {
      name: '追跡対象ではない配列の forEach の要素は対象外',
      filename: FILE,
      code: 'export const View = () => { const rows = [{ tags: [] }]; rows.forEach((row) => { row.tags.push(1); }); return null; };',
    },
    {
      name: 'テストファイルは対象外',
      filename: '/repo/apps/web/src/features/invoices/components/InvoiceList.test.tsx',
      code: 'export const View = ({ items }: Props) => { items.push(1); delete items.x; return null; };',
    },
    {
      name: 'useQueries の結果に対する refetch は許可される',
      filename: FILE,
      code: 'export const View = () => { const results = useQueries({ queries: [a] }); results[0]?.refetch(); return null; };',
    },
    {
      name: 'ref prop から取り出した current の要素は変更できる',
      filename: FILE,
      code: "export const Input = ({ inputRef }: Props) => { const el = inputRef.current; if (el !== null) { el.value = ''; } return null; };",
    },
    {
      name: 'ref / *Ref prop の current をローカル変数に取り出して変更できる',
      filename: FILE,
      code: 'export const BufferView = ({ ref, listRef }: Props) => { const node = ref.current; if (node) { node.scrollTop = 0; } const list = listRef.current; list.push(1); return null; };',
    },
    {
      name: 'ref の current を分割代入で取り出して変更できる',
      filename: FILE,
      code: "export const Scroller = ({ ref }: Props) => { const { current } = ref; if (current) { current.scrollTop = 0; } return null; };\nexport const useReset = (inputRef: Ref) => { const { current } = inputRef; if (current) { current.value = ''; } };",
    },
    {
      name: 'フォールバック付きでコピーした配列は変更できる',
      filename: FILE,
      code: "export const List = ({ rows }: Props) => { [...(rows ?? [])].push('x'); const copy = rows ? [...rows] : []; copy.push('y'); return null; };",
    },
    {
      name: 'const のキーで setter や data 以外を取り出した値は報告しない',
      filename: HOOK_FILE,
      code: "export const useRows = (opts: Options) => { const SETTER = '1'; const STATUS = 'status'; const tuple = useState([]); tuple[SETTER].push(1); const { [STATUS]: status } = useQuery(opts); status.push(1); };",
    },
  ],
  invalid: [
    ...newBypassCases({
      target: 'items',
      prelude: 'export const useList = (items: number[]) => {',
      use: (x) => `${x}.push(1); };`,
      filename: HOOK_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle'],
      except: ['reassignedAlias'],
      errors: one,
    }),
    ...newBypassCases({
      target: 'state.rows',
      prelude: 'export const useRows = () => { const [state] = useState({ rows: [] });',
      use: (x) => `delete ${x}.first; };`,
      filename: HOOK_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member'],
      except: ['reassignedAlias'],
      errors: one,
    }),
    ...newBypassCases({
      target: 'items',
      prelude: 'export const useList = (items: number[]) => {',
      use: (x) => `Object.assign(${x}, { total: 1 }); };`,
      filename: HOOK_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle'],
      except: ['reassignedAlias'],
      errors: one,
    }),
    ...newBypassCases({
      target: 'items.push',
      args: '1',
      prelude: 'export const useList = (items: number[]) => {',
      use: (call) => `${call}; };`,
      filename: HOOK_FILE,
      covers: ['wrapper', 'member', 'receiver'],
      except: ['destructured', 'destructuredLiteralKey', 'destructuredDefault'],
      errors: one,
    }),
    ...newBypassCases({
      target: 'Object.assign',
      args: 'items, { total: 1 }',
      prelude: 'export const useList = (items: number[]) => {',
      use: (call) => `${call}; };`,
      filename: HOOK_FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container', 'invocation'],
      errors: one,
    }),
    {
      name: '間接呼び出しの書き方ごとに、メソッド名と呼び出し方をメッセージに含める',
      filename: HOOK_FILE,
      code: 'export const useList = (items: number[]) => { const { push } = Array.prototype; items.pop(); push.call(items, 1); [].sort.apply(items, []); Reflect.apply(push, items, [1]); items.shift.bind(items)(); Object.assign.call(null, items, {}); };',
      errors: [
        'pop()',
        'push.call()',
        'sort.apply()',
        'Reflect.apply()',
        'shift.bind()',
        'Object.assign()',
      ].map((method) => ({
        messageId: 'noReactDataMutation',
        data: { origin: 'props', name: 'items', method },
      })),
    },
    {
      name: '算出キーの添字で取り出した useState の state も検出する',
      filename: HOOK_FILE,
      code: 'export const useRows = () => { const { [0]: rows } = useState([]); rows.push(1); useState([])[0].push(2); };',
      errors: two,
    },
    {
      name: 'useState の state に push すると検出する',
      filename: FILE,
      code: 'export const View = () => { const [items, setItems] = useState([]); items.push(1); return setItems; };',
      errors: one,
    },
    {
      name: '分割代入した props を sort / reverse で破壊すると検出する',
      filename: FILE,
      code: 'export const List = ({ items }: Props) => { items.sort(); items.reverse(); return null; };',
      errors: two,
    },
    {
      name: '分割代入していない props のネストした配列を破壊すると検出する',
      filename: FILE,
      code: 'export function List(props: Props) { props.items.copyWithin(0, 1); return null; }',
      errors: one,
    },
    {
      name: 'memo / forwardRef でラップしたコンポーネントの props も検出する',
      filename: FILE,
      code: 'export const List = memo(({ items }: Props) => { items.splice(0, 1); return null; });\nexport const Field = forwardRef((props: Props, ref) => { props.list.fill(0); return ref; });',
      errors: two,
    },
    {
      name: 'hook のすべての引数を追跡する',
      filename: FILE,
      code: 'export const useAppend = (list: number[], extra: number[]) => { list.push(1); extra.pop(); };',
      errors: two,
    },
    {
      name: 'useReducer / useOptimistic / useActionState の state を検出する',
      filename: FILE,
      code: 'export const View = () => { const [state] = useReducer(reducer, init); const [optimistic] = useOptimistic(list); const [result] = useActionState(action, []); state.items.unshift(1); optimistic.shift(); result.push(1); return null; };',
      errors: [
        { messageId: 'noReactDataMutation' },
        { messageId: 'noReactDataMutation' },
        { messageId: 'noReactDataMutation' },
      ],
    },
    {
      name: 'setState の updater 引数への push と代入を検出する',
      filename: FILE,
      code: "export const View = () => { const [items, setItems] = useState([]); const [form, setForm] = useState({}); setItems((prev) => { prev.push(1); return prev; }); setForm((prev) => { prev.name = 'x'; return prev; }); return [items, form]; };",
      errors: two,
    },
    {
      name: 'インラインの reducer の state 引数を検出する',
      filename: FILE,
      code: 'export const View = () => { const [state] = useReducer((current, action) => { current.list.push(action); return current; }, init); return state; };',
      errors: one,
    },
    {
      name: '名前付き reducer (関数宣言と const) の state 引数を検出する',
      filename: FILE,
      code: 'function reducer(state, action) { state.items.push(action); return state; }\nconst other = (state, action) => { delete state.cache; return state; };\nexport const View = () => { const [a] = useReducer(reducer, init); const [b] = useReducer(other, init); return [a, b]; };',
      errors: two,
    },
    {
      name: 'useMemo の結果を破壊すると検出する',
      filename: FILE,
      code: 'export const List = ({ items }: Props) => { const sorted = useMemo(() => items, [items]); sorted.sort(); return sorted; };',
      errors: one,
    },
    {
      name: 'useQuery 系の data を破壊すると検出する',
      filename: FILE,
      code: 'export const View = () => { const { data } = useQuery(a); const query = useSuspenseQuery(b); const { data: pages } = useInfiniteQuery(c); data.items.push(1); query.data.list.splice(0, 1); pages.pages.reverse(); const d = query.data; d.list.pop(); return null; };',
      errors: [
        { messageId: 'noReactDataMutation' },
        { messageId: 'noReactDataMutation' },
        { messageId: 'noReactDataMutation' },
        { messageId: 'noReactDataMutation' },
      ],
    },
    {
      name: 'setQueryData / setQueriesData の updater 引数の破壊と代入を検出する',
      filename: FILE,
      code: "export const useAdd = (queryClient: QueryClient) => () => { queryClient.setQueryData(['k'], (old) => { old.items.push(1); return old; }); queryClient.setQueriesData({ queryKey: ['k'] }, (old) => { old.total = 1; return old; }); };",
      errors: two,
    },
    {
      name: '追跡対象の forEach / map / filter のコールバック要素を検出する',
      filename: FILE,
      code: "export const List = ({ items }: Props) => { items.forEach((item) => { item.tags.push('x'); }); const [state] = useState({ rows: [] }); state.rows.map((row) => { row.selected = true; return row; }); items.filter((item) => { delete item.draft; return true; }); return null; };",
      errors: [
        { messageId: 'noReactDataMutation' },
        { messageId: 'noReactDataMutation' },
        { messageId: 'noReactDataMutation' },
      ],
    },
    {
      name: 'ローカル変数への分割代入と別名を経由しても検出する',
      filename: FILE,
      code: 'export const View = () => { const [state] = useState({ list: [] }); const { list } = state; const l2 = list; l2.push(1); return null; };',
      errors: one,
    },
    {
      name: 'オプショナルチェーンとブラケット記法のメソッド呼び出しを検出する',
      filename: FILE,
      code: "export const List = ({ items, groups }: Props) => { items?.push(1); groups['sort'](); return null; };",
      errors: two,
    },
    {
      name: 'Array.prototype の call / apply と Reflect.apply による破壊を検出する',
      filename: FILE,
      code: 'export const List = ({ items }: Props) => { Array.prototype.push.call(items, 1); [].splice.apply(items, [0, 1]); Reflect.apply(Array.prototype.pop, items, []); return null; };',
      errors: [
        { messageId: 'noReactDataMutation' },
        { messageId: 'noReactDataMutation' },
        { messageId: 'noReactDataMutation' },
      ],
    },
    {
      name: 'Object.assign の第 1 引数に追跡対象を渡すと検出する',
      filename: FILE,
      code: "export const View = ({ style }: Props) => { const [form] = useState({}); Object.assign(style, { color: 'red' }); Object.assign(form, { a: 1 }); return Object.assign({}, style); };",
      errors: two,
    },
    {
      name: 'delete による props / state のプロパティ削除を検出する',
      filename: FILE,
      code: 'export const View = (props: Props) => { const [state] = useState({ cache: {} }); delete props.extra; delete state.cache[props.key]; return null; };',
      errors: two,
    },
    {
      name: 'props のプロパティ・添字への代入とインクリメントを検出する',
      filename: FILE,
      code: "export const View = (props: Props) => { const { items } = props; props.name = 'x'; items[0] = 1; props.count++; return null; };",
      errors: [
        { messageId: 'noReactDataMutation' },
        { messageId: 'noReactDataMutation' },
        { messageId: 'noReactDataMutation' },
      ],
    },
    {
      name: 'router 以外の名前の props.push は検出する',
      filename: FILE,
      code: 'export const View = ({ routes }: Props) => { routes.push(1); return null; };',
      errors: one,
    },
    {
      name: 'useSuspenseQueries のタプル分割代入から data を破壊すると検出する',
      filename: FILE,
      code: "export const View = () => { const [usersQuery] = useSuspenseQueries({ queries: [a] }); const [{ data: roles }] = useSuspenseQueries({ queries: [b] }); usersQuery.data.items.push(1); roles.push('admin'); return null; };",
      errors: two,
    },
    {
      name: 'useQueries の添字アクセス・forEach・配列自体への push を検出する',
      filename: FILE,
      code: 'export const View = () => { const results = useQueries({ queries: [a] }); results[0]?.data?.items.push(1); results.forEach((r) => { r.data?.items.push(2); }); results.push(x); return null; };',
      errors: [
        { messageId: 'noReactDataMutation' },
        { messageId: 'noReactDataMutation' },
        { messageId: 'noReactDataMutation' },
      ],
    },
    {
      name: 'useSuspenseQuery(opts).data を直接参照して破壊すると検出する',
      filename: FILE,
      code: 'export const View = () => { const invoices = useSuspenseQuery(opts).data; invoices.push(1); useSuspenseQuery(opts).data.items.push(1); return null; };',
      errors: two,
    },
    {
      name: '名前付きの setQueryData / setQueriesData / setState updater を検出する',
      filename: FILE,
      code: "const append = (old: Data | undefined) => { old?.items.push(1); return old; };\nconst markTotal = (old: Data) => { old.total = 1; return old; };\nfunction appendOne(prev: number[]) { prev.push(1); return prev; }\nexport const useAdd = (queryClient: QueryClient) => () => { queryClient.setQueryData(['invoices'], append); queryClient.setQueriesData({ queryKey: ['invoices'] }, markTotal); };\nexport const View = () => { const [items, setItems] = useState([]); setItems(appendOne); return items; };",
      errors: [
        { messageId: 'noReactDataMutation' },
        { messageId: 'noReactDataMutation' },
        { messageId: 'noReactDataMutation' },
      ],
    },
    {
      name: '識別子として受け取った setQueryData の updater を検出する',
      filename: FILE,
      code: "export const useAdd = ({ setQueryData }: QueryClient) => () => { setQueryData(['items'], (old) => { old.items.push(1); return old; }); };",
      errors: one,
    },
    {
      name: 'satisfies で包んだコンポーネントと updater を検出する',
      filename: FILE,
      code: "export const List = (({ rows }: Props) => { rows.push('x'); return null; }) satisfies FC<Props>;\nexport const Memo = memo(({ rows }: Props) => { rows.push('x'); return null; }) satisfies NamedExoticComponent<Props>;\nexport const useAdd = (queryClient: QueryClient) => () => { queryClient.setQueryData(['items'], ((old) => { old.items.push(1); return old; }) satisfies Updater); };",
      errors: [
        { messageId: 'noReactDataMutation' },
        { messageId: 'noReactDataMutation' },
        { messageId: 'noReactDataMutation' },
      ],
    },
    {
      name: '?? / 三項演算子のフォールバックを経由した破壊を検出する',
      filename: FILE,
      code: "export const useAdd = (queryClient: QueryClient) => () => { queryClient.setQueryData(['k'], (old) => { const list = old ?? []; list.push(1); return list; }); };\nexport const List = ({ rows, fallback }: Props) => { (rows ?? []).push('x'); const pick = rows.length > 0 ? rows : fallback; pick.sort(); return null; };",
      errors: [
        { messageId: 'noReactDataMutation' },
        { messageId: 'noReactDataMutation' },
        { messageId: 'noReactDataMutation' },
      ],
    },
    {
      name: '分割代入の左辺での props 要素の書き換えを検出する',
      filename: FILE,
      code: 'export const List = ({ rows }: Props) => { [rows[0], rows[1]] = [rows[1], rows[0]]; return null; };\nexport const Form = (props: Props, next: Next) => { ({ name: props.name } = next); return null; };',
      errors: two,
    },
    ...newBypassCases({
      target: 'query.data',
      prelude: 'export const useRows = (opts: Options) => { const query = useQuery(opts);',
      use: (x) => `${x}.push(1); };`,
      filename: HOOK_FILE,
      covers: ['member'],
      errors: one,
    }),
    ...newBypassCases({
      target: 'items.forEach',
      args: "(item) => { item.tags.push('x'); }",
      prelude: 'export const useTags = (items: Item[]) => {',
      use: (call) => `${call}; };`,
      filename: HOOK_FILE,
      covers: ['member'],
      except: ['destructured', 'destructuredLiteralKey', 'destructuredDefault'],
      errors: one,
    }),
    {
      name: 'const のキーやラッパーで包んだ添字で取り出した useState の state も検出する',
      filename: HOOK_FILE,
      code: "export const useRows = () => { const KEY = '0'; const tuple = useState([]); tuple[KEY].push(1); const { [KEY]: a } = useState([]); a.push(2); const { [(0, 0)]: b } = useState([]); b.push(3); useState([])[0 as const].push(4); };",
      errors: [...two, ...two],
    },
    {
      name: 'Object.assign と配列の破壊的メソッドのどちらにもなる呼び出しは、配列側の破壊も検出する',
      filename: HOOK_FILE,
      code: 'export const useList = (items: number[], cond: boolean) => { let fn = Object.assign; fn = Array.prototype.push; fn.call(items, 1); (cond ? Object.assign : Array.prototype.push).call(items, 1); const either = cond ? Object.assign : Array.prototype.push; const bound = either.bind(items, 1); bound(); };',
      errors: ['push.call()', 'push.call()', 'push.bind()'].map((method) => ({
        messageId: 'noReactDataMutation',
        data: { origin: 'props', name: 'items', method },
      })),
    },
  ],
});
