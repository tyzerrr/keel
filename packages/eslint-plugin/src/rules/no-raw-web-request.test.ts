import { describe, expect, it } from 'vitest';
import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { noRawWebRequestRule } from './no-raw-web-request.ts';

const ruleTester = newRuleTester();

const FILE = '/repo/apps/web/src/features/clients/components/ClientsList.tsx';
const API_CLIENT = '/repo/apps/web/src/shared/api-client.ts';
const raw = (name: string) => ({ messageId: 'noRawWebRequest', data: { name } }) as const;
const DYNAMIC = { messageId: 'noDynamicGlobalAccess' } as const;
const ESCAPED = { messageId: 'noEscapedGlobalObject' } as const;

describe('no-raw-web-request のメッセージ', () => {
  it('代わりに使う apiGet と apiMutation、置き場所を案内する', () => {
    const message = noRawWebRequestRule.meta.messages.noRawWebRequest;
    expect(message).toContain('apiGet');
    expect(message).toContain('apiMutation');
    expect(message).toContain('features/<機能>/api.ts');
  });
});

ruleTester.run('no-raw-web-request', noRawWebRequestRule, {
  valid: [
    ...newBypassSnippets({
      target: 'client.fetch',
      use: (x) => `export const load = async () => ${x}('/api/clients');`,
      prelude: "import { client } from './client.ts';",
      filename: FILE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container'],
    }),
    {
      name: '@keel/ui の apiGet を使う',
      filename: FILE,
      code: "import { apiGet } from '@keel/ui'; export const load = () => apiGet({ path: '/api/clients', schema });",
    },
    {
      name: '同名のローカル変数・引数・import は対象外',
      filename: FILE,
      code: "import { fetch as load } from './local.ts'; export const a = (fetch: () => void) => fetch(); export const b = () => { const XMLHttpRequest = load; return XMLHttpRequest(); };",
    },
    {
      name: 'プロパティ名としての fetch と、query の refetch / fetchQuery は対象外',
      filename: FILE,
      code: 'export const a = { fetch: 1 }; export const b = () => [query.refetch(), qc.fetchQuery(options), box.fetch];',
    },
    {
      name: '型の位置の fetch と typeof による存在確認は対象外',
      filename: FILE,
      code: "export type Send = typeof fetch; export const has = typeof fetch === 'function' && typeof globalThis.fetch === 'function';",
    },
    {
      name: 'グローバルオブジェクトの通信以外の利用は対象外',
      filename: FILE,
      code: "const root = globalThis; const { document: doc, localStorage } = window; export const a = () => { window.addEventListener('resize', run); root['location'].reload(); }; const b = typeof window === 'undefined' ? null : window; export const c = (event) => event.source === window && 'x' in window;",
    },
    {
      name: 'グローバルオブジェクトから必要なプロパティだけを取り出して export する',
      filename: FILE,
      code: 'export const { localStorage } = window; export const doc = document.defaultView?.document; export const store = (box: Box) => { box.storage = window.localStorage; ({ localStorage: box.storage } = window); };',
    },
    {
      name: 'parent・top・frames・opener という名前のローカル変数とプロパティは対象外',
      filename: FILE,
      code: 'export const a = (node: { parent: { fetch: () => void } }) => node.parent.fetch(); export const b = () => { const parent = getParent(); return send(parent.fetch()); }; export const c = (top: Store, key: string) => [top.fetch(), top[key], send(top)]; export const d = (rect: DOMRect) => send(rect.top);',
    },
    {
      name: '別ウィンドウの参照の、通信以外の利用は対象外',
      filename: FILE,
      code: "export const a = () => window.top === window && window.frames.length; export const b = () => window.parent.postMessage('x', origin); export const c = (frame: HTMLIFrameElement) => frame.contentWindow?.focus();",
    },
    {
      name: '値として束縛した同名の識別子は、グローバルではないので対象外',
      filename: FILE,
      code: "import { WebSocket } from './socket.ts'; type EventSource = { id: string }; export const a = () => new WebSocket('/x'); export const b = (source: EventSource) => source.id; export const c = <T,>(fetch: (x: T) => T, x: T) => fetch(x);",
    },
    {
      name: 'グローバルオブジェクト以外の動的キーの分割代入は対象外',
      filename: FILE,
      code: 'export const a = (key: string, { [key]: held } = defaults) => held; export const b = (key: string) => { const { items: { [key]: item } } = store; let last; ({ [key]: last } = store); return [item, last]; };',
    },
    {
      name: '通信以外の navigator の利用は対象外',
      filename: FILE,
      code: 'export const a = () => [navigator.language, navigator.clipboard.writeText(text)];',
    },
    {
      name: 'テスト・API 側・web の src の外は対象外',
      filename: '/repo/apps/web/src/features/clients/api.test.ts',
      code: "vi.spyOn(globalThis, 'fetch'); fetch('/api/clients');",
    },
    { filename: '/repo/apps/api/src/main.ts', code: "fetch('https://example.com');" },
    { filename: '/repo/apps/web/vite.config.ts', code: "fetch('https://example.com');" },
  ],
  invalid: [
    ...newBypassCases({
      target: 'fetch',
      use: (x) => `export const load = async () => ${x};`,
      args: "'/api/clients'",
      filename: FILE,
      covers: ['wrapper', 'branch', 'await', 'alias', 'cycle', 'container', 'invocation', 'copy'],
      except: ['nullishSelf'],
      errors: [raw('fetch')],
    }),
    ...['globalThis', 'window', 'self', 'globalThis.window'].flatMap((owner) =>
      newBypassCases({
        target: `${owner}.fetch`,
        use: (x) => `export const load = async () => ${x};`,
        args: "'/api/clients'",
        filename: FILE,
        covers: ['wrapper', 'branch', 'await', 'alias', 'cycle', 'member', 'container', 'copy'],
        except: ['nullishSelf'],
        errors: [raw('fetch')],
      }),
    ),
    ...['XMLHttpRequest', 'WebSocket', 'EventSource', 'fetchLater'].map((name) => ({
      name: `${name} の直接利用・別名・グローバルオブジェクト経由を検出する`,
      filename: FILE,
      code: `export const a = () => new ${name}('/x'); const Alias = ${name}; export const b = () => new window.${name}('/x'); const { ${name}: Taken } = globalThis;`,
      errors: [raw(name), raw(name), raw(name), raw(name)],
    })),
    ...newBypassCases({
      target: 'navigator.sendBeacon',
      use: (x) => `export const send = async () => ${x};`,
      args: "'/api/log'",
      filename: FILE,
      covers: ['wrapper', 'branch', 'await', 'alias', 'cycle', 'member', 'container', 'copy'],
      except: ['nullishSelf'],
      errors: [raw('sendBeacon')],
    }),
    {
      name: '受け取った navigator や window.navigator の sendBeacon も検出する',
      filename: FILE,
      code: 'export const a = (nav: Navigator) => nav.sendBeacon(url); export const b = () => window.navigator.sendBeacon(url); export const c = ({ sendBeacon }: Navigator) => sendBeacon(url);',
      errors: [raw('sendBeacon'), raw('sendBeacon'), raw('sendBeacon')],
    },
    {
      name: '別名のグローバルオブジェクト・残余・スプレッドを経由した fetch を検出する',
      filename: FILE,
      code: 'const root = globalThis; export const a = () => root.fetch(url); const { ...rest } = root; export const b = () => rest.fetch(url); export const c = ({ fetch: send } = window) => send(url); export const d = () => { let held; ({ fetch: held } = self); return held(url); };',
      errors: [raw('fetch'), raw('fetch'), raw('fetch'), raw('fetch')],
    },
    {
      name: 'document や iframe から取り出した window の fetch を検出する',
      filename: FILE,
      code: 'export const a = () => document.defaultView?.fetch(url); export const b = (frame: HTMLIFrameElement) => frame.contentWindow.fetch(url); const { fetch: send } = document.defaultView;',
      errors: [raw('fetch'), raw('fetch'), raw('fetch')],
    },
    {
      name: '値として渡す・返す・再 export する・オブジェクトに入れる fetch を検出する',
      filename: FILE,
      code: 'export const a = newClient(fetch); export const b = () => fetch; export const c = { fetch }; export default fetch;',
      errors: [raw('fetch'), raw('fetch'), raw('fetch'), raw('fetch')],
    },
    {
      name: '静的に読めないキーでグローバルオブジェクトを参照すると検出する',
      filename: FILE,
      code: 'export const a = (key: string) => window[key]; const { [name]: held } = globalThis;',
      errors: [DYNAMIC, DYNAMIC],
    },
    {
      name: 'グローバルオブジェクトを値として渡すと検出する',
      filename: FILE,
      code: "export const a = () => Reflect.get(globalThis, 'fetch'); const root = window; export const b = () => send(root); export const c = () => window; export const d = { w: self }; export const e = () => send({ ...globalThis });",
      errors: [ESCAPED, ESCAPED, ESCAPED, ESCAPED, ESCAPED],
    },
    ...[
      'export const root = window;',
      "export const b = typeof window === 'undefined' ? null : window;",
      'export const { ...rest } = window;',
      'export const { window: w } = globalThis;',
      'export const win = document.defaultView;',
      'export let held; held = window;',
      'const root = window; export { root };',
      'export const a = () => send(document.defaultView);',
      'export const a = (frame: HTMLIFrameElement) => send(frame.contentWindow);',
      "export const a = () => Reflect.get(document.defaultView, 'fetch');",
      'export const a = (target: Box) => { target.w = window; };',
      'export const a = (target: Box) => { target.w ??= window; };',
      'export const a = (target: Box) => { target.w = document.defaultView; };',
      'export const a = (target: Box) => { ({ window: target.w } = globalThis); };',
      'export const a = (target: Box) => { ({ ...target.rest } = window); };',
      'export const a = (key: string) => { getBox()[key] = window; };',
      'export const a = () => { getBox().w! = window; };',
      'export const a = () => { ({ window: getBox().w = null } = globalThis); };',
      'export const a = () => { ({ ...getBox().rest } = window); };',
      'const WebSocket = window; export const a = () => send(WebSocket);',
    ].map((code) => ({
      name: `グローバルオブジェクトをファイルの外や別のオブジェクトへ渡す ${code} を検出する`,
      filename: FILE,
      code,
      errors: [ESCAPED],
    })),
    ...(
      [
        ['fetch', "type fetch = number; export const a = () => fetch('/x');"],
        [
          'WebSocket',
          "import type { WebSocket } from './types.ts'; export const a = () => new WebSocket('/x');",
        ],
        [
          'WebSocket',
          "import { type WebSocket } from './types.ts'; export const a = () => new WebSocket('/x');",
        ],
        [
          'EventSource',
          "declare const EventSource: typeof globalThis.EventSource; export const a = () => new EventSource('/x');",
        ],
        ['fetch', "declare function fetch(url: string): void; export const a = () => fetch('/x');"],
        ['WebSocket', "export const a = <WebSocket,>(_x?: WebSocket) => new WebSocket('/x');"],
      ] as const
    ).map(([name, code]) => ({
      name: `実行時に消える宣言と同名でも、グローバルの ${name} を呼ぶ ${code} を検出する`,
      filename: FILE,
      code,
      errors: [raw(name)],
    })),
    ...[
      "export const a = (key: string, { [key]: send } = window) => send('/x');",
      "export const a = (key: string) => { const { window: { [key]: send } } = globalThis; return send('/x'); };",
      "export const a = (key: string) => { const { defaultView: { [key]: send } } = document; return send('/x'); };",
      "export const a = (key: string) => { let send; ({ [key]: send } = window); return send('/x'); };",
      'export const a = (key: string) => window.parent[key];',
    ].map((code) => ({
      name: `グローバルオブジェクトを静的に読めないキーで参照する ${code} を検出する`,
      filename: FILE,
      code,
      errors: [DYNAMIC],
    })),
    ...[
      'export const a = (holder: Box) => { ({ fetch: holder.fn } = window); };',
      'const { fetch: { bind } } = window;',
      'const { parent: { fetch: load } } = window;',
      'export const a = () => document.defaultView?.parent.fetch(url);',
      'export const a = () => window.parent.parent.fetch(url);',
      'const above = window.parent; export const a = () => above.fetch(url);',
      ...[
        'window.parent',
        'window.top?',
        'window.frames',
        'window.opener?',
        'parent',
        'top',
        'frames',
        'opener',
      ].map((owner) => `export const a = () => ${owner}.fetch(url);`),
    ].map((code) => ({
      name: `分割代入や別ウィンドウの参照を経由した ${code} を検出する`,
      filename: FILE,
      code,
      errors: [raw('fetch')],
    })),
    ...['window.parent', 'window.top', 'window.frames', 'window.opener', 'parent'].map((owner) => ({
      name: `${owner} を値として渡すと検出する`,
      filename: FILE,
      code: `export const a = () => send(${owner});`,
      errors: [ESCAPED],
    })),
    {
      name: 'shared/api-client.ts も例外にしない',
      filename: API_CLIENT,
      code: 'export const apiFetch = (path: string) => fetch(path);',
      errors: [raw('fetch')],
    },
  ],
});
