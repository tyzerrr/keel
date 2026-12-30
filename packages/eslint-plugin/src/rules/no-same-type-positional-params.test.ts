import { describe, expect, it } from 'vitest';
import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { noSameTypePositionalParamsRule } from './no-same-type-positional-params.ts';

const ruleTester = newRuleTester();

const filename = '/repo/packages/runtime/src/cookie.ts';

const typeFilename = '/repo/packages/runtime/src/cookie.type.ts';

const newErrors = (...groups: readonly (readonly [names: string, type: string])[]) =>
  groups.map(([names, type]) => ({
    messageId: 'sameTypePositionalParams' as const,
    data: { names, type },
  }));

ruleTester.run('no-same-type-positional-params', noSameTypePositionalParamsRule, {
  valid: [
    ...newBypassSnippets({
      target: '((name: string, size: number) => name)',
      use: (x) => `export const held = ${x};`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'container', 'cycle'],
    }),
    {
      name: 'オブジェクト引数と、型がすべて異なる位置引数は許可される',
      filename,
      code: 'export const writeCookie = (cookie: { readonly name: string; readonly value: string }) => cookie; export function pay(id: InvoiceId, amount: Money, note?: string): void {}',
    },
    {
      name: '同じ型 2 個だけを受け取って number / boolean を返す比較関数は許可される',
      filename,
      code: 'export const compareCodes = (left: ExitCode, right: ExitCode): number => left - right; export function isSameId(a: Id, b: Id): boolean { return a === b; }',
    },
    {
      name: '同じ型 2 個だけを受け取って同じ型を返す二項演算は許可される',
      filename,
      code: 'export const addMoney = (a: Money, b: Money): Money => a; export const pickHigher = (current: Failure | null, next: Failure  |  null): Failure | null => current; export const first = <T>(a: T, b: T): T => a;',
    },
    {
      name: '同じ型を neverthrow の Result に包んで返す二項演算は許可される',
      filename,
      code: 'export const addMoney = (a: Money, b: Money): Result<Money, InvalidArgumentError> => parse(a + b); export const pickAsync = (a: Row, b: Row): ResultAsync<Row, AppError> => pick(a, b);',
    },
    {
      name: '型ファイルの対称な関数型は許可される',
      filename: typeFilename,
      code: 'export type Compare = (a: Row, b: Row) => number; export type Ops = { add(a: Money, b: Money): Money; readonly equals: (a: Id, b: Id) => boolean };',
    },
    {
      name: 'export しない関数とインラインのコールバックは対象外',
      filename,
      code: 'const join = (a: string, b: string) => a + b; export const sorted = rows.sort((a: Row, b: Row) => a.at - b.at); export const run = (text: string) => { const inner = (a: string, b: string) => a; return inner(text, text); };',
    },
    {
      name: 'JavaScript の実装に付ける宣言ファイルは対象外',
      filename: '/repo/packages/config/presets/eslint-base.d.mts',
      code: 'export declare const newConfigs: (files: Patterns, narrowed: Patterns) => Config; export declare function merge(a: string, b: string): void;',
    },
    {
      name: '型ファイル以外にある関数型は、export した値の注釈でなければ対象外',
      filename,
      code: 'const run = (callback: (a: string, b: string) => void) => callback; export const count = 1;',
    },
    {
      name: '型注釈も既定値もない引数と、this の型宣言は対象外',
      filename,
      code: 'export const pair = (a, b) => [a, b]; export function read(this: Store, other: Store): void {}',
    },
    {
      name: '同じ要素型の残余引数は対象外',
      filename,
      code: 'export const joinAll = (separator: string, ...parts: string[]) => parts.join(separator);',
    },
    {
      name: 'export した変数へ内部関数やコールバックの引数を代入しても、その関数自体は対象外',
      filename,
      code: "let held = ''; const capture = (first: string, second: string): void => { held = first; }; function keep(a: string, b: string): void { held = b; } register((a: string, b: string): void => { held = a; }); export { held };",
    },
    {
      name: 'コールバック引数の関数型は、export した値の注釈や satisfies の中でも対象外',
      filename,
      code: 'export const run: (cb: (a: string, b: string) => void) => void = (cb) => {}; export const api: { on(cb: (a: string, b: string) => void): void } = { on: (cb) => {} }; export const off = ((cb) => {}) satisfies (cb: (a: string, b: string) => void) => void;',
    },
    {
      name: '対称な関数型と、型がすべて異なる関数型の注釈や satisfies は許可される',
      filename,
      code: 'export const ops: { compare(a: Row, b: Row): number; readonly add: (a: Money, b: Money) => Money; readonly size: number } | null = null; export const compare = ((a, b) => 0) satisfies (a: Row, b: Row) => number; export const pay = ((id, amount) => {}) satisfies (id: InvoiceId, amount: Money) => void;',
    },
    {
      name: '分割代入で取り出していない関数の型は対象外',
      filename,
      code: 'export const { size }: { readonly size: number; readonly write: (name: string, value: string) => void } = api; export const { count } = api satisfies { readonly count: number; readonly write: (name: string, value: string) => void };',
    },
    {
      name: 'export しない値と、関数へ渡すだけの値の satisfies は対象外',
      filename,
      code: 'const write = ((name, value) => {}) satisfies (name: string, value: string) => void; export const held = register(((name, value) => {}) satisfies (name: string, value: string) => void);',
    },
    {
      name: '符号付きの数値と文字列、数値以外への単項演算の既定値は対象外',
      filename,
      code: "export const pad = (width = -1, fill = ' ') => fill; export const toggle = (on = !0, off = !1) => on; export const big = (from = -1n, to = -2n) => from;",
    },
    {
      name: '互いに参照し合うオブジェクトの export でも停止する',
      filename,
      code: 'let a = { held: 1 }; let b = { a }; a = { b }; export { a, b };',
    },
  ],
  invalid: [
    ...newBypassCases({
      target: '((name: string, value: string) => name)',
      use: (x) => `export const held = ${x};`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'container', 'cycle'],
      except: ['nullishSelf'],
      errors: newErrors(['name / value', 'string']),
    }),
    {
      name: 'export した関数宣言・関数式・アロー関数はエラーになる',
      filename,
      code: 'export function a(from: string, to: string): void {} export const b = function (from: Id, to: Id) {}; export const c = (from: Date, to: Date): Range => ({ from, to }); export default (x: number, y: number): string => `${x}${y}`;',
      errors: newErrors(
        ['from / to', 'string'],
        ['from / to', 'Id'],
        ['from / to', 'Date'],
        ['x / y', 'number'],
      ),
    },
    {
      name: '戻り値の型注釈がない二項関数はエラーになる',
      filename,
      code: 'export const addMoney = (a: Money, b: Money) => a;',
      errors: newErrors(['a / b', 'Money']),
    },
    {
      name: '別の型を Result に包んで返す二項関数はエラーになる',
      filename,
      code: 'export const link = (from: Id, to: Id): Result<Link, AppError> => create(from, to); export const check = (a: Id, b: Id): Result<boolean, AppError> => verify(a, b);',
      errors: newErrors(['from / to', 'Id'], ['a / b', 'Id']),
    },
    {
      name: '同じ型が 3 個以上なら、戻り値の型によらずエラーになる',
      filename,
      code: 'export const clamp = (value: number, min: number, max: number): number => value;',
      errors: newErrors(['value / min / max', 'number']),
    },
    {
      name: '同じ型 2 個のほかにも引数があれば、離れていてもエラーになる',
      filename,
      code: 'export const isAllowed = (actor: UserId, ctx: Context, owner: UserId): boolean => true;',
      errors: newErrors(['actor / owner', 'UserId']),
    },
    {
      name: '同じ型の組が 2 つあれば、それぞれエラーになる',
      filename,
      code: 'export const move = (a: string, x: number, b: string, y: number): void => {};',
      errors: newErrors(['a / b', 'string'], ['x / y', 'number']),
    },
    {
      name: '省略可能な引数と既定値つきの引数もエラーになる',
      filename,
      code: "export const newFixture = (apiUrl?: string, webUrl?: string) => apiUrl; export const newRange = (from = 0, to: number = 10) => from; export const newLabel = (prefix = '', suffix = `x`) => prefix;",
      errors: newErrors(
        ['apiUrl / webUrl', 'string'],
        ['from / to', 'number'],
        ['prefix / suffix', 'string'],
      ),
    },
    {
      name: '改行や空白だけが違う型注釈と、分割代入の引数もエラーになる',
      filename,
      code: 'export const merge = (base: Failure|null, next: Failure\n | null) => base; export const link = ({ id }: Client, { id: other }: Client) => id;',
      errors: newErrors(['base / next', 'Failure | null'], ['{ id } / { id: other }', 'Client']),
    },
    {
      name: 'あとから export した関数と、オブジェクトに詰めた関数もエラーになる',
      filename,
      code: 'function a(x: string, y: string) {} const b = (x: string, y: string) => x; const api = { c(x: string, y: string) {}, nested: { d: (x: string, y: string) => x } }; export { a, b as renamed, api };',
      errors: newErrors(
        ['x / y', 'string'],
        ['x / y', 'string'],
        ['x / y', 'string'],
        ['x / y', 'string'],
      ),
    },
    {
      name: '同じ関数を別の名前で 2 回 export しても報告は 1 件になる',
      filename,
      code: 'const write = (name: string, value: string) => name; export { write, write as put };',
      errors: newErrors(['name / value', 'string']),
    },
    {
      name: '関数の型を変数の注釈に書いた場合もエラーになる',
      filename,
      code: 'export const write: (name: string, value: string) => void = (name, value) => {};',
      errors: newErrors(['name / value', 'string']),
    },
    {
      name: 'satisfies で関数の型を与えた場合もエラーになる',
      filename,
      code: 'export const write = ((name, value) => {}) satisfies (name: string, value: string) => void; export default ((name, value) => {}) satisfies (name: string, value: string) => void;',
      errors: newErrors(['name / value', 'string'], ['name / value', 'string']),
    },
    {
      name: '分岐の外側と内側に付けた satisfies もエラーになる',
      filename,
      code: 'export const outer = (flag ? (name, value) => {} : fallback) satisfies (name: string, value: string) => void; export const inner = flag ? fallback : (((name, value) => {}) satisfies (name: string, value: string) => void); export const either = fallback ?? (((name, value) => {}) satisfies (name: string, value: string) => void);',
      errors: newErrors(
        ['name / value', 'string'],
        ['name / value', 'string'],
        ['name / value', 'string'],
      ),
    },
    {
      name: '重ねた satisfies や as の内側にある satisfies もエラーになる',
      filename,
      code: 'export const nested = (((name, value) => {}) satisfies (name: string, value: string) => void) satisfies unknown; export const cast = (((name, value) => {}) satisfies (name: string, value: string) => void) as unknown;',
      errors: newErrors(['name / value', 'string'], ['name / value', 'string']),
    },
    {
      name: '外側の satisfies と、式のまま export した値の satisfies もエラーになる',
      filename,
      code: 'export const nested = (((name, value) => {}) satisfies unknown) satisfies (name: string, value: string) => void; export default lib.write satisfies (name: string, value: string) => void;',
      errors: newErrors(['name / value', 'string'], ['name / value', 'string']),
    },
    {
      name: 'あとから export した関数のオーバーロードと declare した関数もエラーになる',
      filename,
      code: 'function put(key: string, value: string): void; function put(key) {} declare function move(from: Id, to: Id): void; export { put, move };',
      errors: newErrors(['key / value', 'string'], ['from / to', 'Id']),
    },
    {
      name: '別名・再代入・オブジェクトを経由した satisfies もエラーになる',
      filename,
      code: 'const write = lib.write satisfies (name: string, value: string) => void; export { write as put }; export let held; held = ((name, value) => {}) satisfies (name: string, value: string) => void; const api = { write: ((name, value) => {}) satisfies (name: string, value: string) => void }; export const send = api.write;',
      errors: newErrors(
        ['name / value', 'string'],
        ['name / value', 'string'],
        ['name / value', 'string'],
      ),
    },
    {
      name: 'オブジェクト型の satisfies に書いた関数の型もエラーになる',
      filename,
      code: 'export const api = { write: (name, value) => {} } satisfies { readonly write: (name: string, value: string) => void };',
      errors: newErrors(['name / value', 'string']),
    },
    {
      name: 'オブジェクト型の注釈にあるプロパティ・メソッド・入れ子の関数型はエラーになる',
      filename,
      code: 'export const api: { readonly write: (name: string, value: string) => void; move(from: Id, to: Id): void; readonly nested: { readonly link?: (a: Id, b: Id) => void } } = lib;',
      errors: newErrors(['name / value', 'string'], ['from / to', 'Id'], ['a / b', 'Id']),
    },
    {
      name: '呼び出しシグネチャ・コンストラクタの型の注釈はエラーになる',
      filename,
      code: 'export const write: { (name: string, value: string): void } = lib; export const Store: { new (from: Id, to: Id): object } = lib; export const Link: new (a: Id, b: Id) => object = lib;',
      errors: newErrors(['name / value', 'string'], ['from / to', 'Id'], ['a / b', 'Id']),
    },
    {
      name: 'ユニオン型と交差型の注釈に含まれる関数型はエラーになる',
      filename,
      code: 'export const maybeWrite: ((name: string, value: string) => void) | null = null; export const tagged: ((from: Id, to: Id) => void) & { readonly tag: string } = lib;',
      errors: newErrors(['name / value', 'string'], ['from / to', 'Id']),
    },
    {
      name: '符号付きの数値の既定値もエラーになる',
      filename,
      code: 'export const slice = (start = 0, end = -1): void => {}; export const shift = (from = +1, to: number = 2): void => {};',
      errors: newErrors(['start / end', 'number'], ['from / to', 'number']),
    },
    {
      name: '型ファイルの関数型・メソッド・呼び出しシグネチャはエラーになる',
      filename: typeFilename,
      code: 'export type Write = (name: string, value: string) => void; export type Store = { put(key: string, value: string): void; readonly move: (from: Id, to: Id) => void; (a: Id, b: Id): void }; type Newable = new (a: Id, b: Id) => Store;',
      errors: newErrors(
        ['name / value', 'string'],
        ['key / value', 'string'],
        ['from / to', 'Id'],
        ['a / b', 'Id'],
        ['a / b', 'Id'],
      ),
    },
    {
      name: '型ファイルで export した変数の関数型は 1 件だけ報告する',
      filename: typeFilename,
      code: 'export declare const write: (name: string, value: string) => void; export declare function put(key: string, value: string): void;',
      errors: newErrors(['name / value', 'string'], ['key / value', 'string']),
    },
  ],
});

describe('no-same-type-positional-params のエラーメッセージ', () => {
  it('名前付きのオブジェクト引数を案内する', () => {
    expect(noSameTypePositionalParamsRule.meta.messages.sameTypePositionalParams).toContain(
      '{ readonly from: string; readonly to: string }',
    );
  });
});
