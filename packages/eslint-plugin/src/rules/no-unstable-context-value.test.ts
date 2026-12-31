import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { noUnstableContextValueRule } from './no-unstable-context-value.ts';

const ruleTester = newRuleTester();

const FILE = '/repo/apps/web/src/shared/theme/theme-provider.tsx';
const CTX = 'const Ctx = createContext(null);\n';
const COMPONENT = 'export const P = ({ a, input, enabled, fallback }: Props) => {';
const one = [{ messageId: 'noUnstableContextValue' }] as const;

const inProvider = (body: string, value: string): string =>
  `${CTX}export const Provider = ({ children, a, b }: Props) => {\n${body}\nreturn <Ctx value={${value}}>{children}</Ctx>;\n};`;

ruleTester.run('no-unstable-context-value', noUnstableContextValueRule, {
  valid: [
    ...newBypassSnippets({
      target: 'STABLE',
      prelude: `${CTX}const STABLE = { a: 1 }; ${COMPONENT}`,
      use: (x) => `return createElement(Ctx, { value: ${x} }); };`,
      filename: FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container'],
      except: ['nullishEmptyObject', 'cyclicMethodCall'],
    }),
    ...newBypassSnippets({
      target: 'Select',
      prelude: `import { Select } from './select'; ${COMPONENT}`,
      use: (x) => `return createElement(${x}, { value: [a] }); };`,
      filename: FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container'],
    }),
    ...newBypassSnippets({
      target: 'React.createElement',
      args: 'Ctx, { value: a }',
      prelude: `${CTX}${COMPONENT}`,
      use: (call) => `return ${call}; };`,
      filename: FILE,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container', 'invocation'],
    }),
    {
      name: '関数の中で 1 回だけ代入するモジュールスコープの変数は、レンダーごとの生成とみなさない',
      filename: FILE,
      code: `${CTX}let client; let sharedProps; const init = () => { client = new Client(); sharedProps = { value: { a: 1 } }; };\nexport const P = ({ children }: Props) => <><Ctx value={client}>{children}</Ctx><Ctx {...sharedProps}>{children}</Ctx></>;`,
    },
    {
      name: 'props から取り出した同名の関数の戻り値は、配列メソッドの結果とみなさない',
      filename: FILE,
      code: `${CTX}export const P = ({ filter, children }: Props) => <Ctx value={filter(1)}>{children}</Ctx>;`,
    },
    {
      name: '同じ変数へ何度も再代入していても、現実的な時間で判定が終わる',
      filename: FILE,
      code: inProvider(`let v = a; let w = b; ${'v = v ?? w; w = w ?? v; '.repeat(30)}`, 'v'),
    },
    {
      name: 'useMemo / useCallback で安定化した値は許可される',
      filename: FILE,
      code: `${CTX}export const P = ({ a, children }: Props) => { const value = useMemo(() => ({ a }), [a]); const onSave = useCallback(() => a, [a]); return <Ctx value={value}><Ctx.Provider value={onSave}>{children}</Ctx.Provider></Ctx>; };`,
    },
    {
      name: 'useState から分割代入した state は許可される',
      filename: FILE,
      code: inProvider(
        'const [state] = useState(0); const [items] = useReducer(reducer, []);',
        'state ?? items',
      ),
    },
    {
      name: 'モジュールスコープの定数は許可される',
      filename: FILE,
      code: `${CTX}const DEFAULT_VALUE = { a: 1 };\nfunction noop() {}\nexport const P = ({ children }: Props) => <Ctx value={DEFAULT_VALUE}><Ctx.Provider value={noop}>{children}</Ctx.Provider></Ctx>;`,
    },
    {
      name: 'プリミティブと slice / concat の結果は許可される',
      filename: FILE,
      code: `${CTX}export const P = ({ id, children }: Props) => <><Ctx value={1}>{children}</Ctx><Ctx value="x">{children}</Ctx><Ctx value={\`id-\${id}\`}>{children}</Ctx><Ctx value={id.slice(0, 8)}>{children}</Ctx><Ctx value={id.concat('-x')}>{children}</Ctx><Ctx value={null}>{children}</Ctx></>;`,
    },
    {
      name: 'コンポーネントの props はそのまま渡せる',
      filename: FILE,
      code: `${CTX}export const A = ({ value, children }: Props) => <Ctx value={value}>{children}</Ctx>;\nexport const B = (props: Props) => <Ctx.Provider value={props.value}>{props.children}</Ctx.Provider>;`,
    },
    {
      name: 'Context ではないコンポーネントや要素の value は対象外',
      filename: FILE,
      code: `export const Form = ({ a }: Props) => <><Select value={{ a }} /><option value={[a]} /><Form.Field value={{ a }} /><ThemeProvider value={{ a }} /></>;\nexport const el = createElement('div', { value: {} });`,
    },
    {
      name: 'type import した Context 名は追跡しない',
      filename: FILE,
      code: "import type { ThemeContext } from './theme';\nexport const P = ({ ThemeContext: Local }: Props) => <Local value={{}} />;",
    },
    {
      name: '安定した値を spread で渡すのは許可される',
      filename: FILE,
      code: `${CTX}const STATIC_PROPS = { value: 1 };\nexport const P = ({ a, children }: Props) => { const value = useMemo(() => ({ a }), [a]); const props = { value }; return <><Ctx {...props}>{children}</Ctx><Ctx {...STATIC_PROPS}>{children}</Ctx></>; };`,
    },
    {
      name: 'モジュール読み込み時に 1 回だけ評価される値は報告しない',
      filename: FILE,
      code: `${CTX}const STATIC_PROPS = { value: { a: 1 } };\nexport const tree = <Ctx value={{ a: 1 }} />;\nexport const el = createElement(Ctx, STATIC_PROPS);\nexport const P = ({ children }: Props) => <Ctx {...STATIC_PROPS}>{children}</Ctx>;\ncreateRoot(root).render(<Ctx value={[1]}><App /></Ctx>);`,
    },
    {
      name: 'for...of / for...in の反復変数は反復元の式として扱わない',
      filename: FILE,
      code: `${CTX}export const List = ({ xs, map }: Props) => { const out = []; for (const x of xs.filter(Boolean)) { out.push(<Ctx value={x} />); } for (const key in Object.fromEntries(map)) { out.push(<Ctx value={key} />); } return out; };`,
    },
    {
      name: 'bind した普通の関数を呼び出した戻り値は、新しい参照とみなさない',
      filename: FILE,
      code: `${CTX}export const P = ({ fn }: Props) => { const bound = fn.bind(null); return <Ctx value={bound()} />; };`,
    },
    {
      name: 'props から取り出した同名の関数は、取り出し方を変えても配列メソッドとみなさない',
      filename: FILE,
      code: `${CTX}export const P = (props: Props) => { const { filter } = props; const map = props.map; return <><Ctx value={filter(1)} /><Ctx value={map(1)} /></>; }; export const Q = ({ filter }: Props) => <Ctx value={filter.call(null, 1)} />;`,
    },
    {
      name: '配列の分割代入では、同じ配列の別の位置にある新しい参照を value とみなさない',
      filename: FILE,
      code: `${CTX}export const P = ({ a }: Props) => { const [first, second] = [...[1, 2], {}]; let [x, y] = [a, {}]; return <><Ctx value={second}>{first}</Ctx><Ctx value={x}>{y}</Ctx></>; };`,
    },
    {
      name: '後ろに書いた安定した value で上書きする props と、自身を展開する props は許可される',
      filename: FILE,
      code: `${CTX}export const P = ({ a, stable }: Props) => { const base = { value: { a } }; let p = { value: a }; p = { ...p }; return <><Ctx {...{ ...base, value: stable }} /><Ctx {...p} /></>; };`,
    },
  ],
  invalid: [
    ...newBypassCases({
      target: '[a]',
      prelude: `${CTX}${COMPONENT}`,
      use: (x) => `return createElement(Ctx, { value: ${x} }); };`,
      filename: FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container'],
      errors: one,
    }),
    ...newBypassCases({
      target: 'React.createContext(null)',
      prelude: COMPONENT,
      use: (x) => `return createElement(${x}, { value: [a] }); };`,
      filename: FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container'],
      errors: one,
    }),
    ...newBypassCases({
      target: 'Ctx.Provider',
      prelude: `${CTX}${COMPONENT}`,
      use: (x) => `return createElement(${x}, { value: [a] }); };`,
      filename: FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container'],
      errors: one,
    }),
    ...newBypassCases({
      target: 'React.createElement',
      args: 'Ctx, { value: [a] }',
      prelude: `${CTX}${COMPONENT}`,
      use: (call) => `return ${call}; };`,
      filename: FILE,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container', 'invocation'],
      errors: one,
    }),
    ...newBypassCases({
      target: '{ value: [a] }',
      prelude: `${CTX}${COMPONENT}`,
      use: (x) => `return <Ctx {...${x}} />; };`,
      filename: FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container'],
      errors: one,
    }),
    ...newBypassCases({
      target: 'Object.assign',
      args: '{}, a',
      prelude: `${CTX}${COMPONENT}`,
      use: (call) => `return <Ctx value={${call}} />; };`,
      filename: FILE,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container', 'invocation'],
      errors: [{ messageId: 'noUnstableContextValue', data: { kind: 'assign() の結果' } }],
    }),
    {
      name: '再代入した let や import の別名を JSX のタグに使っても検出する',
      filename: FILE,
      code: "import Theme, { AuthContext } from './contexts';\nimport ThemeCtx from './theme';\nexport const P = ({ a }: Props) => { let Alias = Theme; Alias = AuthContext.Provider; const Other = ThemeCtx!; return <><Alias value={{ a }} /><Other value={{ a }} /></>; };",
      errors: [{ messageId: 'noUnstableContextValue' }, { messageId: 'noUnstableContextValue' }],
    },
    {
      name: 'let の分割代入・分割代入での再代入・引数の既定値と再代入も検出する',
      filename: FILE,
      code: `${CTX}export const P = ({ a, d = {}, e }: Props) => { let { x } = { x: { a } }; let y; ({ y } = { y: { a } }); e = [a]; return <><Ctx value={x} /><Ctx value={y} /><Ctx value={d} /><Ctx value={e} /></>; };`,
      errors: Array.from({ length: 4 }, () => ({ messageId: 'noUnstableContextValue' as const })),
    },
    {
      name: 'bind した配列メソッドの呼び出しや const のキーで読んだメソッドも検出する',
      filename: FILE,
      code: `${CTX}const KEY = 'filter';\nexport const P = ({ xs, fn }: Props) => <><Ctx value={xs.map.call(xs, fn)} /><Ctx value={xs.map.bind(xs)(fn)} /><Ctx value={xs[KEY](fn)} /></>;`,
      errors: [
        { messageId: 'noUnstableContextValue', data: { kind: 'map() の結果' } },
        { messageId: 'noUnstableContextValue', data: { kind: 'map() の結果' } },
        { messageId: 'noUnstableContextValue', data: { kind: 'filter() の結果' } },
      ],
    },
    {
      name: 'オブジェクトリテラルを直接渡すと検出する',
      filename: FILE,
      code: inProvider('', '{ a }'),
      errors: one,
    },
    {
      name: '配列・関数・new・RegExp・JSX・class を直接渡すと検出する',
      filename: FILE,
      code: `${CTX}export const P = ({ a, children }: Props) => <><Ctx value={[a]}>{children}</Ctx><Ctx value={() => a}>{children}</Ctx><Ctx value={function f() { return a; }}>{children}</Ctx><Ctx value={new Map()}>{children}</Ctx><Ctx value={/x/}>{children}</Ctx><Ctx value={<span />}>{children}</Ctx><Ctx value={class {}}>{children}</Ctx></>;`,
      errors: Array.from({ length: 7 }, () => ({ messageId: 'noUnstableContextValue' as const })),
    },
    {
      name: '三項演算子と論理演算子のどちらかの枝が不安定なら検出する',
      filename: FILE,
      code: `${CTX}const DEFAULT_VALUE = {};\nexport const P = ({ a, v, children }: Props) => <><Ctx value={a ? { a } : DEFAULT_VALUE}>{children}</Ctx><Ctx value={v ?? {}}>{children}</Ctx><Ctx value={v || []}>{children}</Ctx><Ctx value={v && (() => v)}>{children}</Ctx></>;`,
      errors: Array.from({ length: 4 }, () => ({ messageId: 'noUnstableContextValue' as const })),
    },
    {
      name: '分割代入していない useState / useReducer のタプルを検出する',
      filename: FILE,
      code: `${CTX}export const P = ({ children }: Props) => { const pair = useState(0); const store = useReducer(reducer, []); return <><Ctx value={pair}>{children}</Ctx><Ctx value={store}>{children}</Ctx></>; };`,
      errors: [{ messageId: 'noUnstableContextValue' }, { messageId: 'noUnstableContextValue' }],
    },
    {
      name: '新しい参照を返す呼び出しを検出する',
      filename: FILE,
      code: `${CTX}export const P = ({ a, xs, fn, children }: Props) => <><Ctx value={Object.assign({}, a)} /><Ctx value={Object.fromEntries(xs)} /><Ctx value={Object.create(null)} /><Ctx value={Array.from(xs)} /><Ctx value={Array.of(1)} /><Ctx value={structuredClone(a)} /><Ctx value={xs.map(fn)} /><Ctx value={xs.filter(fn)} /><Ctx value={xs.flatMap(fn)} /><Ctx value={xs.toSorted()} /><Ctx value={xs.toReversed()} /><Ctx value={xs.toSpliced(0, 1)} /><Ctx value={xs.with(0, 1)} /><Ctx value={fn.bind(null)} />{children}</>;`,
      errors: Array.from({ length: 14 }, () => ({ messageId: 'noUnstableContextValue' as const })),
    },
    {
      name: 'レンダー中に作ったローカル変数・let の再代入・分割代入を検出する',
      filename: FILE,
      code: `${CTX}const DEFAULT_VALUE = {};\nexport const P = ({ a, children }: Props) => { const v = { a }; let w = DEFAULT_VALUE; w = { a }; const { x } = { x: { a } }; const [y] = [[a]]; return <><Ctx value={v}>{children}</Ctx><Ctx value={w}>{children}</Ctx><Ctx value={x}>{children}</Ctx><Ctx value={y}>{children}</Ctx></>; };`,
      errors: Array.from({ length: 4 }, () => ({ messageId: 'noUnstableContextValue' as const })),
    },
    {
      name: 'コンポーネント内で宣言した関数を検出する',
      filename: FILE,
      code: inProvider('function handle() { return a; }', 'handle'),
      errors: one,
    },
    {
      name: 'as / satisfies / 非 null アサーションを挟んでも検出する',
      filename: FILE,
      code: `${CTX}export const P = ({ a, children }: Props) => <><Ctx value={{ a } as Value}>{children}</Ctx><Ctx value={{ a } satisfies Value}>{children}</Ctx><Ctx value={[a]!}>{children}</Ctx></>;`,
      errors: Array.from({ length: 3 }, () => ({ messageId: 'noUnstableContextValue' as const })),
    },
    {
      name: 'React.createContext・別名・分割代入した Provider を検出する',
      filename: FILE,
      code: 'const A = React.createContext(null);\nconst B = A;\nconst { Provider: P } = A;\nconst { Provider } = B;\nconst Q = A.Provider;\nexport const View = ({ a, children }: Props) => <><B value={{ a }}>{children}</B><P value={{ a }}>{children}</P><Provider value={{ a }}>{children}</Provider><Q value={{ a }}>{children}</Q></>;',
      errors: Array.from({ length: 4 }, () => ({ messageId: 'noUnstableContextValue' as const })),
    },
    {
      name: 'import した *Context / *Ctx と名前空間の XContext を検出する',
      filename: FILE,
      code: "import { ThemeContext } from './theme';\nimport { AuthCtx as Auth } from './auth';\nimport * as Ns from './contexts';\nexport const View = ({ a, children }: Props) => <><ThemeContext value={{ a }}>{children}</ThemeContext><Auth value={{ a }}>{children}</Auth><Ns.SessionContext value={{ a }}>{children}</Ns.SessionContext></>;",
      errors: Array.from({ length: 3 }, () => ({ messageId: 'noUnstableContextValue' as const })),
    },
    {
      name: 'インライン spread とローカルの props オブジェクトの spread を検出する',
      filename: FILE,
      code: inProvider('const props = { value: { a } };', 'null} {...{ value: [a] }} {...props'),
      errors: [{ messageId: 'noUnstableContextValue' }, { messageId: 'noUnstableContextValue' }],
    },
    {
      name: 'createElement / jsx / jsxs / jsxDEV 経由の Provider を検出する',
      filename: FILE,
      code: `${CTX}export const View = ({ a }: Props) => { const props = { value: [a] }; return [createElement(Ctx.Provider, { value: { a } }), React.createElement(Ctx, { value: [a] }), jsx(Ctx, { value: {} }), jsxs(Ctx, { value: () => a }), jsxDEV(Ctx, { value: new Set() }), createElement(Ctx, props)]; };`,
      errors: Array.from({ length: 6 }, () => ({ messageId: 'noUnstableContextValue' as const })),
    },
    {
      name: 'rest 要素は毎レンダー新しいオブジェクト / 配列になるため検出する',
      filename: FILE,
      code: `${CTX}export const A = ({ children, ...value }: Props) => <Ctx value={value}>{children}</Ctx>;\nexport const B = (props: Props) => { const { children, ...value } = props; const [first, ...others] = props.xs; return <><Ctx value={value}>{children}</Ctx><Ctx value={others}>{first}</Ctx></>; };`,
      errors: [
        { messageId: 'noUnstableContextValue', data: { kind: 'rest 要素' } },
        { messageId: 'noUnstableContextValue', data: { kind: 'rest 要素' } },
        { messageId: 'noUnstableContextValue', data: { kind: 'rest 要素' } },
      ],
    },
    {
      name: 'Object.keys / values / entries と flat() の結果を検出する',
      filename: FILE,
      code: `${CTX}export const P = ({ a, xs, children }: Props) => <><Ctx value={Object.keys(a)}>{children}</Ctx><Ctx value={Object.values(a)}>{children}</Ctx><Ctx value={Object.entries(a)}>{children}</Ctx><Ctx value={xs.flat()}>{children}</Ctx></>;`,
      errors: [
        { messageId: 'noUnstableContextValue', data: { kind: 'keys() の結果' } },
        { messageId: 'noUnstableContextValue', data: { kind: 'values() の結果' } },
        { messageId: 'noUnstableContextValue', data: { kind: 'entries() の結果' } },
        { messageId: 'noUnstableContextValue', data: { kind: 'flat() の結果' } },
      ],
    },
    ...newBypassCases({
      target: 'React.createContext',
      args: 'null',
      prelude: COMPONENT,
      use: (call) => `const Made = ${call}; return <Made value={[a]} />; };`,
      filename: FILE,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container', 'invocation'],
      errors: one,
    }),
    ...newBypassCases({
      target: 'React.useState',
      args: '0',
      prelude: `${CTX}${COMPONENT}`,
      use: (call) => `return <Ctx value={${call}} />; };`,
      filename: FILE,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container', 'invocation'],
      errors: [
        { messageId: 'noUnstableContextValue', data: { kind: '分割代入していない state タプル' } },
      ],
    }),
    {
      name: '別名で import した createContext / useState も検出する',
      filename: FILE,
      code: "import { createContext as makeCtx, useState as useS } from 'react';\nconst Made = makeCtx(null);\nexport const P = ({ a }: Props) => <><Made value={{ a }} /><Made value={useS(0)} /></>;",
      errors: [
        { messageId: 'noUnstableContextValue', data: { kind: 'オブジェクトリテラル' } },
        { messageId: 'noUnstableContextValue', data: { kind: '分割代入していない state タプル' } },
      ],
    },
    {
      name: '変数へ退避した配列メソッドや bind を間接的に呼び出した結果も検出する',
      filename: FILE,
      code: `${CTX}export const P = ({ xs, fn }: Props) => { const bound = xs.map.bind(xs); const m = xs.map; const b = fn.bind; return <><Ctx value={bound(fn)} /><Ctx value={m.call(xs, fn)} /><Ctx value={Reflect.apply(m, xs, [fn])} /><Ctx value={b.call(fn, null)} /></>; };`,
      errors: ['map', 'map', 'map', 'bind'].map((name) => ({
        messageId: 'noUnstableContextValue' as const,
        data: { kind: `${name}() の結果` },
      })),
    },
    {
      name: '配列の分割代入では、既定値・同じ位置の値・位置が決まらない値を検出する',
      filename: FILE,
      code: `${CTX}export const P = ({ a, xs }: Props) => { let [x = {}] = [a]; const [, y] = [...[1], {}]; const [, z] = [...xs, a, {}]; return <><Ctx value={x} /><Ctx value={y} /><Ctx value={z} /></>; };`,
      errors: Array.from({ length: 3 }, () => ({ messageId: 'noUnstableContextValue' as const })),
    },
    {
      name: 'スプレッドや const のキーを含む props からも value を取り出して検出する',
      filename: FILE,
      code: `${CTX}const KEY = 'value';\nexport const P = ({ a, rest }: Props) => { const base = { value: { a } }; return [createElement(Ctx, { value: { a }, ...rest }), createElement(Ctx, { ...base, children: null }), <Ctx {...{ ...base }} />, createElement(Ctx, { [KEY]: { a } }), <Ctx {...{ [KEY]: { a } }} />]; };`,
      errors: Array.from({ length: 5 }, () => ({ messageId: 'noUnstableContextValue' as const })),
    },
    {
      name: 'JSX のあるファイルで React から得た値を通しても見逃さない',
      filename: '/repo/apps/web/src/features/invoices/InvoicePage.tsx',
      code: "import React from 'react'; export const P = ({ a }: Props) => { const renderer = React.useContext(RendererContext); return renderer.createElement(InvoiceContext.Provider, { value: [a] }); }; export const View = () => <i />;",
      errors: [{ messageId: 'noUnstableContextValue' }],
    },
  ],
});
