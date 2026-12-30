import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { noBooleanPositionalParamsRule } from './no-boolean-positional-params.ts';

const ruleTester = newRuleTester();

const filename = '/repo/packages/cli/src/lint.ts';

const typeFilename = '/repo/packages/cli/src/lint.type.ts';

ruleTester.run('no-boolean-positional-params', noBooleanPositionalParamsRule, {
  valid: [
    ...newBypassSnippets({
      target: 'fn',
      prelude: 'const fn = (options: { readonly flag: boolean }) => options.flag;',
      use: (x) => `export const exported = ${x};`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container'],
    }),
    {
      name: '名前付きオプションオブジェクトで真偽値を受け取るのは許可される',
      filename,
      code: 'export const runLint = (options: { readonly cwd: string; readonly fix?: boolean }) => options;',
    },
    {
      name: '分割代入したオプションオブジェクトの真偽値は許可される',
      filename,
      code: 'export const Modal = ({ open }: { readonly open: boolean }) => open; export const Button = ({ loading = false, disabled = false }: Props) => loading || disabled;',
    },
    {
      name: '真偽値を返すだけの関数は許可される',
      filename,
      code: 'export const isJsonFlag = (x: string): boolean => x === "--json";',
    },
    {
      name: 'export されていない内部ヘルパーの真偽値引数は許可される',
      filename,
      code: 'const buildLintTasks = (cwd: string, fix: boolean) => [cwd, fix]; function settle(ok: boolean) { return ok; } export const run = (cwd: string) => buildLintTasks(cwd, settle(true));',
    },
    {
      name: '真偽値以外のデフォルト値や型は許可される',
      filename,
      code: "export const newConfig = (extraIgnores = [], mode = 'strict', limit = 10, label: string | undefined = undefined) => [extraIgnores, mode, limit, label];",
    },
    {
      name: 'boolean と他の型のユニオンは位置引数として許可される',
      filename,
      code: 'export const show = (value: string | boolean, count: number | boolean) => [value, count];',
    },
    {
      name: '別ファイルからの再 export は定義側で検査するため対象外',
      filename,
      code: "export { runLint } from './runner.js';",
    },
    {
      name: '通常ファイルの export されていない関数型は対象外',
      filename,
      code: 'const handlers: Array<(flag: boolean) => void> = []; export const count = () => handlers.length;',
    },
    {
      name: '型ファイルでもオプションオブジェクトの関数型は許可される',
      filename: typeFilename,
      code: 'export type Run = (options: { readonly fix: boolean }) => void; export interface Runner { run(options: { readonly fix?: boolean }): void; }',
    },
    {
      name: '型ファイルの真偽値プロパティや真偽値を返す関数型は許可される',
      filename: typeFilename,
      code: 'export interface Modal { readonly open: boolean; readonly isOpen: () => boolean; } export type Guard = (value: string) => boolean;',
    },
    {
      name: 'export したオブジェクトリテラルのメソッドがオプションオブジェクトで真偽値を受け取るのは許可される',
      filename,
      code: 'export const service = { run: (options: { readonly flag: boolean }) => options.flag, close({ force }: { readonly force: boolean }) { return force; } };',
    },
    {
      name: 'export されていないオブジェクトリテラルのメソッドは対象外',
      filename,
      code: 'const internal = { run: (flag: boolean) => flag }; export const run = () => internal.run(true);',
    },
    {
      name: 'スプレッドの後ろで上書きされ export されない真偽値引数メソッドは対象外',
      filename,
      code: 'const base = { run: (flag: boolean) => flag, limit: 1 }; export const service = { ...base, run: (options: { readonly flag: boolean }) => options.flag };',
    },
    {
      name: 'export default のスプレッドで短縮プロパティにより上書きされたメソッドは対象外',
      filename,
      code: 'const base = { run: (flag: boolean) => flag }; const run = (options: { readonly flag: boolean }) => options.flag; export default { ...base, run };',
    },
    {
      name: 'テストファイルは対象外',
      filename: '/repo/packages/cli/src/lint.test.ts',
      code: 'export const helper = (flag: boolean) => flag;',
    },
    {
      name: '型ファイルのテストは対象外',
      filename: '/repo/packages/cli/src/featuremap.type.test.ts',
      code: 'type Run = (flag: boolean) => void; export const run: Run = (flag) => flag;',
    },
    {
      name: '自己参照のスプレッド再代入を 30 回並べても終わる',
      filename,
      code: `let s: object = {};\n${Array.from({ length: 30 }, (_, i) => `s = { ...s, k${i}: ${i} };`).join('\n')}\nexport { s };`,
    },
  ],
  invalid: [
    ...newBypassCases({
      target: 'fn',
      prelude: 'const fn = (flag: boolean) => flag;',
      use: (x) => `export const exported = ${x};`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container'],
      errors: [{ messageId: 'noBooleanPositionalParam', data: { name: 'flag' } }],
    }),
    ...newBypassCases({
      target: 'service.run',
      prelude: 'const service = { run: (flag: boolean) => flag };',
      use: (x) => `export const exported = ${x};`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container'],
      errors: [{ messageId: 'noBooleanPositionalParam', data: { name: 'flag' } }],
    }),
    {
      name: 'スプレッドで複製したオブジェクトや export default のラッパー経由でも禁止',
      filename,
      code: 'const base = { run: (flag: boolean) => flag }; export const service = { ...base }; export default (0, (dryRun: boolean) => dryRun);',
      errors: [
        { messageId: 'noBooleanPositionalParam', data: { name: 'flag' } },
        { messageId: 'noBooleanPositionalParam', data: { name: 'dryRun' } },
      ],
    },
    {
      name: '一方で上書きした後に別の export で上書きなしスプレッドした場合は禁止',
      filename,
      code: 'const base = { run: (flag: boolean) => flag, limit: 1 }; export const a = { ...base, run: () => 1 }; export const b = { ...base };',
      errors: [{ messageId: 'noBooleanPositionalParam', data: { name: 'flag' } }],
    },
    {
      name: 'export function の boolean 位置引数は禁止',
      filename,
      code: 'export function runLint(cwd: string, fix: boolean) { return [cwd, fix]; }',
      errors: [{ messageId: 'noBooleanPositionalParam', data: { name: 'fix' } }],
    },
    {
      name: 'オプショナルな boolean 位置引数は禁止',
      filename,
      code: 'export const runLint = (cwd: string, fix?: boolean) => [cwd, fix];',
      errors: [{ messageId: 'noBooleanPositionalParam', data: { name: 'fix' } }],
    },
    {
      name: 'boolean | undefined / true | false の位置引数は禁止',
      filename,
      code: 'export const f = (a: boolean | undefined, b: true | false, c: true) => [a, b, c];',
      errors: [
        { messageId: 'noBooleanPositionalParam', data: { name: 'a' } },
        { messageId: 'noBooleanPositionalParam', data: { name: 'b' } },
        { messageId: 'noBooleanPositionalParam', data: { name: 'c' } },
      ],
    },
    {
      name: '真偽値のデフォルト値を持つ位置引数は禁止',
      filename: '/repo/packages/cli/scripts/build.mjs',
      code: 'export const build = (watch = false, minify = true) => [watch, minify];',
      errors: [
        { messageId: 'noBooleanPositionalParam', data: { name: 'watch' } },
        { messageId: 'noBooleanPositionalParam', data: { name: 'minify' } },
      ],
    },
    {
      name: '型注釈付きのデフォルト値を持つ boolean 位置引数は禁止',
      filename,
      code: 'export const build = (watch: boolean = false) => watch;',
      errors: [{ messageId: 'noBooleanPositionalParam' }],
    },
    {
      name: 'boolean の残余引数は禁止',
      filename,
      code: 'export const all = (...flags: boolean[]) => flags; export const any = (...flags: readonly boolean[]) => flags; export const some = (...flags: Array<boolean>) => flags;',
      errors: [
        { messageId: 'noBooleanPositionalParam', data: { name: 'flags' } },
        { messageId: 'noBooleanPositionalParam', data: { name: 'flags' } },
        { messageId: 'noBooleanPositionalParam', data: { name: 'flags' } },
      ],
    },
    {
      name: '変数の関数型注釈で boolean 位置引数を宣言するのは禁止',
      filename,
      code: 'export const f: (flag: boolean) => void = (flag) => { use(flag); };',
      errors: [{ messageId: 'noBooleanPositionalParam', data: { name: 'flag' } }],
    },
    {
      name: '後から export { f } する関数の boolean 位置引数は禁止',
      filename,
      code: 'const f = (flag: boolean) => flag; function g(flag: boolean) { return flag; } export { f, g as runG };',
      errors: [
        { messageId: 'noBooleanPositionalParam' },
        { messageId: 'noBooleanPositionalParam' },
      ],
    },
    {
      name: 'export default の関数の boolean 位置引数は禁止',
      filename,
      code: 'export default function (flag: boolean) { return flag; }',
      errors: [{ messageId: 'noBooleanPositionalParam' }],
    },
    {
      name: 'export default のアロー関数・識別子経由の boolean 位置引数も禁止',
      filename: '/repo/packages/cli/src/other.ts',
      code: 'const f = (flag: boolean) => flag; export default f;',
      errors: [{ messageId: 'noBooleanPositionalParam' }],
    },
    {
      name: 'satisfies で包んだ export 関数の boolean 位置引数も禁止',
      filename,
      code: 'export const f = ((flag: boolean) => flag) satisfies Fn; export const g = function (flag: boolean) { return flag; };',
      errors: [
        { messageId: 'noBooleanPositionalParam' },
        { messageId: 'noBooleanPositionalParam' },
      ],
    },
    {
      name: 'export function のオーバーロード宣言の boolean 位置引数も禁止',
      filename,
      code: 'export function f(flag: boolean): void; export function f(flag: unknown) { return flag; }',
      errors: [{ messageId: 'noBooleanPositionalParam' }],
    },
    {
      name: 'export したオブジェクトリテラルのプロパティ関数・メソッドの boolean 位置引数は禁止',
      filename,
      code: 'export const service = { run: (flag: boolean) => flag, close(force: boolean) { return force; } };',
      errors: [
        { messageId: 'noBooleanPositionalParam', data: { name: 'flag' } },
        { messageId: 'noBooleanPositionalParam', data: { name: 'force' } },
      ],
    },
    {
      name: '別名経由・入れ子・export default のオブジェクトリテラルのメソッドの boolean 位置引数も禁止',
      filename,
      code: 'const toggle = (open: boolean) => open; const service = { ui: { toggle }, db: { close: function (force: boolean) { return force; } } }; export { service }; export default { run: (dryRun = false) => dryRun };',
      errors: [
        { messageId: 'noBooleanPositionalParam', data: { name: 'open' } },
        { messageId: 'noBooleanPositionalParam', data: { name: 'force' } },
        { messageId: 'noBooleanPositionalParam', data: { name: 'dryRun' } },
      ],
    },
    {
      name: '型ファイルの関数型エイリアスの boolean 位置引数は禁止',
      filename: typeFilename,
      code: 'export type Run = (cwd: string, fix: boolean) => void; type Internal = (flag?: boolean) => void;',
      errors: [
        { messageId: 'noBooleanPositionalParam', data: { name: 'fix' } },
        { messageId: 'noBooleanPositionalParam', data: { name: 'flag' } },
      ],
    },
    {
      name: '型ファイルの interface メソッド・呼び出し/コンストラクトシグネチャの boolean 位置引数は禁止',
      filename: typeFilename,
      code: 'export interface Runner { run(fix: boolean): void; (verbose: boolean): void; new (strict: boolean): Runner; } interface Hidden { toggle: (open: boolean) => void; }',
      errors: [
        { messageId: 'noBooleanPositionalParam', data: { name: 'fix' } },
        { messageId: 'noBooleanPositionalParam', data: { name: 'verbose' } },
        { messageId: 'noBooleanPositionalParam', data: { name: 'strict' } },
        { messageId: 'noBooleanPositionalParam', data: { name: 'open' } },
      ],
    },
    {
      name: '型ファイルの型リテラル内のメソッドシグネチャや残余引数も禁止',
      filename: '/repo/packages/ui/src/modal.type.tsx',
      code: 'export type Props = { readonly onToggle: (open: boolean) => void; readonly onMany: (...flags: boolean[]) => void; set(value: boolean): void };',
      errors: [
        { messageId: 'noBooleanPositionalParam', data: { name: 'open' } },
        { messageId: 'noBooleanPositionalParam', data: { name: 'flags' } },
        { messageId: 'noBooleanPositionalParam', data: { name: 'value' } },
      ],
    },
    {
      name: 'テストに似た名前でも .test. / .spec. でないファイルは対象',
      filename: '/repo/packages/cli/src/test-helpers.ts',
      code: 'export const helper = (flag: boolean) => flag;',
      errors: [{ messageId: 'noBooleanPositionalParam' }],
    },
  ],
});
