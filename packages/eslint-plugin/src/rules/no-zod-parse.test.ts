import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { noZodParseRule } from './no-zod-parse.ts';

const ruleTester = newRuleTester();

const filename = '/repo/packages/runtime/src/invoice.ts';

ruleTester.run('no-zod-parse', noZodParseRule, {
  valid: [
    ...newBypassSnippets({
      target: 'S.safeParse',
      args: 'raw',
      use: (call) => `export const read = (raw: unknown) => ${call};`,
      filename,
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
    }),
    {
      name: 'const のキーで読んだ node:path や JSON の parse は許可される',
      filename,
      code: "import path from 'node:path'; const KEY = 'parse'; const { [KEY]: parseJson } = JSON; export const split = (p: string) => [path[KEY](p), JSON[KEY](p), parseJson(p)];",
    },
    {
      name: 'トップレベル const の静的な文字列リテラルは許可される',
      filename,
      code: "const DEFAULT_ROLE = RoleSchema.parse('admin'); export const DEFAULT_URL = UrlSchema.parse('http://127.0.0.1:3001');",
    },
    {
      name: 'トップレベル const の静的な数値・真偽値・null・bigint・テンプレート・符号付き数値は許可される',
      filename,
      code: 'const A = S.parse(1); const B = S.parse(true); const C = S.parse(null); const D = S.parse(10n); const E = S.parse(`x`); const F = S.parse(-1); const G = S.parse(+2);',
    },
    {
      name: 'トップレベル const の静的な配列・オブジェクトリテラルは許可される',
      filename,
      code: "const DEFAULT_SESSION = SessionSchema.parse({ tenantId: 'tenant-a', 'role': 'admin', nested: { ids: [1, 2] } }); const EMPTY = QuerySchema.parse({}); const IDS = IdsSchema.parse(['a', 'b']);",
    },
    {
      name: '配列リテラル内で複数のトップレベル parse を並べるのは許可される',
      filename,
      code: "const DEFAULT_ROLES = [RoleSchema.parse('admin'), RoleSchema.parse('accounting'), RoleSchema.parse('viewer')];",
    },
    {
      name: 'satisfies や条件式で包んだトップレベル const も許可される',
      filename,
      code: "export const A = S.parse('a') satisfies unknown; const B = flag ? S.parse('b') : S.parse('c');",
    },
    {
      name: 'z.xxx() に直接 parse するトップレベル const も許可される',
      filename,
      code: "import { z } from 'zod'; const ID = z.string().brand<'Id'>().parse('id-1');",
    },
    {
      name: 'new から始まる関数宣言の直下では動的な引数でも許可される',
      filename,
      code: 'export function newInvoiceId(raw: string) { return InvoiceIdSchema.parse(raw); }',
    },
    {
      name: 'new から始まるアロー関数・関数式の直下では許可される',
      filename,
      code: 'const newErrorMessage = (message: string) => ErrorMessageSchema.parse(message); export const newFieldPath = function (field: string) { return FieldPathSchema.parse(field); };',
    },
    {
      name: 'satisfies で包んだ new から始まるアロー関数も許可される',
      filename,
      code: 'export const newTotal = ((n: number) => TotalSchema.parse(n)) satisfies (n: number) => unknown;',
    },
    {
      name: 'new から始まる関数内のオブジェクトリテラルや条件分岐の中は直下として許可される',
      filename,
      code: "const newError = (message: string) => ({ kind: 'Invalid', message: MessageSchema.parse(message) }); const newPageError = (e: { ok: boolean; m: string }) => { if (!e.ok) { return MessageSchema.parse(e.m); } return MessageSchema.parse(`x: ${e.m}`); };",
    },
    {
      name: 'new から始まる関数内で名前が new から始まる内側の関数は許可される',
      filename,
      code: 'export const newRows = (xs: readonly string[]) => { const newRow = (x: string) => RowSchema.parse(x); return xs.map(newRow); };',
    },
    {
      name: 'JSON.parse / URL.parse / Date.parse は Zod ではないため許可される',
      filename,
      code: 'export const read = (text: string) => [JSON.parse(text), URL.parse(text)?.pathname, Date.parse(text)];',
    },
    {
      name: 'node:path / path の parse は Zod ではないため許可される',
      filename,
      code: "import path from 'node:path'; import * as nodePath from 'path'; import { posix, win32 as w } from 'node:path'; export const split = (p: string) => [path.parse(p), nodePath.parse(p), posix.parse(p), w.parse(p), path.posix.parse(p), path.win32.parse(p)];",
    },
    {
      name: 'node:path から import した parse を直接呼ぶのは許可される',
      filename,
      code: "import { parse } from 'node:path'; export const split = (p: string) => parse(p);",
    },
    {
      name: 'node:path や JSON から parse を分割代入で取り出すのは許可される',
      filename,
      code: "import path from 'node:path'; const { parse } = path; const { parse: parseJson } = JSON; export const split = (p: string) => [parse(p), parseJson(p)];",
    },
    {
      name: 'require した node:path の parse は許可される',
      filename: '/repo/packages/cli/scripts/build.cjs',
      code: "const path = require('node:path'); module.exports = (p) => path.parse(p);",
    },
    {
      name: 'require した node:path / path の parse を直接呼ぶのは許可される',
      filename: '/repo/packages/cli/scripts/build.cjs',
      code: "module.exports = (p) => [require('node:path').parse(p), require('path').parse(p), require('node:path').posix.parse(p), require('path')['win32'].parse(p)];",
    },
    {
      name: 'require した node:path / path から parse を分割代入で取り出すのは許可される',
      filename: '/repo/packages/cli/scripts/build.cjs',
      code: "const { parse } = require('node:path'); const { parse: parsePath } = require('path'); module.exports = (p) => [parse(p), parsePath(p)];",
    },
    {
      name: 'safeParse / safeParseAsync と validateZodSchema は許可される',
      filename,
      code: 'export const read = async (raw: unknown) => [InvoiceSchema.safeParse(raw), await InvoiceSchema.safeParseAsync(raw), validateZodSchema(InvoiceSchema, raw)];',
    },
    {
      name: 'parse で始まる別名のメソッドは対象外',
      filename,
      code: 'export const read = (raw: string) => [Number.parseInt(raw, 10), Number.parseFloat(raw), parser.parseExpression(raw)];',
    },
    {
      name: 'parse という名前の関数やメソッドの定義は許可される',
      filename,
      code: 'export const codec = { parse(raw: string) { return raw; } }; export function parse(raw: string) { return raw; } type Parser = { parse: (raw: string) => string };',
    },
    {
      name: 'テストファイルは対象外',
      filename: '/repo/packages/runtime/src/invoice.test.ts',
      code: 'const read = (raw: unknown) => InvoiceSchema.parse(raw); const readAsync = (raw: unknown) => InvoiceSchema.parseAsync(raw);',
    },
    {
      name: 'spec ファイルや tsx / mts / cts のテストも対象外',
      filename: '/repo/apps/web/src/features/invoice/View.spec.tsx',
      code: 'const read = (raw: unknown) => InvoiceSchema.parse(raw);',
    },
  ],
  invalid: [
    ...newBypassCases({
      target: 'S',
      use: (x) => `export const read = (raw: unknown) => ${x}.parse(raw);`,
      filename,
      covers: ['wrapper', 'branch', 'await', 'alias', 'cycle', 'container'],
      errors: [{ messageId: 'noZodParse' }],
    }),
    ...newBypassCases({
      target: 'S.parse',
      args: 'raw',
      use: (call) => `export const read = (raw: unknown) => ${call};`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container', 'invocation', 'receiver'],
      except: ['optionalCall', 'nullishSelf'],
      errors: [{ messageId: 'noUnboundZodParse' }],
    }),
    ...newBypassCases({
      target: 'S.parseAsync',
      args: 'raw',
      use: (call) => `export const read = (raw: unknown) => ${call};`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container', 'invocation'],
      except: ['nullishSelf'],
      errors: [{ messageId: 'noZodParseAsync' }],
    }),
    {
      name: 'const のキーで読んだ parse の呼び出し・退避・分割代入もエラーになる',
      filename,
      code: "const KEY = 'parse'; const KEYS = { async: 'parseAsync' } as const; export const read = (raw: unknown) => [S[KEY](raw), S[KEYS.async](raw)]; const run = S[KEY]; const { [KEY]: parse, [KEYS.async]: parseAsync } = S; export const newA = (x: string) => S[KEY](x);",
      errors: [
        { messageId: 'noZodParse' },
        { messageId: 'noZodParseAsync' },
        { messageId: 'noUnboundZodParse' },
        { messageId: 'noUnboundZodParse' },
        { messageId: 'noZodParseAsync' },
        { messageId: 'noZodParse' },
      ],
    },
    {
      name: 'ラップ・分岐・間接呼び出しで得た node:path は許可リストとみなさない',
      filename,
      code: "import path from 'node:path'; export const read = (raw: unknown) => [(path ?? S).parse(raw), (path as typeof S).parse(raw), require.call(null, 'node:path').parse(raw)];",
      errors: [
        { messageId: 'noZodParse' },
        { messageId: 'noZodParse' },
        { messageId: 'noZodParse' },
      ],
    },
    {
      name: '.test.js のような JavaScript のテストは対象になる',
      filename: '/repo/packages/cli/scripts/build.test.js',
      code: 'export const read = (raw) => InvoiceSchema.parse(raw);',
      errors: [{ messageId: 'noZodParse' }],
    },
    {
      name: '通常の関数内での動的な parse はエラーになる',
      filename,
      code: 'export const read = (raw: unknown) => InvoiceSchema.parse(raw);',
      errors: [{ messageId: 'noZodParse' }],
    },
    {
      name: 'new から始まらない関数宣言内での parse はエラーになる',
      filename,
      code: 'export function getOffset(page: number) { return OffsetSchema.parse(page * 10); }',
      errors: [{ messageId: 'noZodParse' }],
    },
    {
      name: 'トップレベルの文でも const 以外の parse はエラーになる',
      filename,
      code: "let A = S.parse('a'); var B = S.parse('b'); S.parse('c'); export default S.parse('d');",
      errors: [
        { messageId: 'noZodParse' },
        { messageId: 'noZodParse' },
        { messageId: 'noZodParse' },
        { messageId: 'noZodParse' },
      ],
    },
    {
      name: 'トップレベル const でも識別子や動的な値を渡すとエラーになる',
      filename,
      code: "const raw = 'a'; const A = S.parse(raw); const B = S.parse(`x${raw}`); const C = S.parse({ ...base }); const D = S.parse([...xs]); const E = S.parse({ [k]: 1 }); const F = S.parse({ a: raw }); const G = S.parse(-raw); const H = S.parse(/re/);",
      errors: [
        { messageId: 'noZodParse' },
        { messageId: 'noZodParse' },
        { messageId: 'noZodParse' },
        { messageId: 'noZodParse' },
        { messageId: 'noZodParse' },
        { messageId: 'noZodParse' },
        { messageId: 'noZodParse' },
        { messageId: 'noZodParse' },
      ],
    },
    {
      name: 'トップレベル const でもメソッドやゲッターを含むオブジェクトはエラーになる',
      filename,
      code: 'const A = S.parse({ get a() { return 1; } }); const B = S.parse({ a() { return 1; } });',
      errors: [{ messageId: 'noZodParse' }, { messageId: 'noZodParse' }],
    },
    {
      name: 'トップレベル const 内の関数境界の内側はエラーになる',
      filename,
      code: "const f = () => S.parse('a'); const ROLES = ['admin', 'viewer'].map((role) => RoleSchema.parse(role));",
      errors: [{ messageId: 'noZodParse' }, { messageId: 'noZodParse' }],
    },
    {
      name: '関数内のローカル const はトップレベルではないためエラーになる',
      filename,
      code: "export const run = () => { const A = S.parse('a'); return A; };",
      errors: [{ messageId: 'noZodParse' }],
    },
    {
      name: 'new から始まる関数の内側のコールバックはエラーになる',
      filename,
      code: 'export const newRows = (xs: readonly string[]) => xs.map((x) => RowSchema.parse(x));',
      errors: [{ messageId: 'noZodParse' }],
    },
    {
      name: 'new から始まる関数でも小文字続きやオブジェクトメソッドは対象外でエラーになる',
      filename,
      code: 'const newline = (x: string) => S.parse(x); const factory = { newFoo(x: string) { return S.parse(x); } }; const f = function newFoo(x: string) { return S.parse(x); };',
      errors: [
        { messageId: 'noZodParse' },
        { messageId: 'noZodParse' },
        { messageId: 'noZodParse' },
      ],
    },
    {
      name: '引数が 1 つでない parse は許可された位置でもエラーになる',
      filename,
      code: "const A = S.parse('a', { path: [] }); const newB = (x: string) => S.parse(x, {}); const newC = () => S.parse(); const newD = (xs: string[]) => S.parse(...xs);",
      errors: [
        { messageId: 'noZodParse' },
        { messageId: 'noZodParse' },
        { messageId: 'noZodParse' },
        { messageId: 'noZodParse' },
      ],
    },
    {
      name: 'z.xxx().parse を関数内で使うとエラーになる',
      filename,
      code: "import { z } from 'zod'; export const read = (raw: unknown) => z.string().parse(raw);",
      errors: [{ messageId: 'noZodParse' }],
    },
    {
      name: 'ブラケット記法の parse はエラーになる',
      filename,
      code: "const A = S['parse']('a'); const newB = (x: string) => S[`parse`](x); export const read = (raw: unknown) => S['parse'](raw);",
      errors: [
        { messageId: 'noZodParse' },
        { messageId: 'noZodParse' },
        { messageId: 'noZodParse' },
      ],
    },
    {
      name: 'オプショナルチェーンの parse はエラーになる',
      filename,
      code: "const A = S?.parse('a'); export const read = (raw: unknown) => S?.parse(raw);",
      errors: [{ messageId: 'noZodParse' }, { messageId: 'noZodParse' }],
    },
    {
      name: 'parseAsync はトップレベル const や new 関数内でもエラーになる',
      filename,
      code: "const A = S.parseAsync('a'); const newB = (x: string) => S.parseAsync(x); export const read = (raw: unknown) => S['parseAsync'](raw);",
      errors: [
        { messageId: 'noZodParseAsync' },
        { messageId: 'noZodParseAsync' },
        { messageId: 'noZodParseAsync' },
      ],
    },
    {
      name: 'parse を変数へ取り出すとエラーになる',
      filename,
      code: 'const p = FooSchema.parse; const q = FooSchema.parseAsync; export const r = FooSchema.parse.bind(FooSchema);',
      errors: [
        { messageId: 'noUnboundZodParse' },
        { messageId: 'noZodParseAsync' },
        { messageId: 'noUnboundZodParse' },
      ],
    },
    {
      name: 'parse を call / apply 経由で呼ぶとエラーになる',
      filename,
      code: "const newA = (x: string) => S.parse.call(S, x); const B = S.parse.apply(S, ['b']);",
      errors: [{ messageId: 'noUnboundZodParse' }, { messageId: 'noUnboundZodParse' }],
    },
    {
      name: '分割代入で parse を取り出すとエラーになる',
      filename,
      code: "const { parse } = FooSchema; const { parseAsync: pa } = FooSchema; const { 'parse': p2 } = BarSchema; export const read = ({ parse: run }: { parse: (x: unknown) => unknown }) => run(1);",
      errors: [
        { messageId: 'noUnboundZodParse' },
        { messageId: 'noZodParseAsync' },
        { messageId: 'noUnboundZodParse' },
        { messageId: 'noUnboundZodParse' },
      ],
    },
    {
      name: 'JSON / URL / Date をローカル変数で隠した parse はエラーになる',
      filename,
      code: 'export const read = (JSON: typeof S, raw: unknown) => JSON.parse(raw); const URL = S; export const readUrl = (raw: unknown) => URL.parse(raw); export const readDate = (Date: typeof S, raw: unknown) => Date.parse(raw);',
      errors: [
        { messageId: 'noZodParse' },
        { messageId: 'noZodParse' },
        { messageId: 'noZodParse' },
      ],
    },
    {
      name: 'path という名前でも node:path 以外の値の parse はエラーになる',
      filename,
      code: "import path from './path-schema.js'; import { posix } from 'zod'; export const read = (raw: unknown) => [path.parse(raw), posix.parse(raw)]; export const readLocal = (path: typeof S, raw: unknown) => path.parse(raw);",
      errors: [
        { messageId: 'noZodParse' },
        { messageId: 'noZodParse' },
        { messageId: 'noZodParse' },
      ],
    },
    {
      name: 'node:path の posix / win32 以外のプロパティ経由の parse はエラーになる',
      filename,
      code: "import path from 'node:path'; export const read = (raw: unknown) => path.schema.parse(raw);",
      errors: [{ messageId: 'noZodParse' }],
    },
    {
      name: 'new から始まる async 関数宣言での parse は reject された Promise になるためエラーになる',
      filename,
      code: 'export async function newInvoiceId(raw: string) { return InvoiceIdSchema.parse(raw); }',
      errors: [{ messageId: 'noZodParse' }],
    },
    {
      name: 'new から始まる async アロー関数・関数式での parse はエラーになる',
      filename,
      code: 'const newFoo = async (x: string) => FooSchema.parse(x); export const newBar = async function (x: string) { return BarSchema.parse(x); }; export const newBaz = (async (n: number) => BazSchema.parse(n)) satisfies (n: number) => Promise<unknown>;',
      errors: [
        { messageId: 'noZodParse' },
        { messageId: 'noZodParse' },
        { messageId: 'noZodParse' },
      ],
    },
    {
      name: 'node:path / path 以外を require した parse はエラーになる',
      filename: '/repo/packages/cli/scripts/build.cjs',
      code: "module.exports = (raw) => [require('./schema.cjs').parse(raw), require('zod').parse(raw), require(name).parse(raw), require('node:path', 'x').parse(raw)];",
      errors: [
        { messageId: 'noZodParse' },
        { messageId: 'noZodParse' },
        { messageId: 'noZodParse' },
        { messageId: 'noZodParse' },
      ],
    },
    {
      name: 'node:path 以外を require して parse を分割代入するとエラーになる',
      filename: '/repo/packages/cli/scripts/build.cjs',
      code: "const { parse } = require('./schema.cjs'); const { parseAsync } = require('zod');",
      errors: [{ messageId: 'noUnboundZodParse' }, { messageId: 'noZodParseAsync' }],
    },
    {
      name: 'require をローカルで上書きした場合の parse はエラーになる',
      filename: '/repo/packages/cli/scripts/build.cjs',
      code: "const require = () => FooSchema; module.exports = (raw) => require('node:path').parse(raw); const { parse } = require('path');",
      errors: [{ messageId: 'noZodParse' }, { messageId: 'noUnboundZodParse' }],
    },
    {
      name: '.ts 以外の拡張子の本番コードも対象になる',
      filename: '/repo/apps/web/src/features/invoice/View.tsx',
      code: 'export const View = ({ raw }: { raw: unknown }) => <span>{String(InvoiceSchema.parse(raw))}</span>;',
      languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
      errors: [{ messageId: 'noZodParse' }],
    },
  ],
});
